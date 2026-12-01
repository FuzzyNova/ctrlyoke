/**
 * Row equivalence for stubbed run-view histories (dev/backlog/
 * RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Tests"): rows built from stubs have the same
 * keys, kinds and order as rows built from the full history, filling the bodies
 * back yields the same rows, and a stub row's height estimate equals the full
 * row's. The history is stubbed the way the paged builder does: normalize each
 * attempt, then stub the paged events of both the activity slices and the
 * aggregate copies.
 */
import { describe, expect, it } from "vitest";
import type { CliEvent, UnifiedDiffHunk } from "@root/types/CliOutputTypes";
import {
  FILE_OPERATION_KINDS,
  MAX_CONTENT_SIZE,
} from "@root/types/DashboardConstants";
import type {
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  SnapshotFileChange,
  WorkflowOutputHistory,
  WorkspaceSnapshot,
} from "@root/types/OutputHistoryTypes";
import {
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { normalizeCliEventsWithSource } from "@root/utils/CliEventNormalizer";
import { stubPagedEvent } from "@root/utils/RunViewStub";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
  fillPagedRunHistory,
} from "@root/utils/RunViewPagedHistory";
import type { CliOutput } from "@/types/cliEvents";
import type { WorkflowStep } from "@store/workflowStore";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import {
  buildOutputRows,
  estimateOutputRowHeight,
  type OutputRenderRow,
} from "@utils/outputRows";
import { buildUndoCandidatesForOutputs } from "@utils/promptUndo";
import {
  getLayoutEvent,
  synthesizeTextFromShape,
} from "@utils/runViewStubLayout";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
} from "@/types/messages";

// ── Fixture ─────────────────────────────────────────────────────────────────

const queueTarget = (stepIndex: number) => ({
  kind: FINAL_STEP_PHASES.QUEUE,
  stepIndex,
});

const lines = (count: number, make: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => make(index)).join("\n");

const LONG_COMMAND = `rg --no-heading --line-number "${"needle|".repeat(40)}end" src/ui/webview-react`;
const TOOL_OUTPUT = lines(
  48,
  (i) => `src/file-${i}.ts:${i * 3}: ${"match ".repeat(i % 7)}end`
);
const ANSI_CRLF_TAB_OUTPUT = [
  "\u001b[32mPASS\u001b[0m  suite one\r",
  "\tindented\twith tabs\r",
  "\u001b[31mFAIL\u001b[0m  suite two " + "very long line ".repeat(30) + "\r",
  "",
  "summary",
].join("\n");

const WRAPPED_PATCH: UnifiedDiffHunk[] = [
  {
    oldStart: 3,
    oldLines: 5,
    newStart: 3,
    newLines: 6,
    lines: [
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      `+const veryLong = "${"segment-".repeat(45)}";`,
      "\tconst tabbed = true;",
      " return a;",
    ].map((line) => (line.startsWith("\t") ? ` ${line}` : line)),
  },
  {
    oldStart: 60,
    oldLines: 3,
    newStart: 61,
    newLines: 3,
    lines: [" keep", "-gone", "+kept", " tail"],
  },
  {
    oldStart: 140,
    oldLines: 2,
    newStart: 141,
    newLines: 2,
    lines: ["-x", "+y", "", "\\ No newline at end of file"],
  },
];

interface FixtureAttempt {
  stepIndex: number;
  attemptIndex: number;
  slices: CliEvent[][];
}

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});

