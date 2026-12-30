import type { OutputRowKind } from "@root/types/DashboardConstants";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOutputNavigation } from "@hooks/useOutputNavigation";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";

describe("useOutputNavigation", () => {
  let originalRequestAnimationFrame: typeof window.requestAnimationFrame;
  let originalCancelAnimationFrame: typeof window.cancelAnimationFrame;

  beforeEach(() => {
    originalRequestAnimationFrame = window.requestAnimationFrame;
    originalCancelAnimationFrame = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
  });

  it("reveals the active find match instead of recentring the full row", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");
    const markElement = document.createElement("mark");

    rowElement.dataset.index = "0";
    rowElement.dataset.rowKey = "row-1";
    markElement.setAttribute("data-find-active", "true");
    rowElement.appendChild(markElement);
    scrollElement.appendChild(rowElement);
    document.body.appendChild(scrollElement);

    Object.defineProperty(scrollElement, "clientHeight", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(scrollElement, "scrollHeight", {
      configurable: true,
      value: 4000,
    });
    let scrollTop = 0;
    Object.defineProperty(scrollElement, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    scrollElement.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 200,
        height: 200,
      }) as DOMRect;
    rowElement.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 2000,
        height: 2000,
      }) as DOMRect;
    markElement.getBoundingClientRect = () =>
      ({
        top: 1800,
        bottom: 1820,
        height: 20,
      }) as DOMRect;

    const autoscrollEnabledRef = { current: false };
    const isProgrammaticScrollRef = { current: false };
    const lastScrollTopRef = { current: null as number | null };
    const measurementVersionRef = { current: 0 };
    const navigationFrameRef = { current: null as number | null };
    const outputRef = { current: scrollElement };
    const pendingNavigationRef = { current: null };
    const postNavSettlingRef = { current: false };
    const postNavSettlingTimerRef = {
      current: null as ReturnType<typeof setTimeout> | null,
    };
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const setCurrentScrollTarget = vi.fn();

    const { result } = renderHook(() =>
      useOutputNavigation({
        autoscrollEnabledRef,
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map([[`${target.kind}:${target.index}`, 0]]),
        isOutputVirtualized: true,
        isProgrammaticScrollRef,
        lastScrollTopRef,
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef,
        navigationFrameRef,
        outputRef,
        pendingNavigationRef: pendingNavigationRef as never,
        postNavSettlingRef,
        postNavSettlingTimerRef,
        rowLayout: {
          rowSizesByKey: new Map([["row-1", 2000]]),
          rowStartsByIndex: [0],
          totalSize: 4000,
        },
        rowVirtualizer,
        rows: [
          {
            key: "row-1",
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target,
            estimateSize: 80,
          },
        ],
        setCurrentScrollTarget,
      })
    );

    act(() => {
      result.current.navigationController.scrollToRowIndex(0, {
        align: "center",
        revealActiveFindMatch: true,
      });
    });

    expect(scrollTop).toBe(1710);
    expect(rowVirtualizer.scrollToIndex).toHaveBeenCalledWith(0, {
      align: "center",
      behavior: "auto",
    });
    expect(rowVirtualizer.scrollToOffset).toHaveBeenCalledWith(1710, {
      behavior: "auto",
    });
    expect(setCurrentScrollTarget).toHaveBeenLastCalledWith(
      {
        kind: "row",
        rowKey: "row-1",
        viewportOffsetPx: -1710,
      },
      "navigation-find-match"
    );
  });

  it("reports a navigation as pending until it settles", () => {
    const pendingNavigationRef = { current: null as object | null };
    const { result, unmount } = renderHook(() =>
      useOutputNavigation({
        autoscrollEnabledRef: { current: false },
        finalizeSettlingDelayMs: 0,
        firstRowIndexByTarget: new Map(),
        isOutputVirtualized: false,
        isProgrammaticScrollRef: { current: false },
        lastScrollTopRef: { current: null },
        maxAlignmentAttempts: 1,
        maxStabilizationMs: 1,
        measurementVersion: 0,
        measurementVersionRef: { current: 0 },
        navigationFrameRef: { current: null },
        outputRef: { current: null },
        pendingNavigationRef: pendingNavigationRef as never,
        postNavSettlingRef: { current: false },
        postNavSettlingTimerRef: { current: null },
        rowLayout: {
          rowSizesByKey: new Map(),
          rowStartsByIndex: [],
          totalSize: 0,
        },
        rowVirtualizer: { scrollToIndex: vi.fn(), scrollToOffset: vi.fn() },
        rows: [],
        setCurrentScrollTarget: vi.fn(),
      })
    );
    const isPending = () =>
      result.current.navigationController.isNavigationPending();

    expect(isPending()).toBe(false);
    pendingNavigationRef.current = {};
    expect(isPending()).toBe(true);
    pendingNavigationRef.current = null;
    expect(isPending()).toBe(false);
    unmount();
  });

  it("uses auto behavior for non-virtual navigation even when smooth is requested", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");

    rowElement.dataset.index = "0";
    rowElement.dataset.rowKey = "row-1";
    scrollElement.appendChild(rowElement);
    document.body.appendChild(scrollElement);

    Object.defineProperty(scrollElement, "clientHeight", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(scrollElement, "scrollHeight", {
      configurable: true,
      value: 4000,
    });
    let scrollTop = 1200;
    Object.defineProperty(scrollElement, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    scrollElement.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 200,
        height: 200,
      }) as DOMRect;
    rowElement.getBoundingClientRect = () =>
      ({
        top: 40,
        bottom: 120,
        height: 80,
      }) as DOMRect;
    scrollElement.scrollTo = vi.fn(
      ({ top }: { top?: number; behavior?: ScrollBehavior }) => {
        if (typeof top === "number") {
          scrollTop = top;
        }
      }
    ) as typeof scrollElement.scrollTo;

    const autoscrollEnabledRef = { current: false };
    const isProgrammaticScrollRef = { current: false };
    const lastScrollTopRef = { current: null as number | null };
    const measurementVersionRef = { current: 0 };
    const navigationFrameRef = { current: null as number | null };
    const outputRef = { current: scrollElement };
    const pendingNavigationRef = { current: null };
    const postNavSettlingRef = { current: false };
    const postNavSettlingTimerRef = {
      current: null as ReturnType<typeof setTimeout> | null,
    };
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const setCurrentScrollTarget = vi.fn();

    const { result } = renderHook(() =>
      useOutputNavigation({
        autoscrollEnabledRef,
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map([[`${target.kind}:${target.index}`, 0]]),
        isOutputVirtualized: false,
        isProgrammaticScrollRef,
        lastScrollTopRef,
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef,
        navigationFrameRef,
        outputRef,
        pendingNavigationRef: pendingNavigationRef as never,
        postNavSettlingRef,
        postNavSettlingTimerRef,
        rowLayout: {
          rowSizesByKey: new Map([["row-1", 80]]),
          rowStartsByIndex: [100],
          totalSize: 4000,
        },
        rowVirtualizer,
        rows: [
          {
            key: "row-1",
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target,
            estimateSize: 80,
          },
        ],
        setCurrentScrollTarget,
      })
    );

    act(() => {
      result.current.navigationController.scrollToTarget(target, {
        align: "start",
        behavior: "smooth",
      });
    });

    expect(scrollElement.scrollTo).toHaveBeenCalledWith({
      top: 1240,
      behavior: "auto",
    });
    expect(scrollTop).toBe(1240);
  });

  it("navigates hidden targets to their placeholder instead of their anchor", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const scrollElement = document.createElement("div");
    const outputRef = { current: scrollElement };
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const autoscrollEnabledRef = { current: true };
    const isProgrammaticScrollRef = { current: false };
    const lastScrollTopRef = { current: null as number | null };
    const measurementVersionRef = { current: 0 };
    const navigationFrameRef = { current: null as number | null };
    const pendingNavigationRef = { current: null };
    const postNavSettlingRef = { current: false };
    const postNavSettlingTimerRef = {
      current: null as ReturnType<typeof setTimeout> | null,
    };

    const { result } = renderHook(() =>
      useOutputNavigation({
        autoscrollEnabledRef,
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map([["queue:0", 0]]),
        isOutputVirtualized: true,
        isProgrammaticScrollRef,
        lastScrollTopRef,
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef,
        navigationFrameRef,
        outputRef,
        pendingNavigationRef: pendingNavigationRef as never,
        postNavSettlingRef,
        postNavSettlingTimerRef,
        rowLayout: {
          rowSizesByKey: new Map(),
          rowStartsByIndex: [0, 1],
          totalSize: 100,
        },
        rowVirtualizer,
        rows: [
          {
            key: "queue:0:anchor",
            rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
            target,
            estimateSize: 1,
          },
          {
            key: "queue:0:hidden",
            rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
            target,
            estimateSize: 48,
          },
        ],
        setCurrentScrollTarget: vi.fn(),
      })
    );

    act(() => {
      result.current.navigationController.scrollToTarget(target, {
        behavior: "smooth",
        align: "start",
      });
    });

    expect(rowVirtualizer.scrollToIndex).toHaveBeenCalledWith(1, {
      align: "start",
      behavior: "auto",
    });
  });

  it("uses the one-per-target anchor when activity rows are interleaved", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 } as const;
    const scrollElement = document.createElement("div");
    const outputRef = { current: scrollElement };
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const pendingNavigationRef = { current: null };

    const { result } = renderHook(() =>
      useOutputNavigation({
        anchorRowIndexByTarget: new Map([["queue:1", 0]]),
        autoscrollEnabledRef: { current: false },
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map([["queue:1", 2]]),
        isOutputVirtualized: true,
        isProgrammaticScrollRef: { current: false },
        lastScrollTopRef: { current: null },
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef: { current: 0 },
        navigationFrameRef: { current: null },
        outputRef,
        pendingNavigationRef: pendingNavigationRef as never,
        postNavSettlingRef: { current: false },
        postNavSettlingTimerRef: { current: null },
        rowLayout: {
          rowSizesByKey: new Map(),
          rowStartsByIndex: [0, 40, 80],
          totalSize: 120,
        },
        rowVirtualizer,
        rows: [
          {
            key: "queue:1:anchor",
            rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
            target,
            estimateSize: 1,
          },
          {
            key: "queue:0:activity",
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            estimateSize: 40,
          },
          {
            key: "queue:1:latest-activity",
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target,
            estimateSize: 40,
          },
        ],
        setCurrentScrollTarget: vi.fn(),
      })
    );

    act(() => {
      result.current.navigationController.scrollToTarget(target, {
        behavior: "smooth",
        align: "start",
      });
    });

    expect(rowVirtualizer.scrollToIndex).toHaveBeenCalledWith(0, {
      align: "start",
      behavior: "auto",
    });
  });

  it("scrolls to an attempt row, falls back to a hidden target, and ignores a missing target", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const rows = [
      {
        key: "queue:0:anchor",
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target,
        estimateSize: 1,
      },
      {
        key: "queue:0:hidden",
        rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
        target,
        estimateSize: 40,
      },
      {
        key: "queue:1:header",
        rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        estimateSize: 44,
      },
    ] as const;
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const { result } = renderHook(() =>
      useOutputNavigation({
        anchorRowIndexByAttempt: new Map([["queue:1:run2:attempt3", 2]]),
        anchorRowIndexByTarget: new Map([
          ["queue:0", 0],
          ["queue:1", 2],
        ]),
        autoscrollEnabledRef: { current: false },
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map(),
        isOutputVirtualized: true,
        isProgrammaticScrollRef: { current: false },
        lastScrollTopRef: { current: null },
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef: { current: 0 },
        navigationFrameRef: { current: null },
        outputRef: { current: document.createElement("div") },
        pendingNavigationRef: { current: null } as never,
        postNavSettlingRef: { current: false },
        postNavSettlingTimerRef: { current: null },
        rowLayout: {
          rowSizesByKey: new Map(),
          rowStartsByIndex: [0, 1, 41],
          totalSize: 100,
        },
        rowVirtualizer,
        rows: [...rows],
        setCurrentScrollTarget: vi.fn(),
      })
    );

    act(() => {
      result.current.navigationController.scrollToAttempt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        { runIndex: 2, attemptIndex: 3 }
      );
      result.current.navigationController.scrollToAttempt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        { runIndex: 2, attemptIndex: 4 }
      );
      result.current.navigationController.scrollToAttempt(target, {
        runIndex: 0,
        attemptIndex: 4,
      });
      result.current.navigationController.scrollToAttempt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 9 },
        { runIndex: 0, attemptIndex: 0 }
      );
    });

    const navigatedIndices = rowVirtualizer.scrollToIndex.mock.calls.map(
      ([index]) => index
    );
    expect(navigatedIndices[0]).toBe(2);
    expect(navigatedIndices).toContain(1);
  });

  it("lands on a hidden attempt's row, and on the approvals ahead of a hidden step", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const other = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 } as const;
    const row = (
      key: string,
      rowKind: OutputRowKind,
      rowTarget: typeof target | typeof other = target
    ) => ({ key, rowKind, target: rowTarget, estimateSize: 40 });
    const rows = [
      row("queue:0:anchor", OUTPUT_ROW_KINDS.STEP_ANCHOR),
      row("queue:0:run0:attempt0:hidden", OUTPUT_ROW_KINDS.STEP_HIDDEN),
      row("queue:0:run0:attempt1:hidden", OUTPUT_ROW_KINDS.STEP_HIDDEN),
      row("queue:1:anchor", OUTPUT_ROW_KINDS.STEP_ANCHOR, other),
      row("queue:1:approval", OUTPUT_ROW_KINDS.HEADLESS_APPROVAL, other),
      row("queue:1:run0:attempt0:hidden", OUTPUT_ROW_KINDS.STEP_HIDDEN, other),
    ];
    const rowVirtualizer = {
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
    const { result } = renderHook(() =>
      useOutputNavigation({
        anchorRowIndexByAttempt: new Map([["queue:0:run0:attempt1", 2]]),
        anchorRowIndexByTarget: new Map([
          ["queue:0", 0],
          ["queue:1", 3],
        ]),
        autoscrollEnabledRef: { current: false },
        finalizeSettlingDelayMs: 1000,
        firstRowIndexByTarget: new Map(),
        isOutputVirtualized: true,
        isProgrammaticScrollRef: { current: false },
        lastScrollTopRef: { current: null },
        maxAlignmentAttempts: 8,
        maxStabilizationMs: 1000,
        measurementVersion: 0,
        measurementVersionRef: { current: 0 },
        navigationFrameRef: { current: null },
        outputRef: { current: document.createElement("div") },
        pendingNavigationRef: { current: null } as never,
        postNavSettlingRef: { current: false },
        postNavSettlingTimerRef: { current: null },
        rowLayout: {
          rowSizesByKey: new Map(),
          rowStartsByIndex: [0, 1, 41, 81, 82, 122],
          totalSize: 162,
        },
        rowVirtualizer,
        rows,
        setCurrentScrollTarget: vi.fn(),
      })
    );
    const lastIndex = () => rowVirtualizer.scrollToIndex.mock.lastCall?.[0];

    act(() => {
      result.current.navigationController.scrollToAttempt(target, {
        runIndex: 0,
        attemptIndex: 1,
      });
    });
    expect(lastIndex()).toBe(2);
    act(() => {
      result.current.navigationController.scrollToTarget(target);
    });
    expect(lastIndex()).toBe(1);
    act(() => {
      result.current.navigationController.scrollToTarget(other);
    });
    expect(lastIndex()).toBe(3);
  });
});
