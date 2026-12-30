/**
 * Find on a paged run view (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Find"):
 * candidates from `FIND_IN_RUN_VIEW` merge with local matches and are
 * confirmed by loading their page when stepped onto.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { FindInRunViewResultMessage } from "@root/types/WebviewMessageTypes";

const { postMessage, ensureRunViewPages, reportFailure } = vi.hoisted(() => ({
  postMessage: vi.fn(),
  ensureRunViewPages: vi.fn(),
  reportFailure: vi.fn(),
}));
vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({ postMessage }),
}));
vi.mock("@utils/runViewPageLoader", () => ({
  ensureRunViewPages,
  reportRunViewBodiesFailure: reportFailure,
}));

import { useOutputFind } from "@hooks/useOutputFind";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import type { OutputRenderRow } from "@utils/outputRows";
import {
  clearRunViewFind,
  receiveRunViewFindResult,
  RUN_VIEW_FIND_DEBOUNCE_MS,
} from "@utils/runViewRemoteFind";

const ADDRESS: WorkflowViewAddress = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};
const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

const light = (key: string, text: string) =>
  ({
    key,
    rowKind: OUTPUT_ROW_KINDS.PROMPT,
    target,
    text,
    estimateSize: 24,
  }) as unknown as OutputRenderRow;

function bashRow(
  key: string,
  bodyId: string | null,
  output = ""
): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target,
    estimateSize: 40,
    event: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      timestamp: 1,
      data: { command: "ls", output },
      ...(bodyId ? { body: { pageId: "p1", bodyId, bytes: 10 } } : {}),
    },
  } as unknown as OutputRenderRow;
}

const TABLE = [
  {
    id: "p1",
    kind: "event",
    firstOrdinal: 0,
    lastOrdinal: 3,
    bodyCount: 4,
    bytes: 10,
  },
] as never;

function applyPaged(pageTable: unknown = TABLE) {
  useRunViewPagesStore.getState().applyRunView({
    address: ADDRESS,
    pagedHistory: true,
    nextSequence: 5,
    pageTable: pageTable as never,
    initialPages: undefined,
  });
}

function lastRequestId(): string {
  const calls = postMessage.mock.calls
    .map((c) => c[0])
    .filter((m) => m.type === MESSAGE_TYPES.FIND_IN_RUN_VIEW);
  return calls[calls.length - 1].requestId;
}

function result(
  requestId: string,
  candidates: { pageId: string; bodyId: string; count: number }[],
  truncated = false
): FindInRunViewResultMessage {
  return {
    type: MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT,
    requestId,
    address: ADDRESS,
    nextSequence: 5,
    candidates,
    truncated,
  };
}

function search(
  hook: { result: { current: ReturnType<typeof useOutputFind> } },
  query = "needle"
) {
  act(() => {
    hook.result.current.open(query);
  });
  act(() => {
    vi.advanceTimersByTime(RUN_VIEW_FIND_DEBOUNCE_MS + 10);
  });
}

describe("useOutputFind on a paged run view", () => {
  const onReveal = vi.fn();
  let originalRaf: typeof window.requestAnimationFrame;

  beforeEach(() => {
    // Save the real rAF before faking timers: saved after, it is the fake
    // one, which afterEach would put back once real timers return, leaving a
    // rAF that never fires for every later file in the worker.
    originalRaf = window.requestAnimationFrame;
    vi.useFakeTimers();
    postMessage.mockReset();
    ensureRunViewPages.mockReset();
    reportFailure.mockReset();
    onReveal.mockReset();
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
    clearRunViewFind();
    useRunViewPagesStore.getState().clear();
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    vi.useRealTimers();
  });

  it("merges candidates in row order with an approximate total", () => {
    applyPaged();
    const rows = [
      light("a", "needle one"),
      bashRow("b", "body-b"),
      light("c", "needle two"),
      bashRow("d", "body-d"),
    ];
    const hook = renderHook(() => useOutputFind(rows, onReveal));
    search(hook);
    expect(hook.result.current.state.matchCount).toBe(2);
    act(() => {
      receiveRunViewFindResult(
        result(
          lastRequestId(),
          [
            { pageId: "p1", bodyId: "body-b", count: 3 },
            { pageId: "p1", bodyId: "body-d", count: 2 },
          ],
          true
        )
      );
    });
    const state = hook.result.current.state;
    expect(state.matchCount).toBe(4);
    expect(state.approximate).toBe(true);
    expect(state.truncated).toBe(true);
    expect(state.approximateTotal).toBe(1 + 3 + 1 + 2);
    expect(state.approximatePosition).toBe(1);
  });

  it("loads the page when stepping onto a candidate and lands on the real match", async () => {
    applyPaged();
    let rows = [light("a", "needle one"), bashRow("b", "body-b")];
    ensureRunViewPages.mockResolvedValue(undefined);
    const hook = renderHook(({ r }) => useOutputFind(r, onReveal), {
      initialProps: { r: rows },
    });
    search(hook);
    act(() => {
      receiveRunViewFindResult(
        result(lastRequestId(), [{ pageId: "p1", bodyId: "body-b", count: 1 }])
      );
    });
    await act(async () => {
      hook.result.current.navigate(1);
    });
    expect(ensureRunViewPages).toHaveBeenCalledWith(["p1"]);
    // The page lands: the stub row becomes a filled row with the match.
    rows = [light("a", "needle one"), bashRow("b", null, "xx needle")];
    hook.rerender({ r: rows });
    const state = hook.result.current.state;
    expect(state.approximate).toBe(false);
    expect(state.matchCount).toBe(2);
    expect(state.currentMatch).toBe(2);
    expect(hook.result.current.activeMatch?.rowKey).toBe("b");
  });

  it("moves the approximate position with every step, not only when rows change", async () => {
    // Found on the dev host: Enter advanced the match but the counter kept
    // the old position until a page happened to land.
    applyPaged();
    const rows = [
      light("a", "needle one"),
      bashRow("b", "body-b"),
      light("c", "needle two"),
      light("d", "needle three"),
    ];
    ensureRunViewPages.mockReturnValue(new Promise(() => undefined));
    const hook = renderHook(() => useOutputFind(rows, onReveal));
    search(hook);
    act(() => {
      receiveRunViewFindResult(
        result(lastRequestId(), [{ pageId: "p1", bodyId: "body-b", count: 3 }])
      );
    });
    expect(hook.result.current.state.approximatePosition).toBe(1);
    await act(async () => {
      hook.result.current.navigate(1);
    });
    expect(hook.result.current.state.approximatePosition).toBe(2);
    await act(async () => {
      hook.result.current.navigate(1);
    });
    expect(hook.result.current.state.approximatePosition).toBe(1 + 3 + 1);
    await act(async () => {
      hook.result.current.navigate(1);
    });
    expect(hook.result.current.state.approximatePosition).toBe(1 + 3 + 1 + 1);
    await act(async () => {
      hook.result.current.navigate(-1);
    });
    expect(hook.result.current.state.approximatePosition).toBe(1 + 3 + 1);
  });

  it("skips a false-positive candidate and keeps stepping", async () => {
    applyPaged();
    let rows = [
      light("a", "needle one"),
      bashRow("b", "body-b"),
      light("c", "needle two"),
    ];
    ensureRunViewPages.mockResolvedValue(undefined);
    const hook = renderHook(({ r }) => useOutputFind(r, onReveal), {
      initialProps: { r: rows },
    });
    search(hook);
    act(() => {
      receiveRunViewFindResult(
        result(lastRequestId(), [{ pageId: "p1", bodyId: "body-b", count: 1 }])
      );
    });
    await act(async () => {
      hook.result.current.navigate(1);
    });
    rows = [
      light("a", "needle one"),
      bashRow("b", null, "nothing"),
      light("c", "needle two"),
    ];
    hook.rerender({ r: rows });
    expect(hook.result.current.state.matchCount).toBe(2);
    expect(hook.result.current.activeMatch?.rowKey).toBe("c");
  });

  it("reports a load failure and skips the candidate", async () => {
    applyPaged();
    const rows = [
      light("a", "needle one"),
      bashRow("b", "body-b"),
      light("c", "needle two"),
    ];
    ensureRunViewPages.mockRejectedValue(new Error("nope"));
    const hook = renderHook(() => useOutputFind(rows, onReveal));
    search(hook);
    act(() => {
      receiveRunViewFindResult(
        result(lastRequestId(), [{ pageId: "p1", bodyId: "body-b", count: 1 }])
      );
    });
    await act(async () => {
      hook.result.current.navigate(1);
    });
    expect(reportFailure).toHaveBeenCalled();
    expect(hook.result.current.state.matchCount).toBe(2);
    expect(hook.result.current.activeMatch?.rowKey).toBe("c");
  });

  it("ignores stale results and results after a reload", () => {
    applyPaged();
    const rows = [light("a", "needle one"), bashRow("b", "body-b")];
    const hook = renderHook(() => useOutputFind(rows, onReveal));
    search(hook);
    const first = lastRequestId();
    act(() => {
      hook.result.current.setState((p) => ({ ...p, query: "needle2" }));
    });
    act(() => {
      vi.advanceTimersByTime(RUN_VIEW_FIND_DEBOUNCE_MS + 10);
    });
    expect(lastRequestId()).not.toBe(first);
    let applied = true;
    act(() => {
      applied = receiveRunViewFindResult(
        result(first, [{ pageId: "p1", bodyId: "body-b", count: 1 }])
      );
    });
    expect(applied).toBe(false);

    // A result for the latest request is dropped once the page table changes.
    const latest = lastRequestId();
    act(() => {
      applyPaged([...(TABLE as unknown as unknown[])]);
    });
    act(() => {
      applied = receiveRunViewFindResult(
        result(latest, [{ pageId: "p1", bodyId: "body-b", count: 1 }])
      );
    });
    expect(applied).toBe(false);
    expect(hook.result.current.state.approximate).toBe(false);
  });

  it("never posts FIND_IN_RUN_VIEW for an unpaged run", () => {
    const rows = [light("a", "needle one")];
    const hook = renderHook(() => useOutputFind(rows, onReveal));
    search(hook);
    expect(postMessage).not.toHaveBeenCalled();
    expect(hook.result.current.state.matchCount).toBe(1);
    expect(hook.result.current.state.approximate).toBe(false);
  });
});

describe("useOutputFind on a paged run view with an attempt preference", () => {
  const onReveal = vi.fn();
  const attempt = { runIndex: 0, attemptIndex: 2 };
  let originalRaf: typeof window.requestAnimationFrame;

  const inAttempt = (row: OutputRenderRow, attemptIndex: number) => ({
    ...row,
    runIndex: 0,
    attemptIndex,
  });
  const initial = inAttempt(light("initial", "needle one"), 0);
  const stubbed = (key: string) => inAttempt(bashRow(key, `body-${key}`), 2);
  const filled = (key: string, output: string) =>
    inAttempt(bashRow(key, null, output), 2);

  beforeEach(() => {
    originalRaf = window.requestAnimationFrame;
    vi.useFakeTimers();
    postMessage.mockReset();
    ensureRunViewPages.mockReset();
    ensureRunViewPages.mockResolvedValue(undefined);
    onReveal.mockReset();
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
    clearRunViewFind();
    useRunViewPagesStore.getState().clear();
    applyPaged();
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    vi.useRealTimers();
  });

  function openWithAttempt(rows: OutputRenderRow[]) {
    const hook = renderHook(({ r }) => useOutputFind(r, onReveal), {
      initialProps: { r: rows },
    });
    act(() => {
      hook.result.current.open({
        query: "needle",
        preferredTarget: target,
        ...attempt,
      });
    });
    act(() => {
      vi.advanceTimersByTime(RUN_VIEW_FIND_DEBOUNCE_MS + 10);
    });
    return hook;
  }

  async function answer(...keys: string[]) {
    await act(async () => {
      receiveRunViewFindResult(
        result(
          lastRequestId(),
          keys.map((key) => ({
            pageId: "p1",
            bodyId: `body-${key}`,
            count: 1,
          }))
        )
      );
    });
  }

  const revealed = () => onReveal.mock.lastCall?.[0].rowKey;

  it("lands on the requested attempt's same-text match when its page arrives", async () => {
    const hook = openWithAttempt([initial, stubbed("b")]);
    expect(revealed()).toBe("initial");

    await answer("b");
    expect(revealed()).toBe("b");
    expect(ensureRunViewPages).toHaveBeenCalledWith(["p1"]);

    hook.rerender({ r: [initial, filled("b", "needle")] });
    expect(hook.result.current.activeMatch?.rowKey).toBe("b");
    expect(hook.result.current.state.currentMatch).toBe(2);
  });

  it("moves when nothing loaded matched", async () => {
    openWithAttempt([stubbed("b")]);
    expect(onReveal).not.toHaveBeenCalled();
    await answer("b");
    expect(revealed()).toBe("b");
  });

  it("stays on the shown match when no candidate is better", async () => {
    const other = inAttempt(bashRow("a", "body-a"), 0);
    const hook = openWithAttempt([other, initial]);
    await answer("a");
    expect(hook.result.current.activeMatch?.rowKey).toBe("initial");
    expect(ensureRunViewPages).not.toHaveBeenCalled();
  });

  it("does not move for rows changing before the candidates arrive", () => {
    const hook = openWithAttempt([initial, stubbed("b")]);
    onReveal.mockReset();
    hook.rerender({ r: [initial, filled("b", "needle")] });
    expect(onReveal).not.toHaveBeenCalled();
  });

  it.each([
    [
      "navigates",
      (find: ReturnType<typeof useOutputFind>) => find.navigate(1),
      (find: ReturnType<typeof useOutputFind>) => find.navigate(-1),
    ],
    [
      "edits the query",
      (find: ReturnType<typeof useOutputFind>) => find.search("needle o"),
      (find: ReturnType<typeof useOutputFind>) => find.search("needle"),
    ],
    [
      "toggles case sensitivity",
      (find: ReturnType<typeof useOutputFind>) =>
        find.setState((p) => ({ ...p, caseSensitive: true })),
      (find: ReturnType<typeof useOutputFind>) =>
        find.setState((p) => ({ ...p, caseSensitive: false })),
    ],
    [
      "closes find",
      (find: ReturnType<typeof useOutputFind>) => find.close(),
      (find: ReturnType<typeof useOutputFind>) => find.open("needle"),
    ],
  ])("does not move once the user %s", async (_name, leave, comeBack) => {
    const hook = openWithAttempt([initial, stubbed("b")]);
    act(() => {
      leave(hook.result.current);
    });
    act(() => {
      comeBack(hook.result.current);
    });
    onReveal.mockReset();
    act(() => {
      vi.advanceTimersByTime(RUN_VIEW_FIND_DEBOUNCE_MS + 10);
    });
    await answer("b");
    expect(onReveal).not.toHaveBeenCalled();
    expect(ensureRunViewPages).not.toHaveBeenCalled();
  });

  it("tries the attempt's next match after a false candidate", async () => {
    const rows = [initial, stubbed("b"), light("c", "needle"), stubbed("d")];
    const hook = openWithAttempt(rows);
    await answer("b", "d");
    expect(revealed()).toBe("b");

    hook.rerender({
      r: [initial, filled("b", "nothing"), rows[2], rows[3]],
    });
    expect(revealed()).toBe("d");
  });

  it("falls back to the step when the attempt's only candidate is false", async () => {
    const hook = openWithAttempt([initial, stubbed("b")]);
    await answer("b");
    hook.rerender({ r: [initial, filled("b", "nothing")] });
    expect(hook.result.current.activeMatch?.rowKey).toBe("initial");
  });

  it("is not pulled back to a candidate the user stepped away from", async () => {
    const hook = openWithAttempt([initial, stubbed("b")]);
    await answer("b");
    act(() => {
      hook.result.current.navigate(1);
    });
    onReveal.mockReset();
    hook.rerender({ r: [initial, filled("b", "needle")] });
    expect(onReveal).not.toHaveBeenCalled();
  });
});
