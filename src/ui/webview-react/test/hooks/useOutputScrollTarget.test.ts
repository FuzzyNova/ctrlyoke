import { hiddenEventStubKey } from "@utils/hiddenEventKeys";
import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOutputScrollTarget } from "@hooks/useOutputScrollTarget";
import type { OutputScrollTarget } from "@store/uiStore";
import {
  OUTPUT_ROW_KINDS,
  type OutputRowKind,
} from "@root/types/DashboardConstants";

function renderRowTargetHook(
  scrollElement: HTMLDivElement,
  rowTarget: OutputScrollTarget,
  lastProgrammaticScrollTopRef: { current: number | null } = { current: null }
) {
  return renderHook(() =>
    useOutputScrollTarget({
      applyScrollTargetRef: {
        current: () => ({ resolved: false, appliedDelta: 0 }),
      },
      autoscrollEnabledRef: { current: false },
      bottomThresholdPx: 40,
      commitMaxRetries: 2,
      commitScrollTargetFromViewportRef: { current: () => undefined },
      defaultTarget: { kind: "bottom" },
      isProgrammaticScrollRef: { current: false },
      lastProgrammaticScrollTopRef,
      lastScrollEventAtRef: { current: null },
      lastScrollTopRef: { current: null },
      lastUserScrollInputAtRef: { current: null },
      layoutApplyTrigger: "initial",
      outputOverscanRef: { current: 6 },
      outputRef: { current: scrollElement },
      pendingNavigationRef: { current: null },
      restoreTrigger: "workflow",
      rowLayout: {
        rowStartsByKey: new Map([["row-1", 500]]),
        totalSize: 1200,
      },
      rowsRef: { current: [{ key: "row-1" }] },
      rowVirtualizer: {
        measurementsCache: [{ key: "row-1", start: 500 }],
      },
      savedOutputScrollTarget: rowTarget,
      scrollTargetRef: { current: rowTarget },
      setOutputScrollTarget: vi.fn(),
      userScrollInputGraceMs: 200,
      workflowScrollTargetId: "workflow",
    })
  );
}

function renderScrollTarget(
  rows: NonNullable<Parameters<typeof useOutputScrollTarget>[0]["rows"]>,
  rowsRef: { current: readonly { key: string }[] },
  scrollTargetRef: { current: OutputScrollTarget }
) {
  const element = document.createElement("div");
  return useOutputScrollTarget({
    applyScrollTargetRef: {
      current: () => ({ resolved: false, appliedDelta: 0 }),
    },
    autoscrollEnabledRef: { current: false },
    bottomThresholdPx: 40,
    commitMaxRetries: 2,
    commitScrollTargetFromViewportRef: { current: () => undefined },
    defaultTarget: { kind: "bottom" },
    isProgrammaticScrollRef: { current: false },
    lastProgrammaticScrollTopRef: { current: null },
    lastScrollEventAtRef: { current: null },
    lastScrollTopRef: { current: null },
    lastUserScrollInputAtRef: { current: null },
    layoutApplyTrigger: "initial",
    outputOverscanRef: { current: 6 },
    outputRef: { current: element },
    pendingNavigationRef: { current: null },
    restoreTrigger: "initial",
    rowLayout: {
      rowStartsByKey: new Map(rows.map((row, index) => [row.key, index * 100])),
      totalSize: 1200,
    },
    rowVirtualizer: { measurementsCache: [] },
    rows,
    rowsRef,
    savedOutputScrollTarget: scrollTargetRef.current,
    scrollTargetRef,
    setOutputScrollTarget: () => undefined,
    userScrollInputGraceMs: 200,
    workflowScrollTargetId: "workflow",
  });
}