function fixtureAttempts(): FixtureAttempt[] {
  const bash = (
    toolCallId: string,
    status: string,
    extra: Record<string, unknown> = {}
  ): CliEvent =>
    ({
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: { command: "npm test", toolCallId, status, ...extra },
    }) as CliEvent;
  const edit = (
    toolCallId: string,
    path: string,
    status: string,
    extra: Record<string, unknown> = {}
  ): CliEvent =>
    ({
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: { path, toolCallId, status, ...extra },
    }) as CliEvent;

  return [
    {
      stepIndex: 0,
      attemptIndex: 0,
      slices: [
        [
          text("Looking at the repository first."),
          {
            type: CLI_EVENT_TYPES.THINKING,
            data: { text: "Considering where the helper belongs." },
          },
          {
            type: CLI_EVENT_TYPES.TOOL_CALL,
            data: {
              id: "tool-grep",
              name: "Grep",
              parameters: {
                pattern: "needle",
                glob: "**/*.ts",
                context: lines(
                  6,
                  (i) => `context line ${i} ${"pad ".repeat(30)}`
                ),
              },
            },
          },
          bash("bash-1", OPERATION_STATUS.INITIATED, {
            command: LONG_COMMAND,
          }),
        ],
        [text("Grep finished; reading results.")],
        [
          {
            type: CLI_EVENT_TYPES.TOOL_RESULT,
            data: {
              toolCallId: "tool-grep",
              result: { success: true, output: TOOL_OUTPUT },
            },
          },
          bash("bash-1", OPERATION_STATUS.COMPLETED, {
            command: LONG_COMMAND,
            exitCode: 0,
            output: ANSI_CRLF_TAB_OUTPUT,
          }),
          bash("bash-short", OPERATION_STATUS.COMPLETED, {
            exitCode: 0,
            output: "ok",
          }),
          bash("bash-dup", OPERATION_STATUS.COMPLETED, {
            exitCode: 1,
            output: "boom: it failed\n",
            error: "boom: it failed",
          }),
          bash("bash-blank", OPERATION_STATUS.COMPLETED, {
            exitCode: 0,
            output: "   \n\n",
          }),
        ],
        [
          edit("edit-1", "src/a.ts", OPERATION_STATUS.INITIATED),
          {
            type: CLI_EVENT_TYPES.FILE_WRITE,
            data: {
              path: "src/new.ts",
              toolCallId: "write-1",
              status: OPERATION_STATUS.INITIATED,
            },
          },
        ],
        [
          edit("edit-1", "src/a.ts", OPERATION_STATUS.COMPLETED, {
            structuredPatch: WRAPPED_PATCH,
            success: true,
          }),
          {
            type: CLI_EVENT_TYPES.FILE_WRITE,
            data: {
              path: "src/new.ts",
              toolCallId: "write-1",
              status: OPERATION_STATUS.COMPLETED,
              content: lines(80, (i) => `export const v${i} = ${i};`),
              success: true,
            },
          },
          {
            type: CLI_EVENT_TYPES.FILE_READ,
            data: {
              path: "src/read-me.ts",
              toolCallId: "read-1",
              status: OPERATION_STATUS.COMPLETED,
              content: lines(200, (i) => `line ${i}`),
              success: true,
            },
          },
          {
            type: CLI_EVENT_TYPES.FILE_DELETE,
            data: { path: "src/old.ts", success: true },
          },
          bash("bash-late", OPERATION_STATUS.INITIATED),
        ],
        // Absorbed entirely into the slice above: the paged form omits it.
        [
          bash("bash-late", OPERATION_STATUS.COMPLETED, {
            exitCode: 0,
            output: "done",
          }),
        ],
      ],
    },
    {
      stepIndex: 0,
      attemptIndex: 1,
      slices: [
        [
          text("Retrying."),
          {
            type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
            data: {
              server: "github",
              tool: "search_issues",
              toolCallId: "mcp-1",
              parameters: { query: "is:open label:bug", perPage: 50 },
              result: { success: true, output: lines(20, (i) => `issue ${i}`) },
            },
          },
        ],
        [
          {
            type: CLI_EVENT_TYPES.TOOL_CALL,
            data: {
              id: "tool-fail",
              name: "Read",
              parameters: { file_path: "/missing.ts" },
              result: { success: false, error: "ENOENT: no such file" },
            },
          },
          edit("edit-2", "src/b.ts", OPERATION_STATUS.COMPLETED, {
            structuredPatch: WRAPPED_PATCH.slice(1, 2),
            success: true,
          }),
        ],
      ],
    },
    {
      stepIndex: 1,
      attemptIndex: 0,
      slices: [
        [
          text("Second step."),
          bash("bash-2", OPERATION_STATUS.COMPLETED, {
            output: "x".repeat(5000),
          }),
          {
            type: CLI_EVENT_TYPES.TOOL_CALL,
            data: {
              id: "tool-empty",
              name: "Bash",
              parameters: {},
              result: { success: true, output: "" },
            },
          },
        ],
      ],
    },
  ];
}

