/** The list offsets the virtualizer laid each row out at, by index. */
export interface RowStartLookup {
  count: number;
  getStart: (index: number) => number;
}

/**
 * Index of the last row starting at or before `offset` (0 when every row starts
 * after it). Row starts never decrease, so this is a binary search.
 */
function findRowAtOffset(rows: RowStartLookup, offset: number): number {
  let low = 0;
  let high = rows.count - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (rows.getStart(middle) <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

/**
 * The rows that will cover the viewport once the anchor lock has put
 * `anchorIndex` back at `anchorOffsetPx` from the viewport top, widened by
 * `overscan` on each side.
 *
 * The virtualizer chooses what to render from the scroll offset its last
 * scroll event reported. When rows before the anchor change size, every start
 * after them moves, but that offset does not: the range it computes then
 * covers content far from the anchor, the anchor row unmounts, and the lock's
 * correction (written before paint) paints a frame of the wrong rows until
 * the scroll event re-renders the right ones. Rendering these rows too keeps
 * the viewport covered in the very commit the lock corrects.
 */
export function getAnchoredViewportIndexes(
  rows: RowStartLookup,
  anchorIndex: number,
  anchorOffsetPx: number,
  viewportHeightPx: number,
  overscan: number
): { startIndex: number; endIndex: number } | null {
  if (
    rows.count === 0 ||
    anchorIndex < 0 ||
    anchorIndex >= rows.count ||
    viewportHeightPx <= 0
  ) {
    return null;
  }
  const viewportTop = rows.getStart(anchorIndex) - anchorOffsetPx;
  const first = findRowAtOffset(rows, viewportTop);
  const last = findRowAtOffset(rows, viewportTop + viewportHeightPx);
  return {
    startIndex: Math.max(0, first - overscan),
    endIndex: Math.min(rows.count - 1, last + overscan),
  };
}

/** Sorted, de-duplicated union of `indexes` and the inclusive range. */
export function mergeIndexRange(
  indexes: readonly number[],
  range: { startIndex: number; endIndex: number }
): number[] {
  const merged = new Set(indexes);
  let added = false;
  for (let index = range.startIndex; index <= range.endIndex; index++) {
    if (!merged.has(index)) {
      merged.add(index);
      added = true;
    }
  }
  if (!added) return [...indexes];
  return [...merged].sort((a, b) => a - b);
}
