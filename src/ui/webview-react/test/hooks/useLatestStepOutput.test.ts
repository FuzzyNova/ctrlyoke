import { getStepOutputText } from "../../../../utils/StepOutputText";
import { StepOutputTextMode } from "../../../../types/DashboardConstants";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getLatestFinalPassLoopIndex,
  getStepAttempts,
  useFinalStepPassLoopIndexes,
  useFinalPassDividerPositions,
  useFinalStepLatestOutput,
  useFinalStepLatestPrompt,
  useLatestStepOutput,
  useLatestStepPrompt,
  useStepAttempts,
} from "@hooks/useLatestStepOutput";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import {
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";
import type { CliOutput } from "@/types/messages";
import {
  appendFinalPassAttempt,
  appendStepAttempt,
} from "../fixtures/stepAttempts";

function makeOutput(overrides: Partial<CliOutput> = {}): CliOutput {
  return {
    structured: {
      events: [{ type: "text", data: { text: "world" } }],
      metadata: {},
    },
    elapsed: 12.5,
    timestampMs: Date.now(),
    attemptIndex: 0,
    isStreaming: false,
    ...overrides,
  };
}

const AI_TOKENS = {
  prompt: 20,
  completion: 27427,
  total: 27447,
  contextWindowUsed: 54047,
  contextWindowSize: 1000000,
};

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useUiStore.setState({ isViewingHistory: false });
});

describe("useLatestStepOutput", () => {
  it("keeps the prompt output when an end-condition script runs afterwards", () => {
    const store = useWorkflowStore.getState();
    store.loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [{ prompt: "plan" }],
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      prompt: "queue prompt",
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "ai output" } }],
          metadata: {},
        },
        elapsed: 138.4,
        tokens: AI_TOKENS,
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    // The end condition reports against the same stepIndex but carries no
    // tokens and its own (much shorter) duration.
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      phase: EXECUTION_PHASES.END_CONDITION,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "npm test output" } }],
          metadata: {},
        },
        elapsed: 0.094,
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });

    const { result } = renderHook(() => useLatestStepOutput());
    const { result: promptResult } = renderHook(() => useLatestStepPrompt());
    const latest = result.current(0);

    expect(
      getStepOutputText(
        { output: latest ?? undefined },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("ai output");
    expect(latest?.elapsed).toBe(138.4);
    expect(latest?.tokens?.contextWindowSize).toBe(1000000);
    expect(promptResult.current(0)).toBe("queue prompt");
  });

  it("still returns the newest prompt output across retries", () => {
    const store = useWorkflowStore.getState();
    store.loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [{ prompt: "implement" }],
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "attempt 1" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      phase: EXECUTION_PHASES.END_CONDITION,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "failed check" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 1,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "attempt 2" } }],
          metadata: {},
        },
        attemptIndex: 1,
      }),
      timestampMs: Date.now(),
      sequence: 3,
    });

    const { result } = renderHook(() => useLatestStepOutput());
    expect(
      getStepOutputText(
        { output: result.current(0) },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("attempt 2");
  });
});

describe("useFinalStepLatestOutput", () => {
  it("skips the final step's end-condition output", () => {
    const store = useWorkflowStore.getState();
    store.loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [{ prompt: "only" }],
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      attemptIndex: 0,
      prompt: "final prompt",
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "final ai output" } }],
          metadata: {},
        },
        tokens: AI_TOKENS,
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      attemptIndex: 0,
      phase: EXECUTION_PHASES.END_CONDITION,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "npm test output" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });

    const { result } = renderHook(() => useFinalStepLatestOutput());
    const { result: promptResult } = renderHook(() =>
      useFinalStepLatestPrompt()
    );
    expect(
      getStepOutputText(
        { output: result.current },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("final ai output");
    expect(result.current?.tokens?.contextWindowSize).toBe(1000000);
    expect(promptResult.current).toBe("final prompt");
  });

  it("keeps the previous pass's output once a new pass starts", () => {
    const store = useWorkflowStore.getState();
    store.loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [{ prompt: "only" }],
    });
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "pass 1 output" } }],
          metadata: {},
        },
        tokens: AI_TOKENS,
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    // Pass 2 is in its queue phase: the final step has not run for it yet.
    useWorkflowStore.setState({ finalStepLoopCount: 1 });

    const { result, rerender } = renderHook(() => useFinalStepLatestOutput());
    expect(
      getStepOutputText(
        { output: result.current },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("pass 1 output");
    expect(result.current?.tokens?.contextWindowSize).toBe(1000000);

    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "pass 2 output" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });
    rerender();
    expect(
      getStepOutputText(
        { output: result.current },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("pass 2 output");
  });
});

