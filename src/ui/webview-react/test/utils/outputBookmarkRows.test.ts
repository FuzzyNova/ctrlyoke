/**
 * Bookmark anchors must name the same event however the run is loaded
 * (dev/implemented/OUTPUT_BOOKMARKS_PLAN.md, "Identity"). The live side goes through
 * the real store actions and router, the history side through the real timeline
 * adapter and paged builder.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import {
  EXECUTION_STATES,
  OUTPUT_BOOKMARK_REFUSALS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type { OutputBookmarkAnchor } from "@root/types/OutputBookmarkTypes";
import type {
  OrderedHistoryEntry,
  OutputActivityEntry,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
} from "@root/types/WorkflowTimelineTypes";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
} from "@root/utils/RunViewPagedHistory";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  getRowBookmarkAnchor,
  resolveRowBookmarks,
} from "@utils/outputBookmarkRows";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import {
  buildOutputRows,
  type BuildOutputRowsInput,
  type OutputRenderRow,
} from "@utils/outputRows";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OPERATION_STATUS,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";

// Loaded by path: a static import would type-check the Node-side core under the
// webview's config.
const { OutputHistoryTimelineAdapter } = await vi.importActual<{
  OutputHistoryTimelineAdapter: new () => {
    project(
      manifest: WorkflowRunManifest,
      events: WorkflowTimelineEvent[]
    ): WorkflowOutputHistory;
  };
}>("../../../../core/orchestration/OutputHistoryTimelineAdapter");

const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
const store = () => useWorkflowStore.getState();

// ── The scripted attempt ────────────────────────────────────────────────────

/** Longer than a paged stub's preview, so the stub's command is cut. */
const LONG_COMMAND = `rg --line-number "${"needle|".repeat(40)}end" src`;

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});
const thinking = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.THINKING,
  data: { text: value },
});
const bash = (status: string, output?: string): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: {
      command: LONG_COMMAND,
      toolCallId: "call-1",
      status,
      ...(output === undefined ? {} : { output }),
    },
  }) as CliEvent;
const edit: CliEvent = {
  type: CLI_EVENT_TYPES.FILE_EDIT,
  data: {
    path: "src/foo.ts",
    oldContent: "a\n".repeat(400),
    newContent: "b\n".repeat(400),
    status: OPERATION_STATUS.COMPLETED,
  },
} as CliEvent;

type Batch = { sequence: number } & (
  { chunk: string } | { events: CliEvent[] }
);

/** Gaps in the sequences stand for events that project no output. */
const BATCHES: Batch[] = [
  { sequence: 3, chunk: "Run these as sudo:\n" },
  { sequence: 4, chunk: "1. systemctl restart app\n" },
  {
    sequence: 5,
    events: [
      thinking("Check the usages first."),
      text("Searching."),
      bash(OPERATION_STATUS.INITIATED),
    ],
  },
  { sequence: 7, events: [text("Done.")] },
  { sequence: 9, events: [bash(OPERATION_STATUS.COMPLETED, "src/a.ts:1")] },
  { sequence: 11, events: [text("Done."), edit] },
];

const timestampOf = (sequence: number) => 1_000 + sequence;

const shell = (isStreaming: boolean) => ({
  structured: { events: [] as CliEvent[], metadata: {} },
  elapsed: 1,
  isStreaming,
  timestampMs: 1_000,
  runIndex: 0,
  attemptIndex: 0,
});

// ── Live side ───────────────────────────────────────────────────────────────

let router: { unmount: () => void } | undefined;

function dispatch(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });
}

function startAttempt(): void {
  dispatch(MESSAGE_TYPES.CLI_OUTPUT, { stepIndex: 0, output: shell(true) });
}

function publish(batch: Batch): void {
  const timestamp = timestampOf(batch.sequence);
  if ("chunk" in batch) {
    store().appendStreamingChunk(
      0,
      batch.chunk,
      undefined,
      0,
      0,
      timestamp,
      batch.sequence
    );
  } else {
    store().appendStreamingEvents(
      0,
      batch.events,
      0,
      0,
      undefined,
      timestamp,
      batch.sequence
    );
  }
}

function finishAttempt(): void {
  dispatch(MESSAGE_TYPES.CLI_OUTPUT, { stepIndex: 0, output: shell(false) });
}

// ── History side ────────────────────────────────────────────────────────────

