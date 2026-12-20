/**
 * Builds `components/settings/settingsSearchIndex.generated.ts`: every
 * settings page is rendered on each platform, and each piece of text is
 * recorded against its nearest search anchor (see `settingsSearchAnchors.ts`).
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
  GLOBAL_SETTINGS_TABS,
  UI_PLATFORMS,
  type GlobalSettingsTab,
  type UiPlatform,
} from "@root/types/DashboardConstants";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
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

function setPlatform(platform: UiPlatform) {
  for (const [key, value] of Object.entries(NAVIGATOR_BY_PLATFORM[platform])) {
    Object.defineProperty(window.navigator, key, {
      value,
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

function buildIndex() {
  const collected = new Map<string, Collected>();
  const problems: string[] = [];
  // Ids per location, in page order across every platform's render.
  const orderByLocation = new Map<string, string[]>();

  for (const platform of Object.values(UI_PLATFORMS)) {
    setPlatform(platform);
    for (const location of LOCATIONS) {
      const where = `${describeLocation(location)} (${platform})`;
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
            problems.push(
              `${where}: ${id} is neither a catalog id nor a section`
            );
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
    }
  }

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

  // Renders every settings section in jsdom: about 11 s alone, past 110 s
  // while the full `npm test` runs every suite at once, and 196-284 s on a
  // CI UI shard (December 2026), so it needs far more than the 60 s default.
  it(
    "anchors all settings text and matches the generated index",
    { timeout: 600_000 },
    async () => {
      const { index, problems } = buildIndex();
      expect(problems).toEqual([]);
      await expect(generatedSource(index)).toMatchFileSnapshot(GENERATED_FILE);
    }
  );
});