describe("getLatestFinalPassLoopIndex", () => {
  const appendPass = (loopIndex: number, phase?: string) =>
    useWorkflowStore.getState().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
      attemptIndex: 0,
      phase: phase as never,
      cliOutput: makeOutput(),
      timestampMs: 1,
      sequence: loopIndex + 1,
    });

  beforeEach(() => {
    useUiStore.setState({ childRunRows: [] });
  });

  it("is undefined with no final-step output", () => {
    expect(getLatestFinalPassLoopIndex()).toBeUndefined();
  });

  it("takes the newest pass with output, not the loop count", () => {
    appendPass(0);
    appendPass(1);
    useWorkflowStore.setState({ finalStepLoopCount: 2 });

    expect(getLatestFinalPassLoopIndex()).toBe(1);
  });

  it("ignores a pass that only has condition script output", () => {
    appendPass(0);
    appendPass(1, EXECUTION_PHASES.PRE_CONDITION);

    expect(getLatestFinalPassLoopIndex()).toBe(0);
  });

  it("counts a settled sub-workflow entry", () => {
    useWorkflowStore.getState().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 3 },
      subWorkflowOutput: { outcome: { status: "completed" } },
      timestampMs: 1,
      sequence: 1,
    } as never);

    expect(getLatestFinalPassLoopIndex()).toBe(3);
  });

  it("counts a running child by its 1-based pass", () => {
    appendPass(0);
    useUiStore.setState({
      childRunRows: [{ stepId: "final", pass: 3 }, { stepId: "a" }] as never,
    });

    expect(getLatestFinalPassLoopIndex()).toBe(2);
  });

  it("reads the historical entries while a run's history is viewed", () => {
    appendPass(4);
    useWorkflowStore.setState({
      historyOutputs: {
        orderedEntries: [
          {
            kind: OUTPUT_HISTORY_KINDS.CLI,
            target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
            attemptIndex: 0,
            cliOutput: makeOutput(),
            timestampMs: 1,
            sequence: 1,
          },
        ],
      } as never,
    });
    useUiStore.setState({ isViewingHistory: true });

    expect(getLatestFinalPassLoopIndex()).toBe(1);
  });
});

describe("useStepAttempts", () => {
  const target = (index: number) => ({
    kind: FINAL_STEP_PHASES.QUEUE,
    index,
  });
  const entry = (stepIndex: number, attemptIndex: number) => ({
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    attemptIndex,
    cliOutput: makeOutput({ attemptIndex }),
    timestampMs: attemptIndex + 1,
    sequence: stepIndex * 10 + attemptIndex,
  });
  const append = (stepIndex: number, attemptIndex: number) =>
    useWorkflowStore.getState().appendLiveEntry(entry(stepIndex, attemptIndex));

  it("reads live entries, then historical ones while history is viewed", () => {
    append(0, 0);
    const { result } = renderHook(() => useStepAttempts(target(0)));
    expect(result.current?.attempts).toHaveLength(1);

    act(() => {
      useWorkflowStore.setState({
        historyOutputs: {
          orderedEntries: [entry(0, 0), entry(0, 1)],
        } as never,
      });
      useUiStore.setState({ isViewingHistory: true });
    });

    expect(result.current?.attempts).toHaveLength(2);
    expect(getStepAttempts(target(0))).toBe(result.current);
  });

  it("does not re-render for another step's output", () => {
    append(2, 0);
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useStepAttempts(target(2));
    });
    const first = result.current;

    act(() => append(6, 0));
    act(() => append(6, 1));

    expect(renders).toBe(1);
    expect(result.current).toBe(first);

    act(() => append(2, 1));
    expect(renders).toBe(2);
    expect(result.current?.attempts).toHaveLength(2);
  });
});

describe("useFinalStepPassLoopIndexes", () => {
  it("lists the passes with output up to the loop count", () => {
    useUiStore.setState({ childRunRows: [{ pass: 2 }] as never });
    for (const loopIndex of [0, 3]) {
      useWorkflowStore.getState().appendLiveEntry({
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
        attemptIndex: 0,
        cliOutput: makeOutput(),
        timestampMs: loopIndex + 1,
        sequence: loopIndex + 1,
      });
    }
    useWorkflowStore.setState({ finalStepLoopCount: 1 });
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useFinalStepPassLoopIndexes();
    });

    expect(result.current).toEqual([0, 1]);

    act(() => useWorkflowStore.setState({ liveOrderedEntries: [] }));
    expect(result.current).toEqual([1]);
    expect(renders).toBe(2);
  });

  it("does not re-render divider subscribers for streamed queue output", () => {
    appendStepAttempt(0, 0, { elapsed: 1 });
    appendFinalPassAttempt(0, 0);
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useFinalPassDividerPositions(2, []);
    });
    expect(result.current).toEqual([{ loopIndex: 0, stepIndex: 0 }]);

    act(() => appendStepAttempt(0, 0, { elapsed: 2 }));

    expect(result.current).toEqual([{ loopIndex: 0, stepIndex: 0 }]);
    expect(renders).toBe(1);
  });
});