function makeHistory(): WorkflowOutputHistory {
  const activityEntries: OutputActivityEntry[] = [];
  const orderedEntries: OrderedCliHistoryEntry[] = [];
  let sequence = 1;
  const attempts = [
    ...fixtureAttempts().map((attempt) => ({
      target: queueTarget(attempt.stepIndex),
      attemptIndex: attempt.attemptIndex,
      slices: attempt.slices,
    })),
    {
      // A final-step pass shares the projection path with a distinct target.
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 } as const,
      attemptIndex: 0,
      slices: [
        [text("Final pass.")],
        [
          {
            type: CLI_EVENT_TYPES.BASH_COMMAND,
            data: {
              command: "git status",
              status: OPERATION_STATUS.COMPLETED,
              output: " M src/a.ts\n",
            },
          } as CliEvent,
        ],
      ],
    },
  ];

  for (const attempt of attempts) {
    const raw: CliEvent[] = [];
    for (const events of attempt.slices) {
      activityEntries.push({
        timestampMs: 1_000 + sequence,
        sequence,
        target: attempt.target,
        runIndex: 0,
        attemptIndex: attempt.attemptIndex,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events,
      });
      raw.push(...events);
      sequence += 1;
    }
    orderedEntries.push({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: attempt.target,
      runIndex: 0,
      attemptIndex: attempt.attemptIndex,
      cliOutput: {
        structured: {
          events: normalizeCliEventsWithSource(raw).map(({ event }) => event),
          metadata: {},
        },
        elapsed: 1,
        isStreaming: false,
        timestampMs: 1_000 + sequence,
      },
      timestampMs: 1_000 + sequence,
      sequence,
    });
    sequence += 1;
  }

  return {
    workflowId: "stub-rows-fixture",
    runId: 1,
    startedAt: 1_000,
    executionState: "COMPLETED" as WorkflowOutputHistory["executionState"],
    promptOutputs: {},
    orderedEntries,
    activityEntries,
  };
}

// ── Projection ──────────────────────────────────────────────────────────────

interface RowOptions {
  outputContentWidth?: number;
  workspaceSnapshots?: Record<number, WorkspaceSnapshot | undefined>;
  collapsedToolOutputLineCount?: number;
  diffViewType?: "unified" | "split";
  defaultDiffCollapsed?: boolean;
}

function projectRows(
  history: WorkflowOutputHistory,
  options: RowOptions = {}
): OutputRenderRow[] {
  const messages = mapOrderedHistoryEntriesToMessages(
    history.orderedEntries,
    history.activityEntries
  );
  return buildOutputRows({
    allMessages: messages,
    steps: [{ name: "one" }, { name: "two" }] as WorkflowStep[],
    finalStep: { name: "final" } as WorkflowStep,
    parallelGroups: [],
    streamingChunks: {},
    finalStepStreamingChunks: {},
    isExecutionActive: false,
    showChangeActions: false,
    isViewingHistory: true,
    historyOutputs: {
      orderedEntries: history.orderedEntries,
      promptOutputs: history.promptOutputs,
      runMetadata: {
        runId: history.runId,
        startedAt: history.startedAt,
        executionState: history.executionState,
      },
    },
    workspaceSnapshots: options.workspaceSnapshots ?? {},
    finalStepWorkspaceSnapshots: {},
    undoRecords: {},
    diffCollapseState: new Map(),
    diffExpansionState: new Map(),
    toolCallExpansionState: new Map(),
    defaultDiffCollapsed: options.defaultDiffCollapsed ?? false,
    diffViewType: options.diffViewType,
    outputContentWidth: options.outputContentWidth,
    collapsedToolOutputLineCount: options.collapsedToolOutputLineCount,
  }).rows;
}

const rowIdentity = (rows: OutputRenderRow[]) =>
  rows.map((row) => [
    row.key,
    row.rowKind,
    row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ? row.event.type : null,
  ]);

