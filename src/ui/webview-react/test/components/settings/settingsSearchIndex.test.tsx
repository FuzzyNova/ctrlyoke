/**
 * Builds `components/settings/settingsSearchIndex.generated.ts`: every
 * settings page is rendered (on each platform, if it asks which one it runs
 * on), and each piece of text is recorded against its nearest search anchor
 * (see `settingsSearchAnchors.ts`).
 *
 * The test fails when the file is out of date with the rendered pages.
 * Regenerate it with `npm run test:ui -- settingsSearchIndex -u`.
 *
 * It also fails when text on a settings page has no anchor, which would make
 * it impossible to search for. Wrap the section it is in with
 * `settingsSearchSection(...)`, or give its setting row a catalog key.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GlobalSettingsDrawer } from "@components/layout/GlobalSettingsDrawer";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import {
  CLI_DISTRIBUTIONS,
  GLOBAL_SETTINGS_TABS,
  HARNESS_DISPLAY_ORDER,
  UI_PLATFORMS,
  type GlobalSettingsTab,
  type UiPlatform,
} from "@root/types/DashboardConstants";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useAboutStore } from "@store/aboutStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_STATUSES,
} from "@root/types/UpdateCheckTypes";
import { ALL_TABS } from "@components/settings/settingsTabs";
import { DRAWER_TABS, type DrawerPage } from "@/types/drawerPages";
import {
  SETTINGS_CATALOG,
  type SettingsCatalogEntry,
} from "@components/settings/settingsCatalog";
import {
  SETTINGS_SEARCH_ID_ATTRIBUTE,
  SETTINGS_SEARCH_SECTION_PREFIX,
  searchableTextNodes,
  settingsSearchAnchorOf,
  type SettingsSearchIndexEntry,
} from "@components/settings/settingsSearchAnchors";

const GENERATED_FILE =
  "../../../components/settings/settingsSearchIndex.generated.ts";

const fullSettings: FullGlobalSettings = {
  settings: CTRLYOKE_SETTINGS_DEFAULTS,
  sources: {},
  isMultiRoot: false,
};

const NAVIGATOR_BY_PLATFORM: Record<
  UiPlatform,
  { platform: string; userAgent: string }
> = {
  [UI_PLATFORMS.LINUX]: { platform: "Linux x86_64", userAgent: "Linux" },
  [UI_PLATFORMS.MAC]: { platform: "MacIntel", userAgent: "Macintosh" },
  [UI_PLATFORMS.WINDOWS]: { platform: "Win32", userAgent: "Windows" },
};

interface Location {
  tab: GlobalSettingsTab;
  page?: DrawerPage;
}

const LOCATIONS: Location[] = ALL_TABS.flatMap((tab): Location[] =>
  tab.id === GLOBAL_SETTINGS_TABS.WORKFLOW
    ? DRAWER_TABS.map((page) => ({ tab: tab.id, page: page.id }))
    : [{ tab: tab.id }]
);

const describeLocation = ({ tab, page }: Location) =>
  page ? `${tab}/${page}` : tab;

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Pretends to run on `platform`, calling `onRead` whenever a component asks. */
function setPlatform(platform: UiPlatform, onRead: () => void) {
  for (const [key, value] of Object.entries(NAVIGATOR_BY_PLATFORM[platform])) {
    Object.defineProperty(window.navigator, key, {
      get: () => {
        onRead();
        return value;
      },
      configurable: true,
    });
  }
}

