import { DRAWER_TABS } from "@/types/drawerPages";
import type { GlobalSettingsTab } from "@root/types/DashboardConstants";
import type { DrawerPage } from "@/types/drawerPages";
import { ALL_TABS } from "./settingsTabs";
import {
  SETTINGS_CATALOG_ENTRIES,
  type SettingsCatalogEntry,
} from "./settingsCatalog";
import type { SettingsSearchIndexEntry } from "./settingsSearchAnchors";
import { SETTINGS_SEARCH_INDEX } from "./settingsSearchIndex.generated";

/** A catalog entry or a `section:` anchor, with the text its page renders. */
export interface SettingsSearchEntry extends SettingsCatalogEntry {
  text?: string;
}

export interface SettingsSearchResult {
  tokens: readonly string[];
  matches: readonly SettingsSearchEntry[];
  matchIds: ReadonlySet<string>;
  countsByTab: ReadonlyMap<GlobalSettingsTab, number>;
  countsByPage: ReadonlyMap<DrawerPage, number>;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.\-_\/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const DEV_ONLY_TABS = new Set<GlobalSettingsTab>(
  ALL_TABS.filter((tab) => "devOnly" in tab && tab.devOnly).map((tab) => tab.id)
);

/**
 * The catalog plus the generated index, in page order. A catalog entry gains
 * the text its row renders; a `section:` anchor becomes an entry of its own.
 * Entries the default render does not show (revealed by a toggle, or on
 * another platform's branch) sit right after the catalog entry before them.
 */
export function buildSettingsSearchEntries(
  catalog: readonly SettingsCatalogEntry[],
  index: readonly SettingsSearchIndexEntry[]
): SettingsSearchEntry[] {
  const indexed = new Map(index.map((entry, position) => [entry.id, position]));
  const textById = new Map(index.map((entry) => [entry.id, entry.text]));
  const catalogIds = new Set(catalog.map((entry) => entry.id));
  const placed: Array<{ entry: SettingsSearchEntry; position: number }> = [];
  let previous = -1;
  for (const [order, entry] of catalog.entries()) {
    const position = indexed.get(entry.id);
    if (position !== undefined) previous = position;
    const text = textById.get(entry.id);
    placed.push({
      entry: text ? { ...entry, text } : entry,
      position: position ?? previous + (order + 1) / (catalog.length + 1),
    });
  }
  for (const [position, entry] of index.entries()) {
    if (catalogIds.has(entry.id)) continue;
    placed.push({
      entry: {
        id: entry.id,
        tab: entry.tab,
        ...(entry.page ? { page: entry.page } : {}),
        label: entry.label ?? "",
        ...(entry.text ? { text: entry.text } : {}),
        ...(DEV_ONLY_TABS.has(entry.tab) ? { devOnly: true } : {}),
      },
      position,
    });
  }
  const tabOrder = new Map(ALL_TABS.map((tab, index) => [tab.id, index]));
  const pageOrder = new Map(DRAWER_TABS.map((tab, index) => [tab.id, index]));
  return placed
    .sort(
      (a, b) =>
        (tabOrder.get(a.entry.tab) ?? Number.MAX_SAFE_INTEGER) -
          (tabOrder.get(b.entry.tab) ?? Number.MAX_SAFE_INTEGER) ||
        (pageOrder.get(a.entry.page as DrawerPage) ?? -1) -
          (pageOrder.get(b.entry.page as DrawerPage) ?? -1) ||
        a.position - b.position
    )
    .map(({ entry }) => entry);
}

export const SETTINGS_SEARCH_ENTRIES = buildSettingsSearchEntries(
  SETTINGS_CATALOG_ENTRIES,
  SETTINGS_SEARCH_INDEX
);

const HAYSTACKS = new Map(
  SETTINGS_SEARCH_ENTRIES.map((entry) => {
    const tabLabel = ALL_TABS.find((tab) => tab.id === entry.tab)?.label ?? "";
    const pageLabel = entry.page
      ? (DRAWER_TABS.find((tab) => tab.id === entry.page)?.label ?? "")
      : "";
    return [
      entry.id,
      normalize(
        [
          entry.label,
          entry.description,
          entry.context,
          entry.path,
          ...(entry.keywords ?? []),
          entry.text,
          tabLabel,
          pageLabel,
        ]
          .filter(Boolean)
          .join(" ")
      ),
    ];
  })
);

export function searchSettingsCatalog(
  query: string,
  opts: { devEnabled: boolean; updateCheckAvailable?: boolean }
): SettingsSearchResult {
  const normalizedQuery = normalize(query);
  const tokens = normalizedQuery ? normalizedQuery.split(" ") : [];
  const matches =
    tokens.length === 0
      ? []
      : SETTINGS_SEARCH_ENTRIES.filter(
          (entry) =>
            (!entry.devOnly || opts.devEnabled) &&
            (!entry.requiresUpdateCheck || opts.updateCheckAvailable) &&
            tokens.every((token) => HAYSTACKS.get(entry.id)!.includes(token))
        );
  const countsByTab = new Map<GlobalSettingsTab, number>();
  const countsByPage = new Map<DrawerPage, number>();
  for (const entry of matches) {
    countsByTab.set(entry.tab, (countsByTab.get(entry.tab) ?? 0) + 1);
    if (entry.page)
      countsByPage.set(entry.page, (countsByPage.get(entry.page) ?? 0) + 1);
  }
  return {
    tokens,
    matches,
    matchIds: new Set(matches.map((entry) => entry.id)),
    countsByTab,
    countsByPage,
  };
}
