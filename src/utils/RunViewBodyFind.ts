import { findOccurrences } from "./OutputFindMatcher";
import { RUN_VIEW_FIND_MAX_CANDIDATES } from "./RunViewPaging";
import {
  RUN_VIEW_PAGE_KINDS,
  type PagedRunHistory,
} from "./RunViewPagedHistory";
import { sanitizeTerminalOutput } from "./TerminalOutputSanitizer";

/**
 * Count possible matches in extracted event bodies; the client confirms rendered
 * text. Snapshot `structuredPatch` pages are skipped: the client's find never
 * searches snapshot patches, so a candidate there could never be confirmed and
 * would only use up the cap.
 */
export function findRunViewBodyCandidates(
  paged: PagedRunHistory,
  query: string,
  caseSensitive: boolean
): {
  candidates: { pageId: string; bodyId: string; count: number }[];
  truncated: boolean;
} {
  const candidates: { pageId: string; bodyId: string; count: number }[] = [];
  const countStrings = (value: unknown): number => {
    if (typeof value === "string")
      return findOccurrences(value, query, caseSensitive).length;
    if (Array.isArray(value))
      return value.reduce<number>((sum, entry) => sum + countStrings(entry), 0);
    if (value && typeof value === "object")
      return Object.values(value).reduce<number>(
        (sum, entry) => sum + countStrings(entry),
        0
      );
    return 0;
  };
  for (const page of paged.pageTable) {
    if (page.kind !== RUN_VIEW_PAGE_KINDS.EVENTS) continue;
    for (const [bodyId, body] of Object.entries(paged.pages[page.id])) {
      let count = 0;
      for (const [key, value] of Object.entries(body)) {
        count += countStrings(
          key === "output" && typeof value === "string"
            ? sanitizeTerminalOutput(value)
            : value
        );
      }
      if (count > 0) {
        if (candidates.length === RUN_VIEW_FIND_MAX_CANDIDATES)
          return { candidates, truncated: true };
        candidates.push({ pageId: page.id, bodyId, count });
      }
    }
  }
  return { candidates, truncated: false };
}
