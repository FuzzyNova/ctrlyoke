import * as assert from "assert";
import { suite, test } from "mocha";
import {
  OutputCaptureBuffer,
  type OutputCaptureCallbacks,
  type PromptStartData,
  type PromptCompleteData,
  type TargetAttemptCompleteData,
} from "../../core/OutputCaptureBuffer";
import { EXECUTION_STATES } from "../../types/CtrlYokeTypes";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
} from "../../types/DashboardConstants";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import type { CliEvent, CliOutput } from "../../types/WebviewMessageTypes";
import type { PromptStep } from "../../types/CtrlYokeTypes";

// ─── Test helpers ────────────────────────────────────────────────────────────

const DASHBOARD_SINK_METHODS = {
  UPDATE_CLI_OUTPUT: "updateCliOutput",
  UPDATE_CLI_STREAMING_CHUNK: "updateCliStreamingChunk",
  UPDATE_CLI_STREAMING_EVENTS: "updateCliStreamingEvents",
  UPDATE_RETRY_ATTEMPT: "updateRetryAttempt",
} as const;

/**
 * An in-flight attempt replays as one streaming aggregate. A streaming delta
 * here would carry no timeline sequence, so the dashboard would record it as a
 * second copy of every batch the run-view snapshot already delivered.
 */
function assertNoStreamingDeltaReplay(
  calls: Array<{ method: string; args: any[] }>
): void {
  assert.deepStrictEqual(
    calls
      .filter(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_STREAMING_CHUNK ||
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_STREAMING_EVENTS
      )
      .map((c) => c.method),
    []
  );
}

function getReplayedStreamingOutput(
  calls: Array<{ method: string; args: any[] }>
): CliOutput | undefined {
  return calls.find(
    (c) =>
      c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
      c.args[1]?.isStreaming
  )?.args[1];
}

function makeCallbacks(overrides?: Partial<OutputCaptureCallbacks>): {
  callbacks: OutputCaptureCallbacks;
  promptStarts: PromptStartData[];
  promptCompletes: PromptCompleteData[];
  attemptEvents: string[];
  statusMessages: Array<{
    stepIndex: number;
    message: string;
    severity: string;
  }>;
} {
  const promptStarts: PromptStartData[] = [];
  const promptCompletes: PromptCompleteData[] = [];
  const attemptEvents: string[] = [];
  const describeTarget = (target: OutputExecutionTarget): string =>
    target.kind === FINAL_STEP_PHASES.QUEUE
      ? `queue:${target.stepIndex}`
      : `final:${target.loopIndex}`;
  const statusMessages: Array<{
    stepIndex: number;
    message: string;
    severity: string;
  }> = [];

  const callbacks: OutputCaptureCallbacks = {
    onPromptStart: (data) => promptStarts.push(data),
    onPromptComplete: (data) => promptCompletes.push(data),
    onTargetAttemptStart: ({ target, attemptIndex }) =>
      attemptEvents.push(`start ${describeTarget(target)} #${attemptIndex}`),
    onTargetAttemptComplete: ({ target, stats }) =>
      attemptEvents.push(
        `complete ${describeTarget(target)} ${stats.elapsed ?? "-"}s`
      ),
    onStatusMessage: (stepIndex, message, severity) =>
      statusMessages.push({ stepIndex, message, severity }),
    getWorkflowStep: () => undefined,
    getParallelGroupId: () => undefined,
    getTotalSteps: () => 3,
    ...overrides,
  };
  return {
    callbacks,
    promptStarts,
    promptCompletes,
    attemptEvents,
    statusMessages,
  };
}

