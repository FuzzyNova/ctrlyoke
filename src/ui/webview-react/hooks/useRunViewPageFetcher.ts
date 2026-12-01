import { useEffect, useMemo, useRef, type RefObject } from "react";
import {
  RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS,
  RUN_VIEW_PREFETCH_IDLE_MS,
  RUN_VIEW_PREFETCH_THROTTLE_MS,
} from "@root/utils/RunViewPaging";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { getUnloadedRunViewBodyPageId } from "@utils/runViewBodyRows";
import { getSharedRunViewPageFetcher } from "@utils/runViewPageLoader";
import type { RunViewPageFetcher } from "@utils/runViewPageFetcher";
import { WebviewLog } from "@utils/logger";
import {
  countStubsInViewport,
  SCROLL_DIRECTIONS,
  type ScrollDirection,
  type UnloadedStubSpan,
} from "@utils/runViewPageScheduler";
import type { OutputRenderRow } from "@utils/outputRows";

interface RunViewPageFetcherRowLayout {
  rowStartsByIndex: number[];
  rowSizesByKey: Map<string, number>;
}

interface UseRunViewPageFetcherInput {
  rows: readonly OutputRenderRow[];
  rowLayout: RunViewPageFetcherRowLayout;
  outputRef: RefObject<HTMLDivElement | null>;
  scrollSeekPlaceholderActive: boolean;
  scrollSeekPlaceholderRef: RefObject<boolean>;
  /** Set while a navigation (minimap, find, deep link) is scrolling to `rowIndex`. */
  pendingNavigationRef: RefObject<{ rowIndex: number } | null>;
}

const NO_STUBS: readonly UnloadedStubSpan[] = [];

/**
 * Fetches the bodies of a paged run view as the user scrolls. Does nothing when
 * the run view is not paged. The decisions live in `planPageRequest` and the
 * request state in `RunViewPageFetcher`; this hook feeds them the viewport.
 */
export function useRunViewPageFetcher({
  rows,
  rowLayout,
  outputRef,
  scrollSeekPlaceholderActive,
  scrollSeekPlaceholderRef,
  pendingNavigationRef,
}: UseRunViewPageFetcherInput): void {
  const paged = useRunViewPagesStore((state) => state.paged);
  const fetcherRef = useRef<RunViewPageFetcher | null>(null);
  const directionRef = useRef<ScrollDirection | null>(null);
  const lastScrollTopRef = useRef<number | null>(null);

  const stubs = useMemo(() => {
    if (!paged) return NO_STUBS;
    const spans: UnloadedStubSpan[] = [];
    rows.forEach((row, index) => {
      const pageId = getUnloadedRunViewBodyPageId(row);
      if (pageId === undefined) return;
      const start = rowLayout.rowStartsByIndex[index] ?? 0;
      spans.push({
        pageId,
        start,
        end: start + (rowLayout.rowSizesByKey.get(row.key) ?? 0),
      });
    });
    return spans;
  }, [paged, rows, rowLayout]);

  const stubsRef = useRef(stubs);
  stubsRef.current = stubs;
  const layoutRef = useRef(rowLayout);
  layoutRef.current = rowLayout;

  useEffect(() => {
    if (!paged) return;
    // The fetcher is shared with on-demand loads (`runViewPageLoader.ts`), so
    // unmounting only withdraws this pane's viewport.
    const fetcher = getSharedRunViewPageFetcher();
    fetcherRef.current = fetcher;
    return () => {
      fetcher.clearView();
      fetcherRef.current = null;
    };
  }, [paged]);

  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const push = () => {
    const fetcher = fetcherRef.current;
    const element = outputRef.current;
    if (!fetcher || !element) return;
    const jumpRow = pendingNavigationRef.current?.rowIndex;
    const jumpStart =
      jumpRow === undefined
        ? undefined
        : layoutRef.current.rowStartsByIndex[jumpRow];
    fetcher.update({
      stubs: stubsRef.current,
      viewportStart: element.scrollTop,
      viewportEnd: element.scrollTop + element.clientHeight,
      direction: directionRef.current,
      seeking: scrollSeekPlaceholderRef.current,
      jump:
        jumpStart === undefined
          ? null
          : { start: jumpStart, end: jumpStart + element.clientHeight },
    });
  };
  const pushRef = useRef(push);
  pushRef.current = push;

  // Scroll events: track direction, decide at most once per throttle interval,
  // and clear the direction (enabling the idle edge prefetch) once scrolling stops.
  useEffect(() => {
    const scroller = outputRef.current;
    if (!paged || !scroller) return;
    const onScroll = () => {
      const previous = lastScrollTopRef.current;
      lastScrollTopRef.current = scroller.scrollTop;
      if (previous !== null && scroller.scrollTop !== previous) {
        directionRef.current =
          scroller.scrollTop > previous
            ? SCROLL_DIRECTIONS.DOWN
            : SCROLL_DIRECTIONS.UP;
      }
      if (throttleTimerRef.current === null) {
        throttleTimerRef.current = setTimeout(() => {
          throttleTimerRef.current = null;
          pushRef.current();
        }, RUN_VIEW_PREFETCH_THROTTLE_MS);
      }
      if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        directionRef.current = null;
        pushRef.current();
      }, RUN_VIEW_PREFETCH_IDLE_MS);
    };
    lastScrollTopRef.current = scroller.scrollTop;
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (throttleTimerRef.current !== null) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [paged, outputRef]);

  // One round trip after the last page landed (or the view loaded), stub rows
  // still on screen at rest mean the fetch is not keeping up: log how many.
  const bodiesVersion = useRunViewPagesStore((state) => state.bodiesVersion);
  useEffect(() => {
    if (!paged) return;
    const timer = setTimeout(() => {
      const element = outputRef.current;
      if (!element || scrollSeekPlaceholderRef.current) return;
      if (directionRef.current !== null) return;
      const count = countStubsInViewport(
        stubsRef.current,
        element.scrollTop,
        element.scrollTop + element.clientHeight
      );
      if (count > 0) {
        WebviewLog.warn(
          `[RunViewPaging] ${count} stub row(s) still in the viewport at rest ` +
            `${RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS}ms after the last arrival ` +
            `(bodiesVersion=${bodiesVersion})`
        );
      }
    }, RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [paged, bodiesVersion, outputRef, scrollSeekPlaceholderRef]);

  // Rows, layout or the seek state changed: a page landed, a row re-measured or
  // the seek placeholder cleared (the "on settle, fetch the viewport first" path).
  useEffect(() => {
    if (paged) pushRef.current();
  }, [paged, stubs, scrollSeekPlaceholderActive]);
}
