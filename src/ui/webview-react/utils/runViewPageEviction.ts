/**
 * Decides which resident body pages of a paged run view to drop once they
 * outgrow the resident budget (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Fetching and prefetch" → "Resident budget"). Pure: `useRunViewPageEviction`
 * feeds it the viewport and calls `evictPages`; the row swap puts the stubs
 * back, and the fetcher re-requests an evicted page when it comes back into the
 * prefetch margin.
 */
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import type { OutputRenderRow } from "./outputRows";

export interface PageEvictionInput {
  /** The page table in host order; neighbours in it are "adjacent" pages. */
  pageTable: readonly { id: string }[];
  /** Resident pages and their page-table sizes. */
  residentPages: readonly { id: string; bytes: number }[];
  residentBytes: number;
  budgetBytes: number;
  /** Row indices (ascending) that hold a stub for each page. */
  rowIndicesByPage: ReadonlyMap<string, readonly number[]>;
  /** Inclusive range of rows on screen. */
  firstVisibleRow: number;
  lastVisibleRow: number;
  /** Pages never evicted: expanded by the user, or written to by a live step. */
  protectedPageIds: ReadonlySet<string>;
}

export interface PageEvictionPlan {
  /** Pages to evict, farthest from the viewport first. */
  evict: string[];
  freedBytes: number;
  residentAfterBytes: number;
  /** Still over budget because every remaining page is protected. */
  overBudget: boolean;
}

const NO_EVICTION: PageEvictionPlan = {
  evict: [],
  freedBytes: 0,
  residentAfterBytes: 0,
  overBudget: false,
};

/** Row distance from a page's nearest stub row to the visible range (0 = inside). */
export function pageRowDistance(
  rowIndices: readonly number[] | undefined,
  firstVisibleRow: number,
  lastVisibleRow: number
): number {
  if (!rowIndices || rowIndices.length === 0) return Number.POSITIVE_INFINITY;
  let nearest = Number.POSITIVE_INFINITY;
  for (const index of rowIndices) {
    const distance =
      index < firstVisibleRow
        ? firstVisibleRow - index
        : index > lastVisibleRow
          ? index - lastVisibleRow
          : 0;
    if (distance < nearest) nearest = distance;
    if (nearest === 0) break;
  }
  return nearest;
}

export function planPageEviction(input: PageEvictionInput): PageEvictionPlan {
  const { residentBytes, budgetBytes } = input;
  if (residentBytes <= budgetBytes) {
    return { ...NO_EVICTION, residentAfterBytes: residentBytes };
  }
  // Without a visible range (pane collapsed, not virtualized) nothing is known
  // to be far away, so nothing is evicted.
  if (
    input.firstVisibleRow < 0 ||
    input.lastVisibleRow < input.firstVisibleRow
  ) {
    return {
      ...NO_EVICTION,
      residentAfterBytes: residentBytes,
      overBudget: true,
    };
  }

  const distanceOf = (id: string) =>
    pageRowDistance(
      input.rowIndicesByPage.get(id),
      input.firstVisibleRow,
      input.lastVisibleRow
    );

  // Pages in the viewport, and one page either side of them in table order.
  const tablePosition = new Map<string, number>();
  input.pageTable.forEach((entry, position) =>
    tablePosition.set(entry.id, position)
  );
  const viewportPositions = new Set<number>();
  for (const id of input.rowIndicesByPage.keys()) {
    if (distanceOf(id) !== 0) continue;
    const position = tablePosition.get(id);
    if (position === undefined) continue;
    viewportPositions.add(position - 1);
    viewportPositions.add(position);
    viewportPositions.add(position + 1);
  }

  const candidates = input.residentPages
    .filter(({ id }) => {
      if (input.protectedPageIds.has(id)) return false;
      const position = tablePosition.get(id);
      return position === undefined || !viewportPositions.has(position);
    })
    .map((page) => ({
      ...page,
      distance: distanceOf(page.id),
      position: tablePosition.get(page.id) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) =>
      a.distance === b.distance
        ? b.position - a.position
        : b.distance - a.distance
    );

  const evict: string[] = [];
  let remaining = residentBytes;
  for (const candidate of candidates) {
    if (remaining <= budgetBytes) break;
    evict.push(candidate.id);
    remaining -= candidate.bytes;
  }
  return {
    evict,
    freedBytes: residentBytes - remaining,
    residentAfterBytes: remaining,
    overBudget: remaining > budgetBytes,
  };
}

/** Pages with at least one stub row for which `isProtected` holds. */
export function collectProtectedPageIds(
  rows: readonly OutputRenderRow[],
  rowIndicesByPage: ReadonlyMap<string, readonly number[]>,
  isProtected: (row: OutputRenderRow) => boolean
): Set<string> {
  const pageIds = new Set<string>();
  for (const [pageId, indices] of rowIndicesByPage) {
    if (indices.some((index) => rows[index] && isProtected(rows[index]))) {
      pageIds.add(pageId);
    }
  }
  return pageIds;
}

export interface RowExpansionStates {
  toolCallExpansionState: ReadonlyMap<string, unknown>;
  bashExpansionState: ReadonlyMap<string, unknown>;
  diffExpansionState: ReadonlyMap<string, unknown>;
  /** Per-diff overrides; `false` means the user opened it. */
  diffCollapseState: ReadonlyMap<string, boolean>;
}

/** Whether the user has expanded something on this row. */
export function isRowUserExpanded(
  row: OutputRenderRow,
  states: RowExpansionStates
): boolean {
  if (
    states.toolCallExpansionState.has(row.key) ||
    states.bashExpansionState.has(row.key)
  ) {
    return true;
  }
  const diffKey = "diffKeyBase" in row ? row.diffKeyBase : undefined;
  return (
    diffKey !== undefined &&
    (states.diffExpansionState.has(diffKey) ||
      states.diffCollapseState.get(diffKey) === false)
  );
}

/**
 * Whether a live step writes to the row: its target is one of the executing
 * steps. Final-step passes are indexed `-(index + 1)` in `activeStepIndices`.
 */
export function isRowInLiveStep(
  row: OutputRenderRow,
  activeStepIndices: readonly number[]
): boolean {
  if (!("target" in row) || activeStepIndices.length === 0) return false;
  const { kind, index } = row.target;
  return activeStepIndices.includes(
    kind === FINAL_STEP_PHASES.FINAL_STEP ? -(index + 1) : index
  );
}
