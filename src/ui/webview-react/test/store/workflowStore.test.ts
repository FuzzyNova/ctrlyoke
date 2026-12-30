import { getStepOutputText } from "../../../../utils/StepOutputText";
import { StepOutputTextMode } from "../../../../types/DashboardConstants";
import { getOutputContextWindow } from "../../../../utils/OutputContextWindow";
/**
 * Tests for non-temporal workflowStore behaviour.
 * Temporal (undo/redo) behaviour is covered in workflowStore.temporal.test.ts.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useWorkflowStore } from "@store/workflowStore";
import { mapOrderedHistoryEntriesToMessages } from "@/utils/outputProjection";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  STEP_STATUS,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_HISTORY_KINDS,
  EXECUTION_PHASES,
  OUTPUT_ACTIVITY_KINDS,
  getStreamingChunkKey,
  parseStreamingChunkKey,
} from "@/types/messages";
import type { PromptStep, CliOutput } from "@/types/messages";
import type {
  WorkflowOutputHistory,
  OrderedHistoryEntry,
  OrderedCliHistoryEntry,
  OptionalOutputAttempt,
} from "@root/types/OutputHistoryTypes";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function store() {
  return useWorkflowStore.getState();
}

function makePrompt(overrides: Partial<PromptStep> = {}): PromptStep {
  return { prompt: "hello world", ...overrides };
}

function makeOutput(overrides: Partial<CliOutput> = {}): CliOutput {
  return {
    structured: {
      events: [{ type: "text", data: { text: "world" } }],
      metadata: {},
    },
    elapsed: 100,
    timestampMs: Date.now(),
    attemptIndex: 0,
    isStreaming: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Reset between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  store().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
});

// ---------------------------------------------------------------------------
// loadWorkflow
// ---------------------------------------------------------------------------

describe("loadWorkflow", () => {
  it("sets fileName, workflowName, and prompts", () => {
    store().loadWorkflow({
      fileName: "test.ctrlyoke.yaml",
      workflowName: "My Workflow",
      steps: [
        makePrompt({ prompt: "Step 1" }),
        makePrompt({ prompt: "Step 2" }),
      ],
    });

    expect(store().fileName).toBe("test.ctrlyoke.yaml");
    expect(store().workflowName).toBe("My Workflow");
    expect(store().steps).toHaveLength(2);
    expect((store().steps[0] as any).prompt).toBe("Step 1");
  });

  it("sets totalSteps to prompts length", () => {
    store().loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [makePrompt(), makePrompt(), makePrompt()],
    });
    expect(store().totalSteps).toBe(3);
  });

  it("preserves authored colors through step-list replacement and edits", () => {
    const first = makePrompt({ prompt: "first", color: "#123456" });
    const second = makePrompt({ prompt: "second", color: "#abcdef" });
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [first, second],
    });

    // The extension uses this action for insert, delete, and reorder results.
    store().setPrompts([second, first]);
    expect(store().steps.map((step) => step.color)).toEqual([
      "#abcdef",
      "#123456",
    ]);

    // Same-index property updates must retain fields not mentioned by the edit.
    store().updatePrompt(0, { prompt: "edited" });
    expect(store().steps[0]).toMatchObject({
      prompt: "edited",
      color: "#abcdef",
    });
  });

  it("defaults all prompts to PENDING status", () => {
    store().loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [makePrompt(), makePrompt()],
    });
    for (const p of store().steps) {
      expect((p as any).status).toBe(STEP_STATUS.PENDING);
    }
  });

  it("applies results status to prompts", () => {
    store().loadWorkflow({
      fileName: "wf.ctrlyoke.yaml",
      steps: [makePrompt(), makePrompt()],
      results: [{ status: STEP_STATUS.COMPLETED }, {}],
    });
    expect((store().steps[0] as any).status).toBe(STEP_STATUS.COMPLETED);
    expect((store().steps[1] as any).status).toBe(STEP_STATUS.PENDING);
  });

  it("clears runtime state (liveOrderedEntries, retryStates, etc.)", () => {
    // Populate some runtime state first
    store().loadWorkflow({ fileName: "a.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput(),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().setRetryState(0, 1, 3);

    // Load new workflow — runtime state should clear
    store().loadWorkflow({ fileName: "b.yaml", steps: [makePrompt()] });
    expect(store().liveOrderedEntries).toEqual([]);
    expect(store().retryStates).toEqual({});
  });

  it("sets executionState to IDLE by default", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    expect(store().executionState).toBe(EXECUTION_STATES.IDLE);
  });

  it("tracks active step indices independently of the group join index", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt(), makePrompt(), makePrompt()],
      currentStep: 0,
      activeStepIndices: [2, 1],
    });

    expect(store().currentStep).toBe(0);
    expect(store().activeStepIndices).toEqual([2, 1]);

    store().setActiveStepIndices([1]);
    expect(store().activeStepIndices).toEqual([1]);
  });
});

// ---------------------------------------------------------------------------
// setStepStatus
// ---------------------------------------------------------------------------

describe("setStepStatus", () => {
  it("updates only the targeted prompt", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt(), makePrompt(), makePrompt()],
    });

    store().setStepStatus(1, STEP_STATUS.COMPLETED);

    expect((store().steps[0] as any).status).toBe(STEP_STATUS.PENDING);
    expect((store().steps[1] as any).status).toBe(STEP_STATUS.COMPLETED);
    expect((store().steps[2] as any).status).toBe(STEP_STATUS.PENDING);
  });

  it("sets status to RUNNING for the active step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().setStepStatus(0, STEP_STATUS.RUNNING);
    expect((store().steps[0] as any).status).toBe(STEP_STATUS.RUNNING);
  });
});

// ---------------------------------------------------------------------------
// appendLiveEntry (cli)
// ---------------------------------------------------------------------------

describe("appendLiveEntry (cli)", () => {
  it("appends the first cli entry for a step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "first" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    expect(store().getStepOutputs(0)).toHaveLength(1);
    expect(
      getStepOutputText(
        { output: store().getStepOutputs(0)[0] },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("first");
  });

  it("replaces a streaming entry for the same attemptIndex", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "streaming" } }],
          metadata: {},
        },
        isStreaming: true,
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "final" } }],
          metadata: {},
        },
        isStreaming: false,
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });
    // Final replaces streaming entry
    expect(store().getStepOutputs(0)).toHaveLength(1);
    expect(
      getStepOutputText(
        { output: store().getStepOutputs(0)[0] },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("final");
  });

  it("appends entries for different steps independently", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt(), makePrompt()],
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "step0" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "step1" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 2,
    });
    expect(
      getStepOutputText(
        { output: store().getStepOutputs(0)[0] },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("step0");
    expect(
      getStepOutputText(
        { output: store().getStepOutputs(1)[0] },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("step1");
  });
});

// ---------------------------------------------------------------------------
// appendStreamingChunk / clearStreamingChunk
// ---------------------------------------------------------------------------

describe("appendStreamingChunk", () => {
  it("concatenates chunks for a step", () => {
    store().appendStreamingChunk(0, "Hello");
    store().appendStreamingChunk(0, " World");
    expect(store().streamingChunks[getStreamingChunkKey(0)]).toBe(
      "Hello World"
    );
  });

  it("does not affect other steps", () => {
    store().appendStreamingChunk(0, "step0");
    store().appendStreamingChunk(1, "step1");
    expect(store().streamingChunks[getStreamingChunkKey(0)]).toBe("step0");
    expect(store().streamingChunks[getStreamingChunkKey(1)]).toBe("step1");
  });

  it("keeps condition phases isolated for the same step", () => {
    store().appendStreamingChunk(0, "pre", EXECUTION_PHASES.PRE_CONDITION);
    store().appendStreamingChunk(0, "end", EXECUTION_PHASES.END_CONDITION);

    expect(
      store().streamingChunks[
        getStreamingChunkKey(0, EXECUTION_PHASES.PRE_CONDITION)
      ]
    ).toBe("pre");
    expect(
      store().streamingChunks[
        getStreamingChunkKey(0, EXECUTION_PHASES.END_CONDITION)
      ]
    ).toBe("end");
  });
});

describe("clearStreamingChunk", () => {
  it("resets the chunk to empty string", () => {
    store().appendStreamingChunk(0, "text");
    store().clearStreamingChunk(0);
    expect(store().streamingChunks[getStreamingChunkKey(0)]).toBe("");
  });

  it("keeps same-target attempts in separate full streaming keys", () => {
    store().appendStreamingChunk(0, "first", undefined, 0, 0);
    store().appendStreamingChunk(0, "retry", undefined, 0, 1);

    expect(
      store().streamingChunks[getStreamingChunkKey(0, undefined, 0, 0)]
    ).toBe("first");
    expect(
      store().streamingChunks[getStreamingChunkKey(0, undefined, 0, 1)]
    ).toBe("retry");
    expect(getStreamingChunkKey(0, undefined, 0, 0)).not.toBe(
      getStreamingChunkKey(0, undefined, 0, 1)
    );
  });
});

describe("clearRuntimeStateFromStep", () => {
  it("clears queue streaming chunks from the requested step onward", () => {
    store().appendStreamingChunk(0, "keep");
    store().appendStreamingChunk(3, "stale");

    store().clearRuntimeStateFromStep(2);

    expect(store().streamingChunks).toEqual({
      [getStreamingChunkKey(0)]: "keep",
    });
  });

  it("parses target kind and index from generated streaming chunk keys", () => {
    expect(parseStreamingChunkKey(getStreamingChunkKey(3))).toEqual({
      targetKind: FINAL_STEP_PHASES.QUEUE,
      targetIndex: 3,
    });
    expect(parseStreamingChunkKey("not-a-streaming-key")).toBeNull();
  });
});

describe("clearAllRuntimeState", () => {
  it("clears live context-window readings", () => {
    store().updateLiveContextWindow(0, 150000, 200000);

    store().clearAllRuntimeState();

    expect(store().liveContextWindow).toEqual({});
  });
});

describe("appendStreamingEvents", () => {
  it("collapses duplicate tool lifecycle events into one semantic event", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    store().appendStreamingEvents(0, [
      {
        type: CLI_EVENT_TYPES.FILE_READ,
        data: {
          path: "src/example.ts",
          status: OPERATION_STATUS.INITIATED,
        },
      },
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: {
          toolCallId: "read-1",
          result: { success: true, output: "contents" },
        },
      },
    ]);

    store().appendStreamingEvents(0, [
      {
        type: CLI_EVENT_TYPES.FILE_READ,
        data: {
          path: "src/example.ts",
          content: "contents",
          status: OPERATION_STATUS.COMPLETED,
          success: true,
        },
      },
    ]);

    const entry = store().liveOrderedEntries.find(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    );

    const events =
      entry && "cliOutput" in entry
        ? entry.cliOutput.structured?.events
        : undefined;
    expect(events).toHaveLength(1);
    expect(events?.[0]).toMatchObject({
      type: CLI_EVENT_TYPES.FILE_READ,
      data: {
        path: "src/example.ts",
        content: "contents",
        status: OPERATION_STATUS.COMPLETED,
        success: true,
      },
    });
  });

  it("keeps separate streaming entries for different runIndex values", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    store().appendStreamingEvents(
      0,
      [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "original run" } }],
      0,
      0
    );
    store().appendStreamingEvents(
      0,
      [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "rerun" } }],
      0,
      1
    );

    const entries = store().liveOrderedEntries.filter(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    );

    expect(entries).toHaveLength(2);
    expect(entries).toMatchObject([
      { runIndex: 0, attemptIndex: 0 },
      { runIndex: 1, attemptIndex: 0 },
    ]);
  });

  it("stamps a newly created streaming entry with its own phase", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    // An end-condition script streams before any entry exists for it. The
    // entry fabricated here is looked up by identity, and `phase` is part of
    // that identity: when it was omitted the second batch never matched the
    // first, and the step's own prompt-phase output matched instead.
    store().appendStreamingEvents(
      0,
      [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "checking" } }],
      0,
      0,
      EXECUTION_PHASES.END_CONDITION
    );
    store().appendStreamingEvents(
      0,
      [{ type: CLI_EVENT_TYPES.TEXT, data: { text: " ok" } }],
      0,
      0,
      EXECUTION_PHASES.END_CONDITION
    );

    const entries = store().liveOrderedEntries.filter(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      phase: EXECUTION_PHASES.END_CONDITION,
    });
  });

  it("does not merge prompt events into a pre-condition entry sharing the same attempt", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    // A failed pre-condition gate for step 0 leaves a CLI entry with the same
    // (target, runIndex, attemptIndex) as the prompt that follows it.
    const preConditionEntry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      phase: EXECUTION_PHASES.PRE_CONDITION,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "1 failing" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    };
    store().appendLiveEntry(preConditionEntry);

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "fixing the test" } },
    ]);

    const entries = store().liveOrderedEntries.filter(
      (item): item is OrderedCliHistoryEntry =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI
    );

    expect(entries).toHaveLength(2);
    const [preCondition, prompt] = entries;
    expect(preCondition.phase).toBe(EXECUTION_PHASES.PRE_CONDITION);
    expect(preCondition.cliOutput.structured?.events).toMatchObject([
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "1 failing" } },
    ]);
    expect(prompt.phase ?? EXECUTION_PHASES.PROMPT).toBe(
      EXECUTION_PHASES.PROMPT
    );
    expect(prompt.cliOutput.structured?.events).toMatchObject([
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "fixing the test" } },
    ]);
  });

  it("merges post-completion follow-up activity into the completed entry instead of creating a new one", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    const completedEntry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    };
    store().appendLiveEntry(completedEntry);

    // Simulate SessionActivityWatcher forwarding a follow-up typed after completion.
    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "one more thing" } },
    ]);

    const matches = store().liveOrderedEntries.filter(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    );
    expect(matches).toHaveLength(1);

    const events = (matches[0] as OrderedCliHistoryEntry).cliOutput.structured
      ?.events;
    expect(events?.map((e) => e.type)).toEqual([
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
      CLI_EVENT_TYPES.USER_STEER,
    ]);
  });

  it("appends post-completion follow-up TEXT to the response, matching what the extension persists", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done." } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    });

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "commit it" } },
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "Committed." } },
    ]);

    const entry = store().liveOrderedEntries[0] as OrderedCliHistoryEntry;
    expect(
      getStepOutputText(
        { output: entry.cliOutput },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("done.\n\nCommitted.");
  });

  it("updates the rendered history snapshot when follow-up activity arrives for a retired run", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    const completedEntry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    };
    useWorkflowStore.setState({
      liveOrderedEntries: [],
      historyOutputs: {
        orderedEntries: [completedEntry],
        promptOutputs: {},
        runMetadata: {
          runId: 1,
          startedAt: Date.now() - 1000,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      },
    });

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "one more thing" } },
    ]);

    const historyEntry = store().historyOutputs
      ?.orderedEntries[0] as OrderedCliHistoryEntry;
    expect(
      historyEntry.cliOutput.structured?.events.map((event) => event.type)
    ).toEqual([
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
      CLI_EVENT_TYPES.USER_STEER,
    ]);
    expect(
      (store().liveOrderedEntries[0] as OrderedCliHistoryEntry).cliOutput
        .structured?.events
    ).toEqual(historyEntry.cliOutput.structured?.events);
  });

  it("updates a retired run's final-step history snapshot with follow-up activity", () => {
    const completedEntry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "final" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    };
    useWorkflowStore.setState({
      liveOrderedEntries: [],
      historyOutputs: {
        orderedEntries: [completedEntry],
        promptOutputs: {},
        finalStepOutputs: {},
        runMetadata: {
          runId: 1,
          startedAt: Date.now() - 1000,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      },
    });

    store().appendFinalStepStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "follow-up" } },
    ]);

    const historyEntry = store().historyOutputs
      ?.orderedEntries[0] as OrderedCliHistoryEntry;
    expect(
      historyEntry.cliOutput.structured?.events.map((event) => event.type)
    ).toEqual([
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
      CLI_EVENT_TYPES.TEXT,
    ]);
  });

  it("inserts the follow-up divider only once across multiple resumed batches", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: { events: [], metadata: {} },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    });

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "first" } },
    ]);
    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "second" } },
    ]);

    const entry = store().liveOrderedEntries.find(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    ) as OrderedCliHistoryEntry;

    const dividerCount = entry.cliOutput.structured?.events.filter(
      (e) => e.type === CLI_EVENT_TYPES.FOLLOW_UP_RESUMED
    ).length;
    expect(dividerCount).toBe(1);
  });

  it("carries the follow-up divider onto the recorded activity entry too", () => {
    // mapOrderedHistoryEntriesToMessages renders a target from its activity
    // entries whenever any exist for that target, so a divider only the
    // aggregate CliOutput saw would never reach the projected/rendered rows
    // (see OutputRow's FOLLOW_UP_RESUMED case). The activity entry recorded
    // alongside the aggregate merge must carry the same divider.
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 0,
    });

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "one more thing" } },
    ]);

    const activityEntry = store().liveActivityEntries.find(
      (entry) =>
        entry.target.kind === FINAL_STEP_PHASES.QUEUE &&
        entry.target.stepIndex === 0
    );
    expect(activityEntry?.events?.map((e) => e.type)).toEqual([
      CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
      CLI_EVENT_TYPES.USER_STEER,
    ]);
  });

  it.each([
    ["with its own usage", { prompt: 10, completion: 5 }],
    // The step's turn surfaced only as a follow-up, so it recorded no usage.
    ["with no usage of its own", undefined],
  ])(
    "records a CONTEXT_WINDOW_SYNC marker on a completed entry %s without rendering it as a row",
    (_label, tokens) => {
      store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

      store().appendLiveEntry({
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        cliOutput: makeOutput({
          tokens,
          structured: { events: [], metadata: {} },
        }),
        timestampMs: Date.now(),
        sequence: 0,
      });

      store().appendStreamingEvents(0, [
        {
          type: CLI_EVENT_TYPES.CONTEXT_WINDOW_SYNC,
          data: { used: 4000, size: 200000 },
        },
      ]);

      const entry = store().liveOrderedEntries.find(
        (item) =>
          item.kind === OUTPUT_HISTORY_KINDS.CLI &&
          "target" in item &&
          item.target.kind === FINAL_STEP_PHASES.QUEUE &&
          item.target.stepIndex === 0
      ) as OrderedCliHistoryEntry;

      expect(getOutputContextWindow(entry.cliOutput)).toEqual({
        used: 4000,
        size: 200000,
      });
      // Recorded usage is left as recorded; no zero-token stats are invented.
      expect(entry.cliOutput.tokens).toEqual(tokens);
      expect(entry.cliOutput.structured?.events).toHaveLength(0);
    }
  );

  it("files follow-up activity after a hydrated timeline instead of onto an older slice", () => {
    // A mid-run reload hydrates the timeline: the attempt's activity slices
    // carry timeline sequences (136..140 here) while liveSequence only counts
    // ordered entries. A follow-up batch arrives without a sequence.
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const t0 = 1_000;
    const history: WorkflowOutputHistory = {
      workflowId: "wf-follow-up",
      runId: 1,
      startedAt: t0,
      executionState: EXECUTION_STATES.RUNNING,
      promptOutputs: {},
      orderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.CLI,
          target,
          runIndex: 0,
          attemptIndex: 0,
          cliOutput: makeOutput({
            isStreaming: true,
            timestampMs: t0,
            structured: {
              events: [{ type: "text", data: { text: "early" } }],
              metadata: {},
            },
          }),
          timestampMs: t0,
          sequence: 136,
        },
      ],
      activityEntries: [136, 137, 138, 139, 140].map((sequence) => ({
        timestampMs: t0 + sequence,
        sequence,
        target,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PROMPT,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events: [
          {
            type: CLI_EVENT_TYPES.TEXT,
            timestamp: t0 + sequence,
            data: { text: `early ${sequence}` },
          },
        ],
      })),
    };
    store().hydrateLiveRunHistory(history);
    expect(store().liveSequence).toBeLessThanOrEqual(140);

    const bash = {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      timestamp: t0 + 420,
      data: { command: "git status", status: "initiated", toolCallId: "T1" },
    };
    store().appendStreamingEvents(
      0,
      [bash],
      0,
      0,
      EXECUTION_PHASES.PROMPT,
      t0 + 420,
      420
    );
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target,
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({ timestampMs: t0 }),
      timestampMs: t0,
      sequence: store().liveSequence,
    });

    // SessionActivityRecorder forwards these with no phase and no sequence.
    store().appendStreamingEvents(0, [
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        timestamp: t0 + 430,
        data: { toolCallId: "T1", result: { success: true, output: "ok" } },
      },
    ]);
    store().appendStreamingEvents(0, [
      {
        type: CLI_EVENT_TYPES.TEXT,
        timestamp: t0 + 431,
        data: { text: "final words" },
      },
    ]);

    const activities = store().liveActivityEntries;
    // The hydrated slices are untouched.
    for (const sequence of [136, 137, 138, 139, 140]) {
      const slice = activities.find((entry) => entry.sequence === sequence);
      expect(slice?.events).toEqual([
        expect.objectContaining({ data: { text: `early ${sequence}` } }),
      ]);
    }
    const followUps = activities.filter((entry) => entry.sequence > 420);
    expect(followUps.flatMap((entry) => entry.events ?? [])).toEqual([
      expect.objectContaining({ type: CLI_EVENT_TYPES.FOLLOW_UP_RESUMED }),
      expect.objectContaining({ type: CLI_EVENT_TYPES.TOOL_RESULT }),
      expect.objectContaining({ data: { text: "final words" } }),
    ]);

    const bashRow = mapOrderedHistoryEntriesToMessages(
      store().liveOrderedEntries,
      activities
    ).find((message) => message.sequence === 420);
    expect(bashRow?.activityEvents).toEqual([
      expect.objectContaining({
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: expect.objectContaining({ status: OPERATION_STATUS.COMPLETED }),
      }),
    ]);
  });

  it("refreshes elapsed time when follow-up activity is merged into a completed entry", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    const startedAt = Date.now() - 5000;
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        elapsed: 5,
        timestampMs: startedAt,
        structured: { events: [], metadata: {} },
      }),
      timestampMs: startedAt,
      sequence: 0,
    });

    store().appendStreamingEvents(0, [
      { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "still here?" } },
    ]);

    const entry = store().liveOrderedEntries.find(
      (item) =>
        item.kind === OUTPUT_HISTORY_KINDS.CLI &&
        "target" in item &&
        item.target.kind === FINAL_STEP_PHASES.QUEUE &&
        item.target.stepIndex === 0
    ) as OrderedCliHistoryEntry;

    expect(entry.cliOutput.elapsed).toBeGreaterThanOrEqual(5);
  });
});

// ---------------------------------------------------------------------------
// Retry state
// ---------------------------------------------------------------------------

describe("setRetryState", () => {
  it("stores retry state for a step", () => {
    store().setRetryState(2, 1, 3);
    expect(store().retryStates[2]).toEqual({ currentRetry: 1, maxRetries: 3 });
  });
});

describe("clearRetryState", () => {
  it("removes retry state for a step", () => {
    store().setRetryState(0, 1, 3);
    store().clearRetryState(0);
    expect(store().retryStates[0]).toBeUndefined();
  });

  it("does not affect other steps", () => {
    store().setRetryState(0, 1, 3);
    store().setRetryState(1, 2, 3);
    store().clearRetryState(0);
    expect(store().retryStates[1]).toEqual({ currentRetry: 2, maxRetries: 3 });
  });
});

// ---------------------------------------------------------------------------
// appendLiveEntry (status)
// ---------------------------------------------------------------------------

describe("appendLiveEntry (status)", () => {
  it("appends status entries", () => {
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      statusMessage: {
        message: "Starting...",
        severity: "info",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      statusMessage: {
        message: "Retrying...",
        severity: "warning",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 2,
    });
    const statusEntries = store().liveOrderedEntries.filter(
      (e) =>
        e.kind === OUTPUT_HISTORY_KINDS.STATUS &&
        (e as any).target.stepIndex === 0
    );
    expect(statusEntries).toHaveLength(2);
    expect((statusEntries[0] as any).statusMessage.message).toBe("Starting...");
    expect((statusEntries[0] as any).statusMessage.severity).toBe("info");
    expect((statusEntries[1] as any).statusMessage.severity).toBe("warning");
  });

  it("does not mix entries between steps", () => {
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      statusMessage: {
        message: "step0 msg",
        severity: "info",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      statusMessage: {
        message: "step1 msg",
        severity: "info",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 2,
    });
    const step0 = store().liveOrderedEntries.filter(
      (e) =>
        e.kind === OUTPUT_HISTORY_KINDS.STATUS &&
        (e as any).target.stepIndex === 0
    );
    const step1 = store().liveOrderedEntries.filter(
      (e) =>
        e.kind === OUTPUT_HISTORY_KINDS.STATUS &&
        (e as any).target.stepIndex === 1
    );
    expect(step0).toHaveLength(1);
    expect(step1).toHaveLength(1);
  });

  it("clearLiveEntries removes all entries", () => {
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      statusMessage: {
        message: "msg1",
        severity: "info",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      statusMessage: {
        message: "msg2",
        severity: "info",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: 2,
    });
    store().clearLiveEntries();
    expect(store().liveOrderedEntries).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// loadHistoryRun
// ---------------------------------------------------------------------------

describe("loadHistoryRun", () => {
  it("stores canonical ordered history entries", () => {
    const orderedEntries: OrderedHistoryEntry[] = [
      {
        kind: OUTPUT_HISTORY_KINDS.STATUS,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        statusMessage: {
          message: "history status",
          severity: "info",
          timestamp: 110,
        },
        timestampMs: 110,
        sequence: 1,
      },
      {
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        attemptIndex: 0,
        cliOutput: makeOutput({
          structured: {
            events: [{ type: "text", data: { text: "history output" } }],
            metadata: {},
          },
          timestampMs: 120,
        }),
        timestampMs: 120,
        sequence: 2,
      },
    ];
    const history: WorkflowOutputHistory = {
      workflowId: "wf-history",
      runId: 3,
      startedAt: 100,
      completedAt: 150,
      executionState: EXECUTION_STATES.COMPLETED,
      promptOutputs: {},
      orderedEntries,
    };

    store().loadHistoryRun(history);

    expect(store().historyOutputs?.orderedEntries).toEqual(orderedEntries);
    expect(store().historyOutputs?.promptOutputs).toEqual({});
  });
});

describe("hydrateLiveRunHistory", () => {
  it("seeds the complete live timeline and overlays a matching buffered attempt", () => {
    const persistedEntry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "persisted" } }],
          metadata: {},
        },
      }),
      timestampMs: 120,
      sequence: 4,
    };
    const history: WorkflowOutputHistory = {
      workflowId: "wf-live-history",
      runId: 3,
      startedAt: 100,
      executionState: EXECUTION_STATES.RUNNING,
      promptOutputs: {
        0: {
          workspaceSnapshot: {
            capturedAt: 125,
            strategy: "filesystem",
            changedFiles: [],
          },
          undoRecord: {
            appliedAt: 130,
            restoredFiles: ["src/example.ts"],
            redoInstructions: [],
          },
        },
      },
      orderedEntries: [persistedEntry],
    };

    store().hydrateLiveRunHistory(history);

    expect(store().historyOutputs).toBeNull();
    expect(store().liveOrderedEntries).toEqual([persistedEntry]);
    expect(store().liveSequence).toBe(5);
    expect(store().workspaceSnapshots[0]).toEqual({
      capturedAt: 125,
      strategy: "filesystem",
      changedFiles: [],
    });
    expect(store().undoRecords["queue-0"]?.appliedAt).toBe(130);

    store().appendLiveEntry({
      ...persistedEntry,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "buffered replacement" } }],
          metadata: {},
        },
      }),
      timestampMs: 140,
      sequence: store().liveSequence,
    });

    expect(store().liveOrderedEntries).toHaveLength(1);
    expect(
      getStepOutputText(
        {
          output: (store().liveOrderedEntries[0] as OrderedCliHistoryEntry)
            .cliOutput,
        },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("buffered replacement");
    expect(store().liveOrderedEntries[0]?.sequence).toBe(4);
    expect(store().liveSequence).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Snapshot replay structural sharing
// ---------------------------------------------------------------------------

describe("snapshot replay structural sharing", () => {
  it("preserves the steps array identity when a replayed loadWorkflow delivers identical steps", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [
        makePrompt({ prompt: "Step 1" }),
        makePrompt({ prompt: "Step 2" }),
      ],
    });
    const firstSteps = store().steps;

    // Same content, freshly parsed objects — as a RUN_VIEW_LOADED replay sends.
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [
        makePrompt({ prompt: "Step 1" }),
        makePrompt({ prompt: "Step 2" }),
      ],
    });

    expect(store().steps).toBe(firstSteps);
  });

  it("reuses unchanged step objects when only one step changed", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [
        makePrompt({ prompt: "Step 1" }),
        makePrompt({ prompt: "Step 2" }),
      ],
    });
    const firstSteps = store().steps;

    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [
        makePrompt({ prompt: "Step 1" }),
        makePrompt({ prompt: "Step 2 (edited)" }),
      ],
    });

    expect(store().steps).not.toBe(firstSteps);
    expect(store().steps[0]).toBe(firstSteps[0]);
    expect((store().steps[1] as any).prompt).toBe("Step 2 (edited)");
  });

  it("keeps live output and runtime state on a preserveLiveOutput replay", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({ timestampMs: 100 }),
      timestampMs: 100,
      sequence: 1,
    });
    const entries = store().liveOrderedEntries;
    expect(entries).toHaveLength(1);
    const sequence = store().liveSequence;

    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt()],
      preserveLiveOutput: true,
    });

    expect(store().liveOrderedEntries).toBe(entries);
    expect(store().liveSequence).toBe(sequence);
  });

  it("still clears live output on a load without preserveLiveOutput", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({ timestampMs: 100 }),
      timestampMs: 100,
      sequence: 1,
    });

    store().loadWorkflow({ fileName: "other.yaml", steps: [makePrompt()] });

    expect(store().liveOrderedEntries).toEqual([]);
    expect(store().liveSequence).toBe(0);
  });

  it("preserves liveOrderedEntries identity when hydrateLiveRunHistory re-delivers the same timeline", () => {
    const makeHistory = (): WorkflowOutputHistory => ({
      workflowId: "wf-rehydrate",
      runId: 3,
      startedAt: 100,
      executionState: EXECUTION_STATES.RUNNING,
      promptOutputs: {},
      orderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.CLI,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          cliOutput: makeOutput({
            structured: {
              events: [{ type: "text", data: { text: "persisted" } }],
              metadata: {},
            },
            timestampMs: 120,
          }),
          timestampMs: 120,
          sequence: 4,
        },
      ],
    });

    store().hydrateLiveRunHistory(makeHistory());
    const entries = store().liveOrderedEntries;
    expect(entries).toHaveLength(1);

    store().hydrateLiveRunHistory(makeHistory());

    expect(store().liveOrderedEntries).toBe(entries);
  });

  it("preserves historyOutputs identity when loadHistoryRun re-delivers the same run", () => {
    const makeHistory = (): WorkflowOutputHistory => ({
      workflowId: "wf-history-replay",
      runId: 3,
      startedAt: 100,
      completedAt: 150,
      executionState: EXECUTION_STATES.COMPLETED,
      promptOutputs: {},
      orderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.CLI,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          attemptIndex: 0,
          cliOutput: makeOutput({
            structured: {
              events: [{ type: "text", data: { text: "done" } }],
              metadata: {},
            },
            timestampMs: 120,
          }),
          timestampMs: 120,
          sequence: 2,
        },
      ],
    });

    store().loadHistoryRun(makeHistory());
    const historyOutputs = store().historyOutputs;
    expect(historyOutputs).not.toBeNull();

    store().loadHistoryRun(makeHistory());

    expect(store().historyOutputs).toBe(historyOutputs);
  });
});

// ---------------------------------------------------------------------------
// Computed selectors
// ---------------------------------------------------------------------------

describe("getCurrentPrompt", () => {
  it("returns the prompt at currentStep", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [
        makePrompt({ prompt: "first" }),
        makePrompt({ prompt: "second" }),
      ],
    });
    store().setCurrentStep(1);
    expect((store().getCurrentPrompt() as any)?.prompt).toBe("second");
  });

  it("returns null when prompts are empty", () => {
    expect(store().getCurrentPrompt()).toBeNull();
  });
});

describe("getPromptByIndex", () => {
  it("returns prompt at given index", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt({ prompt: "zero" }), makePrompt({ prompt: "one" })],
    });
    expect((store().getPromptByIndex(1) as any)?.prompt).toBe("one");
  });

  it("returns null for out-of-range index", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    expect(store().getPromptByIndex(99)).toBeNull();
  });
});

describe("getCompletedCount", () => {
  it("counts only completed prompts", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt(), makePrompt(), makePrompt()],
      results: [
        { status: STEP_STATUS.COMPLETED },
        { status: STEP_STATUS.COMPLETED },
        { status: STEP_STATUS.PENDING },
      ],
    });
    expect(store().getCompletedCount()).toBe(2);
  });
});

describe("isWorkflowRunning / isWorkflowActive / isWorkflowPaused / isWorkflowIdle / isWorkflowComplete", () => {
  it("reflects execution state correctly", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });

    expect(store().isWorkflowIdle()).toBe(true);
    expect(store().isWorkflowRunning()).toBe(false);
    expect(store().isWorkflowActive()).toBe(false);

    store().setExecutionState(EXECUTION_STATES.RUNNING);
    expect(store().isWorkflowRunning()).toBe(true);
    expect(store().isWorkflowActive()).toBe(true);
    expect(store().isWorkflowIdle()).toBe(false);

    store().setExecutionState(EXECUTION_STATES.PAUSING);
    expect(store().isWorkflowRunning()).toBe(true);
    expect(store().isWorkflowActive()).toBe(true);

    store().setExecutionState(EXECUTION_STATES.PAUSED);
    expect(store().isWorkflowPaused()).toBe(true);
    expect(store().isWorkflowRunning()).toBe(false);
    expect(store().isWorkflowActive()).toBe(true);

    store().setExecutionState(EXECUTION_STATES.COMPLETED);
    expect(store().isWorkflowComplete()).toBe(true);
    expect(store().isWorkflowActive()).toBe(false);
  });
});

describe("isStepFailed", () => {
  it("returns true for a failed step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().setStepStatus(0, STEP_STATUS.FAILED);
    expect(store().isStepFailed(0)).toBe(true);
  });

  it("returns false for non-failed step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    expect(store().isStepFailed(0)).toBe(false);
  });
});

describe("getLatestOutput", () => {
  it("returns last output for a step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "first" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    expect(
      getStepOutputText(
        { output: store().getLatestOutput(0) },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("first");
  });

  it("returns null when no outputs", () => {
    expect(store().getLatestOutput(99)).toBeNull();
  });

  it("ignores a later end-condition entry for the same step", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput({
        structured: {
          events: [{ type: "text", data: { text: "ai output" } }],
          metadata: {},
        },
      }),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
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
    expect(
      getStepOutputText(
        { output: store().getLatestOutput(0) },
        StepOutputTextMode.TRANSCRIPT
      )
    ).toBe("ai output");
  });
});

// ---------------------------------------------------------------------------
// resetWorkflow
// ---------------------------------------------------------------------------

describe("resetWorkflow", () => {
  it("clears all state back to initial values", () => {
    store().loadWorkflow({
      fileName: "wf.yaml",
      workflowName: "Test",
      steps: [makePrompt()],
    });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      attemptIndex: 0,
      cliOutput: makeOutput(),
      timestampMs: Date.now(),
      sequence: 1,
    });
    store().setRetryState(0, 1, 3);

    store().resetWorkflow();

    expect(store().fileName).toBeNull();
    expect(store().workflowName).toBeNull();
    expect(store().steps).toHaveLength(0);
    expect(store().liveOrderedEntries).toEqual([]);
    expect(store().retryStates).toEqual({});
    expect(store().executionState).toBe(EXECUTION_STATES.IDLE);
  });
});

// ---------------------------------------------------------------------------
// Live rehydration idempotence
// ---------------------------------------------------------------------------

describe("hydrateLiveRunHistory activity reconciliation", () => {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;

  function makeStreamedEvents() {
    return [
      {
        type: CLI_EVENT_TYPES.TEXT,
        timestamp: 200,
        data: { text: "I'll run the test suite." },
      },
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        timestamp: 201,
        data: { command: "npm test" },
      },
    ];
  }

  /** The durable timeline the run has written so far, as the snapshot replays it. */
  function makeHistory(): WorkflowOutputHistory {
    return {
      workflowId: "wf-live-dup",
      runId: 21,
      startedAt: 100,
      executionState: EXECUTION_STATES.RUNNING,
      promptOutputs: {},
      orderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.CLI,
          target,
          runIndex: 0,
          attemptIndex: 0,
          cliOutput: makeOutput({ isStreaming: true, timestampMs: 150 }),
          timestampMs: 150,
          sequence: 3,
        },
      ],
      activityEntries: [
        {
          timestampMs: 200,
          // Same sequence the live push carried: both describe timeline event 5.
          sequence: 5,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: makeStreamedEvents(),
        },
      ],
    };
  }

  function structuredEventCount(): number {
    return store()
      .liveActivityEntries.filter(
        (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED
      )
      .reduce((total, entry) => total + (entry.events?.length ?? 0), 0);
  }

  it("does not re-append a streamed batch the durable timeline already holds", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    // Live push of timeline event 5, exactly as publishStreamingFlush sends it.
    store().appendStreamingEvents(
      0,
      makeStreamedEvents(),
      0,
      0,
      undefined,
      200,
      5
    );
    expect(structuredEventCount()).toBe(2);

    store().hydrateLiveRunHistory(makeHistory());
    expect(structuredEventCount()).toBe(2);

    // A second snapshot while the same run is still executing.
    store().hydrateLiveRunHistory(makeHistory());
    expect(structuredEventCount()).toBe(2);
  });

  it("keeps a reconnect's buffered-output replay out of the activity batches", () => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendStreamingEvents(
      0,
      makeStreamedEvents(),
      0,
      0,
      undefined,
      200,
      5
    );
    store().hydrateLiveRunHistory(makeHistory());

    // `OutputCaptureBuffer.replayTo` overlays the in-flight attempt as one
    // streaming aggregate, exactly as the CLI_OUTPUT handler files it.
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target,
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: makeOutput({
        isStreaming: true,
        timestampMs: 150,
        structured: { events: makeStreamedEvents(), metadata: {} },
      }),
      timestampMs: 150,
      sequence: store().liveSequence,
    });

    expect(structuredEventCount()).toBe(2);
    const liveEntry = store().liveOrderedEntries.find(
      (entry): entry is OrderedCliHistoryEntry =>
        entry.kind === OUTPUT_HISTORY_KINDS.CLI
    );
    expect(liveEntry?.cliOutput.structured?.events).toHaveLength(2);
  });

  it("does not re-append a status the durable timeline already holds", () => {
    const statusActivity = {
      timestampMs: 180,
      // The durable copy carries the timeline sequence; the live one below is
      // stamped with the webview's own liveSequence, so the two never match.
      sequence: 4,
      target,
      runIndex: 0,
      attemptIndex: 0,
      kind: OUTPUT_ACTIVITY_KINDS.STATUS,
      text: "preCondition output is unavailable.",
      severity: "warning" as const,
    };
    const historyWithStatus = (): WorkflowOutputHistory => ({
      ...makeHistory(),
      activityEntries: [statusActivity],
    });

    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target,
      statusMessage: {
        message: statusActivity.text,
        severity: "warning",
        timestamp: 180,
      },
      timestampMs: 180,
      sequence: store().liveSequence,
    });

    const statusCount = () =>
      store().liveActivityEntries.filter(
        (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STATUS
      ).length;
    expect(statusCount()).toBe(1);

    store().hydrateLiveRunHistory(historyWithStatus());
    expect(statusCount()).toBe(1);

    store().hydrateLiveRunHistory(historyWithStatus());
    expect(statusCount()).toBe(1);
  });

  it("does not append a live status that arrives after the timeline already holding it", () => {
    // A reconnecting hosted client loads the run's timeline, then still
    // receives the same status live: one status, two deliveries.
    const durableStatus = {
      timestampMs: 180,
      sequence: 4,
      target,
      runIndex: 0,
      attemptIndex: 0,
      kind: OUTPUT_ACTIVITY_KINDS.STATUS,
      text: "Retrying Prompt 1 (Attempt 1/2): fix it",
      severity: "warning" as const,
    };
    const liveStatus = (timestamp: number) => ({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target,
      statusMessage: {
        message: durableStatus.text,
        severity: "warning" as const,
        timestamp,
      },
      timestampMs: timestamp,
      sequence: store().liveSequence,
    });
    const statusTexts = () =>
      store()
        .liveActivityEntries.filter(
          (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STATUS
        )
        .map((entry) => entry.text);

    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
    store().hydrateLiveRunHistory({
      ...makeHistory(),
      activityEntries: [durableStatus],
    });
    expect(statusTexts()).toEqual([durableStatus.text]);

    store().appendLiveEntry(liveStatus(180));
    expect(statusTexts()).toEqual([durableStatus.text]);

    // The same text raised again later is a new status and still shows as
    // its own row, even when its live sequence equals the durable one's.
    store().appendLiveEntry(liveStatus(900));
    expect(statusTexts()).toEqual([durableStatus.text, durableStatus.text]);
  });
});