function renderLocation(location: Location) {
  useSettingsStore.setState({
    fullGlobalSettings: fullSettings,
    globalSettingsReadOnly: false,
    dev: {
      enabled: true,
      buildDate: "",
      commands: { reloadWindow: true, restartExtensionHost: true },
    },
  });
  // The About tab has only a loading line until the host replies.
  useAboutStore.setState({
    info: {
      version: "1.0.0",
      distribution: CLI_DISTRIBUTIONS.NPM,
      nodeVersion: "v22.0.0",
      packageRoot: "ctrlyoke",
      harnesses: HARNESS_DISPLAY_ORDER.map((harnessId) => ({
        harnessId,
        minimumVersion: "1.0.0",
        testedWithVersion: "1.0.0",
      })),
    },
  });
  // The About tab shows update controls only once the server sends a status.
  useUpdateCheckStore.setState({
    status: {
      evaluation: { status: UPDATE_CHECK_STATUSES.NOT_CHECKED },
      checking: false,
      runningVersion: "1.0.0",
      automaticSetting: UPDATE_AUTOMATIC_SETTINGS.OFF,
      askConsent: false,
    },
  });
  useUiStore.setState({
    globalSettingsOpen: true,
    globalSettingsActiveTab: location.tab,
    globalSettingsRevealRequest: location.page
      ? { id: "", page: location.page, nonce: 1 }
      : null,
  });
  return render(<GlobalSettingsDrawer />).container;
}

interface Collected {
  location: Location;
  label?: string;
  chunks: string[];
}

/** Whether a catalog entry's own words already carry `chunk`. */
function catalogCarries(entry: SettingsCatalogEntry, chunk: string): boolean {
  return [entry.label, entry.description].some(
    (text) => text !== undefined && collapse(text).includes(chunk)
  );
}

// Shared by the tests below: each location's test adds its part, and the last
// test assembles them into the index.
const collected = new Map<string, Collected>();
// Ids per location, in page order across every platform's render.
const orderByLocation = new Map<string, string[]>();
const problemsByRender = new Map<string, string[]>();
// Locations whose first render asked which platform it runs on.
const platformDependent = new Set<string>();

const [FIRST_PLATFORM, ...OTHER_PLATFORMS] = Object.values(UI_PLATFORMS);

/**
 * Renders `location` on `platform` and records its text. Only text that names
 * a shortcut or a path differs by platform, so the other platforms are
 * rendered only when the first render asked which one it runs on.
 */
function collectLocation(location: Location, platform: UiPlatform): string[] {
  const key = describeLocation(location);
  const where = `${key} (${platform})`;
  const done = problemsByRender.get(where);
  if (done) return done;
  const problems: string[] = [];
  if (platform !== FIRST_PLATFORM) {
    // A test filter can skip the first platform's test.
    collectLocation(location, FIRST_PLATFORM);
    if (!platformDependent.has(key)) return problems;
  }
  problemsByRender.set(where, problems);
  setPlatform(platform, () => {
    platformDependent.add(key);
  });
  const container = renderLocation(location);
  const order = orderByLocation.get(describeLocation(location)) ?? [];
  orderByLocation.set(describeLocation(location), order);
  // Position in `order` of the latest anchor this render has reached. A
  // section's text resumes between its rows, so the cursor only moves
  // forward: a row after it must not be placed back beside the section.
  let cursor = -1;
  const seenElements = new Map<string, HTMLElement>();

  const roots = container.querySelectorAll<HTMLElement>(
    "[data-settings-content-scroll]"
  );
  expect(roots.length, `${where} has a content pane`).toBeGreaterThan(0);
  for (const root of roots) {
    for (const node of searchableTextNodes(root)) {
      const text = collapse(node.nodeValue ?? "");
      const anchor = settingsSearchAnchorOf(node);
      if (!anchor || !root.contains(anchor)) {
        // The page title names the tab, which every entry on it matches.
        if (!node.parentElement?.closest("h2"))
          problems.push(`${where}: no search anchor for "${text}"`);
        continue;
      }
      const id = anchor.getAttribute(SETTINGS_SEARCH_ID_ATTRIBUTE)!;
      const other = seenElements.get(id);
      if (other && other !== anchor) {
        problems.push(`${where}: ${id} is used by two elements`);
      }
      seenElements.set(id, anchor);

      const catalogEntry = (
        SETTINGS_CATALOG as Record<string, SettingsCatalogEntry>
      )[id];
      const isSection = id.startsWith(SETTINGS_SEARCH_SECTION_PREFIX);
      if (!catalogEntry && !isSection) {
        problems.push(`${where}: ${id} is neither a catalog id nor a section`);
        continue;
      }
      let entry = collected.get(id);
      if (!entry) {
        entry = { location, chunks: [] };
        collected.set(id, entry);
      } else if (
        describeLocation(entry.location) !== describeLocation(location)
      ) {
        problems.push(
          `${where}: ${id} is also on ${describeLocation(entry.location)}`
        );
      }
      if (
        catalogEntry &&
        (catalogEntry.tab !== location.tab ||
          catalogEntry.page !== location.page)
      ) {
        problems.push(
          `${where}: ${id} is catalogued on ${describeLocation(catalogEntry)}`
        );
      }
      if (!order.includes(id)) order.splice(cursor + 1, 0, id);
      cursor = Math.max(cursor, order.indexOf(id));

      if (isSection && entry.label === undefined) {
        const heading = node.parentElement?.closest("h3, h4, h5, h6");
        if (heading && anchor.contains(heading))
          entry.label = collapse(heading.textContent ?? "");
      }
      const carried =
        (catalogEntry && catalogCarries(catalogEntry, text)) ||
        text === entry.label;
      if (!carried && !entry.chunks.includes(text)) entry.chunks.push(text);
    }
  }
  cleanup();
  return problems;
}