describe("useOutputScrollTarget", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defers a guarded target apply until user scrolling is idle", () => {
    vi.useFakeTimers();
    const scrollElement = document.createElement("div");
    let scrollTop = 0;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });

    const defaultTarget: OutputScrollTarget = { kind: "bottom" };
    const applyScrollTargetRef = {
      current: () => ({ resolved: false, appliedDelta: 0 }),
    };
    const lastUserScrollInputAtRef: { current: number | null } = {
      current: performance.now(),
    };

    const { result } = renderHook(() =>
      useOutputScrollTarget({
        applyScrollTargetRef,
        autoscrollEnabledRef: { current: true },
        bottomThresholdPx: 24,
        commitMaxRetries: 2,
        commitScrollTargetFromViewportRef: { current: () => undefined },
        defaultTarget,
        isProgrammaticScrollRef: { current: false },
        lastProgrammaticScrollTopRef: { current: null },
        lastScrollEventAtRef: { current: null },
        lastScrollTopRef: { current: null },
        lastUserScrollInputAtRef,
        layoutApplyTrigger: "initial",
        outputOverscanRef: { current: 6 },
        outputRef: { current: scrollElement },
        pendingNavigationRef: { current: null },
        restoreTrigger: "workflow",
        rowLayout: { rowStartsByKey: new Map(), totalSize: 1000 },
        rowsRef: { current: [{ key: "row-1" }] },
        rowVirtualizer: { measurementsCache: [] },
        savedOutputScrollTarget: defaultTarget,
        scrollTargetRef: { current: defaultTarget },
        setOutputScrollTarget: vi.fn(),
        userScrollInputGraceMs: 200,
        workflowScrollTargetId: "workflow",
      })
    );

    act(() => {
      result.current.applyScrollTarget("auto-scroll");
    });
    expect(scrollTop).toBe(0);

    lastUserScrollInputAtRef.current = null;
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(scrollTop).toBe(800);
  });

  // A reflow-triggered muted attempt arriving partway through the grace window
  // must only wait out what remains of it, not a fresh full window from itself
  // — otherwise a reflow landing late in the window paints uncorrected for up
  // to 2x the grace period instead of being capped at it.
  it("retries a guarded apply after only the remaining grace window, not a fresh one", () => {
    vi.useFakeTimers();
    const scrollElement = document.createElement("div");
    let scrollTop = 0;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });

    const defaultTarget: OutputScrollTarget = { kind: "bottom" };
    const applyScrollTargetRef = {
      current: () => ({ resolved: false, appliedDelta: 0 }),
    };
    // Scroll input "happened" 150ms before this render, so only 50ms of the
    // 200ms grace window remains.
    const lastUserScrollInputAtRef: { current: number | null } = {
      current: performance.now() - 150,
    };

    const { result } = renderHook(() =>
      useOutputScrollTarget({
        applyScrollTargetRef,
        autoscrollEnabledRef: { current: true },
        bottomThresholdPx: 24,
        commitMaxRetries: 2,
        commitScrollTargetFromViewportRef: { current: () => undefined },
        defaultTarget,
        isProgrammaticScrollRef: { current: false },
        lastProgrammaticScrollTopRef: { current: null },
        lastScrollEventAtRef: { current: null },
        lastScrollTopRef: { current: null },
        lastUserScrollInputAtRef,
        layoutApplyTrigger: "initial",
        outputOverscanRef: { current: 6 },
        outputRef: { current: scrollElement },
        pendingNavigationRef: { current: null },
        restoreTrigger: "workflow",
        rowLayout: { rowStartsByKey: new Map(), totalSize: 1000 },
        rowsRef: { current: [{ key: "row-1" }] },
        rowVirtualizer: { measurementsCache: [] },
        savedOutputScrollTarget: defaultTarget,
        scrollTargetRef: { current: defaultTarget },
        setOutputScrollTarget: vi.fn(),
        userScrollInputGraceMs: 200,
        workflowScrollTargetId: "workflow",
      })
    );

    act(() => {
      result.current.applyScrollTarget("layout-effect");
    });
    expect(scrollTop).toBe(0);

    lastUserScrollInputAtRef.current = null;
    act(() => {
      // A fresh 200ms window from this attempt would still be muted here.
      vi.advanceTimersByTime(50);
    });

    expect(scrollTop).toBe(800);
  });

  // Guards the sticky-bottom latch: while auto-scroll is armed, a viewport that
  // streaming output has grown past must still commit the bottom target.
  // Committing a row anchor here would disarm auto-scroll for the rest of the
  // run (setCurrentScrollTarget derives the armed flag from the target kind).
  // A webview that is not painting (hidden panel, covered window) never runs
  // animation frames. One frame per scroll write then queued forever, each
  // closure pinning its render's row model, until the renderer ran out of heap.
  it("keeps at most one pending frame however many writes land while frames are paused", () => {
    const pendingFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        const id = nextFrameId++;
        pendingFrames.set(id, callback);
        return id;
      });
    const cancelFrame = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation((id) => {
        pendingFrames.delete(id);
      });

    const scrollElement = document.createElement("div");
    let scrollHeight = 1000;
    let scrollTop = 0;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    const defaultTarget: OutputScrollTarget = { kind: "bottom" };
    const isProgrammaticScrollRef = { current: false };

    const { result, unmount } = renderHook(() =>
      useOutputScrollTarget({
        applyScrollTargetRef: {
          current: () => ({ resolved: false, appliedDelta: 0 }),
        },
        autoscrollEnabledRef: { current: true },
        bottomThresholdPx: 40,
        commitMaxRetries: 2,
        commitScrollTargetFromViewportRef: { current: () => undefined },
        defaultTarget,
        isProgrammaticScrollRef,
        lastProgrammaticScrollTopRef: { current: null },
        lastScrollEventAtRef: { current: null },
        lastScrollTopRef: { current: null },
        lastUserScrollInputAtRef: { current: null },
        layoutApplyTrigger: "initial",
        outputOverscanRef: { current: 6 },
        outputRef: { current: scrollElement },
        pendingNavigationRef: { current: null },
        restoreTrigger: "workflow",
        rowLayout: { rowStartsByKey: new Map(), totalSize: 1000 },
        rowsRef: { current: [{ key: "row-1" }] },
        rowVirtualizer: { measurementsCache: [] },
        savedOutputScrollTarget: defaultTarget,
        scrollTargetRef: { current: defaultTarget },
        setOutputScrollTarget: vi.fn(),
        userScrollInputGraceMs: 200,
        workflowScrollTargetId: "workflow",
      })
    );

    const writeWhileFramesPaused = () => {
      scrollHeight += 100;
      act(() => {
        result.current.applyScrollTarget("auto-scroll");
      });
    };
    // Mount queues the workflow-target restore; the first write queues the
    // programmatic-scroll reset. Neither may grow from there.
    writeWhileFramesPaused();
    const pendingAfterFirstWrite = pendingFrames.size;
    expect(pendingAfterFirstWrite).toBeLessThanOrEqual(2);
    for (let write = 0; write < 50; write++) writeWhileFramesPaused();
    expect(scrollTop).toBe(scrollHeight - 200);
    expect(isProgrammaticScrollRef.current).toBe(true);
    expect(pendingFrames.size).toBe(pendingAfterFirstWrite);

    // The one pending frame still lowers the flag once frames resume, and the
    // next write after that can arm a fresh one.
    act(() => {
      const frames = [...pendingFrames.values()];
      pendingFrames.clear();
      for (const frame of frames) frame(performance.now());
    });
    expect(isProgrammaticScrollRef.current).toBe(false);
    scrollHeight += 100;
    act(() => {
      result.current.applyScrollTarget("auto-scroll");
    });
    expect(isProgrammaticScrollRef.current).toBe(true);
    expect(pendingFrames.size).toBe(1);

    unmount();
    expect(pendingFrames.size).toBe(0);

    requestFrame.mockRestore();
    cancelFrame.mockRestore();
  });

  it("commits the bottom target while auto-scroll is armed, even far from the bottom", () => {
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 5000 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });

    const defaultTarget: OutputScrollTarget = { kind: "bottom" };
    const setOutputScrollTarget = vi.fn();
    const autoscrollEnabledRef = { current: true };

    const { result } = renderHook(() =>
      useOutputScrollTarget({
        applyScrollTargetRef: {
          current: () => ({ resolved: false, appliedDelta: 0 }),
        },
        autoscrollEnabledRef,
        bottomThresholdPx: 40,
        commitMaxRetries: 2,
        commitScrollTargetFromViewportRef: { current: () => undefined },
        defaultTarget,
        isProgrammaticScrollRef: { current: false },
        lastProgrammaticScrollTopRef: { current: null },
        lastScrollEventAtRef: { current: null },
        lastScrollTopRef: { current: null },
        lastUserScrollInputAtRef: { current: null },
        layoutApplyTrigger: "initial",
        outputOverscanRef: { current: 6 },
        outputRef: { current: scrollElement },
        pendingNavigationRef: { current: null },
        restoreTrigger: "workflow",
        rowLayout: { rowStartsByKey: new Map(), totalSize: 5000 },
        rowsRef: { current: [{ key: "row-1" }] },
        rowVirtualizer: { measurementsCache: [] },
        savedOutputScrollTarget: defaultTarget,
        scrollTargetRef: { current: defaultTarget },
        setOutputScrollTarget,
        userScrollInputGraceMs: 200,
        workflowScrollTargetId: "workflow",
      })
    );

    act(() => {
      result.current.commitScrollTargetFromViewport("streaming-growth");
    });

    expect(setOutputScrollTarget).toHaveBeenCalledWith("workflow", {
      kind: "bottom",
    });
    expect(autoscrollEnabledRef.current).toBe(true);
  });

  it("restores a rendered row from DOM geometry without dropping the run-banner offset", () => {
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");
    rowElement.dataset.rowKey = "row-1";
    scrollElement.append(rowElement);

    let scrollTop = 400;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    scrollElement.getBoundingClientRect = () =>
      ({ top: 20, bottom: 220, height: 200 }) as DOMRect;
    // At scrollTop 400, virtual start 500 plus a 33px run banner paints the
    // row at viewport offset 133. Restoring offset 100 must therefore move to
    // 433, not the banner-blind estimate 500 - 100 = 400.
    rowElement.getBoundingClientRect = () => {
      const top = 553 - scrollTop;
      return { top, bottom: top + 50, height: 50 } as DOMRect;
    };

    const rowTarget: OutputScrollTarget = {
      kind: "row",
      rowKey: "row-1",
      viewportOffsetPx: 100,
    };
    const { result } = renderRowTargetHook(scrollElement, rowTarget);

    act(() => {
      result.current.applyScrollTarget("layout-effect", { force: true });
    });

    expect(scrollTop).toBe(433);
  });

  // The scroll event this write provokes can outlive the isProgrammaticScroll
  // flag, and only the recorded position can identify it as ours once it does.
  // Without it, handleScroll re-anchors on the pane's own correction.
  it("records where it put the pane so the resulting scroll event is attributable", () => {
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");
    rowElement.dataset.rowKey = "row-1";
    scrollElement.append(rowElement);

    let scrollTop = 400;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    scrollElement.getBoundingClientRect = () =>
      ({ top: 20, bottom: 220, height: 200 }) as DOMRect;
    rowElement.getBoundingClientRect = () => {
      const top = 553 - scrollTop;
      return { top, bottom: top + 50, height: 50 } as DOMRect;
    };

    const lastProgrammaticScrollTopRef: { current: number | null } = {
      current: null,
    };
    const { result } = renderRowTargetHook(
      scrollElement,
      { kind: "row", rowKey: "row-1", viewportOffsetPx: 100 },
      lastProgrammaticScrollTopRef
    );

    act(() => {
      result.current.applyScrollTarget("layout-effect", { force: true });
    });

    expect(scrollTop).toBe(433);
    expect(lastProgrammaticScrollTopRef.current).toBe(433);
  });

  it("includes the row-container offset when the target row is not rendered yet", () => {
    const scrollElement = document.createElement("div");
    const rowContainer = document.createElement("div");
    rowContainer.dataset.outputRowContainer = "";
    scrollElement.append(rowContainer);

    let scrollTop = 400;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    scrollElement.getBoundingClientRect = () =>
      ({ top: 20, bottom: 220, height: 200 }) as DOMRect;
    rowContainer.getBoundingClientRect = () => {
      const top = 53 - scrollTop;
      return { top, bottom: top + 1200, height: 1200 } as DOMRect;
    };

    const rowTarget: OutputScrollTarget = {
      kind: "row",
      rowKey: "row-1",
      viewportOffsetPx: 100,
    };
    const { result } = renderRowTargetHook(scrollElement, rowTarget);

    act(() => {
      result.current.applyScrollTarget("workflow-target-restore", {
        force: true,
      });
    });

    expect(scrollTop).toBe(433);
  });

  it("re-anchors a removed step row to its hidden placeholder and keeps bottom targets at bottom", () => {
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, writable: true, value: 400 },
    });

    type TestRow = {
      key: string;
      rowKind: OutputRowKind;
      target: { kind: "queue"; index: number };
    };
    const oldRows: TestRow[] = [
      {
        key: "queue:0:anchor",
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target: { kind: "queue" as const, index: 0 },
      },
      {
        key: "queue:1:anchor",
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target: { kind: "queue" as const, index: 1 },
      },
      {
        key: "queue:1:content",
        rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
        target: { kind: "queue" as const, index: 1 },
      },
    ];
    const newRows: TestRow[] = [
      oldRows[0],
      oldRows[1],
      {
        key: "queue:1:hidden",
        rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
        target: { kind: "queue" as const, index: 1 },
      },
    ];
    const scrollTargetRef: { current: OutputScrollTarget } = {
      current: {
        kind: "row" as const,
        rowKey: "queue:1:content",
        viewportOffsetPx: 80,
      },
    };
    const rowsRef = { current: oldRows };
    const setOutputScrollTarget = vi.fn();

    const { rerender } = renderHook(
      ({
        rows,
        target,
      }: {
        rows: typeof oldRows;
        target: OutputScrollTarget;
      }) => {
        rowsRef.current = rows;
        scrollTargetRef.current = target;
        return useOutputScrollTarget({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          autoscrollEnabledRef: { current: false },
          bottomThresholdPx: 40,
          commitMaxRetries: 2,
          commitScrollTargetFromViewportRef: { current: () => undefined },
          defaultTarget: { kind: "bottom" },
          isProgrammaticScrollRef: { current: false },
          lastProgrammaticScrollTopRef: { current: null },
          lastScrollEventAtRef: { current: null },
          lastScrollTopRef: { current: null },
          lastUserScrollInputAtRef: { current: null },
          layoutApplyTrigger: "initial",
          outputOverscanRef: { current: 6 },
          outputRef: { current: scrollElement },
          pendingNavigationRef: { current: null },
          restoreTrigger: target.kind === "bottom" ? "bottom" : "initial",
          rowLayout: {
            rowStartsByKey: new Map(
              rows.map((item, index) => [item.key, index * 100])
            ),
            totalSize: 1200,
          },
          rowVirtualizer: { measurementsCache: [] },
          rows,
          rowsRef,
          savedOutputScrollTarget: target,
          scrollTargetRef,
          setOutputScrollTarget,
          userScrollInputGraceMs: 200,
          workflowScrollTargetId: "workflow",
        });
      },
      {
        initialProps: {
          rows: oldRows,
          target: scrollTargetRef.current as OutputScrollTarget,
        },
      }
    );

    rerender({
      rows: newRows,
      target: {
        kind: "row",
        rowKey: "queue:1:content",
        viewportOffsetPx: 80,
      },
    });
    expect(scrollTargetRef.current).toEqual({
      kind: "row",
      rowKey: "queue:1:hidden",
      viewportOffsetPx: 80,
    });

    rerender({ rows: newRows, target: { kind: "bottom" } });
    expect(scrollTargetRef.current).toEqual({ kind: "bottom" });
  });

  it("moves a hidden attempt's anchor to that attempt's row, not another's", () => {
    const target = { kind: "queue" as const, index: 0 };
    type Row = {
      key: string;
      rowKind: OutputRowKind;
      target: typeof target;
      runIndex?: number;
      attemptIndex?: number;
      attemptKey?: string;
      attemptLabel?: string;
    };
    const hiddenRow = (attempt: number): Row => ({
      key: `queue:0:run0:attempt${attempt}:hidden`,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      target,
      attemptKey: `queue:0:run0:attempt${attempt}`,
      attemptLabel: `Attempt ${attempt}`,
    });
    const content = (attempt: number): Row => ({
      key: `queue:0:run0:attempt${attempt}:response`,
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      runIndex: 0,
      attemptIndex: attempt,
    });
    const status: Row = {
      key: "queue:0:status:7",
      rowKind: OUTPUT_ROW_KINDS.STATUS,
      target,
      runIndex: 0,
      attemptIndex: 1,
    };
    const anchor: Row = {
      key: "queue:0:anchor",
      rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
      target,
    };
    const visible = [anchor, hiddenRow(0), content(1), status];
    const hidden = [anchor, hiddenRow(0), hiddenRow(1)];
    const newAnchorFor = (rowKey: string, before: Row[], after: Row[]) => {
      const scrollTargetRef: { current: OutputScrollTarget } = {
        current: { kind: "row", rowKey, viewportOffsetPx: 80 },
      };
      const rowsRef = { current: before };
      const { rerender } = renderHook(
        ({ rows }: { rows: Row[] }) => {
          rowsRef.current = rows;
          return renderScrollTarget(rows, rowsRef, scrollTargetRef);
        },
        { initialProps: { rows: before } }
      );
      rerender({ rows: after });
      return scrollTargetRef.current;
    };

    for (const rowKey of [content(1).key, status.key]) {
      expect(newAnchorFor(rowKey, visible, hidden)).toMatchObject({
        rowKey: hiddenRow(1).key,
      });
    }
    // An attempt whose own row left for another reason does not move to a
    // different attempt's hidden row.
    expect(
      newAnchorFor(content(1).key, visible, [anchor, hiddenRow(0)])
    ).not.toMatchObject({ rowKey: hiddenRow(0).key });
  });

  it("keeps the anchor on one event as it trades places with its stub", () => {
    const target = { kind: "queue" as const, index: 0 };
    const row = (key: string, rowKind: OutputRowKind) => ({
      key,
      rowKind,
      target,
    });
    const before = row("queue:0:anchor", OUTPUT_ROW_KINDS.STEP_ANCHOR);
    const event = row("queue:0:event:1", OUTPUT_ROW_KINDS.STRUCTURED_EVENT);
    const stub = row(
      hiddenEventStubKey(event.key),
      OUTPUT_ROW_KINDS.FILTERED_RUN
    );
    for (const [from, to] of [
      [event, stub],
      [stub, event],
    ]) {
      const scrollTargetRef: { current: OutputScrollTarget } = {
        current: { kind: "row", rowKey: from.key, viewportOffsetPx: 80 },
      };
      const rowsRef = { current: [before, from] };
      const { rerender } = renderHook(
        ({ rows }: { rows: (typeof before)[] }) => {
          rowsRef.current = rows;
          return renderScrollTarget(rows, rowsRef, scrollTargetRef);
        },
        { initialProps: { rows: [before, from] } }
      );
      rerender({ rows: [before, to] });
      expect(scrollTargetRef.current).toEqual({
        kind: "row",
        rowKey: to.key,
        viewportOffsetPx: 80,
      });
    }
  });

  it("re-anchors a row inside a filtered run to the stub that now holds it", () => {
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, writable: true, value: 400 },
    });

    type TestRow = {
      key: string;
      rowKind: OutputRowKind;
      target: { kind: "queue"; index: number };
    };
    const oldRows: TestRow[] = [
      {
        key: "queue:0:anchor",
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target: { kind: "queue" as const, index: 0 },
      },
      {
        key: "queue:1:anchor",
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target: { kind: "queue" as const, index: 1 },
      },
      {
        key: "queue:1:first-hidden",
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target: { kind: "queue" as const, index: 1 },
      },
      {
        key: "queue:1:content",
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target: { kind: "queue" as const, index: 1 },
      },
    ];
    const newRows: TestRow[] = [
      oldRows[0],
      oldRows[1],
      {
        key: "queue:1:first-hidden:filtered",
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        target: { kind: "queue" as const, index: 1 },
      },
    ];
    const scrollTargetRef: { current: OutputScrollTarget } = {
      current: {
        kind: "row" as const,
        rowKey: "queue:1:content",
        viewportOffsetPx: 80,
      },
    };
    const rowsRef = { current: oldRows };
    const setOutputScrollTarget = vi.fn();

    const { rerender } = renderHook(
      ({
        rows,
        target,
      }: {
        rows: typeof oldRows;
        target: OutputScrollTarget;
      }) => {
        rowsRef.current = rows;
        scrollTargetRef.current = target;
        return useOutputScrollTarget({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          autoscrollEnabledRef: { current: false },
          bottomThresholdPx: 40,
          commitMaxRetries: 2,
          commitScrollTargetFromViewportRef: { current: () => undefined },
          defaultTarget: { kind: "bottom" },
          isProgrammaticScrollRef: { current: false },
          lastProgrammaticScrollTopRef: { current: null },
          lastScrollEventAtRef: { current: null },
          lastScrollTopRef: { current: null },
          lastUserScrollInputAtRef: { current: null },
          layoutApplyTrigger: "initial",
          outputOverscanRef: { current: 6 },
          outputRef: { current: scrollElement },
          pendingNavigationRef: { current: null },
          restoreTrigger: target.kind === "bottom" ? "bottom" : "initial",
          rowLayout: {
            rowStartsByKey: new Map(
              rows.map((item, index) => [item.key, index * 100])
            ),
            totalSize: 1200,
          },
          rowVirtualizer: { measurementsCache: [] },
          rows,
          rowsRef,
          savedOutputScrollTarget: target,
          scrollTargetRef,
          setOutputScrollTarget,
          userScrollInputGraceMs: 200,
          workflowScrollTargetId: "workflow",
        });
      },
      {
        initialProps: {
          rows: oldRows,
          target: scrollTargetRef.current as OutputScrollTarget,
        },
      }
    );

    rerender({
      rows: newRows,
      target: {
        kind: "row",
        rowKey: "queue:1:content",
        viewportOffsetPx: 80,
      },
    });
    expect(scrollTargetRef.current).toEqual({
      kind: "row",
      rowKey: "queue:1:first-hidden:filtered",
      viewportOffsetPx: 80,
    });
  });

  it("keeps the clicked line's offset when a Hide turns its own row into the stub", () => {
    const scrollElement = document.createElement("div");
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, writable: true, value: 400 },
    });
    const target = { kind: "queue" as const, index: 1 };
    type StubTestRow = {
      key: string;
      rowKind: OutputRowKind;
      target: typeof target;
    };
    const oldRows: StubTestRow[] = [
      { key: "queue:1:anchor", rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR, target },
      // The row carrying the strip that was clicked opens the hidden run.
      {
        key: "queue:1:strip-row",
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target,
      },
      {
        key: "queue:1:next",
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target,
      },
    ];
    const newRows = [
      oldRows[0],
      {
        key: "queue:1:strip-row:filtered",
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        target,
      },
    ];
    // What OutputSection pins before the toggle: the clicked row and where
    // its top sat in the viewport.
    const scrollTargetRef: { current: OutputScrollTarget } = {
      current: {
        kind: "row" as const,
        rowKey: "queue:1:strip-row",
        viewportOffsetPx: 36,
      },
    };
    const rowsRef = { current: oldRows };

    const { rerender } = renderHook(
      ({ rows }: { rows: typeof oldRows }) => {
        rowsRef.current = rows;
        return useOutputScrollTarget({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          autoscrollEnabledRef: { current: false },
          bottomThresholdPx: 40,
          commitMaxRetries: 2,
          commitScrollTargetFromViewportRef: { current: () => undefined },
          defaultTarget: { kind: "bottom" },
          isProgrammaticScrollRef: { current: false },
          lastProgrammaticScrollTopRef: { current: null },
          lastScrollEventAtRef: { current: null },
          lastScrollTopRef: { current: null },
          lastUserScrollInputAtRef: { current: null },
          layoutApplyTrigger: "initial",
          outputOverscanRef: { current: 6 },
          outputRef: { current: scrollElement },
          pendingNavigationRef: { current: null },
          restoreTrigger: "initial",
          rowLayout: {
            rowStartsByKey: new Map(
              rows.map((item, index) => [item.key, index * 100])
            ),
            totalSize: 1200,
          },
          rowVirtualizer: { measurementsCache: [] },
          rows,
          rowsRef,
          savedOutputScrollTarget: scrollTargetRef.current,
          scrollTargetRef,
          setOutputScrollTarget: vi.fn(),
          userScrollInputGraceMs: 200,
          workflowScrollTargetId: "workflow",
        });
      },
      { initialProps: { rows: oldRows } }
    );

    rerender({ rows: newRows });
    expect(scrollTargetRef.current).toEqual({
      kind: "row",
      rowKey: "queue:1:strip-row:filtered",
      viewportOffsetPx: 36,
    });
  });

  describe("while output streams below a user reading higher up", () => {
    type StreamRow = {
      key: string;
      rowKind: OutputRowKind;
      target: { kind: "queue"; index: number };
    };
    const stepTarget = { kind: "queue" as const, index: 0 };
    const row = (key: string): StreamRow => ({
      key,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      target: stepTarget,
    });

    function rect(top: number): DOMRect {
      return { top, bottom: top + 60, height: 60 } as DOMRect;
    }

    /** A pane at scrollTop 400 whose mounted rows sit at the given offsets. */
    function createPane(rowOffsets: Record<string, number>) {
      const scrollElement = document.createElement("div");
      let scrollTop = 400;
      Object.defineProperties(scrollElement, {
        clientHeight: { configurable: true, value: 200 },
        scrollHeight: { configurable: true, value: 2000 },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: (value: number) => {
            scrollTop = value;
          },
        },
      });
      scrollElement.getBoundingClientRect = () => rect(0);
      const mountRows = (offsets: Record<string, number>) => {
        scrollElement.replaceChildren(
          ...Object.entries(offsets).map(([key, offset]) => {
            const element = document.createElement("div");
            element.dataset.rowKey = key;
            element.getBoundingClientRect = () => rect(offset);
            return element;
          })
        );
      };
      mountRows(rowOffsets);
      return { scrollElement, getScrollTop: () => scrollTop, mountRows };
    }

    function renderStreamingHook(
      scrollElement: HTMLDivElement,
      initialRows: StreamRow[],
      initialSaved: OutputScrollTarget
    ) {
      const scrollTargetRef: { current: OutputScrollTarget } = {
        current: initialSaved,
      };
      const autoscrollEnabledRef = { current: false };
      const rowsRef = { current: initialRows };
      const hook = renderHook(
        ({ rows, saved }: { rows: StreamRow[]; saved: OutputScrollTarget }) => {
          rowsRef.current = rows;
          return useOutputScrollTarget({
            applyScrollTargetRef: {
              current: () => ({ resolved: false, appliedDelta: 0 }),
            },
            autoscrollEnabledRef,
            bottomThresholdPx: 40,
            commitMaxRetries: 2,
            commitScrollTargetFromViewportRef: { current: () => undefined },
            defaultTarget: { kind: "bottom" },
            isProgrammaticScrollRef: { current: false },
            lastProgrammaticScrollTopRef: { current: null },
            lastScrollEventAtRef: { current: null },
            lastScrollTopRef: { current: null },
            lastUserScrollInputAtRef: { current: null },
            // Every rows change re-runs the anchor lock, as `rows.length` and
            // `measurementVersion` do in OutputSection.
            layoutApplyTrigger: rows.map((item) => item.key).join(","),
            outputOverscanRef: { current: 6 },
            outputRef: { current: scrollElement },
            pendingNavigationRef: { current: null },
            restoreTrigger: "view",
            rowLayout: { rowStartsByKey: new Map(), totalSize: 2000 },
            rowVirtualizer: { measurementsCache: [] },
            rows,
            rowsRef,
            savedOutputScrollTarget: saved,
            scrollTargetRef,
            setOutputScrollTarget: vi.fn(),
            userScrollInputGraceMs: 200,
            workflowScrollTargetId: "workflow",
          });
        },
        { initialProps: { rows: initialRows, saved: initialSaved } }
      );
      return { ...hook, autoscrollEnabledRef, scrollTargetRef };
    }

    // A live row replaced by a row with another key (a sub-workflow's live
    // window settling, a streaming chunk folding into its events) used to
    // resolve as a missing target, which re-armed autoscroll and dropped the
    // pane to the bottom.
    it("holds a vanished anchor at the rendered row above it", () => {
      const { scrollElement, getScrollTop, mountRows } = createPane({
        "step:event:0": -20,
        "step:live": 40,
      });
      const anchor: OutputScrollTarget = {
        kind: "row",
        rowKey: "step:live",
        viewportOffsetPx: 40,
      };
      const { rerender, autoscrollEnabledRef, scrollTargetRef } =
        renderStreamingHook(
          scrollElement,
          [row("step:event:0"), row("step:live"), row("later")],
          anchor
        );
      expect(getScrollTop()).toBe(400);

      mountRows({ "step:event:0": -20, "step:settled": 40 });
      rerender({
        rows: [row("step:event:0"), row("step:settled"), row("later")],
        saved: anchor,
      });

      expect(scrollTargetRef.current).toEqual({
        kind: "row",
        rowKey: "step:event:0",
        viewportOffsetPx: -20,
      });
      expect(autoscrollEnabledRef.current).toBe(false);
      expect(getScrollTop()).toBe(400);
    });

    // The restore effect re-runs on every rows change. The live target runs
    // ahead of the stored one (a scroll before its debounced commit, a toggle
    // pin), so adopting the stored one there jumped the pane back to wherever
    // the user had last stopped.
    it("keeps the live target when rows change and the stored one has not", () => {
      vi.useFakeTimers();
      const { scrollElement, getScrollTop } = createPane({
        "row-a": 0,
        "row-b": 50,
      });
      const stored: OutputScrollTarget = {
        kind: "row",
        rowKey: "row-a",
        viewportOffsetPx: 0,
      };
      const { rerender, scrollTargetRef } = renderStreamingHook(
        scrollElement,
        [row("row-a"), row("row-b")],
        stored
      );
      act(() => {
        vi.runAllTimers();
      });
      const live: OutputScrollTarget = {
        kind: "row",
        rowKey: "row-b",
        viewportOffsetPx: 50,
      };
      scrollTargetRef.current = live;

      rerender({
        rows: [row("row-a"), row("row-b"), row("streamed")],
        saved: stored,
      });
      act(() => {
        vi.runAllTimers();
      });

      expect(scrollTargetRef.current).toEqual(live);
      expect(getScrollTop()).toBe(400);
    });

    it("still adopts a stored target that changed", () => {
      const { scrollElement } = createPane({ "row-a": 0, "row-b": 50 });
      const rows = [row("row-a"), row("row-b")];
      const { rerender, scrollTargetRef } = renderStreamingHook(
        scrollElement,
        rows,
        { kind: "row", rowKey: "row-a", viewportOffsetPx: 0 }
      );
      const next: OutputScrollTarget = {
        kind: "row",
        rowKey: "row-b",
        viewportOffsetPx: 10,
      };

      rerender({ rows, saved: next });

      expect(scrollTargetRef.current).toEqual(next);
    });
  });

  describe("scroll motion hooks", () => {
    function renderMotionHook(
      scrollTargetRef: { current: OutputScrollTarget },
      autoscrollEnabled: boolean
    ) {
      const scrollElement = document.createElement("div");
      let scrollTop = 100;
      Object.defineProperties(scrollElement, {
        clientHeight: { configurable: true, value: 200 },
        scrollHeight: { configurable: true, value: 1000 },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: (value: number) => {
            scrollTop = value;
          },
        },
      });
      const onScrollTopWritten = vi.fn();
      const settleScrollMotion = vi.fn();
      const hook = renderHook(() =>
        useOutputScrollTarget({
          applyScrollTargetRef: {
            current: () => ({ resolved: false, appliedDelta: 0 }),
          },
          autoscrollEnabledRef: { current: autoscrollEnabled },
          bottomThresholdPx: 24,
          commitMaxRetries: 2,
          commitScrollTargetFromViewportRef: { current: () => undefined },
          defaultTarget: { kind: "bottom" },
          isProgrammaticScrollRef: { current: false },
          lastProgrammaticScrollTopRef: { current: null },
          lastScrollEventAtRef: { current: null },
          lastScrollTopRef: { current: null },
          lastUserScrollInputAtRef: { current: null },
          layoutApplyTrigger: "initial",
          onScrollTopWritten,
          outputOverscanRef: { current: 6 },
          outputRef: { current: scrollElement },
          pendingNavigationRef: { current: null },
          restoreTrigger: "workflow",
          rowLayout: {
            rowStartsByKey: new Map([["row-1", 500]]),
            totalSize: 1000,
          },
          rowsRef: { current: [{ key: "row-1" }] },
          rowVirtualizer: { measurementsCache: [] },
          savedOutputScrollTarget: scrollTargetRef.current,
          scrollTargetRef,
          setOutputScrollTarget: vi.fn(),
          settleScrollMotion,
          userScrollInputGraceMs: 200,
          workflowScrollTargetId: "workflow",
        })
      );
      return {
        ...hook,
        onScrollTopWritten,
        scrollElement,
        settleScrollMotion,
      };
    }

    it("reports each scrollTop write and leaves a pinned-bottom glide running", () => {
      const scrollTargetRef = {
        current: { kind: "bottom" } as OutputScrollTarget,
      };
      const { result, onScrollTopWritten, scrollElement, settleScrollMotion } =
        renderMotionHook(scrollTargetRef, true);
      // The mount-time layout-effect apply already pinned the bottom; move
      // the pane back up so the next apply has a delta to report.
      scrollElement.scrollTop = 100;
      onScrollTopWritten.mockClear();
      settleScrollMotion.mockClear();

      act(() => {
        result.current.applyScrollTarget("auto-scroll");
      });

      expect(settleScrollMotion).not.toHaveBeenCalled();
      expect(onScrollTopWritten).toHaveBeenLastCalledWith(
        "auto-scroll",
        { kind: "bottom" },
        700
      );
    });

    it("settles motion before resolving a row target from geometry", () => {
      const scrollTargetRef = {
        current: {
          kind: "row",
          rowKey: "row-1",
          viewportOffsetPx: 0,
        } as OutputScrollTarget,
      };
      const { result, settleScrollMotion } = renderMotionHook(
        scrollTargetRef,
        false
      );
      settleScrollMotion.mockClear();

      act(() => {
        result.current.applyScrollTarget("layout-effect");
      });

      expect(settleScrollMotion).toHaveBeenCalled();
    });
  });

  // Clicking the last step, or toggling its output, anchors a row and disarms
  // autoscroll without moving a pane that already rests at the bottom.
  describe("when the displayed run goes live", () => {
    const rowTarget: OutputScrollTarget = {
      kind: "row",
      rowKey: "row-1",
      viewportOffsetPx: 0,
    };
    const makeRows = (...keys: string[]) =>
      keys.map((key, index) => ({
        key,
        rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
        target: { kind: "queue" as const, index },
      }));

    function renderCompletedRun({
      initialScrollTop,
      clientHeight = 200,
    }: {
      initialScrollTop: number;
      clientHeight?: number;
    }) {
      const scrollElement = document.createElement("div");
      let scrollTop = initialScrollTop;
      // The mocked DOM grows when React commits the new rows, as the real one
      // does: anything reading it after the commit sees the grown height.
      const rowElement = document.createElement("div");
      rowElement.dataset.rowKey = "row-1";
      rowElement.getBoundingClientRect = () =>
        ({ top: initialScrollTop - scrollTop }) as DOMRect;
      scrollElement.append(rowElement);
      let scrollHeight = 1000;
      Object.defineProperties(scrollElement, {
        clientHeight: { configurable: true, value: clientHeight },
        scrollHeight: { configurable: true, get: () => scrollHeight },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: (value: number) => {
            scrollTop = value;
          },
        },
      });
      const autoscrollEnabledRef = { current: false };
      const scrollTargetRef = { current: rowTarget };
      const refs = {
        applyScrollTargetRef: {
          current: () => ({ resolved: false, appliedDelta: 0 }),
        },
        commitScrollTargetFromViewportRef: { current: () => undefined },
        isProgrammaticScrollRef: { current: false },
        lastProgrammaticScrollTopRef: { current: null },
        lastScrollEventAtRef: { current: null },
        lastScrollTopRef: { current: null },
        lastUserScrollInputAtRef: { current: null },
        outputOverscanRef: { current: 6 },
        outputRef: { current: scrollElement },
        pendingNavigationRef: { current: null },
      };
      const defaultTarget: OutputScrollTarget = { kind: "bottom" };
      const setOutputScrollTarget = vi.fn();
      const hook = renderHook(
        ({
          isOutputLive,
          rows,
          view,
        }: {
          isOutputLive: boolean;
          rows: ReturnType<typeof makeRows>;
          view: string;
        }) => {
          useLayoutEffect(() => {
            scrollHeight = rows.length * 1000;
          }, [rows]);
          return useOutputScrollTarget({
            ...refs,
            autoscrollEnabledRef,
            bottomThresholdPx: 40,
            commitMaxRetries: 2,
            defaultTarget,
            isOutputLive,
            layoutApplyTrigger: `${rows.length}`,
            restoreTrigger: view,
            rowLayout: {
              rowStartsByKey: new Map([["row-1", initialScrollTop]]),
              totalSize: rows.length * 1000,
            },
            rows,
            rowsRef: { current: rows },
            rowVirtualizer: { measurementsCache: [] },
            savedOutputScrollTarget: rowTarget,
            scrollTargetRef,
            setOutputScrollTarget,
            userScrollInputGraceMs: 200,
            workflowScrollTargetId: "workflow",
          });
        },
        {
          initialProps: {
            isOutputLive: false,
            rows: makeRows("row-1"),
            view: "run-1",
          },
        }
      );
      return {
        ...hook,
        autoscrollEnabledRef,
        getScrollTop: () => scrollTop,
        scrollTargetRef,
      };
    }

    // 100px up is outside the 40px re-arm band, where a small scroll in a
    // finished run releases the pin, but within what a live run tolerates.
    it.each([
      ["at", 800],
      ["just above", 700],
    ])("follows the appended step from %s the bottom", (_label, top) => {
      const pane = renderCompletedRun({ initialScrollTop: top });
      expect(pane.autoscrollEnabledRef.current).toBe(false);

      pane.rerender({
        isOutputLive: true,
        rows: makeRows("row-1", "row-2"),
        view: "run-1",
      });

      expect(pane.autoscrollEnabledRef.current).toBe(true);
      expect(pane.scrollTargetRef.current).toEqual({ kind: "bottom" });
      expect(pane.getScrollTop()).toBe(1800);
    });

    it.each([
      ["the pane is scrolled away from the bottom", { initialScrollTop: 600 }],
      ["the pane is collapsed", { initialScrollTop: 1000, clientHeight: 0 }],
    ])("keeps the scroll position when %s", (_label, geometry) => {
      const pane = renderCompletedRun(geometry);

      pane.rerender({
        isOutputLive: true,
        rows: makeRows("row-1", "row-2"),
        view: "run-1",
      });

      expect(pane.autoscrollEnabledRef.current).toBe(false);
      expect(pane.scrollTargetRef.current).toEqual(rowTarget);
      expect(pane.getScrollTop()).toBe(geometry.initialScrollTop);
    });

    it("keeps the saved target when switching to a view that is already live", () => {
      const pane = renderCompletedRun({ initialScrollTop: 800 });

      pane.rerender({
        isOutputLive: true,
        rows: makeRows("row-1", "row-2"),
        view: "run-2",
      });

      expect(pane.autoscrollEnabledRef.current).toBe(false);
      expect(pane.scrollTargetRef.current).toEqual(rowTarget);
    });

    it("does not re-arm while the run stays live", () => {
      const pane = renderCompletedRun({ initialScrollTop: 600 });
      const live = { isOutputLive: true, view: "run-1" };
      pane.rerender({ ...live, rows: makeRows("row-1") });
      pane.rerender({ ...live, rows: makeRows("row-1", "row-2") });

      expect(pane.autoscrollEnabledRef.current).toBe(false);
    });
  });
});
