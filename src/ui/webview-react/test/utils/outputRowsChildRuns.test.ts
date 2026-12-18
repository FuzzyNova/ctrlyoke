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
import { WebviewLog } from "@utils/logger";
import {
  buildOutputRows,
  type OutputRenderRow,
  type SubWorkflowChildRow,
  type SubWorkflowHeaderRow,
} from "@utils/outputRows";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import type { WorkflowStep } from "@store/workflowStore";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
  STEP_STATUS,
} from "@root/types/DashboardConstants";

const STEPS = [
  { name: "lint", status: STEP_STATUS.COMPLETED },
  { name: "lane", status: STEP_STATUS.COMPLETED, _runtime: { stepId: "lane" } },
] as unknown as WorkflowStep[];

function childRow(overrides: Partial<ChildRunRowData> = {}): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: { segment: "lane", attempt: 1 },
    stepId: "lane",
    name: "Lane workflow",
    executionState: EXECUTION_STATES.COMPLETED,
    stepsRun: 2,
    stepCount: 2,
    descendantCount: 0,
    startedAt: 5000,
    ...overrides,
  };
}

function settlement(
  attempt: number,
  target:
    | { kind: "queue"; stepIndex: number }
    | { kind: "finalStep"; loopIndex: number },
  child: { segment: string; attempt: number } | null = {
    segment: "lane",
    attempt,
  }
): OrderedHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
    target,
    timestampMs: 6000 + attempt,
    sequence: attempt,
    subWorkflowOutput: {
      ...(child ? { child } : {}),
      outcome: child
        ? { status: "completed" }
        : { status: "failed", failureMessage: "no child started" },
    },
  } as OrderedHistoryEntry;
}

function build(
  entries: OrderedHistoryEntry[],
  childRunRows: ChildRunRowData[] | undefined,
  overrides: Partial<Parameters<typeof buildOutputRows>[0]> = {}
): OutputRenderRow[] {
  return buildOutputRows({
    allMessages: mapOrderedHistoryEntriesToMessages(entries),
    childRunRows,
    steps: STEPS,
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

const kinds = (rows: OutputRenderRow[]) => rows.map((row) => row.rowKind);
const childRows = (rows: OutputRenderRow[]) =>
  rows.filter(
    (row): row is SubWorkflowChildRow =>
      row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD
  );
const headerRows = (rows: OutputRenderRow[]) =>
  rows.filter(
    (row): row is SubWorkflowHeaderRow =>
      row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER
  );
const QUEUE_1 = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 } as const;

describe("child summary rows in buildOutputRows", () => {
  it("places the header and row after the step's anchor and drops the settlement status row", () => {
    const rows = build([settlement(1, QUEUE_1)], [childRow()]);

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    ]);
    expect(rows[1]?.target).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    });
  });

  it("frames each attempt as one block: a step header naming the step, then its summary", () => {
    const rows = build([settlement(1, QUEUE_1)], [childRow()]);
    const [header] = headerRows(rows);
    expect(header).toMatchObject({
      stepLabel: "Step 2",
      stepName: "lane",
      showAttempt: false,
      groupStart: true,
    });
    expect(childRows(rows)[0]?.groupEnd).toBe(true);
  });

  it("names the header after the child when the step has no name", () => {
    const rows = build([settlement(1, QUEUE_1)], [childRow()], {
      steps: [
        STEPS[0],
        { ...STEPS[1], name: undefined },
      ] as unknown as WorkflowStep[],
    });
    expect(headerRows(rows)[0]?.stepName).toBe("Lane workflow");
  });

  it("opens the step's section for a child that is still running", () => {
    const rows = build(
      [],
      [childRow({ executionState: EXECUTION_STATES.RUNNING })]
    );

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    ]);
  });

  it("emits one row per attempt in attempt order", () => {
    const rows = build(
      [settlement(1, QUEUE_1), settlement(2, QUEUE_1)],
      [
        childRow({ child: { segment: "lane", attempt: 1 } }),
        childRow({ child: { segment: "lane", attempt: 2 } }),
      ]
    );

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    ]);
    expect(childRows(rows).map((row) => row.child.child.attempt)).toEqual([
      1, 2,
    ]);
    expect(headerRows(rows).every((row) => row.showAttempt)).toBe(true);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("puts a finalStep pass's row under that pass's label", () => {
    const rows = build(
      [
        settlement(
          1,
          { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
          { segment: "final-2", attempt: 1 }
        ),
      ],
      [
        childRow({
          stepId: "finalStep",
          pass: 2,
          child: { segment: "final-2", attempt: 1 },
        }),
      ],
      {
        finalStep: {
          name: "final",
          status: STEP_STATUS.COMPLETED,
        } as WorkflowStep,
      }
    );

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.FINAL_STEP_LABEL,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    ]);
    expect(rows[2]?.target).toEqual({
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      index: 1,
    });
  });

  it("places a parallel member's row after the group header and its own anchor", () => {
    const rows = build([settlement(1, QUEUE_1)], [childRow()], {
      parallelGroups: [
        { id: "parallel-0-1", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER,
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
      OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    ]);
  });

  it("keeps the status row for a settlement with no child run", () => {
    const rows = build([settlement(1, QUEUE_1, null)], []);

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.STATUS,
    ]);
    expect(
      rows[1]?.rowKind === OUTPUT_ROW_KINDS.STATUS && rows[1].status.message
    ).toContain("no child started");
  });

  it("keeps the status row for a settlement whose row the host did not send", () => {
    const rows = build([settlement(1, QUEUE_1)], undefined);

    expect(kinds(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.STATUS,
    ]);
  });

  it("ignores a row whose step is not in the run", () => {
    const rows = build([], [childRow({ stepId: "gone" })]);

    expect(rows).toEqual([]);
  });

  it("gives rows a positive published height estimate", () => {
    const rows = build([settlement(1, QUEUE_1)], [childRow()]);

    expect(childRows(rows)[0]?.estimateSize).toBeGreaterThan(0);
  });
});

