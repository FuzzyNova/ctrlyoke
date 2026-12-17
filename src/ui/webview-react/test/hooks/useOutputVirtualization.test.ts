import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useOutputVirtualization } from "@hooks/useOutputVirtualization";
import {
  estimateOutputRowHeight,
  type OutputRenderRow,
} from "@utils/outputRows";
import type { OutputScrollTarget } from "@store/uiStore";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";

function makeRows(count: number): OutputRenderRow[] {
  return Array.from({ length: count }, (_value, index) => ({
    key: `row-${index}`,
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    target: { kind: "queue" as const, index: 0 },
    text: `response ${index}`,
    rawTextOutput: true,
    animated: false,
    estimateSize: 100,
  }));
}

function renderVirtualization(
  rows: OutputRenderRow[],
  rowRenderIdentity = "identity",
  initialOutputContentWidth = 360,
  outputVirtualizationRowThreshold = 0
) {
  const scrollElement = document.createElement("div");
  Object.defineProperties(scrollElement, {
    clientHeight: { configurable: true, value: 600 },
    scrollHeight: { configurable: true, value: rows.length * 100 },
    scrollTop: { configurable: true, writable: true, value: 1000 },
  });

  return renderHook(
    ({
      identity,
      outputContentWidth = initialOutputContentWidth,
    }: {
      identity: string;
      outputContentWidth?: number;
    }) =>
      useOutputVirtualization({
        applyScrollTargetRef: {
          current: () => ({ resolved: false, appliedDelta: 0 }),
        },
        getVirtualItemsRef: { current: () => [] },
        isProgrammaticScrollRef: { current: false },
        isMeasurementFlushInProgressRef: { current: false },
        lastScrollEventAtRef: { current: null },
        outputCollapsed: false,
        outputContentWidth,
        outputFontSize: 13,
        outputOverscan: 2,
        outputOverscanRef: { current: 2 },
        outputRef: { current: scrollElement },
        outputVirtualizationRowThreshold,
        rowRenderIdentity: identity,
        rows,
        scrollSeekPlaceholderActive: false,
        scrollSeekRestoreRequestedAtRef: { current: null },
        scrollTargetRef: {
          current: { kind: "row", rowKey: "row-20", viewportOffsetPx: 200 },
        },
      }),
    {
      initialProps: {
        identity: rowRenderIdentity,
      } as { identity: string; outputContentWidth?: number },
    }
  );
}

// The anchor lock in useOutputScrollTarget owns scrollTop outright. The
// virtualizer's own compensation acts on a different clock — it writes
// `scrollTop += delta` from the ResizeObserver, while every row is still
// painted at its pre-commit `top` — so allowing it paints a viewport
// slide that the lock only undoes once the (450-650ms on a phone) commit
// lands. That round trip is the "jumps ~40px then jumps back" symptom.
describe("useOutputVirtualization scroll compensation", () => {
  it("does not virtualize when the threshold is Never (-1)", () => {
    const { result } = renderVirtualization(makeRows(60), "identity", 360, -1);

    expect(result.current.isOutputVirtualized).toBe(false);
  });

  it.each([
    ["a row above the anchor", 10],
    ["the anchored row itself", 20],
    ["a row below the anchor", 30],
  ])("refuses to compensate %s", (_label, itemIndex) => {
    const rows = makeRows(60);
    const { result } = renderVirtualization(rows);

    expect(
      result.current.rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange?.(
        { index: itemIndex, key: `row-${itemIndex}` } as never,
        80,
        result.current.rowVirtualizer as never
      )
    ).toBe(false);
  });

  it("refuses to compensate while the target is the bottom of the pane", () => {
    const rows = makeRows(60);
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 6000 },
      scrollTop: { configurable: true, writable: true, value: 1000 },
    });

    const { result } = renderHook(() =>
      useOutputVirtualization({
        applyScrollTargetRef: {
          current: () => ({ resolved: false, appliedDelta: 0 }),
        },
        getVirtualItemsRef: { current: () => [] },
        isProgrammaticScrollRef: { current: false },
        isMeasurementFlushInProgressRef: { current: false },
        lastScrollEventAtRef: { current: null },
        outputCollapsed: false,
        outputContentWidth: 360,
        outputFontSize: 13,
        outputOverscan: 2,
        outputOverscanRef: { current: 2 },
        outputRef: { current: scrollElement },
        outputVirtualizationRowThreshold: 0,
        rowRenderIdentity: "identity",
        rows,
        scrollSeekPlaceholderActive: false,
        scrollSeekRestoreRequestedAtRef: { current: null },
        scrollTargetRef: { current: { kind: "bottom" } },
      })
    );

    expect(
      result.current.rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange?.(
        { index: 10, key: "row-10" } as never,
        80,
        result.current.rowVirtualizer as never
      )
    ).toBe(false);
  });

  it("bulk remeasures when the row render identity changes", async () => {
    const rows = makeRows(60);
    const rendered = renderVirtualization(rows);
    const measure = vi.spyOn(rendered.result.current.rowVirtualizer, "measure");

    await waitFor(() => expect(measure).toHaveBeenCalled());
    const callsBeforeIdentityChange = measure.mock.calls.length;

    rendered.rerender({ identity: "identity:filter-1" });
    await waitFor(() =>
      expect(measure.mock.calls.length).toBeGreaterThan(
        callsBeforeIdentityChange
      )
    );
    rendered.unmount();
  });

  it("bulk remeasures when the applied output width changes", async () => {
    const rows = makeRows(60);
    const rendered = renderVirtualization(rows);
    const measure = vi.spyOn(rendered.result.current.rowVirtualizer, "measure");

    await waitFor(() => expect(measure).toHaveBeenCalled());
    const callsBeforeWidthChange = measure.mock.calls.length;

    rendered.rerender({ identity: "identity", outputContentWidth: 512 });
    await waitFor(() =>
      expect(measure.mock.calls.length).toBeGreaterThan(callsBeforeWidthChange)
    );
    rendered.unmount();
  });
});

