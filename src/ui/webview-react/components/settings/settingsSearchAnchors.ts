import type { GlobalSettingsTab } from "@root/types/DashboardConstants";
import type { DrawerPage } from "@/types/drawerPages";

/**
 * Settings search finds an element by this attribute. Its value is a
 * `SETTINGS_CATALOG` id (a setting row or a `landmark:`), or a
 * `section:` id from `settingsSearchSection`.
 *
 * Every piece of text on a settings page belongs to its nearest anchor: that
 * is the text `settingsSearchIndex.generated.ts` records for the anchor, so
 * searching for it finds the anchor, and the text the drawer highlights when
 * the anchor matches. A nested anchor owns its own text, not its parent's.
 */
export const SETTINGS_SEARCH_ID_ATTRIBUTE = "data-settings-search-id";
export const SETTINGS_SEARCH_ANCHOR_SELECTOR = `[${SETTINGS_SEARCH_ID_ATTRIBUTE}]`;
export const SETTINGS_SEARCH_SECTION_PREFIX = "section:";

/**
 * Text inside these is not shown, or is a value rather than settings prose,
 * and is never searched: a setting's current value (a select's trigger, an
 * editor's content) would stop matching once it changed. Mark any other live
 * region `data-settings-search-ignore`. dnd-kit's `DndDescribedBy` and
 * `DndLiveRegion` nodes are its screen-reader instructions.
 */
const UNSEARCHED_TEXT_SELECTOR = [
  ".sr-only",
  "[aria-hidden='true']",
  "script",
  "style",
  "textarea",
  "[data-settings-search-ignore]",
  ".cy-select-trigger",
  ".cm-editor",
  "[id^='DndDescribedBy']",
  "[id^='DndLiveRegion']",
].join(", ");

/** One anchor's rendered text, as recorded in `settingsSearchIndex.generated.ts`. */
export interface SettingsSearchIndexEntry {
  id: string;
  tab: GlobalSettingsTab;
  page?: DrawerPage;
  /** The section's heading; only `section:` anchors have one. */
  label?: string;
  /** Rendered text the catalog entry does not already carry. */
  text?: string;
}

/**
 * Spread on a section's wrapper so its heading, and any prose outside a
 * setting row, can be searched:
 * `<section {...settingsSearchSection("terminal.shell")}>`.
 */
export function settingsSearchSection(id: string): {
  "data-settings-search-id": string;
} {
  return {
    [SETTINGS_SEARCH_ID_ATTRIBUTE]: `${SETTINGS_SEARCH_SECTION_PREFIX}${id}`,
  };
}

export function settingsSearchAnchorOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>(SETTINGS_SEARCH_ANCHOR_SELECTOR) ?? null;
}

/** Visible, non-blank text nodes under `root`, in document order. */
export function searchableTextNodes(root: Element): Text[] {
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) =>
        node.nodeValue?.trim() &&
        !node.parentElement?.closest(UNSEARCHED_TEXT_SELECTOR)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT,
    }
  );
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** The text nodes `anchor` owns: those with no nearer anchor of their own. */
export function ownSearchableTextNodes(anchor: HTMLElement): Text[] {
  return searchableTextNodes(anchor).filter(
    (node) => settingsSearchAnchorOf(node) === anchor
  );
}

/**
 * A range over every occurrence of each search token in `nodes`, in document
 * order. Tokens are already lower-cased by the search.
 */
export function tokenRanges(
  nodes: readonly Text[],
  tokens: readonly string[]
): Range[] {
  const ranges: Range[] = [];
  for (const node of nodes) {
    const text = (node.nodeValue ?? "").toLocaleLowerCase();
    const hits: Array<{ start: number; end: number }> = [];
    for (const token of tokens) {
      if (!token) continue;
      for (
        let start = text.indexOf(token);
        start >= 0;
        start = text.indexOf(token, start + token.length)
      ) {
        hits.push({ start, end: start + token.length });
      }
    }
    hits.sort((a, b) => a.start - b.start);
    for (const { start, end } of hits) {
      const range = node.ownerDocument.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  return ranges;
}
