import { describe, expect, it, vi } from "vitest";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));
import {
  buildOutputRows,
  type OutputRenderRow,
  type ScriptOutputRow,
  type StructuredEventRow,
  type SubWorkflowLiveWindowRow,
} from "@utils/outputRows";
import {
  CHILD_LIVE_WINDOW_EVENTS,
  childLatestKeyPrefix,
} from "@utils/childRunLatestRows";
import { cliEntryIdentityKey } from "@root/utils/OutputAttemptIdentity";
import type { WorkflowStep } from "@store/workflowStore";
import type {
  ChildRunLatestOutput,
  ChildRunRowData,
} from "@root/types/WebviewMessageTypes";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { OrderedCliHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_PHASES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  STATUS_MESSAGE_SEVERITY,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
} from "@root/types/DashboardConstants";
import { SCRIPT_OUTPUT_LINES_PER_ROW } from "@utils/outputTruncation";

const STEPS = [
  { name: "lane", status: STEP_STATUS.RUNNING, _runtime: { stepId: "lane" } },
] as unknown as WorkflowStep[];

const PARENT_TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 };
const CHILD_KEY = "queue:0:child:lane#1";
const PREFIX = childLatestKeyPrefix(CHILD_KEY);

const textEvent = (text: string): CliEvent =>
  ({ type: CLI_EVENT_TYPES.TEXT, data: { text } }) as CliEvent;
const editEvent = (path: string): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.FILE_EDIT,
    data: {
      path,
      oldContent: "before",
      newContent: "after",
      status: OPERATION_STATUS.COMPLETED,
    },
  }) as CliEvent;

const CHILD_STEP = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;

/** A finished script attempt of the child's first step. */
function scriptEntry(
  stdout: string,
  extra: Partial<OrderedCliHistoryEntry> & {
    verdict?: boolean;
    stderr?: string;
  } = {}
): OrderedCliHistoryEntry {
  const { verdict, stderr = "", ...entry } = extra;
  const endCondition = entry.phase === EXECUTION_PHASES.END_CONDITION;
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: CHILD_STEP,
    runIndex: 0,
    attemptIndex: 0,
    timestampMs: 200,
    sequence: 2,
    cliOutput: {
      cliCommand: "npm test",
      source: endCondition
        ? SCRIPT_OUTPUT_SOURCES.END_CONDITION
        : SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
      scriptOutput: { command: "npm test", stdout, stderr, exitCode: 0 },
      exitCode: 0,
      elapsed: 1,
      isStreaming: false,
      ...(verdict
        ? {
            scriptVerdict: {
              compareSource: "exitCode",
              operator: "eq",
              actual: "0",
              exitCode: 0,
              outcome: "passed",
              action: "continue",
              durationMs: 1000,
            },
          }
        : {}),
    },
    ...entry,
  } as OrderedCliHistoryEntry;
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

/** The child's tail as the host sends it: one attempt's aggregate. */
function aggregateOutput(
  events: CliEvent[],
  extra: { errorMessage?: string } = {}
): ChildRunLatestOutput {
  return {
    orderedEntries: [
      {
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        timestampMs: 100,
        sequence: 1,
        cliOutput: {
          elapsed: 1,
          isStreaming: false,
          tokens: { prompt: 1, completion: 1, total: 2 },
          structured: { events, metadata: {} },
          ...extra,
        },
      },
    ],
    activityEntries: [],
  };
}

function childRow(overrides: Partial<ChildRunRowData> = {}): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: { segment: "lane", attempt: 1 },
    stepId: "lane",
    name: "Lane workflow",
    executionState: EXECUTION_STATES.COMPLETED,
    stepsRun: 1,
    stepCount: 2,
    descendantCount: 0,
    startedAt: 5000,
    ...overrides,
  };
}