const stubRows = (rows: OutputRenderRow[]) =>
  rows.filter(
    (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.event.body
  );

const WIDTHS = [undefined, 760, 320] as const;

// ── Tests ───────────────────────────────────────────────────────────────────

describe("stubbed run-view history row equivalence", () => {
  const full = makeHistory();
  const stubbed = buildPagedRunHistory(full, {
    pageBudgetBytes: 1024 * 1024,
    nextSequence: 1,
  });
  // The client receive path expands aggregate refs before anything reads them.
  const stubbedHistory = expandPagedAggregateEvents(stubbed.history);

  it("sends aggregate events by reference in this fixture", () => {
    expect(stubbed.stats.aggregateRefHits).toBeGreaterThan(0);
    expect(stubbed.stats.droppedEmptySlices).toBeGreaterThan(0);
  });

  it("projects streamed long bash updates in an aggregate-only history", () => {
    const history = makeHistory();
    delete history.activityEntries;
    const entry = history.orderedEntries[0] as OrderedCliHistoryEntry;
    entry.cliOutput.structured!.events = [
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: LONG_COMMAND,
          status: OPERATION_STATUS.INITIATED,
          output: "first",
        },
      },
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: LONG_COMMAND,
          status: OPERATION_STATUS.COMPLETED,
          output: "second",
        },
      },
    ];
    const paged = buildPagedRunHistory(history, {
      pageBudgetBytes: 1024 * 1024,
      nextSequence: 1,
    });
    expect(
      rowIdentity(projectRows(expandPagedAggregateEvents(paged.history)))
    ).toEqual(rowIdentity(projectRows(history)));
  });

  it("the fixture stubs every paged event type it contains", () => {
    const rows = projectRows(stubbedHistory);
    const stubTypes = new Set(
      stubRows(rows).map((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ? row.event.type : ""
      )
    );
    for (const type of [
      CLI_EVENT_TYPES.TOOL_CALL,
      CLI_EVENT_TYPES.BASH_COMMAND,
      CLI_EVENT_TYPES.FILE_EDIT,
      CLI_EVENT_TYPES.FILE_WRITE,
      CLI_EVENT_TYPES.FILE_READ,
      CLI_EVENT_TYPES.MCP_TOOL_CALL,
    ]) {
      expect(stubTypes.has(type), type).toBe(true);
    }
    expect(stubbed.stats.bodyCount).toBeGreaterThan(8);
  });

  it("projects the same keys, kinds and order as the full history", () => {
    expect(rowIdentity(projectRows(stubbedHistory))).toEqual(
      rowIdentity(projectRows(full))
    );
  });

  it("filling every body back yields the full projection", () => {
    const filled = projectRows(fillPagedRunHistory(stubbed, stubbed.pages));
    const expected = projectRows(full);
    expect(filled).toHaveLength(expected.length);
    filled.forEach((row, index) => {
      expect(row).toEqual(expected[index]);
    });
  });

  for (const width of WIDTHS) {
    for (const lineCount of [3, 10]) {
      it(`estimates every stub row like the full row (width ${width ?? "unmeasured"}, ${lineCount} collapsed lines)`, () => {
        const options = {
          outputContentWidth: width,
          collapsedToolOutputLineCount: lineCount,
        };
        const stubRowsAll = projectRows(stubbedHistory, options);
        const fullRows = projectRows(full, options);
        expect(stubRowsAll).toHaveLength(fullRows.length);
        let compared = 0;
        stubRowsAll.forEach((row, index) => {
          const fullRow = fullRows[index];
          const expected = estimateOutputRowHeight(fullRow, 13, width);
          const actual = estimateOutputRowHeight(row, 13, width);
          expect(actual, `${row.key} (${fullRow.key})`).toBe(expected);
          if (
            row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
            row.event.body
          ) {
            compared += 1;
          }
        });
        expect(compared).toBeGreaterThan(8);
      });
    }
  }

  it("builds the same diff and tool-call plans from a stub as from the full row", () => {
    const options = { outputContentWidth: 760, diffViewType: "split" as const };
    const stubRowsAll = projectRows(stubbedHistory, options);
    const fullRows = projectRows(full, options);
    stubRowsAll.forEach((row, index) => {
      const fullRow = fullRows[index];
      if (
        row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
        fullRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT
      ) {
        return;
      }
      expect(row.diff, row.key).toEqual(fullRow.diff);
      expect(row.toolCall?.renderPlan.totalHeight, row.key).toEqual(
        fullRow.toolCall?.renderPlan.totalHeight
      );
    });
  });

  it("keeps stubs equal under a snapshot patch and a collapsed diff", () => {
    const snapshot = {
      capturedAt: 1,
      strategy: "git",
      changedFiles: [
        {
          path: "src/a.ts",
          changeType: "modified",
          beforeContent: "const a = 1;\nconst b = 2;\n",
          structuredPatch: WRAPPED_PATCH,
        } as SnapshotFileChange,
      ],
    } as WorkspaceSnapshot;
    const options = {
      outputContentWidth: 400,
      workspaceSnapshots: { 0: snapshot },
      defaultDiffCollapsed: true,
    };
    const a = projectRows(stubbedHistory, options);
    const b = projectRows(full, options);
    a.forEach((row, index) => {
      expect(estimateOutputRowHeight(row, 13, 400), row.key).toBe(
        estimateOutputRowHeight(b[index], 13, 400)
      );
    });
  });

  it("leaves undo candidates unchanged for the stubbed history", () => {
    const snapshot = {
      capturedAt: 1,
      strategy: "git",
      changedFiles: [
        {
          path: "src/a.ts",
          changeType: "modified",
          beforeContent: "const a = 1;\n",
          structuredPatch: WRAPPED_PATCH,
        } as SnapshotFileChange,
        {
          path: "src/new.ts",
          changeType: FILE_OPERATION_KINDS.CREATED,
        } as SnapshotFileChange,
        {
          path: "src/old.ts",
          changeType: FILE_OPERATION_KINDS.DELETED,
        } as SnapshotFileChange,
      ],
    } as WorkspaceSnapshot;
    const outputsOf = (history: WorkflowOutputHistory) =>
      history.orderedEntries.flatMap((entry) =>
        entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
        entry.target.kind === FINAL_STEP_PHASES.QUEUE &&
        entry.target.stepIndex === 0
          ? [entry.cliOutput]
          : []
      );
    const withoutDisplayBodies = (
      candidates: ReturnType<typeof buildUndoCandidatesForOutputs>
    ) =>
      candidates.map(
        ({ oldContent, newContent, structuredPatch, ...rest }) => rest
      );
    const expected = buildUndoCandidatesForOutputs(outputsOf(full), snapshot);
    expect(expected.length).toBeGreaterThan(0);
    const actual = buildUndoCandidatesForOutputs(
      outputsOf(stubbedHistory),
      snapshot
    );
    // Which files change, how, and whether each can be undone is unchanged.
    // Only the display bodies (before/after content, per-event patches) are
    // absent until the dialog fetches them.
    expect(withoutDisplayBodies(actual)).toEqual(
      withoutDisplayBodies(expected)
    );
    expect(actual.map((candidate) => candidate.instruction)).toEqual(
      expected.map((candidate) => candidate.instruction)
    );
  });

  it("still marks an oversized stubbed write as capture-skipped", () => {
    const content = "y".repeat(MAX_CONTENT_SIZE + 1);
    const write: CliEvent = {
      type: CLI_EVENT_TYPES.FILE_WRITE,
      data: { path: "src/huge.ts", content, success: true },
    } as CliEvent;
    const stub = stubPagedEvent(write, { pageId: "p", bodyId: "b", bytes: 0 });
    const outputOf = (event: CliEvent) =>
      ({
        structured: { events: [event], metadata: {} },
      }) as unknown as CliOutput;
    const [full] = buildUndoCandidatesForOutputs([outputOf(write)], undefined);
    const [stubbed] = buildUndoCandidatesForOutputs(
      [outputOf(stub)],
      undefined
    );
    expect(full.contentCaptureSkipped).toBe(true);
    expect(stubbed.contentCaptureSkipped).toBe(true);
  });
});

