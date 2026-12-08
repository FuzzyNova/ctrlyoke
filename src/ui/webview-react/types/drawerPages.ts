import type { SegmentedTab } from "../components/shared/SegmentedTabBar";

export const DRAWER_PAGES = {
  HARNESS: "harness",
  DEFINITIONS: "definitions",
  VALIDATION: "validation",
  MCP: "mcp",
  HOOKS: "hooks",
  PERMISSIONS: "permissions",
} as const;

export type DrawerPage = (typeof DRAWER_PAGES)[keyof typeof DRAWER_PAGES];

/**
 * A persisted drawer page from another build may name a page that no longer
 * exists; fall back to the Harness page in that case.
 */
export function knownDrawerPageOrDefault(value: string): DrawerPage {
  return (Object.values(DRAWER_PAGES) as readonly string[]).includes(value)
    ? (value as DrawerPage)
    : DRAWER_PAGES.HARNESS;
}

/** A drawer tab names its icon explicitly: codicon, custom icon or harness logo. */
export type DrawerTab = SegmentedTab<DrawerPage>;

export const DRAWER_TABS: DrawerTab[] = [
  { id: "harness", label: "Harness", harnessIcon: true },
  { id: "definitions", label: "Definitions", customIcon: "definitions" },
  { id: "validation", label: "Validation", codicon: "coverage" },
  { id: "mcp", label: "MCP", codicon: "mcp" },
  { id: "hooks", label: "Hooks", codicon: "symbol-event" },
  {
    id: "permissions",
    label: "Permissions",
    codicon: "workspace-trusted",
  },
];

/**
 * The title shown at the top of each drawer page. It differs from the tab
 * label where the page's first control already carries the tab's name (the
 * Harness dropdown), or where the title stands in for that control's label
 * (MCP Servers).
 */
const DRAWER_PAGE_TITLES: Record<DrawerPage, string> = {
  harness: "Harness Setup",
  definitions: "Definitions",
  validation: "Validation",
  mcp: "MCP Servers",
  hooks: "Hooks",
  permissions: "Permissions",
};

export function drawerPageTitle(page: DrawerPage): string {
  return DRAWER_PAGE_TITLES[page];
}

/**
 * Pages whose step drawer title differs from the workflow panel's. A step
 * defines nothing, so its Definitions page lists the definitions it uses.
 */
const STEP_DRAWER_PAGE_TITLE_OVERRIDES: Partial<Record<DrawerPage, string>> = {
  definitions: "Definitions Used",
};

/** The same page's title in the step editor's properties drawer. */
export function stepDrawerPageTitle(page: DrawerPage): string {
  return STEP_DRAWER_PAGE_TITLE_OVERRIDES[page] ?? drawerPageTitle(page);
}

/**
 * Pages whose Settings → Workflow title is not "<Page> Defaults". Definitions
 * holds the preset libraries as well as which presets new workflows start with.
 */
const DRAWER_PAGE_DEFAULTS_TITLE_OVERRIDES: Partial<
  Record<DrawerPage, string>
> = { definitions: "Definitions" };

/** The same page's title in Settings → Workflow Defaults. */
export function drawerPageDefaultsTitle(page: DrawerPage): string {
  return (
    DRAWER_PAGE_DEFAULTS_TITLE_OVERRIDES[page] ??
    `${DRAWER_PAGE_TITLES[page]} Defaults`
  );
}
