/**
 * Live events merging into stubs of a paged run view (dev/backlog/
 * RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Live runs and invalidation"): a tool call or
 * bash command stubbed by the initial paged load completes through live
 * messages. The merged row keeps its key, renders from the live content
 * without waiting for a page, and a later page arrival never overwrites it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type {
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
} from "@root/utils/RunViewPagedHistory";
import { normalizeStructuredActivityEvents } from "@root/utils/OutputAttemptIdentity";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";
import type { WorkflowStep } from "@store/workflowStore";
import { useWorkflowStore } from "@store/workflowStore";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import {
  buildOutputRows,
  type BuildOutputRowsInput,
  type OutputRenderRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import { RunViewBodyRowSwapper } from "@utils/runViewBodyRows";

const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 };
const LONG_COMMAND = `rg --no-heading --line-number "${"needle|".repeat(40)}end" src`;
const BIG_OUTPUT = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
const LIVE_OUTPUT = Array.from({ length: 80 }, (_, i) => `live ${i}`).join(
  "\n"
);
const LONG_PARAMS = { prompt: "p".repeat(400) };

const toolCall = (id: string, parameters: Record<string, unknown>): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.TOOL_CALL,
    timestamp: 1_000,
    data: { id, name: "Task", parameters },
  }) as CliEvent;

const toolResult = (toolCallId: string, output: string): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.TOOL_RESULT,
    timestamp: 2_000,
    data: { toolCallId, result: { success: true, output } },
  }) as CliEvent;

const bash = (
  status: string,
  output: string,
  toolCallId = "b1",
  command = LONG_COMMAND
): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    timestamp: 1_500,
    data: { command, status, output, toolCallId },
  }) as CliEvent;

function slice(
  sequence: number,
  events: CliEvent[],
  attemptIndex = 0
): OutputActivityEntry {
  return {
    timestampMs: 1_000 + sequence,
    sequence,
    target,
    runIndex: 0,
    attemptIndex,
    kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
    events,
  };
}

function aggregate(
  slices: OutputActivityEntry[],
  attemptIndex = 0
): OrderedCliHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target,
    runIndex: 0,
    attemptIndex,
    cliOutput: {
      structured: {
        events: slices.flatMap((entry) => entry.events ?? []),
        metadata: {},
      },
      elapsed: 1,
      isStreaming: true,
      timestampMs: 1_000,
      attemptIndex,
      runIndex: 0,
    },
    timestampMs: 1_000,
    sequence: 100 + attemptIndex,
  };
}

/** Attempt 0 holds the calls still open at load; attempt 1 only supplies other pages. */
function makeHistory(): WorkflowOutputHistory {
  const open = [
    slice(1, [toolCall("t1", LONG_PARAMS)]),
    slice(2, [bash(OPERATION_STATUS.INITIATED, BIG_OUTPUT)]),
  ];
  const other = [
    slice(3, [bash(OPERATION_STATUS.COMPLETED, BIG_OUTPUT, "b2", "ls -la")], 1),
  ];
  return {
    workflowId: "live-merge",
    runId: 1,
    startedAt: 1_000,
    executionState: "RUNNING" as WorkflowOutputHistory["executionState"],
    promptOutputs: {},
    orderedEntries: [aggregate(open, 0), aggregate(other, 1)],
    activityEntries: [...open, ...other],
  };
}

function loadPaged(pageBudgetBytes = 512) {
  const paged = buildPagedRunHistory(makeHistory(), {
    pageBudgetBytes,
    nextSequence: 1,
  });
  // Expanded once, here, before any live event merges (as the router does).
  const history = expandPagedAggregateEvents(paged.history);
  useWorkflowStore.getState().hydrateLiveRunHistory(history);
  return { paged, history };
}

function liveEvents(events: CliEvent[], sequence: number, attemptIndex = 0) {
  useWorkflowStore
    .getState()
    .appendStreamingEvents(
      0,
      events,
      attemptIndex,
      0,
      undefined,
      3_000 + sequence,
      sequence
    );
}

function rowInput(): BuildOutputRowsInput {
  const { liveOrderedEntries, liveActivityEntries } =
    useWorkflowStore.getState();
  return {
    allMessages: mapOrderedHistoryEntriesToMessages(
      liveOrderedEntries,
      liveActivityEntries
    ),
    steps: [{ name: "one" }] as WorkflowStep[],
    finalStep: { name: "final" } as WorkflowStep,
    parallelGroups: [],
    streamingChunks: {},
    finalStepStreamingChunks: {},
    isExecutionActive: true,
    showChangeActions: false,
    isViewingHistory: false,
    historyOutputs: null,
    workspaceSnapshots: {},
    finalStepWorkspaceSnapshots: {},
    undoRecords: {},
    diffCollapseState: new Map(),
    diffExpansionState: new Map(),
    toolCallExpansionState: new Map(),
    defaultDiffCollapsed: false,
    outputContentWidth: 640,
  };
}

