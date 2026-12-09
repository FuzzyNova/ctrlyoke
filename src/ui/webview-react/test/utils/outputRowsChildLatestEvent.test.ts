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
  type StructuredEventRow,
} from "@utils/outputRows";
import { childLatestKeyPrefix } from "@utils/childRunLatestRows";
import type { WorkflowStep } from "@store/workflowStore";
import type {
  ChildRunLatestOutput,
  ChildRunRowData,
} from "@root/types/WebviewMessageTypes";
import type { CliEvent } from "@root/types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
  STATUS_MESSAGE_SEVERITY,
  STEP_STATUS,
} from "@root/types/DashboardConstants";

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
    executionState: EXECUTION_STATES.RUNNING,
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

describe("a child attempt's latest event in the parent's output", () => {
  it("shows no label and keeps the summary as the block's end before the child has output", () => {
    const rows = build(childRow());
    expect(latestRows(rows)).toEqual([]);
    expect(rows[rows.length - 1]).toMatchObject({
      rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
      groupEnd: true,
    });
  });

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
});