function build(
  child: ChildRunRowData,
  overrides: Partial<Parameters<typeof buildOutputRows>[0]> = {}
): OutputRenderRow[] {
  return buildOutputRows({
    allMessages: [],
    childRunRows: [child],
    steps: STEPS,
    finalStep: null,
    streamingChunks: {},
    finalStepStreamingChunks: {},
    isExecutionActive: true,
    showChangeActions: true,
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

/** The rows after the child's summary: the label and the latest event. */
function latestRows(rows: OutputRenderRow[]): OutputRenderRow[] {
  const summary = rows.findIndex(
    (row) => row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD
  );
  return rows.slice(summary + 1);
}

describe("a running child's live window in the parent's output", () => {
  it("shows no label and keeps the summary as the block's end before the child has output", () => {
    const rows = build(childRow({ executionState: EXECUTION_STATES.RUNNING }));
    expect(latestRows(rows)).toEqual([]);
    expect(rows[rows.length - 1]).toMatchObject({
      rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
      groupEnd: true,
    });
  });

  it("shows its last events, read-only, in one window whose height does not follow them", () => {
    const events = Array.from(
      { length: CHILD_LIVE_WINDOW_EVENTS + 2 },
      (_, i) => textEvent(`event ${i + 1}`)
    );
    const rows = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.RUNNING,
          latestOutput: aggregateOutput(events),
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW,
    ]);
    expect(rows[0]).toMatchObject({
      label: SUB_WORKFLOW_DASHBOARD_LABELS.liveOutput,
    });
    const window = rows[1] as SubWorkflowLiveWindowRow;
    expect(window.groupEnd).toBe(true);
    expect(
      window.rows.map((row) => (row as StructuredEventRow).event.data)
    ).toEqual(events.slice(-CHILD_LIVE_WINDOW_EVENTS).map((e) => e.data));
    for (const row of window.rows) {
      expect(row.key.startsWith(PREFIX)).toBe(true);
      expect(row.isChildLatestEvent).toBe(true);
      expect(row.target).toEqual(PARENT_TARGET);
    }

    const short = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.RUNNING,
          latestOutput: aggregateOutput([textEvent("hi")]),
        })
      )
    )[1] as SubWorkflowLiveWindowRow;
    expect(short.heightPx).toBe(window.heightPx);
    expect(short.estimateSize).toBe(window.estimateSize);
  });
});