describe("child rows: keys, attempt label and unmatched rows", () => {
  const statusMessage = (target: { kind: "queue"; stepIndex: number }) =>
    ({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target,
      timestampMs: 7000,
      sequence: 1,
      statusMessage: { message: "note", severity: "info", timestamp: 7000 },
    }) as unknown as OrderedHistoryEntry;
  const statusKeys = (rows: OutputRenderRow[]) =>
    rows
      .filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STATUS)
      .map((row) => row.key);

  it("keeps status-row keys when a child placeholder drops out", () => {
    const entries = [statusMessage({ kind: "queue", stepIndex: 0 })];
    // Step 1 has only a running child, so it gets a placeholder message that
    // sorts before step 0's status message and shifts its array position.
    const withPlaceholder = build(entries, [
      childRow({
        executionState: EXECUTION_STATES.RUNNING,
        startedAt: 0,
      }),
    ]);
    const withoutPlaceholder = build(entries, []);

    expect(statusKeys(withPlaceholder)).toEqual(statusKeys(withoutPlaceholder));
    expect(statusKeys(withoutPlaceholder).length).toBeGreaterThan(0);
  });

  it("names the attempt of a lone row that is not the first", () => {
    const rows = build(
      [settlement(3, QUEUE_1)],
      [childRow({ child: { segment: "lane", attempt: 3 } })]
    );
    expect(childRows(rows)).toHaveLength(1);
    expect(headerRows(rows)[0]?.showAttempt).toBe(true);
  });

  it("logs a running row whose step is not in the run", () => {
    build(
      [],
      [childRow({ stepId: "gone", executionState: EXECUTION_STATES.RUNNING })]
    );
    expect(WebviewLog.debug).toHaveBeenCalledWith(
      expect.stringContaining("gone")
    );
  });
});

