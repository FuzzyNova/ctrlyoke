import * as assert from "assert";
import { suite, test } from "mocha";
import {
  addChildRunLatestOutputEvents,
  emptyChildRunLatestOutputState,
  projectChildRunLatestOutput,
} from "../../core/orchestration/ChildRunLatestOutput";
import { OutputHistoryTimelineAdapter } from "../../core/orchestration/OutputHistoryTimelineAdapter";
import { cliEntryIdentityKey } from "../../utils/OutputAttemptIdentity";
import {
  CLI_EVENT_TYPES,
  EXECUTION_PHASES,
  EXECUTION_STATES,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "../../types/DashboardConstants";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import type { CliEvent } from "../../types/CliOutputTypes";

const TARGET = { kind: "queue", stepIndex: 0 } as const;
const MANIFEST = {
  workflowId: "child",
  runId: 1,
  startedAt: 1,
  executionState: EXECUTION_STATES.RUNNING,
} as WorkflowRunManifest;

let sequence = 0;
const base = (attemptIndex = 0) => ({
  timestampMs: 1000 + ++sequence,
  sequence,
  target: TARGET,
  runIndex: 0,
  attemptIndex,
  workflowId: "child",
  runId: 1,
});
const text = (value: string): CliEvent =>
  ({ type: CLI_EVENT_TYPES.TEXT, data: { text: value } }) as CliEvent;
const slice = (events: CliEvent[], attemptIndex = 0) =>
  ({
    ...base(attemptIndex),
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
    payload: { events },
  }) as WorkflowTimelineEvent;
const aggregate = (
  events: CliEvent[],
  isStreaming: boolean,
  attemptIndex = 0
) =>
  ({
    ...base(attemptIndex),
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
    payload: {
      cliOutput: {
        elapsed: 1,
        isStreaming,
        structured: { events, metadata: {} },
      },
    },
  }) as WorkflowTimelineEvent;
const chunk = (value: string) =>
  ({
    ...base(),
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
    payload: { chunk: value },
  }) as WorkflowTimelineEvent;

suite("ChildRunLatestOutput", () => {
  const adapter = new OutputHistoryTimelineAdapter();

  test("projects nothing before the child has output", () => {
    assert.strictEqual(
      projectChildRunLatestOutput(
        emptyChildRunLatestOutputState(),
        MANIFEST,
        adapter
      ),
      undefined
    );
  });

  test("keeps only the last few streamed events, as the child's own projection", () => {
    let state = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [aggregate([], true)]
    );
    for (let index = 0; index < 40; index++)
      state = addChildRunLatestOutputEvents(state, [
        slice([text(`event ${index}`)]),
      ]);
    const latest = projectChildRunLatestOutput(state, MANIFEST, adapter);
    assert.ok(latest);
    const structured = latest.activityEntries.filter(
      (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED
    );
    assert.ok(structured.length > 0 && structured.length <= 12);
    assert.deepStrictEqual(structured.at(-1)?.events, [text("event 39")]);
    assert.strictEqual(
      latest.orderedEntries.filter(
        (entry) => entry.kind === OUTPUT_HISTORY_KINDS.CLI
      ).length,
      1
    );
  });

  test("keeps a finished attempt's aggregate once, trimmed to its last events", () => {
    const events = Array.from({ length: 50 }, (_, index) =>
      text(`event ${index}`)
    );
    const state = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [aggregate([], true), aggregate(events, false)]
    );
    const latest = projectChildRunLatestOutput(state, MANIFEST, adapter);
    const cli = latest?.orderedEntries.filter(
      (entry) => entry.kind === OUTPUT_HISTORY_KINDS.CLI
    );
    assert.strictEqual(cli?.length, 1);
    const entry = cli[0];
    assert.ok(entry.kind === OUTPUT_HISTORY_KINDS.CLI);
    const kept = entry.cliOutput.structured?.events ?? [];
    assert.strictEqual(kept.length, 12);
    assert.deepStrictEqual(kept.at(-1), text("event 49"));
  });

  test("drops attempts the window no longer reaches and keeps streamed text bounded", () => {
    let state = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [aggregate([text("old")], false, 0)]
    );
    state = addChildRunLatestOutputEvents(state, [
      aggregate([], true, 1),
      ...Array.from({ length: 20 }, () => slice([text("new")], 1)),
    ]);
    assert.deepStrictEqual(
      [...state.aggregates.values()].map((event) =>
        "attemptIndex" in event ? event.attemptIndex : undefined
      ),
      [1]
    );

    state = addChildRunLatestOutputEvents(
      state,
      Array.from({ length: 40 }, () => chunk("x".repeat(1024)))
    );
    const chars = state.window.reduce(
      (sum, event) =>
        sum +
        (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
          ? event.payload.chunk.length
          : 0),
      0
    );
    assert.ok(chars <= 16 * 1024, `kept ${chars} characters`);
  });

  test("keeps the response an end condition checked after the condition's output fills the window", () => {
    const endCondition = { phase: EXECUTION_PHASES.END_CONDITION };
    let state = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [aggregate([text("Final answer")], false)]
    );
    state = addChildRunLatestOutputEvents(state, [
      { ...aggregate([], true), ...endCondition } as WorkflowTimelineEvent,
      ...Array.from(
        { length: 40 },
        () =>
          ({
            ...chunk("x".repeat(1024)),
            ...endCondition,
          }) as WorkflowTimelineEvent
      ),
    ]);
    const latest = projectChildRunLatestOutput(state, MANIFEST, adapter);
    const prompt = latest?.orderedEntries.find(
      (entry) =>
        entry.kind === OUTPUT_HISTORY_KINDS.CLI && entry.phase === undefined
    );
    assert.ok(prompt?.kind === OUTPUT_HISTORY_KINDS.CLI);
    assert.deepStrictEqual(prompt.cliOutput.structured?.events, [
      text("Final answer"),
    ]);
  });

  test("names which script output streams it cut and snaps tails to a newline", () => {
    const script = (stdout: string, stderr: string, attemptIndex: number) =>
      ({
        ...base(attemptIndex),
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        payload: { command: "npm test", stdout, stderr, exitCode: 0 },
      }) as WorkflowTimelineEvent;
    const long = `x${"y".repeat(16 * 1024)}\nwhole kept line`;
    const state = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [
        aggregate([], false, 0),
        script(long, "short", 0),
        aggregate([], false, 1),
        script("short", long, 1),
        aggregate([], false, 2),
        script(long, long, 2),
      ]
    );
    const latest = projectChildRunLatestOutput(state, MANIFEST, adapter);
    assert.deepStrictEqual(latest?.cutScriptOutput, [
      {
        key: cliEntryIdentityKey({
          target: TARGET,
          runIndex: 0,
          attemptIndex: 0,
        }),
        stdout: true,
        stderr: false,
      },
      {
        key: cliEntryIdentityKey({
          target: TARGET,
          runIndex: 0,
          attemptIndex: 1,
        }),
        stdout: false,
        stderr: true,
      },
      {
        key: cliEntryIdentityKey({
          target: TARGET,
          runIndex: 0,
          attemptIndex: 2,
        }),
        stdout: true,
        stderr: true,
      },
    ]);
    const kept = [...state.scripts.values()].at(-1);
    assert.ok(
      kept?.eventType === TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED
    );
    assert.strictEqual(kept.payload.stdout, "whole kept line");
    assert.strictEqual(kept.payload.stderr, "whole kept line");
  });

  test("never changes a state it was given", () => {
    const first = addChildRunLatestOutputEvents(
      emptyChildRunLatestOutputState(),
      [slice([text("one")])]
    );
    const windowBefore = [...first.window];
    addChildRunLatestOutputEvents(first, [slice([text("two")])]);
    assert.deepStrictEqual(first.window, windowBefore);
  });
});