function timelineHistory(batches: readonly Batch[]): WorkflowOutputHistory {
  const shared = {
    target: TARGET,
    runIndex: 0,
    attemptIndex: 0,
    definitionRevision: 1,
  };
  const events = [
    {
      ...shared,
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      sequence: 1,
      timestampMs: 1_000,
      payload: { cliOutput: shell(true) },
    },
    ...batches.map((batch) => ({
      ...shared,
      sequence: batch.sequence,
      timestampMs: timestampOf(batch.sequence),
      ...("chunk" in batch
        ? {
            eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
            payload: { chunk: batch.chunk },
          }
        : {
            eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
            payload: { events: batch.events },
          }),
    })),
  ] as unknown as WorkflowTimelineEvent[];
  return new OutputHistoryTimelineAdapter().project(
    {
      workflowId: "bookmarks",
      runId: 1,
      startedAt: 1_000,
      executionState: EXECUTION_STATES.COMPLETED,
    } as unknown as WorkflowRunManifest,
    events
  );
}

function pagedHistory(history: WorkflowOutputHistory): WorkflowOutputHistory {
  const paged = buildPagedRunHistory(history, {
    pageBudgetBytes: 2_000,
    nextSequence: 12,
  });
  return expandPagedAggregateEvents(paged.history);
}

// ── Rows ────────────────────────────────────────────────────────────────────

function rowsOf(
  orderedEntries: readonly OrderedHistoryEntry[],
  activityEntries: readonly OutputActivityEntry[] | undefined,
  overrides: Partial<BuildOutputRowsInput> = {}
): OutputRenderRow[] {
  return buildOutputRows({
    allMessages: mapOrderedHistoryEntriesToMessages(
      orderedEntries,
      activityEntries
    ),
    steps: [{ name: "one" }] as WorkflowStep[],
    finalStep: null,
    streamingChunks: {},
    finalStepStreamingChunks: {},
    isExecutionActive: false,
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
    ...overrides,
  }).rows;
}

const liveRows = () =>
  rowsOf(store().liveOrderedEntries, store().liveActivityEntries);

const historyRows = (history: WorkflowOutputHistory) =>
  rowsOf(history.orderedEntries, history.activityEntries);

interface Bookmarked {
  row: OutputRenderRow;
  anchor: OutputBookmarkAnchor;
  name: string;
}

function bookmarkable(rows: readonly OutputRenderRow[]): Bookmarked[] {
  return rows.flatMap((row) => {
    const result = getRowBookmarkAnchor(row);
    return result.anchor
      ? [{ row, anchor: result.anchor, name: result.defaultName }]
      : [];
  });
}

/** What a reader sees of the event a row holds. */
function eventOf(row: OutputRenderRow | undefined): string {
  if (row?.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE) return row.text;
  if (row?.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
    const data = row.event.data as {
      text?: string;
      path?: string;
      toolCallId?: string;
    };
    return `${row.event.type}:${data.text ?? data.path ?? data.toolCallId}`;
  }
  return "nothing";
}

/** Every anchor made in `from` finds the same event, in order, in `to`. */
function expectSameEvents(
  from: readonly OutputRenderRow[],
  to: readonly OutputRenderRow[]
): void {
  const made = bookmarkable(from);
  const found = resolveRowBookmarks(
    made.map(({ anchor }) => anchor),
    to
  );
  expect(found.map(eventOf)).toEqual(made.map(({ row }) => eventOf(row)));
  const sequences = found.map((row) => row?.sequence);
  expect(sequences).toEqual(made.map(({ anchor }) => anchor.sequence));
}

const anchorOf = (
  rows: readonly OutputRenderRow[],
  sequence: number,
  eventType: string
): OutputBookmarkAnchor => {
  const found = bookmarkable(rows).find(
    ({ anchor }) =>
      anchor.sequence === sequence && anchor.eventType === eventType
  );
  if (!found) throw new Error(`no ${eventType} anchor at ${sequence}`);
  return found.anchor;
};

beforeEach(() => {
  router?.unmount();
  store().resetWorkflow();
  useUiStore.getState().resetUi();
  store().setPrompts([{ name: "one", prompt: "go" } as WorkflowStep]);
  router = renderHook(() => useInboundMessageRouter());
});