describe("status attempts when the same status arrives twice", () => {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
  const attempt = { runIndex: 1, attemptIndex: 2 };
  const message = "Retrying attempt 1/1";

  const liveStatus = (named: OptionalOutputAttempt) => ({
    kind: OUTPUT_HISTORY_KINDS.STATUS,
    target,
    ...named,
    statusMessage: { message, severity: "warning" as const, timestamp: 180 },
    timestampMs: 180,
    sequence: store().liveSequence,
  });

  const history = (named: OptionalOutputAttempt): WorkflowOutputHistory => ({
    workflowId: "workflow",
    runId: 1,
    startedAt: 0,
    executionState: EXECUTION_STATES.RUNNING,
    promptOutputs: {},
    orderedEntries: [{ ...liveStatus(named), sequence: 4 }],
    activityEntries: [
      {
        kind: OUTPUT_ACTIVITY_KINDS.STATUS,
        target,
        ...named,
        text: message,
        severity: "warning",
        timestampMs: 180,
        sequence: 4,
      },
    ],
  });

  const statuses = () => ({
    ordered: store()
      .liveOrderedEntries.filter(
        (entry) => entry.kind === OUTPUT_HISTORY_KINDS.STATUS
      )
      .map((entry) => entry.attemptIndex),
    activity: store()
      .liveActivityEntries.filter(
        (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STATUS
      )
      .map((entry) => entry.attemptIndex),
  });

  beforeEach(() => {
    store().loadWorkflow({ fileName: "wf.yaml", steps: [makePrompt()] });
  });

  it.each([
    ["live", attempt, {}],
    ["durable", {}, attempt],
  ])(
    "keeps one copy, with its attempt, when only the %s one names it",
    (_side, live, durable) => {
      store().appendLiveEntry(liveStatus(live));
      store().hydrateLiveRunHistory(history(durable));

      expect(statuses()).toEqual({ ordered: [2], activity: [2] });
    }
  );

  it.each([
    ["live", attempt, {}],
    ["durable", {}, attempt],
  ])(
    "drops a late live delivery when only the %s copy names the attempt",
    (_side, live, durable) => {
      store().hydrateLiveRunHistory(history(durable));
      store().appendLiveEntry(liveStatus(live));

      expect(statuses().ordered).toHaveLength(1);
      expect(statuses().activity).toHaveLength(1);
    }
  );

  it("keeps the same text from two different attempts apart", () => {
    store().appendLiveEntry(liveStatus(attempt));
    store().hydrateLiveRunHistory(history({ runIndex: 1, attemptIndex: 1 }));

    // Sorted by time, then sequence: the live copy first.
    expect(statuses().activity).toEqual([2, 1]);
  });

  it("invents no attempt for a live status without one", () => {
    store().appendLiveEntry(liveStatus({}));

    expect(store().liveActivityEntries[0]).not.toHaveProperty("attemptIndex");
  });
});