describe("a status line recorded before its step started", () => {
  const status = (
    stepIndex: number,
    timestampMs: number,
    sequence: number
  ): OrderedHistoryEntry =>
    ({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      timestampMs,
      sequence,
      statusMessage: {
        message: `settings notice for step ${stepIndex}`,
        severity: "info",
        timestamp: timestampMs,
      },
    }) as unknown as OrderedHistoryEntry;
  const cli = (
    stepIndex: number,
    timestampMs: number,
    sequence: number
  ): OrderedHistoryEntry =>
    ({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      runIndex: 0,
      attemptIndex: 0,
      timestampMs,
      sequence,
      cliOutput: {
        elapsed: 1,
        isStreaming: false,
        structured: {
          events: [
            {
              type: CLI_EVENT_TYPES.TEXT,
              timestamp: timestampMs,
              data: { text: `step ${stepIndex} output` },
            },
          ],
          metadata: {},
        },
      },
    }) as unknown as OrderedHistoryEntry;
  const sectionOrder = (rows: OutputRenderRow[]) =>
    rows
      .filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STEP_ANCHOR)
      .map((row) => row.target.index);
  const statusTargets = (rows: OutputRenderRow[]) =>
    rows
      .filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STATUS)
      .map((row) => row.target.index);

  it("opens a sub-workflow step's section at its child's start", () => {
    // Step 1's notice was written while the run was paused, before step 0 ran;
    // its child started only after step 0 finished.
    const rows = build(
      [status(1, 1000, 1), cli(0, 2000, 2), settlement(1, QUEUE_1)],
      [childRow({ startedAt: 3000 })]
    );

    expect(sectionOrder(rows)).toEqual([0, 1]);
    const step1Anchor = rows.findIndex(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STEP_ANCHOR && row.target.index === 1
    );
    const step1Status = rows.findIndex(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STATUS
    );
    expect(step1Status).toBeGreaterThan(step1Anchor);
  });

  it("opens a prompt step's section at its first output", () => {
    const rows = build(
      [
        status(1, 1000, 1),
        status(0, 1500, 2),
        cli(0, 2000, 3),
        cli(1, 3000, 4),
      ],
      []
    );

    expect(sectionOrder(rows)).toEqual([0, 1]);
    expect(statusTargets(rows)).toEqual([0, 1]);
  });

  it("keeps the status lines of a step that never ran where they were", () => {
    const rows = build([status(1, 1000, 1), cli(0, 2000, 2)], []);

    expect(sectionOrder(rows)).toEqual([1, 0]);
  });
});

describe("child output visibility", () => {
  const withOutput = (
    executionState: ChildRunRowData["executionState"]
  ): ChildRunRowData =>
    childRow({
      executionState,
      latestOutput: {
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
              structured: {
                events: [
                  {
                    type: CLI_EVENT_TYPES.TEXT,
                    timestamp: 0,
                    data: { text: "child output" },
                  },
                ],
                metadata: {},
              },
            },
          },
        ],
        activityEntries: [],
      },
    });
  it.each([EXECUTION_STATES.RUNNING, EXECUTION_STATES.COMPLETED])(
    "keeps framing and label while hiding %s output",
    (state) => {
      const child = withOutput(state);
      const visible = build([], [child]);
      const key = childRows(visible)[0].key;
      const hidden = build([], [child], {
        hiddenChildOutputKeys: new Set([key]),
      });
      expect(kinds(hidden)).toEqual([
        OUTPUT_ROW_KINDS.STEP_ANCHOR,
        OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
        OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
        OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      ]);
      expect(hidden[3]).toMatchObject({
        hidden: true,
        childKey: key,
        childName: child.name,
        estimateSize: visible[3].estimateSize,
      });
    }
  );
  it("keeps the child's tail unfiltered by kind", () => {
    const rows = build([], [withOutput(EXECUTION_STATES.COMPLETED)], {
      hiddenEventKinds: new Set(Object.values(HISTORY_EVENT_KINDS)),
    });
    expect(kinds(rows)).toContain(OUTPUT_ROW_KINDS.STRUCTURED_EVENT);
    expect(kinds(rows)).not.toContain(OUTPUT_ROW_KINDS.FILTERED_RUN);
  });
  it("returns keys for child attempts present in the built rows", () => {
    const child = withOutput(EXECUTION_STATES.COMPLETED);
    const rows = build([], [child]);
    const key = childRows(rows)[0].key;
    // Capture the complete result through the same input used by the helper.
    const result = buildOutputRows({
      allMessages: [],
      childRunRows: [child],
      steps: STEPS,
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
      hiddenChildOutputKeys: new Set([key]),
    });
    expect([...result.presentChildOutputKeys]).toEqual([key]);
  });
});
