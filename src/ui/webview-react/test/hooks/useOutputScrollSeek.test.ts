import type React from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getIdleOverscanForViewport,
  isScrollInputAgainstEdge,
  useOutputScrollSeek,
} from "@hooks/useOutputScrollSeek";
import type { OutputRenderRow } from "@utils/outputRows";

describe("getIdleOverscanForViewport", () => {
  it("buffers about one viewport of tall rows on a narrow phone pane", () => {
    // Profiled iPhone pane: 586px tall, 321 rows across a 74,057px canvas
    // (~231px per row). Six rows of overscan buffered three-plus screens.
    expect(getIdleOverscanForViewport(586, 74057, 321)).toBe(3);
  });

  it("keeps the full buffer when rows are short relative to the pane", () => {
    expect(getIdleOverscanForViewport(1000, 30000, 600)).toBe(6);
  });

  it("never drops below a two-row buffer for very tall rows", () => {
    expect(getIdleOverscanForViewport(400, 100000, 50)).toBe(2);
  });

  it.each([
    ["no rows", 586, 0, 0],
    ["an unmeasured pane", 0, 74057, 321],
  ])(
    "falls back to the full buffer with %s",
    (_label, viewport, content, rowCount) => {
      expect(getIdleOverscanForViewport(viewport, content, rowCount)).toBe(6);
    }
  );
});

describe("isScrollInputAgainstEdge", () => {
  it.each([
    ["upward input at the top", 0, -100, true],
    ["upward input in an iOS top bounce", -12, -100, true],
    ["downward input at the top", 0, 100, false],
    ["downward input at the bottom", 9000, 100, true],
    ["downward input at a fractional bottom", 8999.5, 100, true],
    ["upward input at the bottom", 9000, -100, false],
    ["downward input mid-pane", 4000, 100, false],
    ["no input at the bottom", 9000, 0, false],
  ])("%s", (_label, scrollTop, delta, expected) => {
    expect(isScrollInputAgainstEdge(scrollTop, 1000, 10000, delta)).toBe(
      expected
    );
  });
});

describe("useOutputScrollSeek at the scroll extents", () => {
  const VIEWPORT_PX = 1000;
  const CONTENT_PX = 10000;

  let scrollElement: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    scrollElement = document.createElement("div");
    Object.defineProperty(scrollElement, "clientHeight", {
      configurable: true,
      value: VIEWPORT_PX,
    });
    Object.defineProperty(scrollElement, "scrollHeight", {
      configurable: true,
      value: CONTENT_PX,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderScrollSeek() {
    const rows = Array.from({ length: 100 }, () => ({}) as OutputRenderRow);
    const lastScrollEventAtRef = { current: null as number | null };
    const lastUserScrollInputAtRef = { current: null as number | null };
    const hook = renderHook(() =>
      useOutputScrollSeek({
        applyScrollTargetRef: {
          current: () => ({ resolved: true, appliedDelta: 0 }),
        },
        commitScrollTargetFromViewportRef: { current: () => undefined },
        flushPendingScrollMeasurementsRef: { current: () => undefined },
        getRowEstimateStats: () => [],
        getVirtualItemsRef: { current: () => [] },
        hasOutput: true,
        isOutputVirtualizedRef: { current: true },
        lastScrollEventAtRef,
        lastUserScrollInputAtRef,
        measurementVersion: 0,
        outputRef: { current: scrollElement },
        rows,
        rowsRef: { current: rows },
        virtualRowsLength: 0,
      })
    );
    return { hook, lastUserScrollInputAtRef };
  }

  function enterScrollSeek(
    hook: ReturnType<typeof renderScrollSeek>["hook"],
    fromScrollTop: number,
    toScrollTop: number
  ) {
    scrollElement.scrollTop = toScrollTop;
    act(() => {
      hook.result.current.updateScrollSeekForScroll(
        scrollElement,
        performance.now() - 10,
        fromScrollTop,
        performance.now()
      );
    });
    expect(hook.result.current.scrollSeekPlaceholderActive).toBe(true);
  }

  function wheel(
    hook: ReturnType<typeof renderScrollSeek>["hook"],
    deltaY: number
  ) {
    act(() => {
      hook.result.current.handleWheel({
        currentTarget: scrollElement,
        deltaMode: 0,
        deltaY,
      } as unknown as React.WheelEvent<HTMLDivElement>);
    });
  }

  it("restores rows when the wheel keeps pushing past the bottom", () => {
    const { hook, lastUserScrollInputAtRef } = renderScrollSeek();
    const bottom = CONTENT_PX - VIEWPORT_PX;
    enterScrollSeek(hook, bottom - 3000, bottom);

    wheel(hook, 100);

    expect(hook.result.current.scrollSeekPlaceholderActive).toBe(false);
    expect(lastUserScrollInputAtRef.current).toBeNull();
  });

  it("restores rows when the wheel keeps pushing past the top", () => {
    const { hook } = renderScrollSeek();
    enterScrollSeek(hook, 3000, 0);

    wheel(hook, -100);

    expect(hook.result.current.scrollSeekPlaceholderActive).toBe(false);
  });

  it("keeps placeholders while the wheel still scrolls the pane", () => {
    const { hook, lastUserScrollInputAtRef } = renderScrollSeek();
    enterScrollSeek(hook, 1000, 4000);

    for (let tick = 0; tick < 10; tick++) {
      wheel(hook, 100);
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }

    expect(hook.result.current.scrollSeekPlaceholderActive).toBe(true);
    expect(lastUserScrollInputAtRef.current).not.toBeNull();
  });
});