describe("useOutputVirtualization live row measurement", () => {
  it("remeasures an already-mounted row when its live render model changes", async () => {
    let measuredHeight = 100;
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");
    rowElement.dataset.index = "0";
    rowElement.dataset.rowKey = "row-0";
    scrollElement.appendChild(rowElement);
    document.body.appendChild(scrollElement);

    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });
    Object.defineProperties(rowElement, {
      offsetHeight: {
        configurable: true,
        get: () => measuredHeight,
      },
      scrollHeight: {
        configurable: true,
        get: () => measuredHeight,
      },
    });
    rowElement.getBoundingClientRect = () =>
      ({
        bottom: measuredHeight,
        height: measuredHeight,
        left: 0,
        right: 360,
        top: 0,
        width: 360,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    const initialRow = {
      key: "row-0",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target: { kind: "queue", index: 0 },
      text: "initial response",
      rawTextOutput: true,
      animated: false,
      estimateSize: 100,
    } satisfies OutputRenderRow;
    const initialRows: OutputRenderRow[] = [initialRow];
    const { result, rerender, unmount } = renderHook(
      ({ rows }: { rows: OutputRenderRow[] }) =>
        useOutputVirtualization({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          getVirtualItemsRef: { current: () => [] },
          isProgrammaticScrollRef: { current: false },
          isMeasurementFlushInProgressRef: { current: false },
          lastScrollEventAtRef: { current: null },
          outputCollapsed: false,
          outputContentWidth: 360,
          outputFontSize: 13,
          outputOverscan: 2,
          outputOverscanRef: { current: 2 },
          outputRef: { current: scrollElement },
          outputVirtualizationRowThreshold: 0,
          rowRenderIdentity: "live",
          rows,
          scrollSeekPlaceholderActive: false,
          scrollSeekRestoreRequestedAtRef: { current: null },
          scrollTargetRef: { current: { kind: "bottom" } },
        }),
      { initialProps: { rows: initialRows } }
    );

    act(() => {
      result.current.measureRowElement(rowElement);
    });

    measuredHeight = 180;
    rerender({
      rows: [{ ...initialRow, text: "updated live response" }],
    });

    await waitFor(() => {
      expect(result.current.rowLayout.rowSizesByKey.get("row-0")).toBe(180);
    });

    unmount();
    scrollElement.remove();
  });
});