/** Minimal mock dashboard sink that records calls. */
function makeDashboardSink(): {
  sink: IDashboardSink & {
    updateStatusMessage: (
      stepIndex: number,
      message: string,
      severity?: string
    ) => void;
  };
  calls: Array<{ method: string; args: any[] }>;
} {
  const calls: Array<{ method: string; args: any[] }> = [];
  const handler: ProxyHandler<object> = {
    get(_target, prop) {
      return (...args: any[]) => {
        calls.push({ method: String(prop), args });
      };
    },
  };
  return {
    sink: new Proxy({}, handler) as any,
    calls,
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

suite("OutputCaptureBuffer", () => {
  test("reports each attempt's start and completion for queue steps and finalStep passes", () => {
    const { callbacks, attemptEvents } = makeCallbacks();
    const buffer = new OutputCaptureBuffer("tag", callbacks);

    buffer.captureOutputInit(1, "p", undefined, undefined, "/w", 1, 0, false);
    buffer.captureOutputInit(1, "p", "claude -p", false, "/w", 1, 0, false);
    buffer.captureCompletedOutput(1, { attemptIndex: 0, elapsed: 3 });
    // A retry of the same finalStep pass is a new attempt of the same target.
    for (const attemptIndex of [0, 1]) {
      buffer.captureFinalStepOutputInit(
        0,
        "f",
        undefined,
        undefined,
        "/w",
        2,
        attemptIndex,
        false
      );
      buffer.captureFinalStepOutputInit(
        0,
        "f",
        "codex exec",
        false,
        "/w",
        2,
        attemptIndex,
        false
      );
      buffer.captureFinalStepCompletedOutput(0, {
        attemptIndex,
        elapsed: 10 + attemptIndex,
      });
    }

    assert.deepStrictEqual(attemptEvents, [
      "start queue:1 #0",
      "complete queue:1 3s",
      "start final:0 #0",
      "complete final:0 10s",
      "start final:0 #1",
      "complete final:0 11s",
    ]);
  });

  test("carries a finalStep attempt's stats on its completion", () => {
    const completions: TargetAttemptCompleteData[] = [];
    const { callbacks, promptCompletes } = makeCallbacks({
      onTargetAttemptComplete: (data) => completions.push(data),
    });
    const buffer = new OutputCaptureBuffer("tag", callbacks);

    buffer.captureFinalStepCompletedOutput(2, {
      elapsed: 12,
      tokens: { prompt: 7, completion: 2 },
      structured: { metadata: { sessionId: "s-final", harness: "codex-cli" } },
    });

    assert.deepStrictEqual(completions, [
      {
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 2 },
        stats: {
          tokens: { prompt: 7, completion: 2 },
          sessionId: "s-final",
          harness: "codex-cli",
          elapsed: 12,
        },
      },
    ]);
    // onPromptComplete stays queue-only; its per-step tallies key on stepIndex.
    assert.strictEqual(promptCompletes.length, 0);
  });

  test("includes the command working directory in prompt-start data", () => {
    const { callbacks, promptStarts } = makeCallbacks();
    const buffer = new OutputCaptureBuffer("tag", callbacks);

    buffer.captureOutputInit(
      0,
      "prompt",
      "codex exec",
      false,
      "/workspace/worktree",
      100,
      0,
      false
    );

    assert.strictEqual(promptStarts[0].cliCommand, "codex exec");
    assert.strictEqual(promptStarts[0].workingDirectory, "/workspace/worktree");
  });

  suite("construction", () => {
    test("should create with default empty buffers", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("test-tag", callbacks);
      assert.strictEqual(buffer.stepBufferSize, 0);
      assert.strictEqual(buffer.finalStepBufferSize, 0);
    });
  });

  suite("captureOutputInit", () => {
    test("should store initialization data and fire onPromptStart", () => {
      const { callbacks, promptStarts } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "Do something",
        "copilot --prompt",
        undefined,
        "/ws",
        1000,
        0,
        false
      );

      assert.strictEqual(buffer.stepBufferSize, 1);
      assert.strictEqual(promptStarts.length, 1);
      assert.strictEqual(promptStarts[0].stepIndex, 0);
      assert.strictEqual(promptStarts[0].promptText, "Do something");
      assert.strictEqual(promptStarts[0].cliCommand, "copilot --prompt");
      assert.strictEqual(promptStarts[0].attemptIndex, 0);
      assert.strictEqual(promptStarts[0].totalSteps, 3);
    });

    test("should preserve accumulated text/events across double-init (cliCommand update)", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      // First init (cliCommand undefined)
      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        "/ws",
        1000,
        0,
        false
      );
      // Accumulate some data
      buffer.captureChunk(0, "partial response");
      buffer.captureEvents(0, [{ type: "tool_call" } as unknown as CliEvent]);
      // Second init (cliCommand populated)
      buffer.captureOutputInit(
        0,
        "prompt",
        "copilot --prompt foo",
        undefined,
        "/ws",
        1000,
        0,
        false
      );

      // Verify accumulated text was preserved
      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      const streamingOutput = calls.find(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          c.args[0] === 0 &&
          c.args[1]?.isStreaming
      );
      assert.ok(streamingOutput, "should have streaming output");
      assert.strictEqual(
        streamingOutput!.args[1].cliCommand,
        "copilot --prompt foo"
      );
      assert.deepStrictEqual(
        (streamingOutput!.args[1] as CliOutput).structured?.events,
        [
          { type: "tool_call", data: {} },
          { type: CLI_EVENT_TYPES.TEXT, data: { text: "partial response" } },
        ]
      );
      assertNoStreamingDeltaReplay(calls);
      const events = buffer.getBufferedOutput(0)?.structured?.events ?? [];
      assert.deepStrictEqual(
        events.map((event) => event.type),
        ["tool_call", CLI_EVENT_TYPES.TEXT]
      );
    });

    test("should reset accumulated output for a new attempt or run", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const init = (attemptIndex: number, runIndex: number): void =>
        buffer.captureOutputInit(
          0,
          "prompt",
          undefined,
          undefined,
          undefined,
          100,
          attemptIndex,
          false,
          runIndex
        );

      init(0, 0);
      buffer.captureChunk(0, "old attempt");
      buffer.captureEvents(0, [{ type: "tool_call" } as unknown as CliEvent]);
      init(1, 0);
      assert.strictEqual(
        buffer.getBufferedOutput(0)?.structured?.events.length ?? 0,
        0
      );

      buffer.captureChunk(0, "old run");
      buffer.captureEvents(0, [{ type: "tool_result" } as unknown as CliEvent]);
      init(1, 1);
      assert.strictEqual(
        buffer.getBufferedOutput(0)?.structured?.events.length ?? 0,
        0
      );
    });

    test("should fire onPromptStart with correct totalSteps from callback", () => {
      const { callbacks, promptStarts } = makeCallbacks({
        getTotalSteps: () => 7,
      });
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      buffer.captureOutputInit(
        2,
        "step 3",
        undefined,
        undefined,
        undefined,
        500,
        0,
        undefined
      );
      assert.strictEqual(promptStarts[0].totalSteps, 7);
    });
  });

  suite("captureChunk", () => {
    test("should accumulate text chunks for a step", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureChunk(0, "hello ");
      buffer.captureChunk(0, "world");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      assert.deepStrictEqual(
        getReplayedStreamingOutput(calls)?.structured?.events,
        [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "hello world" } }]
      );
      assertNoStreamingDeltaReplay(calls);
    });

    test("should be a no-op if step was never initialized", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      // No init for step 5
      buffer.captureChunk(5, "orphan data");
      assert.strictEqual(buffer.stepBufferSize, 0);
    });
  });

  suite("captureEvents", () => {
    test("should accumulate events for a step", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      const event1 = { type: "tool_call", name: "bash" } as unknown as CliEvent;
      const event2 = {
        type: "tool_result",
        name: "bash",
      } as unknown as CliEvent;
      buffer.captureEvents(0, [event1]);
      buffer.captureEvents(0, [event2]);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      assert.deepStrictEqual(
        getReplayedStreamingOutput(calls)?.structured?.events,
        [
          { ...event1, data: {} },
          { ...event2, data: {} },
        ]
      );
      assertNoStreamingDeltaReplay(calls);
    });

    test("should be a no-op if step was never initialized", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      buffer.captureEvents(99, [{ type: "tool_call" } as unknown as CliEvent]);
      assert.strictEqual(buffer.stepBufferSize, 0);
    });
  });

  suite("captureContextWindow", () => {
    test("should replay the latest reading alongside the streaming buffer", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureContextWindow(0, 1000, 200000);
      buffer.captureContextWindow(0, 1500, 200000);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      const contextWindowCalls = calls.filter(
        (c) => c.method === "updateContextWindow"
      );
      assert.strictEqual(contextWindowCalls.length, 1);
      assert.deepStrictEqual(contextWindowCalls[0].args, [0, 1500, 200000]);
    });

    test("should not replay a reading for a step that already completed", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureContextWindow(0, 1000, 200000);
      buffer.captureCompletedOutput(0, { response: "done" });

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      assert.strictEqual(
        calls.some((c) => c.method === "updateContextWindow"),
        false
      );
    });

    test("should not replay a reading once cleared", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureContextWindow(0, 1000, 200000);
      buffer.clear();

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );
      assert.strictEqual(
        calls.some((c) => c.method === "updateContextWindow"),
        false
      );
    });
  });

  suite("getBufferedOutput", () => {
    test("should materialize in-flight output for stop persistence", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const event = {
        type: "text",
        data: { text: "structured partial" },
      } as unknown as CliEvent;

      buffer.captureOutputInit(
        0,
        "prompt",
        "codex exec",
        undefined,
        "/workspace",
        100,
        0,
        false
      );
      buffer.captureChunk(0, "partial text");
      buffer.captureEvents(0, [event]);

      const output = buffer.getBufferedOutput(0);

      assert.ok(output);
      assert.strictEqual(output.isStreaming, false);
      assert.strictEqual(output.cliCommand, "codex exec");
      assert.strictEqual(output.workingDirectory, "/workspace");
      assert.strictEqual(output.timestampMs, 100);
      assert.deepStrictEqual(output.structured?.events, [event]);
    });
  });

  suite("captureCompletedOutput", () => {
    test("should store final output and fire onPromptComplete", () => {
      const { callbacks, promptCompletes } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "prompt",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureCompletedOutput(0, {
        response: "done",
        tokens: { prompt: 100, completion: 50 },
        elapsed: 2.5,
        structured: {
          metadata: { sessionId: "sess-1", harness: "copilot-cli" },
        },
      });

      assert.strictEqual(
        buffer.stepBufferSize,
        0,
        "streaming buffer should be cleared"
      );
      assert.strictEqual(promptCompletes.length, 1);
      assert.strictEqual(promptCompletes[0].stepIndex, 0);
      assert.strictEqual(promptCompletes[0].tokens?.prompt, 100);
      assert.strictEqual(promptCompletes[0].sessionId, "sess-1");
      assert.strictEqual(promptCompletes[0].harness, "copilot-cli");
      assert.strictEqual(promptCompletes[0].elapsed, 2.5);
    });

    test("should accumulate multiple attempts for retries", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureCompletedOutput(0, {
        response: "attempt 0",
        attemptIndex: 0,
      });
      buffer.captureCompletedOutput(0, {
        response: "attempt 1",
        attemptIndex: 1,
      });

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );
      const outputCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT
      );
      assert.strictEqual(outputCalls.length, 2, "should replay both attempts");
    });

    // Regression: `CliOutput` no longer carries the prompt, so a replay that
    // forwards only the output leaves every replayed attempt without its
    // prompt row after a workflow switch.
    test("replays each attempt's prompt alongside its in-flight and completed output", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const init = (stepIndex: number, prompt: string) =>
        buffer.captureOutputInit(
          stepIndex,
          prompt,
          undefined,
          undefined,
          "/repo",
          1000,
          0,
          undefined
        );

      init(0, "First prompt");
      buffer.captureCompletedOutput(0, { elapsed: 1, attemptIndex: 0 });
      init(1, "Second prompt");
      buffer.captureFinalStepOutputInit(
        0,
        "Final prompt",
        undefined,
        undefined,
        "/repo",
        2000,
        0,
        undefined
      );
      buffer.captureFinalStepCompletedOutput(0, {
        elapsed: 1,
        attemptIndex: 0,
      });
      buffer.captureFinalStepOutputInit(
        1,
        "Next pass prompt",
        undefined,
        undefined,
        "/repo",
        3000,
        0,
        undefined
      );

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 1 },
        { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
        "tag"
      );

      const promptsByCall = calls
        .filter(
          (c) =>
            c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT ||
            c.method === "updateFinalStepOutput"
        )
        .map((c) => `${c.method}:${c.args[0]}:${c.args[3]}`);
      assert.deepStrictEqual(promptsByCall, [
        "updateCliOutput:0:First prompt",
        "updateFinalStepOutput:0:Final prompt",
        "updateCliOutput:1:Second prompt",
        "updateFinalStepOutput:1:Next pass prompt",
      ]);
    });

    test("replays the effective retryState recorded by the runtime", () => {
      const promptStep: Partial<PromptStep> = {
        endCondition: { maxRetries: 3 } as any,
      };
      const { callbacks } = makeCallbacks({
        getWorkflowStep: () => promptStep as PromptStep,
      });
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureCompletedOutput(0, { response: "r0", attemptIndex: 0 });
      buffer.captureRetryState(0, 1, -1);
      buffer.captureCompletedOutput(0, { response: "r1", attemptIndex: 1 });

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );
      const retryCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_RETRY_ATTEMPT
      );
      assert.ok(retryCalls.length > 0, "should replay retry state");
      assert.strictEqual(retryCalls[0].args[1], 1); // currentRetry
      assert.strictEqual(retryCalls[0].args[2], -1); // effective maxRetries
    });

    test("should remove step from streaming buffer after completion", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "p",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      assert.strictEqual(buffer.stepBufferSize, 1);

      buffer.captureCompletedOutput(0, { response: "done" });
      assert.strictEqual(buffer.stepBufferSize, 0);
    });
  });

  suite("finalStep capture", () => {
    test("should preserve accumulation only for the same attempt and run", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const init = (attemptIndex: number, runIndex: number): void =>
        buffer.captureFinalStepOutputInit(
          0,
          "final prompt",
          undefined,
          undefined,
          undefined,
          100,
          attemptIndex,
          false,
          runIndex
        );

      init(0, 0);
      buffer.captureFinalStepChunk(0, "same attempt");
      buffer.captureFinalStepEvents(0, [
        { type: "tool_call" } as unknown as CliEvent,
      ]);
      init(0, 0);
      assert.strictEqual(
        buffer.getFinalStepBufferedOutput(0)?.structured?.events.length,
        2
      );
      assert.strictEqual(
        buffer.getFinalStepBufferedOutput(0)?.structured?.events.length,
        2
      );

      init(1, 0);
      assert.strictEqual(
        buffer.getFinalStepBufferedOutput(0)?.structured?.events.length ?? 0,
        0
      );

      buffer.captureFinalStepChunk(0, "old run");
      buffer.captureFinalStepEvents(0, [
        { type: "tool_result" } as unknown as CliEvent,
      ]);
      init(1, 1);
      assert.strictEqual(
        buffer.getFinalStepBufferedOutput(0)?.structured?.events.length ?? 0,
        0
      );
    });

    test("should buffer finalStep init and chunks", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureFinalStepOutputInit(
        0,
        "final q",
        "cmd",
        undefined,
        "/ws",
        999,
        0,
        false
      );
      buffer.captureFinalStepChunk(0, "response chunk");

      assert.strictEqual(buffer.finalStepBufferSize, 1);
    });

    test("should accumulate finalStep events", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureFinalStepOutputInit(
        0,
        "q",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureFinalStepEvents(0, [
        { type: "tool_call" } as unknown as CliEvent,
      ]);
      buffer.captureFinalStepEvents(0, [
        { type: "tool_result" } as unknown as CliEvent,
      ]);

      assert.strictEqual(buffer.finalStepBufferSize, 1);
    });

    test("should store finalStep completed output and remove from streaming buffer", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureFinalStepOutputInit(
        0,
        "q",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      assert.strictEqual(buffer.finalStepBufferSize, 1);

      buffer.captureFinalStepCompletedOutput(0, { response: "final done" });
      assert.strictEqual(
        buffer.finalStepBufferSize,
        0,
        "streaming buffer should be cleared"
      );
    });

    test("should accumulate multiple loop completed outputs", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureFinalStepCompletedOutput(0, { response: "loop0" });
      buffer.captureFinalStepCompletedOutput(1, { response: "loop1" });

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );
      const fpCalls = calls.filter((c) => c.method === "updateFinalStepOutput");
      assert.strictEqual(fpCalls.length, 2);
    });
  });

  suite("onFinalStepStatusMessage", () => {
    test("should buffer status messages and fire callback with legacy negative index", () => {
      const { callbacks, statusMessages } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.onFinalStepStatusMessage(0, "Evaluating end condition", "info");
      buffer.onFinalStepStatusMessage(0, "Condition met", "success");

      assert.strictEqual(statusMessages.length, 2);
      // Legacy encoding: loop 0 => -(0+1) = -1
      assert.strictEqual(statusMessages[0].stepIndex, -1);
      assert.strictEqual(statusMessages[0].message, "Evaluating end condition");
      assert.strictEqual(statusMessages[1].stepIndex, -1);
    });

    test("should use correct legacy index for different loop indices", () => {
      const { callbacks, statusMessages } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.onFinalStepStatusMessage(2, "msg", "info");
      // Legacy encoding: loop 2 => -(2+1) = -3
      assert.strictEqual(statusMessages[0].stepIndex, -3);
    });
  });

  suite("cacheHistoricalStepOutput", () => {
    test("should pre-cache outputs for replay", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.cacheHistoricalStepOutput(0, [
        { output: { elapsed: 1 }, prompt: "Old prompt" },
      ]);
      buffer.cacheHistoricalStepOutput(1, [{ output: { elapsed: 2 } }]);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 2 },
        null,
        "tag"
      );
      const outputCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT
      );
      assert.deepStrictEqual(
        outputCalls.map((c) => [c.args[0], c.args[1], c.args[3]]),
        [
          [0, { elapsed: 1 }, "Old prompt"],
          [1, { elapsed: 2 }, undefined],
        ]
      );
    });

    test("should include retryState when provided", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.cacheHistoricalStepOutput(
        0,
        [{ output: { attemptIndex: 0 } }, { output: { attemptIndex: 1 } }],
        { currentRetry: 1, maxRetries: 2 }
      );

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 1 },
        null,
        "tag"
      );
      const retryCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_RETRY_ATTEMPT
      );
      assert.strictEqual(retryCalls.length, 1);
      assert.strictEqual(retryCalls[0].args[1], 1);
      assert.strictEqual(retryCalls[0].args[2], 2);
    });
  });

  suite("clear", () => {
    test("should reset all buffers", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "p",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureCompletedOutput(0, { response: "done" });
      buffer.captureFinalStepOutputInit(
        0,
        "fp",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );

      buffer.clear();

      assert.strictEqual(buffer.stepBufferSize, 0);
      assert.strictEqual(buffer.finalStepBufferSize, 0);

      // Verify completed outputs also cleared
      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );
      const outputCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT
      );
      assert.strictEqual(
        outputCalls.length,
        0,
        "no completed outputs after clear"
      );
    });
  });

  suite("replayTo", () => {
    test("should replay nothing when buffer is empty", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const { sink, calls } = makeDashboardSink();

      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );
      assert.strictEqual(calls.length, 0);
    });

    test("should replay completed steps in order", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureCompletedOutput(0, { response: "r0" });
      buffer.captureCompletedOutput(1, { response: "r1" });

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 2 },
        null,
        "tag"
      );

      const outputCalls = calls.filter(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT
      );
      assert.strictEqual(outputCalls.length, 2);
      assert.strictEqual(outputCalls[0].args[0], 0);
      assert.strictEqual(outputCalls[1].args[0], 1);
    });

    test("should replay streaming buffer when status is RUNNING and step matches currentIndex", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        2,
        "streaming prompt",
        "cmd",
        undefined,
        "/ws",
        500,
        0,
        true
      );
      buffer.captureChunk(2, "partial ");
      buffer.captureChunk(2, "data");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 2 },
        null,
        "tag"
      );

      const outputCall = calls.find(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          c.args[1]?.isStreaming
      );
      assert.ok(outputCall, "should replay streaming output init");
      assert.ok(!("prompt" in outputCall!.args[1]));
      assert.strictEqual(outputCall!.args[1].rawTextOutput, true);

      assert.deepStrictEqual(
        (outputCall!.args[1] as CliOutput).structured?.events,
        [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "partial data" } }],
        "should replay accumulated text inside the streaming aggregate"
      );
      assertNoStreamingDeltaReplay(calls);
    });

    test("should NOT replay streaming buffer when status is not RUNNING", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureOutputInit(
        0,
        "p",
        undefined,
        undefined,
        undefined,
        100,
        0,
        false
      );
      buffer.captureChunk(0, "data");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.PAUSED, currentIndex: 0 },
        null,
        "tag"
      );

      const streamingCalls = calls.filter(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          c.args[1]?.isStreaming
      );
      assert.strictEqual(streamingCalls.length, 0);
    });

    test("should replay finalStep streaming when phase is FINAL_PROMPT", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.captureFinalStepOutputInit(
        0,
        "final q",
        "cmd",
        undefined,
        "/ws",
        999,
        0,
        false
      );
      buffer.captureFinalStepChunk(0, "fp response");
      buffer.captureFinalStepEvents(0, [
        { type: "tool_call" } as unknown as CliEvent,
      ]);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 0 },
        "tag"
      );

      const fpCall = calls.find((c) => c.method === "updateFinalStepOutput");
      assert.ok(fpCall, "should replay finalStep streaming output");
      assert.strictEqual(fpCall!.args[0], 0); // loopIndex
      assert.strictEqual(fpCall!.args[1].isStreaming, true);
      assert.ok(
        fpCall!.args[1].structured?.events?.some(
          (event: any) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            event.data?.text === "fp response"
        )
      );
      assert.ok(
        fpCall!.args[1].structured?.events?.some(
          (event: any) => event.type === "tool_call"
        )
      );
      assert.ok(fpCall!.args[1].structured?.events?.length === 2);
    });

    test("should replay the latest finalStep context-window reading", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      buffer.captureFinalStepOutputInit(
        2,
        "final prompt",
        "cmd",
        undefined,
        "/ws",
        999,
        0,
        false
      );
      buffer.captureFinalStepContextWindow(2, 40000, 200000);
      buffer.captureFinalStepContextWindow(2, 80000, 200000);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 2 },
        "tag"
      );

      const contextCall = calls.find(
        (call) => call.method === "updateFinalStepContextWindow"
      );
      assert.deepStrictEqual(contextCall?.args, [2, 80000, 200000]);
    });

    // Pausing or cancelling lets the current step keep running. Skipping its
    // buffer left the client holding a sealed output, so its next streamed
    // batch rendered under a "Follow-up" divider.
    for (const status of [
      EXECUTION_STATES.PAUSING,
      EXECUTION_STATES.CANCELLING,
    ]) {
      test(`should replay in-flight streaming buffers while ${status}`, () => {
        const { callbacks } = makeCallbacks();
        const buffer = new OutputCaptureBuffer("tag", callbacks);
        buffer.captureOutputInit(
          1,
          "queue p",
          undefined,
          undefined,
          undefined,
          100,
          0,
          false
        );
        buffer.captureChunk(1, "queue data");
        buffer.captureFinalStepOutputInit(
          3,
          "final q",
          "cmd",
          undefined,
          "/ws",
          999,
          0,
          false
        );
        buffer.captureFinalStepChunk(3, "fp response");

        const { sink, calls } = makeDashboardSink();
        buffer.replayTo(
          sink,
          { status, currentIndex: 1 },
          { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 3 },
          "tag"
        );

        const queueCall = calls.find(
          (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT
        );
        assert.ok(queueCall, "should replay the queue step's buffer");
        assert.strictEqual(queueCall!.args[1].isStreaming, true);
        const fpCall = calls.find((c) => c.method === "updateFinalStepOutput");
        assert.ok(fpCall, "should replay the final step's buffer");
        assert.strictEqual(fpCall!.args[0], 3);
        assert.strictEqual(fpCall!.args[1].isStreaming, true);
      });
    }

    test("should replay finalStep status messages", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      buffer.onFinalStepStatusMessage(0, "status msg", "info");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );

      const statusCalls = calls.filter(
        (c) => c.method === "updateStatusMessage"
      );
      assert.strictEqual(statusCalls.length, 1);
      assert.strictEqual(statusCalls[0].args[0], -1); // legacy index for loop 0
      assert.strictEqual(statusCalls[0].args[1], "status msg");
      assert.strictEqual(statusCalls[0].args[2], "info");
      assert.strictEqual(statusCalls[0].args[5], undefined);
    });

    test("should keep a status message's attempt through replay", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);
      const attempt = { runIndex: 1, attemptIndex: 2 };

      buffer.onFinalStepStatusMessage(0, "retrying", "warning", attempt);

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.IDLE, currentIndex: 0 },
        null,
        "tag"
      );

      const replayed = calls.find((c) => c.method === "updateStatusMessage");
      assert.deepStrictEqual(replayed?.args[5], attempt);
    });

    test("should replay completed + streaming in a multi-step scenario", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      // Steps 0 and 1 completed
      buffer.captureCompletedOutput(0, { response: "done0" });
      buffer.captureCompletedOutput(1, { response: "done1" });
      // Step 2 still streaming
      buffer.captureOutputInit(
        2,
        "step3",
        "cmd",
        undefined,
        "/ws",
        500,
        0,
        false
      );
      buffer.captureChunk(2, "in progress");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 2 },
        null,
        "tag"
      );

      const completedOutputs = calls.filter(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          !c.args[1]?.isStreaming
      );
      assert.strictEqual(completedOutputs.length, 2);

      const streamingOutput = calls.find(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          c.args[1]?.isStreaming
      );
      assert.ok(streamingOutput);
    });

    test("should replay every active in-flight step after a reconnect", () => {
      const { callbacks } = makeCallbacks();
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      for (const [stepIndex, text] of [
        [1, "first target"],
        [3, "second target"],
      ] as const) {
        buffer.captureOutputInit(
          stepIndex,
          `prompt ${stepIndex}`,
          undefined,
          undefined,
          "/ws",
          500,
          0,
          false
        );
        buffer.captureChunk(stepIndex, text);
      }

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.PAUSED, currentIndex: 1 },
        null,
        "tag",
        new Set(["queue:1", "queue:3"])
      );

      const streamingCalls = calls.filter(
        (c) =>
          c.method === DASHBOARD_SINK_METHODS.UPDATE_CLI_OUTPUT &&
          c.args[1]?.isStreaming
      );
      assert.deepStrictEqual(
        streamingCalls.map((call) => call.args[0]),
        [1, 3]
      );
    });

    test("should send retryState before streaming output when attemptIndex > 0", () => {
      const promptStep: Partial<PromptStep> = {
        endCondition: { maxRetries: 2 } as any,
      };
      const { callbacks } = makeCallbacks({
        getWorkflowStep: () => promptStep as PromptStep,
      });
      const buffer = new OutputCaptureBuffer("tag", callbacks);

      // Step 0 attempt 1 is streaming (retry in progress)
      buffer.captureOutputInit(
        0,
        "retry prompt",
        "cmd",
        undefined,
        "/ws",
        100,
        1,
        false
      );
      buffer.captureRetryState(0, 1, 4);
      buffer.captureChunk(0, "retry response");

      const { sink, calls } = makeDashboardSink();
      buffer.replayTo(
        sink,
        { status: EXECUTION_STATES.RUNNING, currentIndex: 0 },
        null,
        "tag"
      );

      // Verify retryState was sent
      const retryCall = calls.find(
        (c) => c.method === DASHBOARD_SINK_METHODS.UPDATE_RETRY_ATTEMPT
      );
      assert.ok(retryCall, "should send retryState for attemptIndex > 0");
      assert.strictEqual(retryCall!.args[1], 1); // currentRetry
      assert.strictEqual(retryCall!.args[2], 4); // recorded effective maxRetries
    });
  });
});