describe("what a stopped child ended with, in the parent's output", () => {
  it("renders the child's last row in full under a label, as part of the parent's step", () => {
    const summary = `First paragraph.\n\n${"Long final summary. ".repeat(40)}`;
    const rows = latestRows(
      build(
        childRow({
          latestOutput: aggregateOutput([
            editEvent("src/a.ts"),
            textEvent(summary),
          ]),
        })
      )
    );

    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    ]);
    const [label, event] = rows as [OutputRenderRow, StructuredEventRow];
    expect(label).toMatchObject({
      label: SUB_WORKFLOW_DASHBOARD_LABELS.latestOutput,
    });
    expect(label.target).toEqual(PARENT_TARGET);
    expect(event.event.data).toEqual({ text: summary });
    expect(event.target).toEqual(PARENT_TARGET);
    expect(event.key.startsWith(PREFIX)).toBe(true);
    expect(event.groupEnd).toBe(true);
    expect(event.activityKey).toBeUndefined();
  });

  it("namespaces a diff's keys and follows the pane's collapse default and its own override", () => {
    const output = aggregateOutput([editEvent("src/a.ts")]);
    const expanded = latestRows(
      build(childRow({ latestOutput: output }))
    )[1] as StructuredEventRow;
    expect(expanded.diff?.key.startsWith(PREFIX)).toBe(true);
    expect(expanded.diffKeyBase).toBe(expanded.diff?.key);
    expect(expanded.diff?.isCollapsed).toBe(false);

    const collapsed = latestRows(
      build(childRow({ latestOutput: output }), { defaultDiffCollapsed: true })
    )[1] as StructuredEventRow;
    expect(collapsed.diff?.isCollapsed).toBe(true);

    // A toggle the user made is stored under the parent row's diff key.
    const overridden = latestRows(
      build(childRow({ latestOutput: output }), {
        defaultDiffCollapsed: true,
        diffCollapseState: new Map([[expanded.diff!.key, false]]),
      })
    )[1] as StructuredEventRow;
    expect(overridden.diff?.isCollapsed).toBe(false);
  });

  it("is read-only: the child's rows carry no undo or workspace snapshot", () => {
    const [, event] = latestRows(
      build(
        childRow({ latestOutput: aggregateOutput([editEvent("src/a.ts")]) })
      )
    ) as [OutputRenderRow, StructuredEventRow];
    expect(event.isChildLatestEvent).toBe(true);
    expect(event.workspaceSnapshot).toBeUndefined();
    expect(event.undoRecord).toBeUndefined();
    expect(event.promptUndo).toBeUndefined();
  });

  it("keeps the label in the parent's block without the read-only flag", () => {
    const [label] = latestRows(
      build(childRow({ latestOutput: aggregateOutput([textEvent("hi")]) }))
    );
    expect(label.isChildLatestEvent).toBeUndefined();
  });

  it("shows an error with the last event before it", () => {
    const rows = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.ERROR,
          latestOutput: {
            ...aggregateOutput([textEvent("Working on it")]),
            activityEntries: [
              {
                timestampMs: 200,
                sequence: 2,
                target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
                runIndex: 0,
                attemptIndex: 0,
                kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
                events: [textEvent("Working on it")],
              },
              {
                timestampMs: 300,
                sequence: 3,
                target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
                runIndex: 0,
                attemptIndex: 0,
                kind: OUTPUT_ACTIVITY_KINDS.STATUS,
                text: "Execution failed: harness exited",
                severity: STATUS_MESSAGE_SEVERITY.ERROR,
              },
            ],
          },
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.STATUS,
    ]);
    expect((rows[1] as StructuredEventRow).event.data).toEqual({
      text: "Working on it",
    });
  });

  it("adds a failed child's recorded failure after its last event", () => {
    const rows = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.ERROR,
          failureMessage: "End condition failed",
          latestOutput: aggregateOutput([textEvent("Done, I think")]),
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.ERROR,
    ]);
    expect(rows[2]).toMatchObject({
      key: `${PREFIX}failure`,
      errorMessage: "End condition failed",
      target: PARENT_TARGET,
      groupEnd: true,
    });
  });

  it("shows a failed child's failure even when it produced no output", () => {
    const rows = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.ERROR,
          failureMessage: "Could not start",
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.ERROR,
    ]);
  });

  it("shows the attempt's error row with the event before it, without a second failure row", () => {
    const rows = latestRows(
      build(
        childRow({
          executionState: EXECUTION_STATES.ERROR,
          failureMessage: "Step 1 failed",
          latestOutput: aggregateOutput([], {
            errorMessage: "harness crashed",
          }),
        })
      )
    );
    // The attempt's error row is its last row; nothing came before it.
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.ERROR,
    ]);
    expect(rows[1]).toMatchObject({ errorMessage: "harness crashed" });
  });

  it("shows a script step's whole block, its exit line included", () => {
    const rows = latestRows(
      build(
        childRow({
          latestOutput: {
            orderedEntries: [scriptEntry("all good", { verdict: true })],
            activityEntries: [],
          },
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
  });

  it("does not show the previous response before a final script step", () => {
    const promptEntry = aggregateOutput([textEvent("Step 1 answer")])
      .orderedEntries[0];
    const rows = latestRows(
      build(
        childRow({
          stepCount: 2,
          latestOutput: {
            orderedEntries: [
              promptEntry,
              scriptEntry("all good", {
                target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
                verdict: true,
              }),
            ],
            activityEntries: [],
          },
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
  });

  it("shows an end condition's whole block after the response it checked", () => {
    const rows = latestRows(
      build(
        childRow({
          latestOutput: {
            orderedEntries: [
              aggregateOutput([
                editEvent("src/a.ts"),
                textEvent("Final answer"),
              ]).orderedEntries[0],
              scriptEntry("", {
                phase: EXECUTION_PHASES.END_CONDITION,
                verdict: true,
              }),
            ],
            activityEntries: [],
          },
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
    expect((rows[1] as StructuredEventRow).event.data).toEqual({
      text: "Final answer",
    });
  });

  it("shows a pre-condition by itself", () => {
    const rows = latestRows(
      build(
        childRow({
          latestOutput: {
            orderedEntries: [
              aggregateOutput([textEvent("Earlier answer")]).orderedEntries[0],
              scriptEntry("precondition", {
                phase: EXECUTION_PHASES.PRE_CONDITION,
                verdict: true,
              }),
            ],
            activityEntries: [],
          },
        })
      )
    );
    expect(rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
  });

  it("skips a status block between an end condition and its response", () => {
    const prompt = aggregateOutput([textEvent("Checked answer")])
      .orderedEntries[0];
    const rows = latestRows(
      build(
        childRow({
          latestOutput: {
            orderedEntries: [
              prompt,
              {
                kind: OUTPUT_HISTORY_KINDS.STATUS,
                target: CHILD_STEP,
                timestampMs: 150,
                sequence: 2,
                statusMessage: {
                  message: "Model fallback",
                  severity: STATUS_MESSAGE_SEVERITY.INFO,
                  timestamp: 150,
                },
              },
              scriptEntry("condition", {
                phase: EXECUTION_PHASES.END_CONDITION,
                verdict: true,
                timestampMs: 200,
                sequence: 3,
              }),
            ],
            activityEntries: [],
          },
        })
      )
    );
    expect(rows.some((row) => row.rowKind === OUTPUT_ROW_KINDS.STATUS)).toBe(
      false
    );
    expect(
      rows.find((row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT)
    ).toMatchObject({
      event: { data: { text: "Checked answer" } },
    });
  });

  it("collapses a script's output to its tail and says above the earliest kept line when the host cut it", () => {
    const stdout = lines(SCRIPT_OUTPUT_LINES_PER_ROW + 5);
    const latestOutput: ChildRunLatestOutput = {
      orderedEntries: [scriptEntry(stdout)],
      activityEntries: [],
      cutScriptOutput: [
        {
          key: cliEntryIdentityKey({
            target: CHILD_STEP,
            runIndex: 0,
            attemptIndex: 0,
          }),
          stdout: true,
          stderr: false,
        },
      ],
    };
    const output = (rows: OutputRenderRow[]) =>
      rows.filter(
        (row): row is ScriptOutputRow =>
          row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
      );

    const collapsed = output(latestRows(build(childRow({ latestOutput }))));
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0].tailToggle).toMatchObject({ hiddenLineCount: 5 });
    // Lines are hidden, so the earliest kept line is not on screen yet.
    expect(collapsed[0].outputCut).toBeUndefined();

    const expanded = output(
      latestRows(
        build(childRow({ latestOutput }), {
          scriptOutputExpansionState: new Map([
            [collapsed[0].tailToggle!.key, true],
          ]),
        })
      )
    );
    expect(expanded.map((row) => row.text).join("\n")).toBe(stdout);
    expect(expanded[0].outputCut).toBe(true);
    expect(expanded.slice(1).some((row) => row.outputCut)).toBe(false);
  });

  it.each([
    {
      name: "stdout only",
      stdout: "stdout tail",
      stderr: "stderr tail",
      cut: { stdout: true, stderr: false },
      markerText: "stdout tail",
    },
    {
      name: "stderr only",
      stdout: "stdout kept\n",
      stderr: "stderr tail",
      cut: { stdout: false, stderr: true },
      markerText: "stderr tail",
    },
    {
      name: "both streams",
      stdout: "stdout tail",
      stderr: "stderr tail",
      cut: { stdout: true, stderr: true },
      markerText: "stdout tail",
    },
  ])(
    "places the cut marker at the start of the cut $name",
    ({ stdout, stderr, cut, markerText }) => {
      const key = cliEntryIdentityKey({
        target: CHILD_STEP,
        runIndex: 0,
        attemptIndex: 0,
      });
      const latestOutput: ChildRunLatestOutput = {
        orderedEntries: [scriptEntry(stdout, { stderr })],
        activityEntries: [],
        cutScriptOutput: [{ key, ...cut }],
      };
      const rows = latestRows(build(childRow({ latestOutput }))).filter(
        (row): row is ScriptOutputRow =>
          row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
      );
      expect(rows.find((row) => row.outputCut)?.text).toContain(markerText);
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
      if (cut.stderr && !cut.stdout) {
        expect(rows.find((row) => row.outputCut)?.text).toContain(
          "stderr tail"
        );
        expect(rows.find((row) => row.outputCut)?.text).not.toContain(
          "stdout kept"
        );
      }
    }
  );
});