describe("useOutputVirtualization non-virtual row staging", () => {
  // Staging catches up on timers; the 1s waitFor default is too tight when
  // the full suite runs many workers in parallel.
  const STAGING_CATCH_UP_TIMEOUT_MS = 10_000;

  function renderNonVirtualStaging(
    initialRowCount: number,
    onRender?: (result: ReturnType<typeof useOutputVirtualization>) => void
  ) {
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: initialRowCount * 100 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });

    return renderHook(
      ({ rows }: { rows: OutputRenderRow[] }) => {
        const result = useOutputVirtualization({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          getVirtualItemsRef: { current: () => [] },
          isProgrammaticScrollRef: { current: false },
          isMeasurementFlushInProgressRef: { current: false },
          lastScrollEventAtRef: { current: null },
          outputCollapsed: false,
          outputContentWidth: 360,
          outputFontSize: 13,
          outputOverscan: 2,
          outputOverscanRef: { current: 2 },
          outputRef: { current: scrollElement },
          // Kept well above the row count so the pane stays non-virtualized
          // and the staged-rendering path (rows.length >= 60) is exercised.
          outputVirtualizationRowThreshold: 1000,
          rowRenderIdentity: "live",
          rows,
          scrollSeekPlaceholderActive: false,
          scrollSeekRestoreRequestedAtRef: { current: null },
          scrollTargetRef: { current: { kind: "bottom" } },
        });
        onRender?.(result);
        return result;
      },
      { initialProps: { rows: makeRows(initialRowCount) } }
    );
  }

  it("never reports staging in any render of a streamed append once caught up", async () => {
    const renders: { rowCount: number; staging: boolean }[] = [];
    const { result, rerender } = renderNonVirtualStaging(80, (current) => {
      renders.push({
        rowCount: current.nonVirtualRows.length,
        staging: current.isNonVirtualOutputStaging,
      });
    });

    await waitFor(
      () => {
        expect(result.current.nonVirtualRows.length).toBe(80);
      },
      { timeout: STAGING_CATCH_UP_TIMEOUT_MS }
    );

    // Regression: the render that adds the row used to commit (and paint)
    // with the previous staged count before the passive effect raised it,
    // so the overlay showed for one frame on every streamed event. Every
    // render — not just the settled one `act` hands back — must be clean.
    renders.length = 0;
    rerender({ rows: makeRows(81) });
    rerender({ rows: makeRows(82) });

    expect(renders.length).toBeGreaterThan(0);
    expect(renders.every((render) => !render.staging)).toBe(true);
    expect(renders[0]?.rowCount).toBe(81);
  });

  it("extends synchronously for a single streamed append once staging has caught up", async () => {
    const { result, rerender } = renderNonVirtualStaging(80);

    await waitFor(
      () => {
        expect(result.current.nonVirtualRows.length).toBe(80);
      },
      { timeout: STAGING_CATCH_UP_TIMEOUT_MS }
    );
    expect(result.current.isNonVirtualOutputStaging).toBe(false);

    // Regression: appending one row (a single streamed event) used to
    // re-enter the chunked catch-up flow and briefly re-report staging as
    // true, flashing the "Rendering output..." overlay even though nothing
    // needed to be staged.
    rerender({ rows: makeRows(81) });

    expect(result.current.nonVirtualRows.length).toBe(81);
    expect(result.current.isNonVirtualOutputStaging).toBe(false);
  });

  it("still stages a large initial batch of rows", () => {
    const { result } = renderNonVirtualStaging(80);

    expect(result.current.nonVirtualRows.length).toBeLessThan(80);
    expect(result.current.isNonVirtualOutputStaging).toBe(true);
  });
});

