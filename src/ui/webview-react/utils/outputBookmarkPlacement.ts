/** Where each bookmark is in the output, including when its event is hidden. */
import type { ResolvedOutputBookmarks } from "@hooks/useOutputBookmarks";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { OUTPUT_STICKY_TOP_CSS_VAR } from "@components/output/outputStyles";
import { resolveRowBookmarks } from "./outputBookmarkRows";
import { getTargetKey, type OutputMessage } from "./outputProjection";
import type { AttemptKeyResolver, OutputRenderRow } from "./outputRows";
import { buildOutputStepSections } from "./outputViewportSteps";

export interface OutputBookmarkPlacement {
  bookmark: OutputBookmark;
  /** The row to mark: the event's own, or the one standing in for it. */
  rowKey: string;
  /** The collapsed stub holding the event. */
  stubKey?: string;
  /** The hidden step or attempt holding the event. */
  hiddenStep?: { targetKey: string; attemptKey?: string };
}

interface LocateOutputBookmarksInput {
  resolved: ResolvedOutputBookmarks;
  rows: readonly OutputRenderRow[];
  allMessages: readonly OutputMessage[];
  attemptKeyOf: AttemptKeyResolver;
  anchorRowIndexByTarget: ReadonlyMap<string, number> | undefined;
  hiddenTargetKeys: readonly string[];
}

/**
 * The bookmarks that have a place in `rows`, in the order of their events. One
 * found neither in the rows nor under a hide is left out.
 */
export function locateOutputBookmarks({
  resolved,
  rows,
  allMessages,
  attemptKeyOf,
  anchorRowIndexByTarget,
  hiddenTargetKeys,
}: LocateOutputBookmarksInput): OutputBookmarkPlacement[] {
  const placements: OutputBookmarkPlacement[] = Array.from(
    resolved.byRowKey,
    ([rowKey, bookmark]) => ({ bookmark, rowKey })
  );

  if (resolved.unresolved.length > 0) {
    const foldedRows: OutputRenderRow[] = [];
    const stubKeyByRow = new Map<OutputRenderRow, string>();
    const hiddenRowKeyByAttempt = new Map<string, string>();
    for (const row of rows) {
      if (row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN) {
        for (const folded of row.hiddenRows ?? []) {
          foldedRows.push(folded);
          stubKeyByRow.set(folded, row.key);
        }
      } else if (
        row.rowKind === OUTPUT_ROW_KINDS.STEP_HIDDEN &&
        row.attemptKey !== undefined
      ) {
        hiddenRowKeyByAttempt.set(row.attemptKey, row.key);
      }
    }

    const foldedMatches = resolveRowBookmarks(
      resolved.unresolved.map((bookmark) => bookmark.anchor),
      foldedRows
    );
    const missing = new Map<number, OutputBookmark[]>();
    resolved.unresolved.forEach((bookmark, index) => {
      const row = foldedMatches[index];
      if (row) {
        const stubKey = stubKeyByRow.get(row)!;
        placements.push({ bookmark, rowKey: stubKey, stubKey });
        return;
      }
      const { sequence } = bookmark.anchor;
      missing.set(sequence, [...(missing.get(sequence) ?? []), bookmark]);
    });

    // A hidden step or attempt has no event rows: go by the message.
    for (const message of allMessages) {
      if (missing.size === 0) break;
      if (message.sequence === undefined || message.localSequence) continue;
      const bookmarks = missing.get(message.sequence);
      if (!bookmarks) continue;
      const targetKey = getTargetKey(message.target);
      const attemptKey = attemptKeyOf(message);
      let rowKey =
        attemptKey === undefined
          ? undefined
          : hiddenRowKeyByAttempt.get(attemptKey);
      if (rowKey === undefined && hiddenTargetKeys.includes(targetKey)) {
        const anchorIndex = anchorRowIndexByTarget?.get(targetKey);
        rowKey = anchorIndex === undefined ? undefined : rows[anchorIndex]?.key;
      }
      if (rowKey === undefined) continue;
      for (const bookmark of bookmarks) {
        placements.push({
          bookmark,
          rowKey,
          hiddenStep: { targetKey, attemptKey },
        });
      }
      missing.delete(message.sequence);
    }
  }

  return placements.sort(
    (a, b) =>
      a.bookmark.anchor.sequence - b.bookmark.anchor.sequence ||
      a.bookmark.anchor.eventIndex - b.bookmark.anchor.eventIndex
  );
}

/** The lines of a sticky step header's preview row that show under it. */
const STICKY_PREVIEW_LINES = 3;

/**
 * How much of the top of the output pane will be covered once `rowIndex` is
 * there: a pinned run banner, and the step header that sticks below it.
 */
export function getOutputPinnedTopPx({
  scrollElement,
  rows,
  rowIndex,
  rowSizesByKey,
  isStepHeaderPinned,
  outputFontSize,
}: {
  scrollElement: HTMLElement | null;
  rows: readonly OutputRenderRow[];
  rowIndex: number;
  rowSizesByKey: ReadonlyMap<string, number> | undefined;
  isStepHeaderPinned: boolean;
  outputFontSize: number;
}): number {
  const banner =
    parseFloat(
      scrollElement?.style.getPropertyValue(OUTPUT_STICKY_TOP_CSS_VAR) ?? ""
    ) || 0;
  if (!isStepHeaderPinned) return banner;

  const { sections, previewRowByHeaderRow } = buildOutputStepSections(rows);
  const headers = sections
    .find(({ startRow, endRow }) => rowIndex >= startRow && rowIndex < endRow)
    ?.headerRows.filter((index) => index < rowIndex);
  const headerRow = headers?.[headers.length - 1];
  if (headerRow === undefined) return banner;

  const sizeOf = (index: number) => rowSizesByKey?.get(rows[index].key) ?? 0;
  const previewRow = previewRowByHeaderRow.get(headerRow);
  // An event that is itself the preview already shows under the header.
  const preview =
    previewRow === undefined || previewRow === rowIndex
      ? 0
      : Math.min(sizeOf(previewRow), STICKY_PREVIEW_LINES * outputFontSize);
  return banner + sizeOf(headerRow) + preview;
}
