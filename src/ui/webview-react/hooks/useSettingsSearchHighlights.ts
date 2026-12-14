import { useEffect, type RefObject } from "react";
import {
  SETTINGS_SEARCH_ANCHOR_SELECTOR,
  SETTINGS_SEARCH_ID_ATTRIBUTE,
  ownSearchableTextNodes,
  tokenRanges,
} from "@components/settings/settingsSearchAnchors";

/** `::highlight()` names styled in `styles/globals.css`. */
export const SETTINGS_SEARCH_HIGHLIGHTS = {
  MATCH: "settings-search-match",
  ACTIVE: "settings-search-active",
} as const;

/** The CSS Custom Highlight registry, where the browser has one. */
function highlightRegistry(): HighlightRegistry | undefined {
  return typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined"
    ? CSS.highlights
    : undefined;
}

/** The token ranges in the text `anchor` owns (see `settingsSearchAnchors.ts`). */
export function settingsSearchRanges(
  anchor: HTMLElement,
  tokens: readonly string[]
): Range[] {
  return tokenRanges(ownSearchableTextNodes(anchor), tokens);
}

interface Options {
  enabled: boolean;
  tokens: readonly string[];
  matchIds: ReadonlySet<string>;
  activeMatchId: string | null;
}

/**
 * Highlights every search token in the text of each matching anchor under
 * `rootRef`, and the active match's tokens more strongly, the way an editor's
 * find widget does.
 *
 * It paints with the CSS Custom Highlight API rather than wrapping text in
 * `<mark>`, so any settings component is highlighted without rendering
 * anything for it, and React's DOM is never touched. It repaints whenever the
 * pages change underneath it (a tab switch, settings loading, a revealed row).
 * Where the API is missing, rows still show their match background.
 */
export function useSettingsSearchHighlights(
  rootRef: RefObject<HTMLElement | null>,
  { enabled, tokens, matchIds, activeMatchId }: Options
): void {
  useEffect(() => {
    const registry = highlightRegistry();
    const root = rootRef.current;
    if (!registry || !root || !enabled || tokens.length === 0) return;

    const paint = () => {
      const matched: Range[] = [];
      const active: Range[] = [];
      for (const anchor of root.querySelectorAll<HTMLElement>(
        SETTINGS_SEARCH_ANCHOR_SELECTOR
      )) {
        const id = anchor.getAttribute(SETTINGS_SEARCH_ID_ATTRIBUTE)!;
        if (!matchIds.has(id)) continue;
        const ranges = settingsSearchRanges(anchor, tokens);
        (id === activeMatchId ? active : matched).push(...ranges);
      }
      registry.set(SETTINGS_SEARCH_HIGHLIGHTS.MATCH, new Highlight(...matched));
      registry.set(SETTINGS_SEARCH_HIGHLIGHTS.ACTIVE, new Highlight(...active));
    };

    paint();
    let frame = 0;
    const observer = new MutationObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(paint);
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      registry.delete(SETTINGS_SEARCH_HIGHLIGHTS.MATCH);
      registry.delete(SETTINGS_SEARCH_HIGHLIGHTS.ACTIVE);
    };
  }, [rootRef, enabled, tokens, matchIds, activeMatchId]);
}