const eventRows = (rows: OutputRenderRow[]): StructuredEventRow[] =>
  rows.filter(
    (row): row is StructuredEventRow =>
      row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
  );

const rowFor = (rows: OutputRenderRow[], type: string, id: string) =>
  eventRows(rows).find((row) => {
    if (row.event.type !== type) return false;
    const data = row.event.data as unknown as Record<string, unknown>;
    return (data.id ?? data.toolCallId) === id;
  });

function resetStore() {
  useWorkflowStore.setState({
    liveOrderedEntries: [],
    liveActivityEntries: [],
    historyOutputs: null,
    liveSequence: 0,
  });
}

beforeEach(resetStore);

describe("live events merging into stubs of a paged run view", () => {
  it("keeps the later body when paged bash stubs merge after an unrelated live event", () => {
    const updates = [
      slice(1, [bash(OPERATION_STATUS.INITIATED, "first")]),
      slice(2, [bash(OPERATION_STATUS.INITIATED, "second")]),
      slice(3, [bash(OPERATION_STATUS.COMPLETED, LIVE_OUTPUT)]),
    ];
    const history = {
      ...makeHistory(),
      orderedEntries: [aggregate(updates)],
      activityEntries: updates,
    };
    useWorkflowStore.getState().hydrateLiveRunHistory(history);
    liveEvents(
      [
        {
          type: CLI_EVENT_TYPES.TEXT,
          timestamp: 4000,
          data: { text: "unrelated" },
        } as CliEvent,
      ],
      210
    );
    const referenceRows = eventRows(buildOutputRows(rowInput()).rows).filter(
      (row) => row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );
    const reference = referenceRows[referenceRows.length - 1];
    resetStore();
    const paged = buildPagedRunHistory(history, {
      pageBudgetBytes: 512,
      nextSequence: 1,
    });
    useWorkflowStore
      .getState()
      .hydrateLiveRunHistory(expandPagedAggregateEvents(paged.history));
    liveEvents(
      [
        {
          type: CLI_EVENT_TYPES.TEXT,
          timestamp: 4000,
          data: { text: "unrelated" },
        } as CliEvent,
      ],
      210
    );
    const input = rowInput();
    const rows = buildOutputRows(input).rows;
    expect(
      rowFor(rows, CLI_EVENT_TYPES.BASH_COMMAND, "b1")?.event.body
    ).toBeDefined();
    const filled = new RunViewBodyRowSwapper().apply(rows, paged.pages, input);
    expect(
      rowFor(filled, CLI_EVENT_TYPES.BASH_COMMAND, "b1")?.event.data
    ).toEqual(reference.event.data);
  });

  it("starts with stub rows for the open tool call and bash command", () => {
    loadPaged();
    const rows = buildOutputRows(rowInput()).rows;
    expect(
      rowFor(rows, CLI_EVENT_TYPES.TOOL_CALL, "t1")?.event.body
    ).toBeDefined();
    expect(
      rowFor(rows, CLI_EVENT_TYPES.BASH_COMMAND, "b1")?.event.body
    ).toBeDefined();
  });

  it("a live toolResult completes a stubbed toolCall in place", () => {
    loadPaged();
    const before = buildOutputRows(rowInput()).rows;
    const key = rowFor(before, CLI_EVENT_TYPES.TOOL_CALL, "t1")!.key;

    liveEvents([toolResult("t1", LIVE_OUTPUT)], 200);
    const after = buildOutputRows(rowInput()).rows;
    const row = rowFor(after, CLI_EVENT_TYPES.TOOL_CALL, "t1")!;

    expect(row.key).toBe(key);
    // No separate row for the result, and no extra row at all.
    expect(rowFor(after, CLI_EVENT_TYPES.TOOL_RESULT, "t1")).toBeUndefined();
    expect(after.map((r) => r.key)).toEqual(before.map((r) => r.key));
    // Rendered from live content, not waiting on a page.
    expect(row.event.body).toBeUndefined();
    expect(row.event.stubEstimate).toBeUndefined();
    expect(
      (row.event.data as { result?: { output?: string } }).result?.output
    ).toBe(LIVE_OUTPUT);
  });

  it("live streamed updates of a stubbed bash command merge into its row", () => {
    const completed = (output: string, exitCode?: number): CliEvent => {
      const event = bash(OPERATION_STATUS.COMPLETED, output);
      return exitCode === undefined
        ? event
        : ({ ...event, data: { ...event.data, exitCode } } as CliEvent);
    };
    const updates = [completed("partial\n"), completed(LIVE_OUTPUT, 0)];

    // The same live sequence on the unpaged history is the reference.
    useWorkflowStore.getState().hydrateLiveRunHistory(makeHistory());
    updates.forEach((event, i) => liveEvents([event], 201 + i));
    const reference = buildOutputRows(rowInput()).rows;
    resetStore();

    loadPaged();
    const before = buildOutputRows(rowInput()).rows;
    const key = rowFor(before, CLI_EVENT_TYPES.BASH_COMMAND, "b1")!.key;
    updates.forEach((event, i) => liveEvents([event], 201 + i));
    const after = buildOutputRows(rowInput()).rows;
    const row = rowFor(after, CLI_EVENT_TYPES.BASH_COMMAND, "b1")!;

    expect(row.key).toBe(key);
    expect(after.map((r) => r.key)).toEqual(reference.map((r) => r.key));
    expect(row.event.body).toBeUndefined();
    const data = row.event.data as { output?: string; command?: string };
    expect(data.output).toBe(LIVE_OUTPUT);
    expect(data.command).toBe(LONG_COMMAND);
    expect(row.event).toEqual(
      rowFor(reference, CLI_EVENT_TYPES.BASH_COMMAND, "b1")!.event
    );
  });

  it("never marks a live-only event as a stub", () => {
    loadPaged();
    liveEvents(
      [bash(OPERATION_STATUS.COMPLETED, LIVE_OUTPUT, "b9", "pwd")],
      203
    );
    const rows = buildOutputRows(rowInput()).rows;
    expect(
      rowFor(rows, CLI_EVENT_TYPES.BASH_COMMAND, "b9")?.event.body
    ).toBeUndefined();
  });

  it("leaves the shared stub objects of the received history untouched", () => {
    const { history } = loadPaged();
    const snapshot = JSON.stringify(history);
    liveEvents([toolResult("t1", LIVE_OUTPUT)], 204);
    liveEvents([bash(OPERATION_STATUS.COMPLETED, LIVE_OUTPUT)], 205);
    expect(JSON.stringify(history)).toBe(snapshot);
    // Expanding again after live merges is a no-op: refs were consumed.
    expect(expandPagedAggregateEvents(history)).toBe(history);
  });

  it("merges the aggregate copy the same way", () => {
    loadPaged();
    liveEvents([toolResult("t1", LIVE_OUTPUT)], 206);
    const entry = useWorkflowStore
      .getState()
      .liveOrderedEntries.find(
        (e) => e.kind === OUTPUT_HISTORY_KINDS.CLI && e.attemptIndex === 0
      ) as OrderedCliHistoryEntry;
    const events = (entry.cliOutput.structured?.events ?? []) as CliEvent[];
    const call = events.find((e) => e.type === CLI_EVENT_TYPES.TOOL_CALL)!;
    expect(call.body).toBeUndefined();
    expect(
      events.filter((e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT)
    ).toHaveLength(0);
  });

  it("pairs a live event with a stub that was normalized in an earlier slice", () => {
    const stubSlice = slice(1, [toolCall("t1", { a: 1 })]);
    stubSlice.eventsNormalized = true;
    const live = slice(2, [toolResult("t1", "ok")]);
    const byslice = normalizeStructuredActivityEvents([stubSlice, live]);
    expect(byslice.get(stubSlice)).toHaveLength(1);
    expect(byslice.has(live)).toBe(false);
  });

  describe("with the row swap and an evicted page", () => {
    it("keeps live content when its old page is evicted, then arrives", () => {
      const { paged } = loadPaged();
      const pageIds = Object.keys(paged.pages);
      const swapper = new RunViewBodyRowSwapper();

      // Everything resident, then the page of the open attempt is evicted.
      const base0 = buildOutputRows(rowInput());
      const oldPage = rowFor(base0.rows, CLI_EVENT_TYPES.BASH_COMMAND, "b1")!
        .event.body!.pageId;
      const evicted = Object.fromEntries(
        pageIds
          .filter((id) => id !== oldPage)
          .map((id) => [id, paged.pages[id]])
      );
      swapper.apply(base0.rows, evicted, rowInput());

      // A live event for the attempt whose page is out.
      liveEvents([toolResult("t1", LIVE_OUTPUT)], 207);
      liveEvents([bash(OPERATION_STATUS.COMPLETED, LIVE_OUTPUT)], 208);
      const input = rowInput();
      const base1 = buildOutputRows(input);
      const rows1 = swapper.apply(base1.rows, evicted, input);
      const call1 = rowFor(rows1, CLI_EVENT_TYPES.TOOL_CALL, "t1")!;
      expect(call1.event.body).toBeUndefined();

      // The older page lands afterwards and must not overwrite live content.
      const rows2 = swapper.apply(base1.rows, paged.pages, input);
      const call2 = rowFor(rows2, CLI_EVENT_TYPES.TOOL_CALL, "t1")!;
      const bash2 = rowFor(rows2, CLI_EVENT_TYPES.BASH_COMMAND, "b1")!;
      expect(call2.key).toBe(call1.key);
      expect(
        (call2.event.data as { result?: { output?: string } }).result?.output
      ).toBe(LIVE_OUTPUT);
      expect((bash2.event.data as { output?: string }).output).toBe(
        LIVE_OUTPUT
      );
      expect((bash2.event.data as { command?: string }).command).toBe(
        LONG_COMMAND
      );
    });
  });
});