describe("useOutputVirtualization measurement convergence", () => {
  // The size the virtualizer actually positions the row at. `rowLayout` is
  // memoized on `measurementVersion`/`rows`, so it can lag a resize the hook
  // never announced — which is the very thing these tests are checking.
  function measuredSize(
    result: { current: ReturnType<typeof useOutputVirtualization> },
    rowKey: string
  ): number | undefined {
    // getTotalSize() first: it is what refreshes `measurementsCache`, exactly
    // as the hook's own rowLayout memo does.
    result.current.rowVirtualizer.getTotalSize();
    return result.current.rowVirtualizer.measurementsCache.find(
      (measurement) => String(measurement?.key) === rowKey
    )?.size;
  }

  function rowStart(
    result: { current: ReturnType<typeof useOutputVirtualization> },
    rowKey: string
  ): number | undefined {
    result.current.rowVirtualizer.getTotalSize();
    return result.current.rowVirtualizer.measurementsCache.find(
      (measurement) => String(measurement?.key) === rowKey
    )?.start;
  }

  interface FakeRowElement {
    element: HTMLDivElement;
    setHeight: (height: number) => void;
  }

  function appendFakeRow(
    scrollElement: HTMLDivElement,
    index: number,
    initialHeight: number
  ): FakeRowElement {
    let height = initialHeight;
    const element = document.createElement("div");
    element.dataset.index = String(index);
    element.dataset.rowKey = `row-${index}`;
    scrollElement.appendChild(element);
    Object.defineProperties(element, {
      offsetHeight: { configurable: true, get: () => height },
      scrollHeight: { configurable: true, get: () => height },
    });
    element.getBoundingClientRect = () =>
      ({
        bottom: height,
        height,
        left: 0,
        right: 360,
        top: 0,
        width: 360,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    return { element, setHeight: (next: number) => (height = next) };
  }

  function renderConvergence(
    initialRows: OutputRenderRow[],
    initialTarget: OutputScrollTarget = { kind: "bottom" }
  ) {
    const scrollElement = document.createElement("div");
    document.body.appendChild(scrollElement);
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });

    // Every ref is hoisted out of the render callback on purpose. The hook
    // writes to isMeasurementFlushInProgressRef and reads it back on the
    // measurement path, and — more subtly — a fresh literal per render changes
    // `updateRowMeasurementCache`'s identity, which re-runs the live-row
    // remeasure layout effect on *every* render and quietly measures rows the
    // scenario is meant to leave unmeasured.
    const isMeasurementFlushInProgressRef = { current: false };
    const lastScrollEventAtRef: { current: number | null } = { current: null };
    const applyScrollTargetRef = {
      current: () => ({ resolved: false, appliedDelta: 0 }),
    };
    const getVirtualItemsRef = { current: () => [] };
    const isProgrammaticScrollRef = { current: false };
    const outputOverscanRef = { current: 2 };
    const outputRef = { current: scrollElement };
    const scrollSeekRestoreRequestedAtRef: { current: number | null } = {
      current: null,
    };
    const scrollTargetRef: { current: OutputScrollTarget } = {
      current: initialTarget,
    };

    const rendered = renderHook(
      ({ rows }: { rows: OutputRenderRow[] }) =>
        useOutputVirtualization({
          applyScrollTargetRef,
          getVirtualItemsRef,
          isProgrammaticScrollRef,
          isMeasurementFlushInProgressRef,
          lastScrollEventAtRef,
          outputCollapsed: false,
          outputContentWidth: 360,
          outputFontSize: 13,
          outputOverscan: 2,
          outputOverscanRef,
          outputRef,
          outputVirtualizationRowThreshold: 0,
          rowRenderIdentity: "live",
          rows,
          scrollSeekPlaceholderActive: false,
          scrollSeekRestoreRequestedAtRef,
          scrollTargetRef,
        }),
      { initialProps: { rows: initialRows } }
    );

    return { ...rendered, lastScrollEventAtRef, scrollElement };
  }

  // A row measuring 0 is a transient read — a collapsed pane zeroes every row,
  // and a freshly observed element can be measured before its first layout.
  // Handing that 0 to the virtualizer collapsed the row and let its neighbours
  // paint over it, which is one half of the "text hidden under the next event"
  // symptom.
  it("ignores a zero-height read instead of collapsing a measured row", async () => {
    const rows = makeRows(2);
    const { result, rerender, unmount, scrollElement } =
      renderConvergence(rows);
    const row = appendFakeRow(scrollElement, 0, 180);

    act(() => {
      result.current.measureRowElement(row.element);
    });
    await waitFor(() => {
      expect(measuredSize(result, "row-0")).toBe(180);
    });

    // Synchronous on purpose: the layout-effect remeasure runs inside
    // `rerender`, and a later bulk remeasure would paper over the bad size by
    // falling back to the estimate cache. The claim is that the zero read never
    // lands in the first place.
    row.setHeight(0);
    rerender({ rows: makeRows(2) });

    expect(measuredSize(result, "row-0")).toBe(180);

    unmount();
    scrollElement.remove();
  });

  // The deferral that keeps a measurement from reflowing the pane mid-scroll is
  // only safe if the flush that drains it always lands. It used to clear the
  // pending map after iterating it, so a row re-queued by a flush that ran
  // inside the scroll grace was dropped for good — and with the DOM size
  // unchanged no ResizeObserver entry was ever coming to offer it again.
  it("applies deferred measurements even when the flush lands inside the scroll grace", () => {
    const rows = makeRows(2);
    const { result, unmount, lastScrollEventAtRef, scrollElement } =
      renderConvergence(rows);
    const row = appendFakeRow(scrollElement, 0, 180);

    lastScrollEventAtRef.current = performance.now();
    act(() => {
      result.current.measureRowElement(row.element);
    });
    expect(result.current.hasPendingMeasurements()).toBe(true);
    expect(measuredSize(result, "row-0")).not.toBe(180);

    // The flush runs while the pane still counts as scrolling, and must settle
    // the row then and there rather than re-queueing it.
    lastScrollEventAtRef.current = performance.now();
    act(() => {
      result.current.flushPendingScrollMeasurements();
    });

    expect(measuredSize(result, "row-0")).toBe(180);
    expect(result.current.hasPendingMeasurements()).toBe(false);

    unmount();
    scrollElement.remove();
  });

  // A row that mounted mid-scroll can end up rendered but never measured at
  // all. The flush is the pane's settle point, so it also sweeps the mounted
  // rows that still carry an estimate.
  it("measures mounted rows that never had a measurement applied", async () => {
    const rows = makeRows(2);
    const { result, unmount, lastScrollEventAtRef, scrollElement } =
      renderConvergence(rows);
    const pendingRow = appendFakeRow(scrollElement, 0, 180);
    // Zero at registration stands in for "observed before its first layout":
    // the read is discarded, so this row stays mounted carrying only an
    // estimate, with nothing queued that would ever revisit it.
    const neverMeasured = appendFakeRow(scrollElement, 1, 0);

    act(() => {
      result.current.measureRowElement(neverMeasured.element);
    });
    neverMeasured.setHeight(240);
    expect(measuredSize(result, "row-1")).not.toBe(240);

    // A recent scroll both defers row-0's measurement into the pending map and
    // keeps the post-load remeasure passes out of the way, so the flush is the
    // only thing that can settle either row.
    lastScrollEventAtRef.current = performance.now();
    act(() => {
      result.current.measureRowElement(pendingRow.element);
    });
    expect(result.current.hasPendingMeasurements()).toBe(true);

    act(() => {
      result.current.flushPendingScrollMeasurements();
    });

    expect(measuredSize(result, "row-0")).toBe(180);
    expect(measuredSize(result, "row-1")).toBe(240);

    unmount();
    scrollElement.remove();
  });

  // Every measurement moves its bucket's scale, and TanStack re-estimates every
  // unmeasured row on every render. A live scale therefore shifted every row
  // above the anchor at once — over a thousand pixels on a 15,000-row run —
  // which unmounted the anchor row and painted a frame of the wrong rows. An
  // unmeasured row must keep the estimate it was laid out at; only rows that
  // have never been estimated pick up the learned scale.
  it("keeps an unmeasured row's estimate while measurements move its bucket's scale", async () => {
    const rows = makeRows(10);
    const { result, rerender, unmount, scrollElement } =
      renderConvergence(rows);
    // Mounting schedules the post-load remeasure passes (a frame, then an 80ms
    // settle pass), and each one deliberately resets every settled estimate.
    // Let them finish first: one landing between the measurements below and
    // the rerender would re-estimate row 9 at the learned scale and fail this
    // for a reason that is not the behavior under test.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const estimateBefore = result.current.getEstimatedRowHeight(rows[9]);
    const startBefore = rowStart(result, "row-9") ?? Number.NaN;
    const sizesBefore = [0, 1].map((index) =>
      result.current.getEstimatedRowHeight(rows[index])
    );

    const measured = [0, 1].map((index) =>
      appendFakeRow(scrollElement, index, sizesBefore[index] * 3)
    );
    act(() => {
      for (const row of measured) result.current.measureRowElement(row.element);
    });
    await waitFor(() => {
      expect(measuredSize(result, "row-1")).toBe(sizesBefore[1] * 3);
    });

    // A streamed append rebuilds every row object and re-renders.
    const appended = makeRows(11);
    rerender({ rows: appended });

    expect(result.current.getEstimatedRowHeight(appended[9])).toBe(
      estimateBefore
    );
    // Row 9 moved by exactly what rows 0 and 1 measured, and nothing else.
    expect(rowStart(result, "row-9")).toBeCloseTo(
      startBefore + 2 * (sizesBefore[0] + sizesBefore[1]),
      5
    );
    // The new row has never been laid out, so it gets the learned scale.
    expect(result.current.getEstimatedRowHeight(appended[10])).toBeGreaterThan(
      estimateOutputRowHeight(appended[10], 13, 360)
    );

    unmount();
    scrollElement.remove();
  });

  // The virtualizer picks its range from the scroll offset of its last scroll
  // event. When rows before the anchor change size the anchor's start moves but
  // that offset does not, so the range covered rows far from the anchor and the
  // lock's correction painted a frame of them. The rows the viewport will show
  // once the lock has corrected must be rendered in that same commit.
  it("renders the rows around the anchor even when the scroll offset is elsewhere", () => {
    const rows = makeRows(80);
    const { result, unmount, scrollElement } = renderConvergence(rows, {
      kind: "row",
      rowKey: "row-60",
      viewportOffsetPx: 100,
    });

    const indexes = result.current.rowVirtualizer
      .getVirtualItems()
      .map((item) => item.index);
    // scrollTop is 0, so the default range is the first rows...
    expect(indexes).toContain(0);
    // ...and the anchor's viewport is rendered as well.
    expect(indexes).toContain(59);
    expect(indexes).toContain(60);
    expect(indexes).toContain(61);

    unmount();
    scrollElement.remove();
  });

  it("does not render the anchor's rows while the user is scrolling away from it", () => {
    const rows = makeRows(80);
    const { result, rerender, unmount, lastScrollEventAtRef, scrollElement } =
      renderConvergence(rows, {
        kind: "row",
        rowKey: "row-60",
        viewportOffsetPx: 100,
      });

    lastScrollEventAtRef.current = performance.now();
    rerender({ rows: makeRows(80) });

    expect(
      result.current.rowVirtualizer.getVirtualItems().map((item) => item.index)
    ).not.toContain(60);

    unmount();
    scrollElement.remove();
  });

  // A run-view page arriving or being evicted swaps hundreds of unmeasured rows
  // between their stub and real forms, each with a different base estimate.
  // Before the anchor that moved it by hundreds of pixels; after it, the new
  // estimate is free to land.
  it("re-estimates a changed unmeasured row only when it comes after the anchor", () => {
    const rows = makeRows(10);
    const { result, rerender, unmount, scrollElement } = renderConvergence(
      rows,
      { kind: "row", rowKey: "row-5", viewportOffsetPx: 0 }
    );
    const startBefore = {
      anchor: rowStart(result, "row-5"),
      after: rowStart(result, "row-9"),
    };
    const sizeBefore = measuredSize(result, "row-7");

    // Rows 2 and 7 arrive with much longer content.
    const swapped = rows.map((row, index) =>
      index === 2 || index === 7
        ? { ...row, text: "a much longer response\n".repeat(20) }
        : row
    );
    rerender({ rows: swapped });

    expect(rowStart(result, "row-5")).toBe(startBefore.anchor);
    expect(measuredSize(result, "row-7")).toBe(
      estimateOutputRowHeight(swapped[7], 13, 360)
    );
    expect(measuredSize(result, "row-7")).toBeGreaterThan(sizeBefore ?? 0);
    expect(rowStart(result, "row-9")).toBeGreaterThan(startBefore.after ?? 0);

    unmount();
    scrollElement.remove();
  });
  // A paged run view evicts a page by turning its rows back into stubs (same
  // key, a new row object with the placeholder's estimate). The measurement
  // cache is keyed by row key, so the measured height must survive both the
  // eviction and the refetch: nothing below it moves, so the anchor lock has no
  // displacement to correct.
  it("keeps a measured height, and every row start below it, across a row reverting to a stub and back", async () => {
    const filled = (): OutputRenderRow[] => makeRows(3);
    const withStub = (): OutputRenderRow[] => {
      const rows = makeRows(3);
      rows[1] = { ...rows[1], estimateSize: 77 };
      return rows;
    };
    const { result, rerender, unmount, scrollElement } =
      renderConvergence(filled());
    const row = appendFakeRow(scrollElement, 1, 300);

    act(() => {
      result.current.measureRowElement(row.element);
    });
    await waitFor(() => {
      expect(measuredSize(result, "row-1")).toBe(300);
    });
    const startsBefore = [...result.current.rowLayout.rowStartsByIndex];
    expect(startsBefore[2]).toBe(startsBefore[1] + 300);

    // Evicted: the row is a stub again and its placeholder is not measured.
    row.element.remove();
    rerender({ rows: withStub() });
    expect(result.current.rowLayout.rowSizesByKey.get("row-1")).toBe(300);
    expect(result.current.rowLayout.rowStartsByIndex).toEqual(startsBefore);

    // Refetched: the filled row comes back to the same height.
    rerender({ rows: filled() });
    expect(result.current.rowLayout.rowSizesByKey.get("row-1")).toBe(300);
    expect(result.current.rowLayout.rowStartsByIndex).toEqual(startsBefore);

    unmount();
    scrollElement.remove();
  });
});