/** Assembles every location's part, collecting any a test filter skipped. */
function buildIndex() {
  const problems = LOCATIONS.flatMap((location) =>
    [FIRST_PLATFORM, ...OTHER_PLATFORMS].flatMap((platform) =>
      collectLocation(location, platform)
    )
  );
  const index: SettingsSearchIndexEntry[] = [];
  for (const location of LOCATIONS) {
    for (const id of orderByLocation.get(describeLocation(location)) ?? []) {
      const entry = collected.get(id)!;
      if (id.startsWith(SETTINGS_SEARCH_SECTION_PREFIX) && !entry.label) {
        problems.push(`${id} has no heading to name it in search results`);
      }
      index.push({
        id,
        tab: location.tab,
        ...(location.page ? { page: location.page } : {}),
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.chunks.length > 0 ? { text: entry.chunks.join(" ") } : {}),
      });
    }
  }
  return { index, problems };
}

function generatedSource(index: readonly SettingsSearchIndexEntry[]): string {
  return [
    "// Generated by test/components/settings/settingsSearchIndex.test.tsx from",
    "// the rendered text of every settings page. Do not edit; regenerate with",
    "//   npm run test:ui -- settingsSearchIndex -u",
    'import type { SettingsSearchIndexEntry } from "./settingsSearchAnchors";',
    "",
    `export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchIndexEntry[] = ${JSON.stringify(index, null, 2)};`,
    "",
  ].join("\n");
}

describe("settings search index", () => {
  const originalNavigator = {
    platform: window.navigator.platform,
    userAgent: window.navigator.userAgent,
  };
  afterEach(() => {
    for (const key of Object.keys(originalNavigator)) {
      delete (window.navigator as unknown as Record<string, unknown>)[key];
    }
  });

  // One test per location and platform, so the default timeout measures a
  // single render. The three renders of workflow/definitions took 47-76 s
  // together on a CI UI shard (December 2026), past the 60 s timeout.
  for (const location of LOCATIONS) {
    for (const platform of [FIRST_PLATFORM, ...OTHER_PLATFORMS]) {
      it(`anchors all text on ${describeLocation(location)} (${platform})`, () => {
        expect(collectLocation(location, platform)).toEqual([]);
      });
    }
  }

  it("matches the generated index", async () => {
    const { index, problems } = buildIndex();
    expect(problems).toEqual([]);
    await expect(generatedSource(index)).toMatchFileSnapshot(GENERATED_FILE);
  });
});
