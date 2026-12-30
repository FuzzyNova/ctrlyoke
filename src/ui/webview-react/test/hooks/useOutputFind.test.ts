import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { useOutputFind } from "@hooks/useOutputFind";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import type { OutputRenderRow } from "@utils/outputRows";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

function makeRows(): OutputRenderRow[] {
  return [
    {
      key: "row-1",
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      target,
      text: "alpha",
      estimateSize: 24,
    },
    {
      key: "row-2",
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      target,
      text: "beta alpha",
      estimateSize: 24,
    },
  ];
}

describe("useOutputFind", () => {
  const onRevealMatch = vi.fn();
  let originalRequestAnimationFrame: typeof window.requestAnimationFrame;

  beforeEach(() => {
    onRevealMatch.mockReset();
    originalRequestAnimationFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame;
  });

  it("opens and closes the find bar", () => {
    const rows = makeRows();
    const { result } = renderHook(() => useOutputFind(rows, onRevealMatch));

    act(() => {
      result.current.open("alpha");
    });

    expect(result.current.state.isOpen).toBe(true);
    expect(result.current.state.query).toBe("alpha");
    expect(result.current.state.matchCount).toBe(2);

    act(() => {
      result.current.close();
    });

    expect(result.current.state.isOpen).toBe(false);
    expect(result.current.state.query).toBe("");
    expect(result.current.state.matchCount).toBe(0);
    expect(result.current.activeMatch).toBeNull();
  });

  it("wraps navigation when moving past the last match", () => {
    const rows = makeRows();
    const { result } = renderHook(() => useOutputFind(rows, onRevealMatch));

    act(() => {
      result.current.open("alpha");
    });

    expect(result.current.state.currentMatch).toBe(1);

    act(() => {
      result.current.navigate(1);
    });

    expect(result.current.state.currentMatch).toBe(2);
    expect(onRevealMatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowIndex: 1, start: 5, end: 10 })
    );

    act(() => {
      result.current.navigate(1);
    });

    expect(result.current.state.currentMatch).toBe(1);
    expect(onRevealMatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowIndex: 0, start: 0, end: 5 })
    );
  });

  it("reveals distinct matches within the same row", () => {
    const rows: OutputRenderRow[] = [
      {
        key: "row-1",
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        target,
        text: "alpha beta alpha",
        estimateSize: 24,
      },
    ];
    const { result } = renderHook(() => useOutputFind(rows, onRevealMatch));

    act(() => {
      result.current.open("alpha");
    });

    expect(onRevealMatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowIndex: 0, start: 0, end: 5 })
    );

    act(() => {
      result.current.navigate(1);
    });

    expect(onRevealMatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowIndex: 0, start: 11, end: 16 })
    );
  });

  it("opens and searches when an external request is provided", async () => {
    const rows = makeRows();
    const { result, rerender } = renderHook(
      ({
        externalRequest,
      }: {
        externalRequest: {
          query: string;
          preferredTarget?: typeof target;
        } | null;
      }) => useOutputFind(rows, onRevealMatch, externalRequest),
      {
        initialProps: {
          externalRequest: null as {
            query: string;
            preferredTarget?: typeof target;
          } | null,
        },
      }
    );

    rerender({ externalRequest: { query: "alpha", preferredTarget: target } });

    await waitFor(() => {
      expect(result.current.state.isOpen).toBe(true);
      expect(result.current.state.query).toBe("alpha");
      expect(result.current.state.matchCount).toBe(2);
    });
  });
});

describe("useOutputFind with an attempt preference", () => {
  const onRevealMatch = vi.fn();
  const otherTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 } as const;
  let originalRequestAnimationFrame: typeof window.requestAnimationFrame;

  const row = (
    key: string,
    runIndex: number,
    attemptIndex: number,
    rowTarget: typeof target | typeof otherTarget = target
  ): OutputRenderRow => ({
    key,
    rowKind: OUTPUT_ROW_KINDS.PROMPT,
    target: rowTarget,
    text: "needle",
    estimateSize: 24,
    runIndex,
    attemptIndex,
  });
  const rows = [
    row("other-step", 0, 2, otherTarget),
    row("initial", 0, 0),
    row("retry-2", 0, 2),
    row("re-run", 1, 0),
  ];

  beforeEach(() => {
    onRevealMatch.mockReset();
    originalRequestAnimationFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame;
  });

  function openAt(attempt?: OutputAttemptRef) {
    const { result } = renderHook(() => useOutputFind(rows, onRevealMatch));
    act(() => {
      const request = { query: "needle", preferredTarget: target };
      result.current.open(attempt ? { ...request, ...attempt } : request);
    });
    return result.current.activeMatch?.rowKey;
  }

  it.each([
    ["the initial attempt", { runIndex: 0, attemptIndex: 0 }, "initial"],
    ["a retry", { runIndex: 0, attemptIndex: 2 }, "retry-2"],
    ["a re-run", { runIndex: 1, attemptIndex: 0 }, "re-run"],
  ])("lands on %s", (_name, attempt, rowKey) => {
    expect(openAt(attempt)).toBe(rowKey);
  });

  it("falls back to the step when the attempt has no match", () => {
    expect(openAt({ runIndex: 0, attemptIndex: 1 })).toBe("initial");
  });

  it("lands on the first match in the step without an attempt", () => {
    expect(openAt()).toBe("initial");
  });
});