describe("output bookmark identity", () => {
  it("names the same events live, reloaded, and paged", () => {
    startAttempt();
    BATCHES.forEach(publish);
    const live = liveRows();
    const history = timelineHistory(BATCHES);
    const reloaded = historyRows(history);
    const paged = historyRows(pagedHistory(history));

    expect(
      bookmarkable(reloaded).map(({ anchor }) => [
        anchor.sequence,
        anchor.eventIndex,
        anchor.eventType,
      ])
    ).toEqual([
      [3, 0, CLI_EVENT_TYPES.TEXT],
      [5, 0, CLI_EVENT_TYPES.THINKING],
      [5, 1, CLI_EVENT_TYPES.TEXT],
      [5, 2, CLI_EVENT_TYPES.BASH_COMMAND],
      [7, 0, CLI_EVENT_TYPES.TEXT],
      [11, 0, CLI_EVENT_TYPES.TEXT],
      [11, 1, CLI_EVENT_TYPES.FILE_EDIT],
    ]);
    for (const from of [live, reloaded, paged]) {
      expect(bookmarkable(from)).toHaveLength(7);
      for (const to of [live, reloaded, paged]) expectSameEvents(from, to);
    }
    // The paged rows really are stubs, and their snippets read the same.
    const stubbed = paged.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );
    expect(
      stubbed?.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        stubbed.event.body
    ).toBeTruthy();
    expect(bookmarkable(paged).map(({ anchor }) => anchor.snippet)).toEqual(
      bookmarkable(live).map(({ anchor }) => anchor.snippet)
    );

    finishAttempt();
    expectSameEvents(reloaded, liveRows());
    expectSameEvents(liveRows(), reloaded);
  });

  it("keeps an anchor made while text and a tool call are unfinished", () => {
    startAttempt();
    publish(BATCHES[0]);
    publish(BATCHES[2]);
    const early = [
      anchorOf(liveRows(), 3, CLI_EVENT_TYPES.TEXT),
      anchorOf(liveRows(), 5, CLI_EVENT_TYPES.BASH_COMMAND),
    ];

    const finished = historyRows(
      timelineHistory([BATCHES[0], BATCHES[1], ...BATCHES.slice(2)])
    );
    const found = resolveRowBookmarks(early, finished);
    expect(found.map((row) => row?.sequence)).toEqual([3, 5]);
    expect(eventOf(found[1])).toBe("bashCommand:call-1");
  });

  it("keeps identical messages apart and resolves nothing it cannot tell", () => {
    const rows = historyRows(timelineHistory(BATCHES));
    const first = anchorOf(rows, 7, CLI_EVENT_TYPES.TEXT);
    const second = anchorOf(rows, 11, CLI_EVENT_TYPES.TEXT);
    const [a, b, gone, wrongKind, wrongText] = resolveRowBookmarks(
      [
        first,
        second,
        { ...first, sequence: 99 },
        { ...first, eventType: CLI_EVENT_TYPES.THINKING },
        { ...first, snippet: "Something else" },
      ],
      rows
    );
    expect([a?.sequence, b?.sequence]).toEqual([7, 11]);
    expect(a?.key).not.toBe(b?.key);
    expect([gone, wrongKind, wrongText]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("survives a step inserted or moved before the event", () => {
    const history = timelineHistory(BATCHES);
    const before = historyRows(history);
    const moved = <T extends { target?: unknown }>(entries: readonly T[]) =>
      entries.map((entry) => ({
        ...entry,
        target: { ...TARGET, stepIndex: 1 },
      }));
    const after = rowsOf(
      moved(history.orderedEntries as Array<{ target: unknown }>) as never,
      moved(history.activityEntries ?? []) as never,
      { steps: [{ name: "new" }, { name: "one" }] as WorkflowStep[] }
    );
    expect(bookmarkable(after)[0].row.key).not.toBe(
      bookmarkable(before)[0].row.key
    );
    expectSameEvents(before, after);
  });
});

describe("rows without a durable identity", () => {
  it("marks what the webview numbers itself, and only that", () => {
    startAttempt();
    dispatch(MESSAGE_TYPES.STATUS_MESSAGE, {
      stepIndex: 0,
      message: "Starting",
      timestampMs: 1_001,
    });
    // A follow-up is forwarded before the timeline numbers it.
    store().appendStreamingEvents(0, [text("unrecorded")], 0, 0);

    expect(store().liveOrderedEntries.map((e) => e.localSequence)).toEqual([
      true,
      true,
    ]);
    const rows = liveRows();
    expect(bookmarkable(rows)).toEqual([]);
    const refusals = new Map(
      rows.map((row) => [row.rowKind, getRowBookmarkAnchor(row).refusal])
    );
    expect(refusals.get(OUTPUT_ROW_KINDS.STATUS)).toBe(
      OUTPUT_BOOKMARK_REFUSALS.LIVE_STATUS
    );
    expect(refusals.get(OUTPUT_ROW_KINDS.STRUCTURED_EVENT)).toBe(
      OUTPUT_BOOKMARK_REFUSALS.NOT_RECORDED
    );
    expect(refusals.get(OUTPUT_ROW_KINDS.CLI_HEADER)).toBe(
      OUTPUT_BOOKMARK_REFUSALS.UNSUPPORTED_ROW
    );
  });

  it("gives a local item no anchor when its number is a real sequence", () => {
    const history = timelineHistory(BATCHES);
    const durable = anchorOf(historyRows(history), 3, CLI_EVENT_TYPES.TEXT);
    store().hydrateLiveRunHistory(history);
    // A whole output of another attempt, numbered by the webview.
    store().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: TARGET,
      attemptIndex: 1,
      cliOutput: {
        ...shell(false),
        attemptIndex: 1,
        structured: {
          events: [text("Run these as sudo:\n1. systemctl")],
          metadata: {},
        },
      },
      timestampMs: 5_000,
      sequence: durable.sequence,
      localSequence: true,
    });

    const rows = liveRows();
    const local = rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.attemptIndex === 1
    )!;
    expect(local.sequence).toBe(durable.sequence);
    expect(getRowBookmarkAnchor(local).refusal).toBe(
      OUTPUT_BOOKMARK_REFUSALS.NOT_RECORDED
    );
    expect(resolveRowBookmarks([durable], rows)[0]?.attemptIndex).toBe(0);
  });

  it("drops the mark when the durable copy arrives, and never adds it", () => {
    dispatch(MESSAGE_TYPES.STATUS_MESSAGE, {
      stepIndex: 0,
      message: "Starting",
      timestampMs: 1_001,
    });
    startAttempt();
    BATCHES.forEach(publish);
    const history = timelineHistory(BATCHES);
    const status = {
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: TARGET,
      statusMessage: {
        message: "Starting",
        severity: "info" as const,
        timestamp: 1_001,
      },
      timestampMs: 1_001,
      sequence: 2,
    };
    history.orderedEntries.push(status);
    expect(history.orderedEntries.some((e) => e.localSequence)).toBe(false);
    expect(history.activityEntries?.some((e) => e.localSequence)).toBe(false);

    store().hydrateLiveRunHistory(history);

    expect(store().liveOrderedEntries.some((e) => e.localSequence)).toBe(false);
    expect(
      store()
        .liveActivityEntries.filter((e) => e.kind !== "status")
        .some((e) => e.localSequence)
    ).toBe(false);
    expectSameEvents(historyRows(history), liveRows());
  });

  it("does not anchor a recorded shell's sequence to its live final output", () => {
    const history = timelineHistory([]);
    history.orderedEntries = history.orderedEntries.map((entry) =>
      entry.kind === OUTPUT_HISTORY_KINDS.CLI
        ? { ...entry, cliOutput: shell(true) }
        : entry
    );
    store().hydrateLiveRunHistory(history);
    dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
      stepIndex: 0,
      output: {
        ...shell(false),
        structured: { events: [text("Final answer")], metadata: {} },
      },
    });

    expect(store().liveOrderedEntries[0].localSequence).toBe(true);
    expect(bookmarkable(liveRows())).toEqual([]);
  });

  it("refuses a child run's row shown in its parent", () => {
    const rows = historyRows(timelineHistory(BATCHES));
    const child = bookmarkable(rows).map(({ row }) => ({
      ...row,
      isChildLatestEvent: true,
    }));
    expect(getRowBookmarkAnchor(child[0]).refusal).toBe(
      OUTPUT_BOOKMARK_REFUSALS.CHILD_RUN
    );
    expect(
      resolveRowBookmarks([bookmarkable(rows)[0].anchor], child)[0]
    ).toBeUndefined();
  });
});
