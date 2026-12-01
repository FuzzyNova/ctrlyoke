import { useEffect, useRef } from "react";
import { RUN_VIEW_RESIDENT_BUDGET_BYTES } from "@root/utils/RunViewPaging";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { WebviewLog } from "@utils/logger";
import { planPageEviction } from "@utils/runViewPageEviction";

interface UseRunViewPageEvictionInput {
  /** Stub rows per page, from the row swap. */
  rowIndicesByPage: ReadonlyMap<string, readonly number[]>;
  /** Pages holding a row the user expanded or one a live step writes to. */
  protectedPageIds: ReadonlySet<string>;
  /** Rows on screen (-1 when the pane is not virtualized or not laid out). */
  firstVisibleRow: number;
  lastVisibleRow: number;
}

/**
 * Keeps the resident body pages of a paged run view under
 * `RUN_VIEW_RESIDENT_BUDGET_BYTES`: after a page lands (or the viewport moves)
 * the pages farthest from the viewport are evicted in one store update. The
 * row swap turns their rows back into stubs by key, so measured heights and
 * the scroll anchor are untouched. Pages that are protected stay, even over
 * budget. Does nothing for an unpaged run view.
 */
export function useRunViewPageEviction({
  rowIndicesByPage,
  protectedPageIds,
  firstVisibleRow,
  lastVisibleRow,
}: UseRunViewPageEvictionInput): void {
  const bodiesVersion = useRunViewPagesStore((state) => state.bodiesVersion);
  const loggedOverBudgetVersionRef = useRef(-1);

  useEffect(() => {
    const state = useRunViewPagesStore.getState();
    if (!state.paged || state.residentBytes <= RUN_VIEW_RESIDENT_BUDGET_BYTES) {
      return;
    }
    const plan = planPageEviction({
      pageTable: state.pageTable,
      residentPages: Object.keys(state.pages).map((id) => ({
        id,
        bytes: state.pageTableById[id]?.bytes ?? 0,
      })),
      residentBytes: state.residentBytes,
      budgetBytes: RUN_VIEW_RESIDENT_BUDGET_BYTES,
      rowIndicesByPage,
      firstVisibleRow,
      lastVisibleRow,
      protectedPageIds,
    });
    if (plan.evict.length > 0) {
      state.evictPages(plan.evict);
      WebviewLog.info(
        `[RunViewPaging] evicted pages=${plan.evict.length} ` +
          `freed=${plan.freedBytes} resident=${plan.residentAfterBytes} ` +
          `budget=${RUN_VIEW_RESIDENT_BUDGET_BYTES}`
      );
    } else if (loggedOverBudgetVersionRef.current !== state.bodiesVersion) {
      loggedOverBudgetVersionRef.current = state.bodiesVersion;
      WebviewLog.info(
        `[RunViewPaging] over resident budget with nothing evictable ` +
          `resident=${state.residentBytes} budget=${RUN_VIEW_RESIDENT_BUDGET_BYTES}`
      );
    }
  }, [
    bodiesVersion,
    rowIndicesByPage,
    protectedPageIds,
    firstVisibleRow,
    lastVisibleRow,
  ]);
}