describe("stub layout stand-ins", () => {
  it("rebuilds filler with the recorded line structure", () => {
    const original = "ab\n\ncdef\n";
    const stub = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: {
          toolCallId: "t",
          result: { success: true, output: `${original}${"z".repeat(300)}` },
        },
      } as CliEvent,
      { pageId: "p", bodyId: "b", bytes: 0 }
    );
    const shape = stub.stubEstimate?.outputShape;
    expect(shape).toBeDefined();
    const filler = synthesizeTextFromShape(shape!);
    expect(filler.split("\n").map((line) => line.length)).toEqual([
      2, 0, 4, 300,
    ]);
  });

  it("never throws building or estimating rows from a ctrlyoke tool stub", () => {
    const event: CliEvent = {
      type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
      data: {
        server: "ctrlyoke",
        tool: "read_notes",
        toolCallId: "ctrl-1",
        parameters: { paths: ["src/a.ts"], note: "n".repeat(500) },
        result: { success: true, output: JSON.stringify({ notes: [] }) },
      },
    } as CliEvent;
    const stub = stubPagedEvent(event, { pageId: "p", bodyId: "b", bytes: 0 });
    expect(stub.body).toBeDefined();
    const history = makeHistory();
    const [first] = history.orderedEntries as OrderedCliHistoryEntry[];
    history.orderedEntries.push({
      ...first,
      attemptIndex: 7,
      cliOutput: {
        ...first.cliOutput,
        structured: { events: [stub], metadata: {} },
      },
    });
    const rows = projectRows(history, { outputContentWidth: 500 });
    for (const row of rows) {
      expect(() => estimateOutputRowHeight(row, 13, 500)).not.toThrow();
    }
  });

  it("approximates a content-only edit instead of dropping its diff", () => {
    const event: CliEvent = {
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: {
        path: "src/c.ts",
        oldContent: "a\nb\nc\n",
        newContent: "a\nB\nc\nd\n",
        status: OPERATION_STATUS.COMPLETED,
        success: true,
      },
    } as CliEvent;
    const stub = stubPagedEvent(event, { pageId: "p", bodyId: "b", bytes: 0 });
    const layout = getLayoutEvent(stub);
    expect(
      (layout.data as { structuredPatch?: UnifiedDiffHunk[] }).structuredPatch
    ).toHaveLength(1);
  });
});
