import { describe, expect, it } from "vitest";
import { useUiStore, getOutputFilterEntry } from "@store/uiStore";
import type { WorkflowStep } from "@store/workflowStore";
import {
  buildOutputRows,
  estimateOutputRowHeight,
  getConcurrentGroupArtifactsForStep,
  getConcurrentGroupForStep,
  getParallelGroupForStep,
  getStepOutputArtifacts,
} from "@utils/outputRows";
import {
  mapOrderedHistoryEntriesToMessages,
  type OutputMessage,
} from "@utils/outputProjection";
import type { WorkflowOutputHistory } from "@root/types/OutputHistoryTypes";
import { buildPagedRunHistory } from "@root/utils/RunViewPagedHistory";
import { findOutputReveal } from "@utils/revealOutputAttempt";
import { fillEventBody } from "@utils/runViewBodies";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import { CLI_EVENT_TYPES, OPERATION_STATUS } from "@/types/cliEvents";
import {
  OUTPUT_ROW_GROUP_END_PADDING,
  OUTPUT_ROW_GROUP_START_PADDING,
  TOOL_CALL_BLOCK_VERTICAL_CHROME,
  toolCallLineHeight,
  toolResultLineHeight,
} from "@utils/outputLineMetrics";
import {
  DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
  SCRIPT_OUTPUT_LINES_PER_ROW,
} from "@utils/outputTruncation";
import {
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OUTPUT_ACTIVITY_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  getStreamingChunkKey,
} from "@/types/messages";
import {
  FILE_OPERATION_KINDS,
  HARNESS_CHART_COLORS,
  HARNESS_IDS,
  HISTORY_EVENT_KINDS,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
  STATUS_MESSAGE_SEVERITY,
  STEP_COLOR_MODES,
  STEP_STATUS,
  STEP_TYPES,
  SUBAGENT_SPAWN_STATES,
  EXECUTION_STATES,
  type OutputRowKind,
} from "@root/types/DashboardConstants";
import type { HeadlessApprovalRequestMessage } from "@root/types/WebviewMessageTypes";

describe("outputRows", () => {
  const steps = [{ name: "Analyze code" } as WorkflowStep];

  it("renders a recorded script command once while preserving harness prompt rows", () => {
    const buildRows = (
      source?: (typeof SCRIPT_OUTPUT_SOURCES)[keyof typeof SCRIPT_OUTPUT_SOURCES]
    ) =>
      buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            prompt: "Run the suite",
            data: {
              cliCommand: "npm test",
              structured: {
                events: [{ type: "text", data: { text: "" } }],
                metadata: {},
              },
              elapsed: 0,
              isStreaming: false,
              ...(source ? { source } : {}),
            },
          },
        ],
        steps,
        finalStep: null,
        streamingChunks: {},
        finalStepStreamingChunks: {},
        isExecutionActive: false,
        showChangeActions: false,
        isViewingHistory: true,
        historyOutputs: null,
        workspaceSnapshots: {},
        finalStepWorkspaceSnapshots: {},
        undoRecords: {},
        diffCollapseState: new Map(),
        diffExpansionState: new Map(),
        toolCallExpansionState: new Map(),
        defaultDiffCollapsed: false,
      });

    const scriptRows = buildRows(SCRIPT_OUTPUT_SOURCES.PRE_CONDITION).rows;
    expect(
      scriptRows
        .filter(
          (row) =>
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
            row.rowKind.includes("command")
        )
        .map((row) => row.rowKind)
    ).toEqual([OUTPUT_ROW_KINDS.SCRIPT_COMMAND]);

    const harnessRows = buildRows().rows;
    expect(
      harnessRows
        .filter(
          (row) =>
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
            row.rowKind.includes("command")
        )
        .map((row) => row.rowKind)
    ).toEqual([OUTPUT_ROW_KINDS.PROMPT, OUTPUT_ROW_KINDS.CLI_COMMAND]);
  });

  it("indexes attempt headers and stamps rows with their source attempt", () => {
    const queueTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const finalTarget = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      index: 2,
    } as const;
    const result = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: queueTarget,
          timestamp: 1,
          runIndex: 0,
          attemptIndex: 1,
          phase: EXECUTION_PHASES.PRE_CONDITION,
          data: {
            cliCommand: "node verify.js",
            source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
            structured: { events: [], metadata: {} },
            elapsed: 0,
            isStreaming: false,
          },
        },
        {
          type: "cli",
          target: queueTarget,
          timestamp: 2,
          runIndex: 0,
          attemptIndex: 1,
          prompt: "retry prompt",
          data: {
            structured: {
              events: [
                { type: "text", data: { text: "response one" } },
                { type: "text", data: { text: "response two" } },
              ],
              metadata: {},
            },
            elapsed: 0,
            isStreaming: false,
          },
        },
        {
          type: "cli",
          target: queueTarget,
          timestamp: 3,
          runIndex: 1,
          attemptIndex: 0,
          prompt: "rerun prompt",
          data: {
            structured: { events: [], metadata: {} },
            elapsed: 0,
            isStreaming: false,
          },
        },
        {
          type: "cli",
          target: finalTarget,
          timestamp: 4,
          runIndex: 0,
          attemptIndex: 2,
          prompt: "pass prompt",
          data: {
            structured: { events: [], metadata: {} },
            elapsed: 0,
            isStreaming: false,
          },
        },
        {
          type: OUTPUT_MESSAGE_TYPES.STATUS,
          target: queueTarget,
          timestamp: 5,
          runIndex: 1,
          attemptIndex: 0,
          data: {
            message: "attempt status",
            severity: STATUS_MESSAGE_SEVERITY.INFO,
            timestamp: "now",
            timestampMs: 5,
          },
        },
        {
          type: OUTPUT_MESSAGE_TYPES.STATUS,
          target: queueTarget,
          timestamp: 6,
          data: {
            message: "unscoped status",
            severity: STATUS_MESSAGE_SEVERITY.INFO,
            timestamp: "now",
            timestampMs: 6,
          },
        },
      ],
      steps: [...steps, { name: "Parallel peer" } as WorkflowStep],
      finalStep: { name: "Wrap up", prompt: "Finish" },
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: false,
      isViewingHistory: true,
      historyOutputs: null,
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map(),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map(),
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.RESPONSE]),
      parallelGroups: [
        {
          id: "parallel-0-1",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
      defaultDiffCollapsed: false,
    });

    const firstAttemptHeaderIndex = result.rows.findIndex(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER &&
        row.target === queueTarget &&
        row.runIndex === 0
    );
    expect(result.anchorRowIndexByAttempt.get("queue:0:run0:attempt1")).toBe(
      firstAttemptHeaderIndex
    );
    expect(
      result.rows.findIndex(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
      )
    ).toBeLessThan(firstAttemptHeaderIndex);
    expect(result.anchorRowIndexByAttempt.get("queue:0:run1:attempt0")).toBe(
      result.rows.findIndex(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER &&
          row.target === queueTarget &&
          row.runIndex === 1
      )
    );
    expect(
      result.anchorRowIndexByAttempt.has("finalStep:2:run0:attempt2")
    ).toBe(true);
    expect(
      result.rows
        .filter((row) => row.target === queueTarget && row.attemptIndex === 1)
        .every((row) => row.runIndex === 0)
    ).toBe(true);
    const attemptStatus = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STATUS && row.attemptIndex === 0
    );
    const unscopedStatus = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STATUS &&
        (row.status as { message?: string }).message === "unscoped status"
    );
    expect(attemptStatus).toMatchObject({ runIndex: 1, attemptIndex: 0 });
    expect(unscopedStatus).not.toHaveProperty("attemptIndex");
    expect(unscopedStatus).not.toHaveProperty("runIndex");
  });

  it("adds approval cards to queue steps and final-step passes without output", () => {
    const makeApproval = (
      approvalId: string,
      stepIndex: number
    ): HeadlessApprovalRequestMessage => ({
      type: MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED,
      approvalId,
      requestId: `request-${approvalId}`,
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      toolName: "shell",
      inputSummary: "npm test",
      deadline: 120_000,
      isPending: true,
    });

    const approvals = [
      makeApproval("queue-approval", 0),
      makeApproval("final-approval", -1),
    ];
    const result = buildOutputRows({
      allMessages: [],
      steps,
      finalStep: { name: "Wrap up", prompt: "Finish the workflow" },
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
      pendingHeadlessApprovals: approvals,
      defaultDiffCollapsed: false,
    });

    const approvalRows = result.rows.filter(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.HEADLESS_APPROVAL
    );
    expect(approvalRows).toHaveLength(2);
    expect(approvalRows.map((row) => row.target)).toEqual([
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
    ]);
    expect(approvalRows.map((row) => row.key)).toEqual([
      "queue:0:headless-approval:queue-approval",
      "finalStep:0:headless-approval:final-approval",
    ]);
  });

  it("labels and indents attributed child rows, including siblings and grandchildren", () => {
    const events = [
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          id: "spawn",
          name: "task",
          parameters: {},
          subagentSpawn: {
            description: "Worker",
            children: [
              { agentId: "a", label: "Alpha" },
              { agentId: "b", label: "Beta" },
            ],
            state: SUBAGENT_SPAWN_STATES.RUNNING,
          },
        },
      },
      {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: "before spawn" },
        subagent: { parentToolCallId: "later", agentId: "z" },
      },
      {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: "alpha" },
        subagent: { parentToolCallId: "spawn", agentId: "a" },
      },
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          id: "nested",
          name: "task",
          parameters: {},
          subagentSpawn: {
            description: "Nested",
            state: SUBAGENT_SPAWN_STATES.RUNNING,
          },
        },
        subagent: { parentToolCallId: "spawn", agentId: "a" },
      },
      {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: "grandchild" },
        subagent: { parentToolCallId: "nested", agentId: "g" },
      },
      {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: "beta" },
        subagent: { parentToolCallId: "spawn", agentId: "b" },
      },
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "parent" } },
      {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: "beta resumes" },
        subagent: { parentToolCallId: "spawn", agentId: "b" },
      },
    ];
    const rows = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            structured: { events, metadata: {} },
            elapsed: 1,
            isStreaming: false,
          },
        },
      ],
      steps,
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
    }).rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT);
    const children = rows.filter(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    );
    expect(children[0].subagent).toBeUndefined();
    expect(children[1].subagent?.label).toBe("z");
    expect(children[1].subagent?.depth).toBe(1);
    expect(children[2].subagent?.label).toBe("Alpha");
    expect(children[3].subagent?.label).toBe("Alpha");
    expect(children[4].subagent?.depth).toBe(2);
    // No child label: the spawn's description names it.
    expect(children[4].subagent?.label).toBe("Nested");
    expect(children[5].subagent?.label).toBe("Beta");
    expect(children[2].subagent?.groupKey).not.toBe(
      children[5].subagent?.groupKey
    );
    expect(children[6].subagent).toBeUndefined();
    // The label marks each run of a group's rows: a continuation stays
    // unlabelled, and a child resuming after parent output is relabelled.
    expect(children[2].subagent?.showLabel).toBe(true);
    expect(children[3].subagent?.showLabel).toBe(false);
    expect(children[7].subagent?.label).toBe("Beta");
    expect(children[7].subagent?.showLabel).toBe(true);
  });

  it("gives a web search row the tool-call layout for its result", () => {
    const rows = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.WEB_SEARCH,
                  data: {
                    query: "vitest",
                    output: Array.from({ length: 40 }, (_, i) => `l${i}`).join(
                      "\n"
                    ),
                    success: true,
                  },
                },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      ],
      steps,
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
    }).rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT);

    expect(rows).toHaveLength(1);
    const toolCall =
      rows[0].rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
        ? rows[0].toolCall
        : undefined;
    expect(toolCall?.renderPlan.output.canToggle).toBe(true);
    expect(toolCall?.renderPlan.output.isExpanded).toBe(false);
  });

  it("builds no row for an event that renders nothing, so the subagent label lands on drawn content", () => {
    const subagent = { parentToolCallId: "spawn", agentId: "a" };
    const rows = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.WEB_SEARCH,
                  data: { query: "" },
                  subagent,
                },
                {
                  type: CLI_EVENT_TYPES.TOOL_CALL,
                  data: { name: "", parameters: {} },
                  subagent,
                },
                {
                  type: CLI_EVENT_TYPES.TEXT,
                  data: { text: "found it" },
                  subagent,
                },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      ],
      steps,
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
    }).rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT);

    expect(
      rows.map(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.event.type
      )
    ).toEqual([CLI_EVENT_TYPES.TEXT]);
    expect(rows[0].subagent?.showLabel).toBe(true);
  });

  // Regression: the timeline-v2 migration dropped `CliOutput.prompt` and the
  // prompt row went with it, leaving every attempt as header + command only.
  // The prompt now travels on the attempt's history entry, so these tests
  // drive the real projection (`mapOrderedHistoryEntriesToMessages`) rather
  // than hand-built messages.
  const queueTarget = {
    kind: FINAL_STEP_PHASES.QUEUE,
    stepIndex: 0,
  } as const;

  const buildRowsFor = (
    allMessages: OutputMessage[],
    finalStep: WorkflowStep | null = null
  ) =>
    buildOutputRows({
      allMessages,
      steps,
      finalStep,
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
    }).rows;

  describe("stats row copy text", () => {
    // One attempt streamed as several activity slices, all sharing the same
    // aggregate output — the shape a long running step takes.
    const slicedAttempt = (isStreaming: boolean) =>
      mapOrderedHistoryEntriesToMessages(
        [
          {
            kind: "cli",
            target: queueTarget,
            runIndex: 0,
            attemptIndex: 0,
            cliOutput: {
              cliCommand: "claude -p",
              structured: {
                events: [
                  { type: CLI_EVENT_TYPES.TEXT, data: { text: "All done" } },
                ],
                metadata: {},
              },
              elapsed: 2,
              isStreaming,
            },
            timestampMs: 1000,
            sequence: 1,
          },
        ],
        [1001, 1002, 1003].map((timestampMs, index) => ({
          timestampMs,
          sequence: index + 2,
          target: queueTarget,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: `echo ${index}`, output: `${index}` },
            },
          ],
        }))
      );

    const statsRows = (rows: ReturnType<typeof buildRowsFor>) =>
      rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.STATS);

    it("gives a finished sliced attempt one stats row carrying its text", () => {
      const stats = statsRows(buildRowsFor(slicedAttempt(false)));

      expect(stats).toHaveLength(1);
      expect(stats[0]).toMatchObject({ outputText: "All done" });
    });

    it("leaves the text off while the attempt is still streaming", () => {
      const stats = statsRows(buildRowsFor(slicedAttempt(true)));

      // The elapsed time still earns a stats row, but its Copy button is hidden
      // while streaming, so the costly text is never computed.
      expect(stats).toHaveLength(1);
      expect(stats[0]).toMatchObject({ outputText: undefined });
    });
  });

  describe("prompt row", () => {
    const leadingChrome = (rows: ReturnType<typeof buildRowsFor>) =>
      rows
        .filter(
          (row) =>
            row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER ||
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
            row.rowKind === OUTPUT_ROW_KINDS.CLI_COMMAND
        )
        .map((row) =>
          row.rowKind === OUTPUT_ROW_KINDS.PROMPT
            ? `${row.rowKind}:${row.text}`
            : row.rowKind
        );

    it("shows a completed attempt's prompt between its header and command", () => {
      const rows = buildRowsFor(
        mapOrderedHistoryEntriesToMessages([
          {
            kind: "cli",
            target: queueTarget,
            runIndex: 0,
            attemptIndex: 0,
            prompt: "Fix the failing test",
            cliOutput: {
              cliCommand: "claude -p",
              structured: {
                events: [
                  { type: CLI_EVENT_TYPES.TEXT, data: { text: "Done" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
            timestampMs: 1000,
            sequence: 1,
          },
        ])
      );

      expect(leadingChrome(rows)).toEqual([
        OUTPUT_ROW_KINDS.CLI_HEADER,
        `${OUTPUT_ROW_KINDS.PROMPT}:Fix the failing test`,
        OUTPUT_ROW_KINDS.CLI_COMMAND,
      ]);
    });

    it("shows the prompt exactly once for an attempt rendered from streamed slices", () => {
      // A live attempt renders from its activity slices, not its aggregate;
      // the prompt must still open the attempt, once.
      const rows = buildRowsFor(
        mapOrderedHistoryEntriesToMessages(
          [
            {
              kind: "cli",
              target: queueTarget,
              runIndex: 0,
              attemptIndex: 0,
              prompt: "Summarize the plan",
              cliOutput: {
                cliCommand: "claude -p",
                elapsed: 0,
                isStreaming: true,
                timestampMs: 1000,
              },
              timestampMs: 1000,
              sequence: 1,
            },
          ],
          [1001, 1002].map((timestampMs, index) => ({
            timestampMs,
            sequence: index + 2,
            target: queueTarget,
            runIndex: 0,
            attemptIndex: 0,
            kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
            events: [
              {
                type: CLI_EVENT_TYPES.BASH_COMMAND,
                data: { command: `echo ${index}`, output: `${index}` },
              },
            ],
          }))
        )
      );

      expect(leadingChrome(rows)).toEqual([
        OUTPUT_ROW_KINDS.CLI_HEADER,
        `${OUTPUT_ROW_KINDS.PROMPT}:Summarize the plan`,
        OUTPUT_ROW_KINDS.CLI_COMMAND,
      ]);
    });

    it("shows each finalStep pass's prompt", () => {
      const rows = buildRowsFor(
        mapOrderedHistoryEntriesToMessages([
          {
            kind: "cli",
            target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            prompt: "Review everything",
            cliOutput: {
              structured: {
                events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "ok" } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
            timestampMs: 1000,
            sequence: 1,
          },
        ]),
        { name: "Review", prompt: "Review everything" } as WorkflowStep
      );

      expect(
        rows
          .filter((row) => row.rowKind === OUTPUT_ROW_KINDS.PROMPT)
          .map((row) =>
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ? row.text : undefined
          )
      ).toEqual(["Review everything"]);
    });

    it("does not show a prompt row for a script attempt", () => {
      const rows = buildRowsFor(
        mapOrderedHistoryEntriesToMessages([
          {
            kind: "cli",
            target: queueTarget,
            runIndex: 0,
            attemptIndex: 0,
            phase: EXECUTION_PHASES.PRE_CONDITION,
            prompt: "npm test",
            cliOutput: {
              cliCommand: "npm test",
              source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
              elapsed: 1,
              isStreaming: false,
            },
            timestampMs: 1000,
            sequence: 1,
          },
        ])
      );

      expect(
        rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.PROMPT)
      ).toEqual([]);
    });

    it("keeps a streamed pre-condition and the prompt it continued into as separate attempts", () => {
      // Both run as run 0 / attempt 0 of the step; only the phase tells them
      // apart. Sharing one row block hid the prompt's header, prompt and
      // command rows and the pre-condition's verdict row.
      const rows = buildRowsFor(
        mapOrderedHistoryEntriesToMessages(
          [
            {
              kind: "cli",
              target: queueTarget,
              runIndex: 0,
              attemptIndex: 0,
              phase: EXECUTION_PHASES.PRE_CONDITION,
              prompt: "npm test",
              cliOutput: {
                cliCommand: "npm test",
                source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
                exitCode: 1,
                elapsed: 1,
                isStreaming: false,
                timestampMs: 1000,
                scriptVerdict: {
                  compareSource: "exitCode",
                  operator: "eq",
                  actual: "1",
                  exitCode: 1,
                  outcome: "failed",
                  action: "continue",
                  durationMs: 1000,
                },
              },
              timestampMs: 1000,
              sequence: 1,
            },
            {
              kind: "cli",
              target: queueTarget,
              runIndex: 0,
              attemptIndex: 0,
              prompt: "Fix the failing tests",
              cliOutput: {
                cliCommand: "claude -p",
                elapsed: 0,
                isStreaming: true,
                timestampMs: 3000,
              },
              timestampMs: 3000,
              sequence: 3,
            },
          ],
          [
            {
              timestampMs: 1001,
              sequence: 2,
              target: queueTarget,
              runIndex: 0,
              attemptIndex: 0,
              phase: EXECUTION_PHASES.PRE_CONDITION,
              kind: OUTPUT_ACTIVITY_KINDS.SCRIPT,
              text: "1 failing\n",
            },
            ...[3001, 3002].map((timestampMs, index) => ({
              timestampMs,
              sequence: index + 4,
              target: queueTarget,
              runIndex: 0,
              attemptIndex: 0,
              kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
              events: [
                {
                  type: CLI_EVENT_TYPES.BASH_COMMAND,
                  data: { command: `echo ${index}`, output: `${index}` },
                },
              ],
            })),
          ]
        )
      );

      expect(
        rows
          .filter(
            (row) =>
              row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER ||
              row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
              row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_COMMAND ||
              row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT ||
              row.rowKind === OUTPUT_ROW_KINDS.CLI_COMMAND
          )
          .map((row) =>
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT
              ? `${row.rowKind}:${row.text}`
              : row.rowKind
          )
      ).toEqual([
        OUTPUT_ROW_KINDS.CLI_HEADER,
        OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
        OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
        OUTPUT_ROW_KINDS.CLI_HEADER,
        `${OUTPUT_ROW_KINDS.PROMPT}:Fix the failing tests`,
        OUTPUT_ROW_KINDS.CLI_COMMAND,
      ]);
      const keys = rows.map((row) => row.key);
      expect(new Set(keys).size).toBe(keys.length);
    });
  });

  it("keeps silent end-condition rows visible for every retry attempt", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const entries = [0, 1].flatMap((attemptIndex) => {
      const timestampMs = 1000 + attemptIndex * 10;
      return [
        {
          kind: "cli" as const,
          target,
          runIndex: 0,
          attemptIndex,
          prompt: `Inspect attempt ${attemptIndex}`,
          cliOutput: { cliCommand: "agent", elapsed: 1, isStreaming: false },
          timestampMs,
          sequence: attemptIndex * 3,
        },
        {
          kind: "cli" as const,
          target,
          runIndex: 0,
          attemptIndex,
          phase: EXECUTION_PHASES.END_CONDITION,
          cliOutput: {
            cliCommand: "node condition.js",
            exitCode: 0,
            source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
            elapsed: 0,
            isStreaming: false,
            scriptVerdict: {
              compareSource: "exitCode" as const,
              operator: "eq" as const,
              actual: "0",
              exitCode: 0,
              outcome: "passed" as const,
              action: "continue" as const,
              durationMs: 0,
            },
          },
          timestampMs: timestampMs + 2,
          sequence: attemptIndex * 3 + 1,
        },
      ];
    });
    const allMessages = mapOrderedHistoryEntriesToMessages(
      entries,
      [0, 1].map((attemptIndex) => ({
        timestampMs: 1001 + attemptIndex * 10,
        sequence: attemptIndex * 3 + 2,
        target,
        runIndex: 0,
        attemptIndex,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } }],
      }))
    );
    const rows = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: false,
      isViewingHistory: true,
      historyOutputs: null,
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map(),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map(),
      defaultDiffCollapsed: false,
    }).rows;

    expect(rows.some((row) => row.key.endsWith(":summary"))).toBe(false);
    expect(
      rows
        .filter(
          (row) =>
            row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER ||
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
            row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
            row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_COMMAND ||
            row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT ||
            row.rowKind === OUTPUT_ROW_KINDS.STATS
        )
        .map((row) =>
          row.rowKind === OUTPUT_ROW_KINDS.PROMPT
            ? `${row.rowKind}:${row.text}`
            : row.rowKind
        )
    ).toEqual([
      OUTPUT_ROW_KINDS.CLI_HEADER,
      `${OUTPUT_ROW_KINDS.PROMPT}:Inspect attempt 0`,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.STATS,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      `${OUTPUT_ROW_KINDS.PROMPT}:Inspect attempt 1`,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.STATS,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
    expect(
      rows
        .filter(
          (row) =>
            row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER ||
            row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
            row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
            row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_COMMAND ||
            row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT ||
            row.rowKind === OUTPUT_ROW_KINDS.STATS
        )
        .map(({ runIndex, attemptIndex }) => [runIndex, attemptIndex])
    ).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
    ]);
  });

  it("retains a hidden target anchor and replaces its content with one placeholder", () => {
    const hiddenTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    } as const;
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          structured: {
            events: [{ type: "text", data: { text: "first" } }],
            metadata: {},
          },
          elapsed: 1,
          isStreaming: false,
        },
      },
      ...[0, 1].map((attemptIndex) => ({
        type: "cli" as const,
        target: hiddenTarget,
        timestamp: 1001 + attemptIndex,
        attemptIndex,
        runIndex: 0,
        data: {
          prompt: "Second step",
          response: "second " + attemptIndex,
          elapsed: 1,
          isStreaming: false,
        },
      })),
    ];
    const common = {
      allMessages,
      steps: [{ name: "First" }, { name: "Second" }] as WorkflowStep[],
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
    };

    const visible = buildOutputRows(common);
    const hidden = buildOutputRows({
      ...common,
      hiddenTargetKeys: new Set(["queue:1"]),
    });
    const hiddenRows = hidden.rows.filter(
      (row) =>
        row.target.kind === FINAL_STEP_PHASES.QUEUE &&
        row.target.index === hiddenTarget.index
    );

    expect(hiddenRows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.STEP_HIDDEN,
      // One for each of the step's two attempts.
      OUTPUT_ROW_KINDS.STEP_HIDDEN,
    ]);
    expect(hiddenRows[1]).toMatchObject({
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      stepLabel: "Step 2",
      stepName: "Second",
      estimateSize: 40,
    });
    expect(estimateOutputRowHeight(hiddenRows[1], 13, 760)).toBe(40);
    expect(hidden.firstRowIndexByTarget).toEqual(visible.firstRowIndexByTarget);
    expect(hidden.stepOutputsMap).toEqual(visible.stepOutputsMap);
    expect(hidden.lastCliIndexPerStep).toEqual(visible.lastCliIndexPerStep);
  });

  it("keeps visible row keys stable when a different target is hidden", () => {
    const allMessages: OutputMessage[] = [0, 1, 2].map((index) => ({
      type: "cli" as const,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index },
      timestamp: 1000 + index,
      attemptIndex: 0,
      runIndex: 0,
      data: {
        prompt: "Step " + (index + 1),
        response: "response " + (index + 1),
        elapsed: 1,
        isStreaming: false,
      },
    }));
    const common = {
      allMessages,
      steps: [
        { name: "One" },
        { name: "Two" },
        { name: "Three" },
      ] as WorkflowStep[],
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
    };
    const visible = buildOutputRows(common);
    const hidden = buildOutputRows({
      ...common,
      hiddenTargetKeys: new Set(["queue:1"]),
    });

    const visibleRowKeys = visible.rows
      .filter((row) => row.target.index !== 1)
      .map((row) => row.key);
    const hiddenVisibleRowKeys = hidden.rows
      .filter((row) => row.target.index !== 1)
      .map((row) => row.key);

    expect(hiddenVisibleRowKeys).toEqual(visibleRowKeys);
  });

  it("labels a multi-event opening slice once, not once per event", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    // One `cliOutputEventsAppended` batch routinely carries several events —
    // `[text, bashCommand]` is the harness's most common shape. The label
    // describes the slice, so it must appear once above the batch; stamping it
    // per row painted `⚡ Step 1` above both halves.
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.TEXT,
              data: { text: "I'll read the plan." },
            },
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: "wc -l plan.md", output: "1220 plan.md" },
            },
          ],
        },
        {
          timestampMs: 1001,
          sequence: 2,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: "sed -n 1,5p plan.md", output: "---" },
            },
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: "sed -n 6,9p plan.md", output: "applyTo" },
            },
          ],
        },
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [{ name: "plan" }] as WorkflowStep[],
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
      parallelGroups: [
        {
          id: "parallel-0-1",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
    });

    const eventRows = result.rows.filter(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    );
    expect(eventRows).toHaveLength(4);

    // The label opens the slice and stops there.
    expect(eventRows.map((row) => row.activityFirst === true)).toEqual([
      true,
      false,
      false,
      false,
    ]);

    // The identity bar is carried by every row, including continuation slices.
    expect(eventRows.every((row) => row.stepColor !== undefined)).toBe(true);

    // The label draws the step's own kind glyph, so the opener carries the
    // kind and the continuation rows — which draw no label — carry none.
    expect(eventRows.map((row) => row.activityStepType)).toEqual([
      STEP_TYPES.PROMPT,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("stamps the script kind on a script step's activity label", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.TEXT,
              data: { text: "running the build" },
            },
          ],
        },
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [
        { name: "build", type: STEP_TYPES.SCRIPT, script: "npm run build" },
      ] as WorkflowStep[],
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
      parallelGroups: [
        {
          id: "parallel-0-1",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
    });

    const opener = result.rows.find((row) => row.activityFirst);
    expect(opener?.activityStepType).toBe(STEP_TYPES.SCRIPT);
  });

  it("paints sequential activity rows without sequential activity labels", () => {
    const targetA = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const targetB = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 } as const;
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target: targetA,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "A1",
        },
        {
          timestampMs: 1001,
          sequence: 2,
          target: targetA,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.TEXT,
              data: { text: "A2" },
            },
          ],
        },
        {
          timestampMs: 1002,
          sequence: 3,
          target: targetB,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "B1",
        },
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [{ name: "auth" }, { name: "database" }] as WorkflowStep[],
      finalStep: null,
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
      effectiveHarness: HARNESS_IDS.CLAUDE_CLI,
    });

    const activityRows = result.rows.filter(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE ||
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    );
    expect(activityRows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    ]);
    expect(activityRows.some((row) => row.activityFirst)).toBe(false);
    expect(activityRows.map((row) => row.stepColor)).toEqual([
      HARNESS_CHART_COLORS[HARNESS_IDS.CLAUDE_CLI],
      HARNESS_CHART_COLORS[HARNESS_IDS.CLAUDE_CLI],
      HARNESS_CHART_COLORS[HARNESS_IDS.CLAUDE_CLI],
    ]);
  });

  it("omits output identity bars when step colors are disabled", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "output",
        },
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [{ name: "auth" }] as WorkflowStep[],
      finalStep: null,
      effectiveHarness: HARNESS_IDS.CLAUDE_CLI,
      stepColorMode: STEP_COLOR_MODES.NONE,
      harnessColorSettings: { byHarness: {}, script: "#808080" },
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
    });

    expect(result.rows.some((row) => row.stepColor !== undefined)).toBe(false);
  });

  it("stamps activity labels once per contiguous run in parallel output", () => {
    const targetA = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const targetB = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 } as const;
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target: targetA,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "A1",
        },
        {
          timestampMs: 1001,
          sequence: 2,
          target: targetB,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "B1",
        },
        {
          timestampMs: 1002,
          sequence: 3,
          target: targetA,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "A2",
        },
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [{ name: "auth" }, { name: "database" }] as WorkflowStep[],
      finalStep: null,
      parallelGroups: [
        {
          id: "parallel-0-1",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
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
    });

    const activityRows = result.rows.filter(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE
    );
    expect(activityRows.map((row) => row.activityFirst === true)).toEqual([
      true,
      true,
      true,
    ]);
  });

  // An open interactive terminal keeps writing after its step completes, so a
  // sequential step's follow-up can land under a later step's output. Those
  // resumes are attributed; output that stays contiguous is not.
  describe("sequential follow-up attribution", () => {
    const queue = (stepIndex: number) =>
      ({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex }) as const;
    const finalPass = (loopIndex: number) =>
      ({ kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex }) as const;
    type SliceTarget = ReturnType<typeof queue> | ReturnType<typeof finalPass>;
    interface Slice {
      target: SliceTarget;
      text: string;
      /** Follow-ups stream structured events; the first turn streams text. */
      kind?: "text" | "followUp" | "status";
    }
    const steps = [
      { name: "auth" },
      { name: "database" },
      { name: "api" },
    ] as WorkflowStep[];

    const buildSequentialRows = (
      slices: Slice[],
      options: { finalStep?: WorkflowStep | null; steps?: WorkflowStep[] } = {}
    ) => {
      const allMessages = mapOrderedHistoryEntriesToMessages(
        [],
        slices.map((slice, index) => {
          const base = {
            timestampMs: 1000 + index,
            sequence: index + 1,
            target: slice.target,
            runIndex: 0,
            attemptIndex: 0,
          };
          if (slice.kind === "followUp") {
            return {
              ...base,
              kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
              events: [
                { type: CLI_EVENT_TYPES.TEXT, data: { text: slice.text } },
              ],
            };
          }
          return {
            ...base,
            kind:
              slice.kind === "status"
                ? OUTPUT_ACTIVITY_KINDS.STATUS
                : OUTPUT_ACTIVITY_KINDS.TEXT,
            text: slice.text,
          };
        })
      );
      return buildSequentialRowsFromMessages(allMessages, options);
    };
    const buildSequentialRowsFromMessages = (
      allMessages: OutputMessage[],
      options: { finalStep?: WorkflowStep | null; steps?: WorkflowStep[] } = {}
    ) => {
      const result = buildOutputRows({
        allMessages,
        steps: options.steps ?? steps,
        finalStep: options.finalStep ?? null,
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
        effectiveHarness: HARNESS_IDS.CLAUDE_CLI,
      });
      const contentRows = result.rows.filter(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE ||
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
          row.rowKind === OUTPUT_ROW_KINDS.STATUS
      );
      return { result, contentRows };
    };
    const stamps = (
      rows: ReturnType<typeof buildSequentialRows>["contentRows"]
    ) =>
      rows.map((row) =>
        row.activityFirst
          ? {
              label: row.activityLabel,
              name: row.activityName,
              stepType: row.activityStepType,
            }
          : undefined
      );

    it("labels every follow-up slice that resumes under another step's output", () => {
      const { contentRows } = buildSequentialRows([
        { target: queue(0), text: "A" },
        { target: queue(1), text: "B" },
        { target: queue(2), text: "C" },
        { target: queue(0), text: "A'", kind: "followUp" },
        { target: queue(1), text: "B'", kind: "followUp" },
        { target: queue(0), text: 'A"', kind: "followUp" },
      ]);

      expect(contentRows).toHaveLength(6);
      expect(stamps(contentRows)).toEqual([
        undefined,
        undefined,
        undefined,
        { label: "Step 1", name: "auth", stepType: STEP_TYPES.PROMPT },
        { label: "Step 2", name: "database", stepType: STEP_TYPES.PROMPT },
        { label: "Step 1", name: "auth", stepType: STEP_TYPES.PROMPT },
      ]);
    });

    it("does not label a follow-up that only follows its own step's output", () => {
      const { contentRows } = buildSequentialRows([
        { target: queue(0), text: "A" },
        { target: queue(1), text: "B" },
        { target: queue(1), text: "B'", kind: "followUp" },
      ]);

      expect(contentRows).toHaveLength(3);
      expect(contentRows.some((row) => row.activityFirst)).toBe(false);
    });

    it("does not label a single step's follow-up", () => {
      const { contentRows } = buildSequentialRows(
        [
          { target: queue(0), text: "A" },
          { target: queue(0), text: "A'", kind: "followUp" },
        ],
        { steps: [{ name: "auth" }] as WorkflowStep[] }
      );

      expect(contentRows).toHaveLength(2);
      expect(contentRows.some((row) => row.activityFirst)).toBe(false);
    });

    it("labels a follow-up after a non-activity step block", () => {
      const firstAndLast = mapOrderedHistoryEntriesToMessages(
        [],
        [
          {
            timestampMs: 1000,
            sequence: 1,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            kind: OUTPUT_ACTIVITY_KINDS.TEXT,
            text: "A",
          },
          {
            timestampMs: 1002,
            sequence: 3,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
            events: [
              { type: CLI_EVENT_TYPES.TEXT, data: { text: "A-followup" } },
            ],
          },
        ]
      );
      const middle = {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        timestamp: 1001,
        sequence: 2,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          cliCommand: "",
          scriptOutput: { command: "", stdout: "", stderr: "" },
          responseText: "",
          exitCode: 0,
          elapsed: 0,
          isStreaming: false,
          source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
        },
      } as unknown as OutputMessage;
      const { contentRows } = buildSequentialRowsFromMessages([
        firstAndLast[0],
        middle,
        firstAndLast[1],
      ]);
      const followUp = contentRows[contentRows.length - 1];
      expect(followUp?.activityFirst).toBe(true);
      expect(followUp?.activityLabel).toBe("Step 1");
    });

    it("labels a final-step follow-up as its pass on the CLI and status paths", () => {
      const finalStep = { name: "review" } as WorkflowStep;
      const finalStamp = {
        label: "Final Step Pass 1",
        name: "review",
        stepType: STEP_TYPES.PROMPT,
      };
      const queueStamp = {
        label: "Step 1",
        name: "auth",
        stepType: STEP_TYPES.PROMPT,
      };
      const lead: Slice[] = [
        { target: queue(0), text: "A" },
        { target: finalPass(0), text: "F" },
        { target: queue(0), text: "A'", kind: "followUp" },
      ];

      const cli = buildSequentialRows(
        [...lead, { target: finalPass(0), text: "F'", kind: "followUp" }],
        { finalStep }
      );
      expect(stamps(cli.contentRows)).toEqual([
        undefined,
        undefined,
        queueStamp,
        finalStamp,
      ]);

      const status = buildSequentialRows(
        [
          ...lead,
          { target: finalPass(0), text: "Follow-up", kind: "status" },
          { target: finalPass(0), text: "F'", kind: "followUp" },
        ],
        { finalStep }
      );
      expect(status.contentRows.map((row) => row.rowKind)).toContain(
        OUTPUT_ROW_KINDS.STATUS
      );
      // The status opens the resumed slice; the CLI rows after it continue it.
      expect(stamps(status.contentRows)).toEqual([
        undefined,
        undefined,
        queueStamp,
        finalStamp,
        undefined,
      ]);
    });

    it("charges a stamped resume row the activity label's height", () => {
      const { contentRows } = buildSequentialRows([
        { target: queue(0), text: "A" },
        { target: queue(1), text: "B" },
        { target: queue(0), text: "A'", kind: "followUp" },
      ]);
      const opener = contentRows.find((row) => row.activityFirst);
      if (!opener) throw new Error("Expected a stamped resume row");
      expect(estimateOutputRowHeight(opener, 13, 760)).toBe(
        estimateOutputRowHeight({ ...opener, activityFirst: false }, 13, 760) +
          20
      );
    });
  });

  it("separates the parallel-group predicate from the snapshot-gated undo predicate", () => {
    const parallelGroups = [
      {
        id: "parallel-0-1",
        startIndex: 0,
        endIndex: 1,
        failFast: false,
      },
    ];
    const input = {
      parallelGroups,
      isViewingHistory: false,
      historyOutputs: null,
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
    };

    expect(getParallelGroupForStep(parallelGroups, 1)).toBe(parallelGroups[0]);
    expect(getConcurrentGroupForStep(input, 1)).toBeUndefined();
  });

  it("uses the historical start-step snapshot for concurrent-group lookup", () => {
    const parallelGroups = [
      {
        id: "parallel-0-1",
        startIndex: 0,
        endIndex: 1,
        failFast: false,
      },
    ];
    const groupSnapshot = {
      capturedAt: 1,
      parallelGroupId: "parallel-0-1",
      strategy: "filesystem" as const,
      changedFiles: [],
    };
    const input = {
      parallelGroups,
      isViewingHistory: true,
      historyOutputs: {
        orderedEntries: [],
        promptOutputs: { 0: { workspaceSnapshot: groupSnapshot } },
        runMetadata: {
          runId: 1,
          startedAt: 1,
          executionState: "completed" as never,
        },
      },
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
    };

    expect(getConcurrentGroupArtifactsForStep(input, 1)).toEqual({
      group: parallelGroups[0],
      groupSnapshot,
    });
    expect(getConcurrentGroupForStep(input, 1)).toBe(parallelGroups[0]);
  });

  it("gets queue and final-step output artifacts from live and history data", () => {
    const queueLiveSnapshot = {
      capturedAt: 1,
      strategy: "filesystem" as const,
      changedFiles: [],
    };
    const finalLiveSnapshot = {
      capturedAt: 2,
      strategy: "filesystem" as const,
      changedFiles: [],
    };
    const queueHistorySnapshot = {
      capturedAt: 3,
      strategy: "filesystem" as const,
      changedFiles: [],
    };
    const finalHistorySnapshot = {
      capturedAt: 4,
      strategy: "filesystem" as const,
      changedFiles: [],
    };
    const queueLiveUndoRecord = {
      appliedAt: 1,
      restoredFiles: [],
      redoInstructions: [],
    };
    const finalLiveUndoRecord = {
      appliedAt: 2,
      restoredFiles: [],
      redoInstructions: [],
    };
    const queueHistoryUndoRecord = {
      appliedAt: 3,
      restoredFiles: [],
      redoInstructions: [],
    };
    const finalHistoryUndoRecord = {
      appliedAt: 4,
      restoredFiles: [],
      redoInstructions: [],
    };
    const artifactInput = {
      isViewingHistory: false,
      historyOutputs: null,
      workspaceSnapshots: { 0: queueLiveSnapshot },
      finalStepWorkspaceSnapshots: { 1: finalLiveSnapshot },
      undoRecords: {
        "queue-0": queueLiveUndoRecord,
        "finalStep-1": finalLiveUndoRecord,
      },
    };
    const queueTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const finalTarget = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      index: 1,
    } as const;

    expect(getStepOutputArtifacts(artifactInput, queueTarget)).toEqual({
      workspaceSnapshot: queueLiveSnapshot,
      undoRecord: queueLiveUndoRecord,
    });
    expect(getStepOutputArtifacts(artifactInput, finalTarget)).toEqual({
      workspaceSnapshot: finalLiveSnapshot,
      undoRecord: finalLiveUndoRecord,
    });

    const historyInput = {
      ...artifactInput,
      isViewingHistory: true,
      historyOutputs: {
        orderedEntries: [],
        promptOutputs: {
          0: {
            workspaceSnapshot: queueHistorySnapshot,
            undoRecord: queueHistoryUndoRecord,
          },
        },
        finalStepOutputs: {
          1: {
            workspaceSnapshot: finalHistorySnapshot,
            undoRecord: finalHistoryUndoRecord,
          },
        },
        runMetadata: {
          runId: 1,
          startedAt: 1,
          executionState: "completed" as never,
        },
      },
    };

    expect(getStepOutputArtifacts(historyInput, queueTarget)).toEqual({
      workspaceSnapshot: queueHistorySnapshot,
      undoRecord: queueHistoryUndoRecord,
    });
    expect(getStepOutputArtifacts(historyInput, finalTarget)).toEqual({
      workspaceSnapshot: finalHistorySnapshot,
      undoRecord: finalHistoryUndoRecord,
    });
  });

  it("counts a still-streaming step's reported file edits on its header", () => {
    const result = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            elapsed: 1,
            isStreaming: true,
            workingDirectory: "/repo",
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.FILE_EDIT,
                  data: {
                    path: "src/live.ts",
                    oldContent: "before",
                    newContent: "after",
                    status: OPERATION_STATUS.COMPLETED,
                  },
                },
              ],
              metadata: {},
            },
          },
        },
      ] as OutputMessage[],
      steps: [{ name: "live" }] as WorkflowStep[],
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: true,
      showChangeActions: true,
      isViewingHistory: false,
      historyOutputs: null,
      // No snapshot yet: it is only captured once the step finishes.
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map(),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map(),
      defaultDiffCollapsed: false,
    });

    const headerRow = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
    );
    expect(headerRow?.promptUndo?.summary.total).toBe(1);
  });

  it("puts a concurrent group's only undo on its header row, not on a member", () => {
    const parallelGroups = [
      { id: "parallel-0-1", startIndex: 0, endIndex: 1, failFast: false },
    ];
    const fileEvent = (path: string) => ({
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: {
        path,
        oldContent: "before",
        newContent: "after",
        status: OPERATION_STATUS.COMPLETED,
      },
    });
    const result = buildOutputRows({
      allMessages: [0, 1].map((index) => ({
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index },
        timestamp: 1000 + index,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 1,
          isStreaming: false,
          workingDirectory: "/repo",
          structured: {
            events: [fileEvent(`src/file-${index}.ts`)],
            metadata: {},
          },
        },
      })) as OutputMessage[],
      steps: [{ name: "auth" }, { name: "database" }] as WorkflowStep[],
      finalStep: null,
      parallelGroups,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: true,
      isViewingHistory: false,
      historyOutputs: null,
      // One group-wide snapshot stored against the first member, covering the
      // files both members wrote.
      workspaceSnapshots: {
        0: {
          capturedAt: 1000,
          parallelGroupId: "parallel-0-1",
          strategy: "filesystem",
          changedFiles: [0, 1].map((index) => ({
            path: `src/file-${index}.ts`,
            changeType: FILE_OPERATION_KINDS.CREATED,
            contentAvailableOnDemand: true,
          })),
        },
      },
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map(),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map(),
      defaultDiffCollapsed: false,
    });

    const headerRow = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
    );
    // Both members' files are covered by the one group-wide snapshot.
    expect(headerRow?.promptUndo?.summary.label).toBe("View 2 changes");
    expect(
      headerRow?.promptUndo?.workspaceSnapshot?.changedFiles.every(
        (change) => change.contentAvailableOnDemand
      )
    ).toBe(true);
    expect(
      result.rows
        .filter((row) => row.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER)
        .some((row) => {
          const summary = row.promptUndo?.summary;
          return summary ? summary.undoable > 0 || summary.undone > 0 : false;
        })
    ).toBe(false);
  });

  it("gives every row a unique key and opens each attempt's chrome once across activity slices", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    // Four slices of the SAME (target, run, attempt): the shape the
    // chronological projection produces for one streaming step.
    const allMessages = mapOrderedHistoryEntriesToMessages(
      [],
      [
        {
          timestampMs: 1000,
          sequence: 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: "thinking",
        },
        ...[1, 2, 3].map((offset) => ({
          timestampMs: 1000 + offset,
          sequence: 1 + offset,
          target,
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: `echo ${offset}`, output: `${offset}` },
            },
          ],
        })),
      ]
    );
    const result = buildOutputRows({
      allMessages,
      steps: [{ name: "One" }, { name: "Two" }] as WorkflowStep[],
      finalStep: null,
      parallelGroups: [
        {
          id: "parallel-0-1",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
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
    });

    // A duplicate key makes two rows share one virtualizer measurement and one
    // React DOM node: the pane then renders gaps, jumps while scrolling, and
    // can loop measurement updates into React #185.
    const keys = result.rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);

    // The attempt's chrome opens and closes the block exactly once, no matter
    // how many slices it was projected into.
    const countOf = (kind: OutputRowKind) =>
      result.rows.filter((row) => row.rowKind === kind).length;
    expect(countOf(OUTPUT_ROW_KINDS.CLI_HEADER)).toBe(1);
    expect(countOf(OUTPUT_ROW_KINDS.STATS)).toBeLessThanOrEqual(1);
    expect(result.rows.filter((row) => row.groupStart)).toHaveLength(1);
    expect(result.rows.filter((row) => row.groupEnd)).toHaveLength(1);

    // ActivityAttribution paints a `text-xs` label (16px measured) plus `mb-1`
    // above the row that opens a slice. It is chrome the content estimate
    // cannot see, so the estimate has to carry it.
    const opener = result.rows.find((row) => row.activityFirst);
    if (!opener) throw new Error("Expected a row opening an activity slice");
    expect(estimateOutputRowHeight(opener, 13, 760)).toBe(
      estimateOutputRowHeight({ ...opener, activityFirst: false }, 13, 760) + 20
    );
  });

  it("threads the collapsed tool output line count into Bash and generic tool rows", () => {
    const output = Array.from(
      { length: 8 },
      (_, index) => `line ${index + 1}`
    ).join("\n");
    const result = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            elapsed: 0,
            isStreaming: false,
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.BASH_COMMAND,
                  data: {
                    command: "cat output.txt",
                    output,
                    status: OPERATION_STATUS.COMPLETED,
                  },
                },
                {
                  type: CLI_EVENT_TYPES.TOOL_CALL,
                  data: {
                    name: "read_file",
                    parameters: {},
                    result: { success: true, output },
                  },
                },
              ],
              metadata: {},
            },
          },
        },
      ],
      steps,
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
      collapsedToolOutputLineCount: 4,
      outputContentWidth: 320,
      outputFontSize: 13,
    });

    const bashRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );
    const toolCallRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.TOOL_CALL
    );

    if (
      !bashRow ||
      bashRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !toolCallRow ||
      toolCallRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    ) {
      throw new Error("Expected Bash and generic tool output rows");
    }

    expect(bashRow.collapsedToolOutputLineCount).toBe(4);
    expect(bashRow.collapsedToolOutputMaxCharacters).toBeLessThan(1200);
    expect(bashRow.showParamsLabel).toBe(false);
    expect(toolCallRow.showParamsLabel).toBe(false);
    const headerRow = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
    );
    expect(
      headerRow?.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER &&
        headerRow.narrowLayout
    ).toBe(true);
    expect(toolCallRow.toolCall?.renderPlan.output.visibleLineCount).toBe(4);
    expect(toolCallRow.toolCall?.renderPlan.maxResultChars).toBeLessThan(1200);
  });

  it("uses the shared expansion metadata and height estimate for MCP rows", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const rowKey = "queue:0:run0:attempt0:event:0";
    const output = Array.from(
      { length: 12 },
      (_, index) => `result line ${index + 1}`
    ).join("\n");
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target,
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
                data: {
                  server: "ctrlyoke",
                  tool: "append_queue",
                  parameters: { prompt: "queue the next step" },
                  result: { success: true, output },
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];
    const buildRows = (expansion: {
      paramsExpanded: boolean;
      outputExpanded: boolean;
      errorExpanded: boolean;
    }) =>
      buildOutputRows({
        allMessages,
        steps,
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
        toolCallExpansionState: new Map([[rowKey, expansion]]),
        defaultDiffCollapsed: false,
        outputContentWidth: 760,
        outputFontSize: 13,
      }).rows.find(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.key === rowKey
      );

    const collapsed = buildRows({
      paramsExpanded: false,
      outputExpanded: false,
      errorExpanded: false,
    });
    const expanded = buildRows({
      paramsExpanded: true,
      outputExpanded: true,
      errorExpanded: false,
    });

    if (
      !collapsed ||
      collapsed.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !collapsed.toolCall ||
      !expanded ||
      expanded.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !expanded.toolCall
    ) {
      throw new Error("Expected MCP tool-call rows with expansion metadata");
    }

    expect(collapsed.toolCall.renderPlan.params.visibleLineCount).toBe(0);
    expect(expanded.toolCall.renderPlan.params.visibleLineCount).toBe(1);
    expect(estimateOutputRowHeight(expanded, 13, 760)).toBe(
      expanded.toolCall.renderPlan.totalHeight
    );
    expect(estimateOutputRowHeight(expanded, 13, 760)).toBeGreaterThan(
      estimateOutputRowHeight(collapsed, 13, 760)
    );
  });

  it("estimates custom post_note rows with wrapping at narrow and wide widths", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const row = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target,
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            elapsed: 0,
            isStreaming: false,
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
                  data: {
                    server: "ctrlyoke",
                    tool: "post_note",
                    result: {
                      success: true,
                      output: JSON.stringify({
                        text: "A note with enough words to wrap at a narrow output width. ".repeat(
                          4
                        ),
                        seq: 1,
                      }),
                    },
                  },
                },
              ],
              metadata: {},
            },
          },
        },
      ],
      steps,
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
      outputFontSize: 13,
    }).rows.find(
      (candidate) => candidate.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    );

    if (!row || row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
      throw new Error("Expected the custom post_note output row");
    }
    const narrowHeight = estimateOutputRowHeight(row, 13, 280);
    const wideHeight = estimateOutputRowHeight(row, 13, 900);
    const rawExpandedRow = {
      ...row,
      toolCall: {
        ...row.toolCall!,
        expansion: { ...row.toolCall!.expansion, rawExpanded: true },
      },
    };
    expect(narrowHeight).toBeGreaterThan(wideHeight);
    expect(narrowHeight).toBeLessThan(700);
    expect(wideHeight).toBeGreaterThan(64);
    expect(estimateOutputRowHeight(rawExpandedRow, 13, 280)).toBeGreaterThan(
      narrowHeight
    );
  });

  it("adds a verdict between the response and stats rows", () => {
    const result = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            cliCommand: "npm test",
            scriptOutput: { command: "npm test", stdout: "PASS", stderr: "" },
            elapsed: 1.2,
            isStreaming: false,
            source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
            scriptVerdict: {
              compareSource: "stdout",
              operator: "eq",
              expected: "PASS",
              actual: "PASS",
              exitCode: 0,
              outcome: "passed",
              action: "continue",
              durationMs: 1200,
            },
          },
        },
      ],
      steps,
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
    });

    expect(result.rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
    const verdictRow = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT
    );
    expect(verdictRow?.estimateSize).toBeGreaterThan(0);
    expect(verdictRow).toMatchObject({ expanded: false });
    if (!verdictRow || verdictRow.rowKind !== OUTPUT_ROW_KINDS.SCRIPT_VERDICT) {
      throw new Error("Expected a script verdict row");
    }
    expect(estimateOutputRowHeight(verdictRow, 13, 240)).toBeGreaterThan(
      estimateOutputRowHeight(verdictRow, 13, 1200)
    );
  });

  it("renders a background-work hold as a structured row sized by its task lines", () => {
    const buildHoldRow = (
      pendingTasks: Array<{ description?: string; command?: string }>
    ) => {
      const result = buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              elapsed: 0,
              isStreaming: true,
              structured: {
                events: [
                  {
                    type: CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD,
                    data: {
                      heldAt: 2000,
                      awaitingResumedTurn: false,
                      pendingTasks,
                    },
                  },
                ],
                metadata: {},
              },
            },
          },
        ],
        steps,
        finalStep: null,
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
      });
      const row = result.rows.find(
        (candidate) =>
          candidate.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          candidate.event.type === CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD
      );
      if (!row) throw new Error("Expected a background-work hold row");
      return row;
    };

    const nameOnly = buildHoldRow([{ command: "npm test" }]);
    const nameAndCommand = buildHoldRow([
      { description: "Run tests", command: "npm test" },
    ]);
    expect(
      estimateOutputRowHeight(nameAndCommand, 13, 760) -
        estimateOutputRowHeight(nameOnly, 13, 760)
    ).toBe(toolCallLineHeight(13));
  });

  it("keeps streaming chunks isolated by execution phase", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        data: {
          cliCommand: "npm run pre",
          scriptOutput: { command: "npm run pre", stdout: "", stderr: "" },
          elapsed: 0,
          isStreaming: true,
          source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
        },
      },
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1001,
        phase: EXECUTION_PHASES.END_CONDITION,
        data: {
          cliCommand: "npm run end",
          scriptOutput: { command: "npm run end", stdout: "", stderr: "" },
          elapsed: 0,
          isStreaming: true,
          source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {
        [getStreamingChunkKey(0, EXECUTION_PHASES.PRE_CONDITION)]: "pre output",
        [getStreamingChunkKey(0, EXECUTION_PHASES.END_CONDITION)]: "end output",
      },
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
    });

    expect(
      result.rows
        .filter((row) => row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT)
        .map((row) => row.text)
    ).toEqual(["pre output", "end output"]);
  });

  // The scroll anchor lock finds the row being read by its key. A response
  // that changed key when it stopped streaming vanished from under a user
  // reading it, and the pane dropped to the bottom.
  it.each([
    { label: "plain response", source: undefined },
    { label: "script output", source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION },
  ])("keeps a $label's row keys when it stops streaming", ({ source }) => {
    const phase = source ? EXECUTION_PHASES.PRE_CONDITION : undefined;
    const buildResponseKeys = (isStreaming: boolean) =>
      buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            phase,
            data: {
              elapsed: 1,
              isStreaming,
              ...(source
                ? {
                    cliCommand: "npm run pre",
                    source,
                    scriptOutput: isStreaming
                      ? undefined
                      : { command: "npm run pre", stdout: "done", stderr: "" },
                  }
                : { response: isStreaming ? undefined : "done" }),
            },
          },
        ] as OutputMessage[],
        steps,
        finalStep: null,
        streamingChunks: isStreaming
          ? { [getStreamingChunkKey(0, phase)]: "done" }
          : {},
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
      })
        .rows.filter(
          (row) =>
            row.rowKind ===
            (source
              ? OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
              : OUTPUT_ROW_KINDS.PLAIN_RESPONSE)
        )
        .map((row) => row.key);

    const streamingKeys = buildResponseKeys(true);
    expect(streamingKeys).toHaveLength(1);
    expect(buildResponseKeys(false)).toEqual(streamingKeys);
  });

  it("projects queue output into flat rows in render order", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          cliCommand: "copilot -p",
          structured: {
            events: [{ type: "text", data: { text: "Done." } }],
            metadata: {},
          },
          elapsed: 1.2,
          isStreaming: false,
          tokens: { prompt: 10, completion: 5 },
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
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
    });

    expect(result.rows.map((row) => row.rowKind)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.CLI_COMMAND,
      OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      OUTPUT_ROW_KINDS.STATS,
    ]);
    expect(result.firstRowIndexByTarget.get("queue:0")).toBe(0);
    expect(result.lastCliIndexPerStep.get("queue:0")).toBe(0);
  });

  it("marks sent prompt rows so they render without a workspace command prefix", () => {
    const result = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            cliCommand: "Actual sent prompt text",
            cliCommandSentToRunningTerminal: true,
            structured: {
              events: [{ type: "text", data: { text: "" } }],
              metadata: {},
            },
            elapsed: 0,
            isStreaming: false,
          },
        },
      ],
      steps,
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
    });

    expect(
      result.rows.find((row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_COMMAND)
    ).toMatchObject({
      rowKind: OUTPUT_ROW_KINDS.CLI_COMMAND,
      command: "Actual sent prompt text",
      sentToRunningTerminal: true,
    });
  });

  it("keeps diff row keys stable when unrelated streaming chunks change", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.COMPLETED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-const a = 1;", "+const a = 2;"],
                    },
                  ],
                },
              },
            ],
            metadata: {},
          },
        },
      },
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        timestamp: 1001,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          structured: {
            events: [{ type: "text", data: { text: "" } }],
            metadata: {},
          },
          elapsed: 0,
          isStreaming: true,
        },
      },
    ];

    const baseInput = {
      allMessages,
      steps: [{ name: "Edit file" }, { name: "Stream text" }] as WorkflowStep[],
      finalStep: null,
      finalStepStreamingChunks: {},
      isExecutionActive: true,
      showChangeActions: false,
      isViewingHistory: false,
      historyOutputs: null,
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map<string, boolean>(),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map(),
      defaultDiffCollapsed: false,
    };

    const first = buildOutputRows({
      ...baseInput,
      streamingChunks: { 1: "alpha" },
    });
    const second = buildOutputRows({
      ...baseInput,
      streamingChunks: { 1: "beta" },
    });

    const firstDiffRow = first.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );
    const secondDiffRow = second.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );

    expect(firstDiffRow?.key).toBe(secondDiffRow?.key);
    expect(firstDiffRow?.rowKind).toBe(OUTPUT_ROW_KINDS.STRUCTURED_EVENT);
    expect(secondDiffRow?.rowKind).toBe(OUTPUT_ROW_KINDS.STRUCTURED_EVENT);
  });

  it("uses split-view diff runs when projecting desktop minimap metadata", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.COMPLETED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-const a = 1;", "+const a = 2;"],
                    },
                  ],
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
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
      diffViewType: "split",
    });

    const diffRow = result.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );

    if (!diffRow || diffRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
      throw new Error("Expected a structured diff row");
    }

    expect(diffRow.diff?.runs).toEqual([
      { count: 1, addedLines: 1, removedLines: 1 },
    ]);
    expect(diffRow.diff?.renderPlan.renderedRows).toBe(1);
    expect(diffRow.diff?.renderPlan.viewType).toBe("split");
    expect(estimateOutputRowHeight(diffRow)).toBeGreaterThan(80);
  });

  it("does not create minimap diff metadata for hidden duplicate edit previews", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.INITIATED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-const a = 1;", "+const a = 2;"],
                    },
                  ],
                },
              },
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.COMPLETED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-const a = 1;", "+const a = 2;"],
                    },
                  ],
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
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
    });

    const diffRows = result.rows.filter(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );

    expect(diffRows).toHaveLength(1);
  });

  it("threads diff gap and tool call expansion state into structured rows", () => {
    const beforeContent = Array.from(
      { length: 42 },
      (_, index) => `line ${index + 1}`
    ).join("\n");
    const diffKey = "cy-diff-q-0-r0-a0-e0";
    const toolRowKey = "queue:1:run0:attempt0:event:0";
    const expandedGaps = new Map<number, number>([[1, 27]]);
    const steps = [
      { name: "Expand diff" },
      { name: "Call tool" },
    ] as WorkflowStep[];
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.COMPLETED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-line 1", "+updated start"],
                    },
                    {
                      oldStart: 42,
                      oldLines: 1,
                      newStart: 42,
                      newLines: 1,
                      lines: ["-line 42", "+updated end"],
                    },
                  ],
                },
              },
            ],
            metadata: {},
          },
        },
      },
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        timestamp: 1001,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.TOOL_CALL,
                data: {
                  name: "write_memory",
                  parameters: {
                    subject: "output-layout",
                    detail: "lift expansion state",
                  },
                  result: {
                    success: true,
                    output: Array.from(
                      { length: 12 },
                      (_, index) => `line ${index + 1}`
                    ).join("\n"),
                  },
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: false,
      isViewingHistory: false,
      historyOutputs: null,
      workspaceSnapshots: {
        0: {
          capturedAt: Date.now(),
          strategy: "git",
          git: {
            headCommit: "0123456789abcdef0123456789abcdef01234567",
            branch: "main",
          },
          changedFiles: [
            {
              path: "src/example.ts",
              changeType: "modified",
              beforeContent,
              structuredPatch: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 1,
                  lines: ["-line 1", "+updated start"],
                },
                {
                  oldStart: 42,
                  oldLines: 1,
                  newStart: 42,
                  newLines: 1,
                  lines: ["-line 42", "+updated end"],
                },
              ],
            },
          ],
        },
      },
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map([[diffKey, false]]),
      diffExpansionState: new Map([[diffKey, expandedGaps]]),
      toolCallExpansionState: new Map([
        [
          toolRowKey,
          {
            paramsExpanded: true,
            outputExpanded: true,
            errorExpanded: false,
          },
        ],
      ]),
      defaultDiffCollapsed: false,
      diffViewType: "unified",
    });
    const baseResult = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: false,
      isViewingHistory: false,
      historyOutputs: null,
      workspaceSnapshots: {
        0: {
          capturedAt: Date.now(),
          strategy: "git",
          git: {
            headCommit: "0123456789abcdef0123456789abcdef01234567",
            branch: "main",
          },
          changedFiles: [
            {
              path: "src/example.ts",
              changeType: "modified",
              beforeContent,
              structuredPatch: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 1,
                  lines: ["-line 1", "+updated start"],
                },
                {
                  oldStart: 42,
                  oldLines: 1,
                  newStart: 42,
                  newLines: 1,
                  lines: ["-line 42", "+updated end"],
                },
              ],
            },
          ],
        },
      },
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffCollapseState: new Map([[diffKey, false]]),
      diffExpansionState: new Map(),
      toolCallExpansionState: new Map([
        [
          toolRowKey,
          {
            paramsExpanded: false,
            outputExpanded: false,
            errorExpanded: false,
          },
        ],
      ]),
      defaultDiffCollapsed: false,
      diffViewType: "unified",
    });

    const diffRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.diff?.key === diffKey
    );
    const toolRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.key === toolRowKey
    );
    const baseToolRow = baseResult.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.key === toolRowKey
    );
    const baseDiffRow = baseResult.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.diff?.key === diffKey
    );

    if (
      !diffRow ||
      diffRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !diffRow.diff
    ) {
      throw new Error("Expected diff row");
    }
    if (
      !toolRow ||
      toolRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !toolRow.toolCall
    ) {
      throw new Error("Expected tool-call row");
    }
    if (
      !baseToolRow ||
      baseToolRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !baseToolRow.toolCall
    ) {
      throw new Error("Expected base tool-call row");
    }
    if (
      !baseDiffRow ||
      baseDiffRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    ) {
      throw new Error("Expected base diff row");
    }

    expect(diffRow.diff.expandedGaps).toBe(expandedGaps);
    expect(diffRow.diff.renderPlan.gapExpansion).toEqual({
      model: "exact",
      requestedGaps: 1,
      appliedGaps: 1,
    });
    expect(diffRow.diff.renderPlan.totalHeight).toBe(
      estimateOutputRowHeight(diffRow)
    );
    expect(estimateOutputRowHeight(diffRow)).toBeGreaterThan(
      estimateOutputRowHeight(baseDiffRow)
    );
    expect(baseDiffRow.diff?.renderPlan.gapExpansion).toEqual({
      model: "none",
      requestedGaps: 0,
      appliedGaps: 0,
    });
    expect(toolRow.toolCall.expansion).toEqual({
      paramsExpanded: true,
      outputExpanded: true,
      errorExpanded: false,
    });
    expect(toolRow.toolCall.renderPlan.paramsLineCount).toBe(2);
    expect(toolRow.toolCall.renderPlan.outputLineCount).toBe(12);
    expect(toolRow.toolCall.renderPlan.params.visibleLineCount).toBe(2);
    expect(toolRow.toolCall.renderPlan.output.visibleLineCount).toBe(12);
    // Expanded output shows every line, so the preview reports it as untruncated.
    expect(toolRow.toolCall.renderPlan.isOutputTruncated).toBe(false);
    expect(toolRow.toolCall.renderPlan.totalHeight).toBe(
      estimateOutputRowHeight(toolRow)
    );
    expect(baseToolRow.toolCall.renderPlan.params.visibleLineCount).toBe(0);
    // Collapsed to DEFAULT_COLLAPSED_TOOL_OUTPUT_LINE_COUNT of the 12 lines.
    expect(baseToolRow.toolCall.renderPlan.output.visibleLineCount).toBe(
      DEFAULT_COLLAPSED_OUTPUT_MAX_LINES
    );
    expect(baseToolRow.toolCall.renderPlan.output.hiddenLineCount).toBe(
      12 - DEFAULT_COLLAPSED_OUTPUT_MAX_LINES
    );
    expect(baseToolRow.toolCall.renderPlan.totalHeight).toBe(
      estimateOutputRowHeight(baseToolRow)
    );
    expect(estimateOutputRowHeight(toolRow)).toBeGreaterThan(
      estimateOutputRowHeight(baseToolRow)
    );
  });

  it("scales plain-response estimates with available output width", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: true,
        },
      },
    ];

    const narrow = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {
        [getStreamingChunkKey(0)]:
          "This is a long response line intended to wrap multiple times in a narrow panel width and much less in a wide panel width.",
      },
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
      outputContentWidth: 320,
    });
    const wide = buildOutputRows({
      allMessages,
      steps,
      finalStep: null,
      streamingChunks: {
        [getStreamingChunkKey(0)]:
          "This is a long response line intended to wrap multiple times in a narrow panel width and much less in a wide panel width.",
      },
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
      outputContentWidth: 960,
    });

    const narrowResponse = narrow.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE
    );
    const wideResponse = wide.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE
    );

    if (!narrowResponse || !wideResponse) {
      throw new Error("Expected plain response rows");
    }

    expect(narrowResponse.estimateSize).toBeGreaterThan(
      wideResponse.estimateSize
    );
  });

  it("estimates a multi-column markdown table far taller than plain prose", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const tableText = [
      "| ID | Name | Category | Status | Owner | Priority | Notes | Start Date | End Date | Details |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...Array.from(
        { length: 10 },
        (_, i) =>
          `| ${i + 1} | Alpha | Planning | In Progress | Maya | High | Building the first pass of the markdown renderer with theme-aware output | 2026-06-01 | 2026-06-05 | Define acceptance criteria, identify integration points, and document any cross-layer contract changes before implementation begins. |`
      ),
    ].join("\n");

    const tableRow = {
      key: "table",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      text: tableText,
      rawTextOutput: false,
      animated: false,
      estimateSize: 0,
    } as const;

    // Same character volume rendered as plain prose (no table layout).
    const proseRow = {
      ...tableRow,
      key: "prose",
      text: tableText.replace(/\|/g, " "),
    } as const;

    const tableHeight = estimateOutputRowHeight(tableRow, 13, 600);
    const proseHeight = estimateOutputRowHeight(proseRow, 13, 600);

    // The column-aware estimate must account for narrow columns wrapping each
    // cell over many lines — historically this regressed to a ~3× underestimate
    // (≈1100px) when streamdown's table renderer replaced the custom one.
    expect(tableHeight).toBeGreaterThan(2500);
    expect(tableHeight).toBeGreaterThan(proseHeight * 2);
  });

  it("estimates a small fitting table close to one line per row", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const smallTable = [
      "| Key | Value |",
      "|---|---|",
      "| a | 1 |",
      "| b | 2 |",
      "| c | 3 |",
    ].join("\n");

    const row = {
      key: "small-table",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      text: smallTable,
      rawTextOutput: false,
      animated: false,
      estimateSize: 0,
    } as const;

    const height = estimateOutputRowHeight(row, 13, 760);
    // 4 single-line rows + streamdown wrapper chrome — well under a wrapped
    // many-column table, but above the bare wrapper chrome.
    expect(height).toBeGreaterThan(120);
    expect(height).toBeLessThan(400);
  });

  it("scales bash structured-event estimates with content length and width", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.BASH_COMMAND,
                data: {
                  command: "npm test -- --runInBand --reporter verbose",
                  status: OPERATION_STATUS.COMPLETED,
                  output: Array.from(
                    { length: 20 },
                    (_, index) => `log line ${index + 1}`
                  ).join("\n"),
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const result = buildOutputRows({
      allMessages,
      steps,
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
      outputContentWidth: 360,
    });

    const bashRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );

    if (!bashRow || bashRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
      throw new Error("Expected bash structured-event row");
    }

    // A ● block's height is exactly my-2 plus whole header and ⎿ result lines —
    // profiler measurements land on this grid with zero residual. A collapsed
    // section adds two block lines at the result line height: the "Show full
    // output" toggle above the preview and the hidden-lines notice below it.
    expect(bashRow.estimateSize).toBe(
      TOOL_CALL_BLOCK_VERTICAL_CHROME +
        toolCallLineHeight(13) +
        (DEFAULT_COLLAPSED_OUTPUT_MAX_LINES + 2) * toolResultLineHeight(13)
    );
  });

  it("uses the newline-adjusted collapsed preview in bash row-height estimates", () => {
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.BASH_COMMAND,
                data: {
                  command: "node script.js",
                  status: OPERATION_STATUS.COMPLETED,
                  output: "a\nb\nc\nd\n",
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];
    const result = buildOutputRows({
      allMessages,
      steps,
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
      outputContentWidth: 360,
    });

    const bashRow = result.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );

    if (!bashRow || bashRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
      throw new Error("Expected bash structured-event row");
    }

    expect(bashRow.estimateSize).toBe(
      TOOL_CALL_BLOCK_VERTICAL_CHROME +
        toolCallLineHeight(13) +
        4 * toolResultLineHeight(13)
    );
  });

  it("uses collapsed character-limited bash previews in row estimates", () => {
    const rowKey = "queue:0:run0:attempt0:event:0";
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.BASH_COMMAND,
                data: {
                  command: "node script.js",
                  status: OPERATION_STATUS.COMPLETED,
                  output: "x".repeat(5000),
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];
    const baseInput = {
      allMessages,
      steps,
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
      outputContentWidth: 360,
    };

    const collapsed = buildOutputRows(baseInput);
    const expanded = buildOutputRows({
      ...baseInput,
      bashExpansionState: new Map([
        [
          rowKey,
          {
            commandExpanded: false,
            outputExpanded: true,
            errorExpanded: false,
          },
        ],
      ]),
    });

    const collapsedRow = collapsed.rows.find((row) => row.key === rowKey);
    const expandedRow = expanded.rows.find((row) => row.key === rowKey);

    if (!collapsedRow || !expandedRow) {
      throw new Error("Expected bash rows");
    }

    expect(collapsedRow.estimateSize).toBeLessThan(expandedRow.estimateSize);
  });

  it("estimates bash rows from sanitized terminal output", () => {
    const cleanLine = "ok";
    const noisyLine = `\u001b[32m${cleanLine}\u001b[0m\u0007`;
    const buildWithOutput = (output: string) =>
      buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              elapsed: 0.5,
              isStreaming: false,
              structured: {
                events: [
                  {
                    type: CLI_EVENT_TYPES.BASH_COMMAND,
                    data: {
                      command: "printf",
                      status: OPERATION_STATUS.COMPLETED,
                      output,
                    },
                  },
                ],
                metadata: {},
              },
            },
          },
        ],
        steps,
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
        outputContentWidth: 360,
      });

    const cleanRow = buildWithOutput(cleanLine).rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );
    const noisyRow = buildWithOutput(noisyLine).rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    );

    if (!cleanRow || !noisyRow) {
      throw new Error("Expected bash rows");
    }

    expect(noisyRow.estimateSize).toBe(cleanRow.estimateSize);
  });

  it("scales file-operation structured-event estimates with wrapped path width", () => {
    const longPath = `src/${"deeply-nested-segment/".repeat(10)}example-file-with-a-very-long-name.ts`;
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_READ,
                data: {
                  path: longPath,
                  status: OPERATION_STATUS.COMPLETED,
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const narrow = buildOutputRows({
      allMessages,
      steps,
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
      outputContentWidth: 320,
    });
    const wide = buildOutputRows({
      allMessages,
      steps,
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
      outputContentWidth: 960,
    });

    const narrowRow = narrow.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.FILE_READ
    );
    const wideRow = wide.rows.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.FILE_READ
    );

    if (
      !narrowRow ||
      narrowRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !wideRow ||
      wideRow.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    ) {
      throw new Error("Expected file-read structured-event rows");
    }

    expect(narrowRow.estimateSize).toBeGreaterThan(wideRow.estimateSize);
  });

  it("scales diff structured-event estimates with wrapped line length and width", () => {
    const longRemovedLine = `-${"legacyWrappedSegment ".repeat(40)}`;
    const longAddedLine = `+${"replacementWrappedSegment ".repeat(38)}`;
    const allMessages: OutputMessage[] = [
      {
        type: "cli",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        timestamp: 1000,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          elapsed: 0.5,
          isStreaming: false,
          structured: {
            events: [
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/example.ts",
                  status: OPERATION_STATUS.COMPLETED,
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 2,
                      newStart: 1,
                      newLines: 2,
                      lines: [longRemovedLine, longAddedLine],
                    },
                  ],
                },
              },
            ],
            metadata: {},
          },
        },
      },
    ];

    const narrow = buildOutputRows({
      allMessages,
      steps,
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
      diffViewType: "unified",
      outputContentWidth: 320,
    });
    const wide = buildOutputRows({
      allMessages,
      steps,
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
      diffViewType: "unified",
      outputContentWidth: 960,
    });

    const narrowDiff = narrow.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );
    const wideDiff = wide.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
    );

    if (
      !narrowDiff ||
      narrowDiff.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      !wideDiff ||
      wideDiff.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    ) {
      throw new Error("Expected diff structured-event rows");
    }

    expect(narrowDiff.estimateSize).toBeGreaterThan(wideDiff.estimateSize);
    expect(narrowDiff.diff?.renderPlan.totalHeight).toBe(
      narrowDiff.estimateSize
    );
    expect(wideDiff.diff?.renderPlan.totalHeight).toBe(wideDiff.estimateSize);
    expect(narrowDiff.diff?.renderPlan.renderedRows).toBe(2);
  });

  it("grows a collapsed diff row by one header line when its path wraps", () => {
    const buildDiffRow = (path: string) => {
      const rows = buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              elapsed: 0.5,
              isStreaming: false,
              structured: {
                events: [
                  {
                    type: CLI_EVENT_TYPES.FILE_EDIT,
                    data: {
                      path,
                      status: OPERATION_STATUS.COMPLETED,
                      structuredPatch: [
                        {
                          oldStart: 1,
                          oldLines: 1,
                          newStart: 1,
                          newLines: 1,
                          lines: ["-before", "+after"],
                        },
                      ],
                    },
                  },
                ],
                metadata: {},
              },
            },
          },
        ],
        steps,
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
        defaultDiffCollapsed: true,
        diffViewType: "unified",
        outputFontSize: 13,
        outputContentWidth: 480,
      }).rows;

      const row = rows.find(
        (entry) => entry.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
      );
      if (
        !row ||
        row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
        !row.diff
      ) {
        throw new Error("Expected a collapsed diff structured-event row");
      }
      return row;
    };

    const short = buildDiffRow("src/example.ts");
    const wrapped = buildDiffRow(
      `src/${"deeply-nested-segment/".repeat(3)}example.ts`
    );

    expect(short.diff?.isCollapsed).toBe(true);
    expect(wrapped.diff?.isCollapsed).toBe(true);
    // The `● Edited <path>` header the diff hangs under wraps to a second line;
    // that line is worth a third of a collapsed row's height, so leaving the
    // plan's tool header at a flat single line put every long-path diff row off
    // by exactly this much.
    expect(wrapped.estimateSize - short.estimateSize).toBe(
      toolCallLineHeight(13)
    );
  });

  it("adds group-boundary padding to a CLI group's first and last rows", () => {
    const { rows } = buildOutputRows({
      allMessages: [
        {
          type: "cli",
          target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
          timestamp: 1000,
          attemptIndex: 0,
          runIndex: 0,
          data: {
            structured: {
              events: [{ type: "text", data: { text: "done" } }],
              metadata: {},
            },
            elapsed: 0.5,
            isStreaming: false,
          },
        },
      ],
      steps,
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
      outputFontSize: 13,
      outputContentWidth: 760,
    });

    const header = rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
    );
    const stats = rows.find((row) => row.rowKind === OUTPUT_ROW_KINDS.STATS);
    if (!header || !stats) {
      throw new Error("Expected cli-header and stats rows");
    }

    // OutputRow's CLI-group wrapper adds pt-[--spacing-sm] to a group's first
    // row and pb-[--spacing-sm] + border-b to its last. cli-header and stats are
    // always those two rows, which is the whole story behind their long-standing
    // +6 / +7 estimate bias.
    expect(header.groupStart).toBe(true);
    expect(stats.groupEnd).toBe(true);
    expect(header.estimateSize).toBe(
      estimateOutputRowHeight({ ...header, groupStart: false }, 13, 760) +
        OUTPUT_ROW_GROUP_START_PADDING
    );
    expect(stats.estimateSize).toBe(
      estimateOutputRowHeight({ ...stats, groupEnd: false }, 13, 760) +
        OUTPUT_ROW_GROUP_END_PADDING
    );
  });

  it("accounts for preferred word-boundary wrapping in prompt and command rows", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const prose = Array.from(
      { length: 40 },
      (_value, index) => `argument-${index.toString().padStart(2, "0")}`
    ).join(" ");
    const packed = prose.replace(/ /g, "x");

    const prompt = (text: string) =>
      ({
        key: `prompt-${text.length}`,
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        target,
        text,
        estimateSize: 0,
      }) as const;
    const command = (text: string) =>
      ({
        key: `command-${text.length}`,
        rowKind: OUTPUT_ROW_KINDS.CLI_COMMAND,
        target,
        command: text,
        sentToRunningTerminal: true,
        estimateSize: 0,
      }) as const;

    expect(estimateOutputRowHeight(prompt(prose), 13, 320)).toBeGreaterThan(
      estimateOutputRowHeight(prompt(packed), 13, 320)
    );
    expect(estimateOutputRowHeight(command(prose), 13, 320)).toBeGreaterThan(
      estimateOutputRowHeight(command(packed), 13, 320)
    );
  });

  // Large plain-response rows (streaming script output) memoize their wrapped
  // line count, so the estimate must still track both the text and the layout
  // parameters rather than serving a stale cached height.
  describe("large plain-response height estimates", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const makeRow = (text: string) =>
      ({
        key: "streaming-response",
        rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
        target,
        text,
        rawTextOutput: true,
        animated: false,
        estimateSize: 0,
      }) as const;

    // Comfortably past the 4096-char threshold that enables caching.
    const baseText = Array.from(
      { length: 400 },
      (_value, index) => `line ${index} of streaming script output`
    ).join("\n");

    it("returns a stable height for repeated calls on the same text", () => {
      const row = makeRow(baseText);
      const first = estimateOutputRowHeight(row, 13, 760);
      expect(estimateOutputRowHeight(row, 13, 760)).toBe(first);
      expect(estimateOutputRowHeight(makeRow(baseText), 13, 760)).toBe(first);
    });

    it("grows when the streamed text grows under the same row key", () => {
      const before = estimateOutputRowHeight(makeRow(baseText), 13, 760);
      const after = estimateOutputRowHeight(
        makeRow(`${baseText}\n${baseText}`),
        13,
        760
      );
      expect(after).toBeGreaterThan(before);
    });

    it("recomputes when the content width changes for the same text", () => {
      const wide = estimateOutputRowHeight(makeRow(baseText), 13, 1600);
      const narrow = estimateOutputRowHeight(makeRow(baseText), 13, 320);
      expect(narrow).toBeGreaterThan(wide);
    });

    it("recomputes when the font size changes for the same text", () => {
      const small = estimateOutputRowHeight(makeRow(baseText), 11, 760);
      const large = estimateOutputRowHeight(makeRow(baseText), 20, 760);
      expect(large).toBeGreaterThan(small);
    });
  });

  // The virtualizer re-estimates every row from the lowest changed index to the
  // end of the list each time one row reports a size, so on a large workflow
  // these estimates run thousands of times per commit. They must be served from
  // the per-row memo rather than recomputed.
  describe("row height estimate memoization", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const makeRow = (text: string) => ({
      key: "memo-probe",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      text,
      rawTextOutput: true,
      animated: false,
      estimateSize: 0,
    });

    const shortText = "one line";
    const tallText = Array.from(
      { length: 200 },
      (_value, index) => `line ${index} of output`
    ).join("\n");

    // `buildOutputRows` never mutates a row, so mutating one here is purely a
    // probe: a changed field that the estimate ignores proves the answer came
    // from the memo, and the same field being honoured under a different
    // geometry proves the memo revalidated rather than went permanently stale.
    it("serves repeat estimates for one row object from the memo", () => {
      const row = makeRow(shortText);
      const first = estimateOutputRowHeight(row, 13, 760);

      row.text = tallText;
      expect(estimateOutputRowHeight(row, 13, 760)).toBe(first);
      expect(estimateOutputRowHeight(row, 13, 320)).toBeGreaterThan(first);
    });

    it("keys the memo on row identity, not row key", () => {
      const original = makeRow(shortText);
      const short = estimateOutputRowHeight(original, 13, 760);
      const rebuilt = { ...original, text: tallText };
      expect(estimateOutputRowHeight(rebuilt, 13, 760)).toBeGreaterThan(short);
    });

    it("publishes rows already warm for the geometry they were built with", () => {
      const { rows } = buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target,
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              elapsed: 1,
              isStreaming: true,
            },
          },
        ],
        steps,
        finalStep: null,
        streamingChunks: { [getStreamingChunkKey(0)]: tallText },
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
        outputFontSize: 13,
        outputContentWidth: 760,
      });

      const responseRow = rows.find(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE
      );
      expect(responseRow).toBeDefined();
      if (
        !responseRow ||
        responseRow.rowKind !== OUTPUT_ROW_KINDS.PLAIN_RESPONSE
      )
        return;

      // Same probe: a published row that still had to compute would pick the
      // emptied text up and come back shorter than its own `estimateSize`.
      responseRow.text = "";
      expect(estimateOutputRowHeight(responseRow, 13, 760)).toBe(
        responseRow.estimateSize
      );
    });
  });

  // Script output has no structured events, so it used to collapse into one
  // unbounded plain-response row that the virtualizer could not page and that
  // re-laid-out in full on every append.
  describe("script output rows", () => {
    const scriptLines = (count: number) =>
      Array.from({ length: count }, (_, index) => `line ${index + 1}`).join(
        "\n"
      );

    const buildScriptRows = (
      options: {
        streaming?: string;
        response?: string;
        scriptOutputExpansionState?: Map<string, boolean>;
      } = {}
    ) =>
      buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            phase: EXECUTION_PHASES.PRE_CONDITION,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              cliCommand: "npm test",
              ...(options.response !== undefined
                ? {
                    scriptOutput: {
                      command: "npm test",
                      stdout: options.response,
                      stderr: "",
                    },
                  }
                : {
                    scriptOutput: {
                      command: "npm test",
                      stdout: "",
                      stderr: "",
                    },
                  }),
              elapsed: 0,
              isStreaming: options.streaming !== undefined,
              source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
            },
          },
        ],
        steps,
        finalStep: null,
        streamingChunks:
          options.streaming !== undefined
            ? {
                [getStreamingChunkKey(0, EXECUTION_PHASES.PRE_CONDITION)]:
                  options.streaming,
              }
            : {},
        finalStepStreamingChunks: {},
        isExecutionActive: options.streaming !== undefined,
        showChangeActions: false,
        isViewingHistory: false,
        historyOutputs: null,
        workspaceSnapshots: {},
        finalStepWorkspaceSnapshots: {},
        undoRecords: {},
        diffCollapseState: new Map(),
        diffExpansionState: new Map(),
        toolCallExpansionState: new Map(),
        scriptOutputExpansionState: options.scriptOutputExpansionState,
        defaultDiffCollapsed: false,
        outputContentWidth: 760,
        outputFontSize: 13,
      });

    const scriptRows = (result: ReturnType<typeof buildOutputRows>) =>
      result.rows.filter(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
      );

    /** Completed output with its tail toggle expanded, so all of it shows. */
    const expandedScriptRows = (response: string) => {
      const toggleKey = scriptRows(buildScriptRows({ response }))[0].tailToggle
        ?.key;
      return scriptRows(
        buildScriptRows({
          response,
          scriptOutputExpansionState: new Map([[toggleKey ?? "", true]]),
        })
      );
    };

    it("sanitizes streamed and completed script output before row rendering", () => {
      const raw = "\u001b[36mcyan\u001b[39m\r\nnext\u0007";

      for (const result of [
        buildScriptRows({ streaming: raw }),
        buildScriptRows({ response: raw }),
      ]) {
        const rows = scriptRows(result);
        expect(rows).toHaveLength(1);
        expect(rows[0].text).toBe("cyan\nnext");
        expect(rows[0].text).not.toMatch(
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
        );
      }
    });

    it("shows only the tail of completed output until it is expanded", () => {
      const response = scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW + 12);
      const rows = scriptRows(buildScriptRows({ response }));

      expect(rows).toHaveLength(1);
      expect(rows[0].text.split("\n")).toHaveLength(
        SCRIPT_OUTPUT_LINES_PER_ROW
      );
      expect(rows[0].text.startsWith("line 1\n")).toBe(false);
      expect(rows[0].tailToggle).toMatchObject({
        hiddenLineCount: 12,
        expanded: false,
      });
    });

    it("splits expanded completed output into bounded slices that rejoin to the original", () => {
      const response = scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW * 3 + 4);
      const rows = expandedScriptRows(response);

      expect(rows).toHaveLength(4);
      expect(rows.map((row) => row.text).join("\n")).toBe(response);
      for (const row of rows) {
        expect(row.text.split("\n").length).toBeLessThanOrEqual(
          SCRIPT_OUTPUT_LINES_PER_ROW
        );
      }
      expect(rows[rows.length - 1].tailToggle).toMatchObject({
        expanded: true,
      });
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    });

    it("marks only the outer slices so the block's chrome is charged once", () => {
      const rows = expandedScriptRows(
        scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW * 3)
      );

      expect(rows.map((row) => row.isFirstSegment)).toEqual([
        true,
        false,
        false,
      ]);
      expect(rows.map((row) => row.isLastSegment)).toEqual([
        false,
        false,
        true,
      ]);
    });

    it("shows only the trailing window while the script is still running", () => {
      const streaming = scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW + 12);
      const rows = scriptRows(buildScriptRows({ streaming }));

      expect(rows).toHaveLength(1);
      expect(rows[0].text.split("\n")).toHaveLength(
        SCRIPT_OUTPUT_LINES_PER_ROW
      );
      expect(rows[0].text).toContain(
        `line ${SCRIPT_OUTPUT_LINES_PER_ROW + 12}`
      );
      expect(rows[0].text.startsWith("line 1\n")).toBe(false);
      expect(rows[0].tailToggle).toMatchObject({
        hiddenLineCount: 12,
        expanded: false,
      });
    });

    it("streams without a toggle until there is something to hide", () => {
      const rows = scriptRows(
        buildScriptRows({ streaming: scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW) })
      );

      expect(rows).toHaveLength(1);
      expect(rows[0].tailToggle).toBeUndefined();
    });

    it("reveals the full stream once the tail toggle is expanded", () => {
      const streaming = scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW * 2 + 5);
      const collapsed = scriptRows(buildScriptRows({ streaming }));
      const toggleKey = collapsed[0].tailToggle?.key;
      expect(toggleKey).toBeDefined();

      const expanded = scriptRows(
        buildScriptRows({
          streaming,
          scriptOutputExpansionState: new Map([[toggleKey ?? "", true]]),
        })
      );

      expect(expanded).toHaveLength(3);
      expect(expanded.map((row) => row.text).join("\n")).toBe(streaming);
      // The toggle rides the last slice in both states so it stays put on screen.
      expect(expanded[expanded.length - 1].tailToggle).toMatchObject({
        expanded: true,
      });
      expect(expanded.slice(0, -1).some((row) => row.tailToggle)).toBe(false);
      // Disjoint keys: a reused key would keep the measured height of the text
      // it held in the other state.
      const collapsedKeys = new Set(collapsed.map((row) => row.key));
      expect(expanded.some((row) => collapsedKeys.has(row.key))).toBe(false);
    });

    it("splits the block's vertical chrome across the outer slices", () => {
      const split = expandedScriptRows(
        scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW * 2)
      );
      const single = scriptRows(
        buildScriptRows({ response: scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW) })
      );

      // Two slices of N lines cost about the same as the one row they replaced,
      // rather than paying the block chrome twice.
      const combined = split[0].estimateSize + split[1].estimateSize;
      expect(combined).toBeGreaterThan(single[0].estimateSize);
      expect(combined).toBeLessThan(single[0].estimateSize * 2);
    });

    it("leaves non-script text events as a single structured row", () => {
      const result = buildOutputRows({
        allMessages: [
          {
            type: "cli",
            target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
            timestamp: 1000,
            attemptIndex: 0,
            runIndex: 0,
            data: {
              structured: {
                events: [
                  {
                    type: "text",
                    data: {
                      text: scriptLines(SCRIPT_OUTPUT_LINES_PER_ROW * 2),
                    },
                  },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        ],
        steps,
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
      });

      expect(scriptRows(result)).toHaveLength(0);
      expect(
        result.rows.filter(
          (row) => row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
        )
      ).toHaveLength(1);
    });
  });
  describe("parallel group header row", () => {
    const PARALLEL_GROUPS = [
      { id: "parallel-0-1", startIndex: 0, endIndex: 1, failFast: false },
    ];
    const STEPS = [
      { name: "auth", status: STEP_STATUS.RUNNING },
      { name: "database", status: STEP_STATUS.COMPLETED },
    ] as WorkflowStep[];

    function buildParallelRows(
      overrides: Partial<Parameters<typeof buildOutputRows>[0]> = {}
    ) {
      // Step 2 emits first, so the header must not assume the group's first
      // member opens the section.
      const activityFor = (stepIndex: number, text: string, order: number) => ({
        timestampMs: 1000 + order,
        sequence: 1 + order,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex } as const,
        runIndex: 0,
        attemptIndex: 0,
        kind: OUTPUT_ACTIVITY_KINDS.TEXT,
        text,
      });
      return buildOutputRows({
        allMessages: mapOrderedHistoryEntriesToMessages(
          [],
          [activityFor(1, "B1", 0), activityFor(0, "A1", 1)]
        ),
        steps: STEPS,
        finalStep: null,
        parallelGroups: PARALLEL_GROUPS,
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
        ...overrides,
      });
    }

    const headerRow = (result: ReturnType<typeof buildOutputRows>) =>
      result.rows.find(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
      );

    it("opens the group's section once, ahead of the first member to emit output", () => {
      const result = buildParallelRows();
      const headers = result.rows.filter(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
      );

      expect(headers).toHaveLength(1);
      // Step 2 produced output first, so the header opens ahead of *its* anchor
      // while still naming the whole group.
      expect(result.rows[0]).toBe(headers[0]);
      expect(result.rows[1]?.rowKind).toBe(OUTPUT_ROW_KINDS.STEP_ANCHOR);
      expect(result.rows[1]?.target.index).toBe(1);
      // Anchors still point at the step's own row, not at the header.
      expect(result.anchorRowIndexByTarget.get("queue:1")).toBe(1);
    });

    it("emits no header for a group that has not produced output", () => {
      const result = buildParallelRows({
        allMessages: [] as OutputMessage[],
      });

      expect(result.rows).toHaveLength(0);
    });

    it("derives member chips, counts, and solo state from steps and the hidden set", () => {
      const row = headerRow(buildParallelRows());

      expect(row?.rowKind).toBe(OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER);
      if (row?.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER) return;
      expect(row.members.map((member) => member.label)).toEqual([
        "auth",
        "database",
      ]);
      expect(row.members.map((member) => member.targetKey)).toEqual([
        "queue:0",
        "queue:1",
      ]);
      expect(row.members.every((member) => !member.isSoloed)).toBe(true);
      expect(row.isAllVisible).toBe(true);
      expect(row.running).toBe(1);
      expect(row.complete).toBe(1);
      expect(row.failed).toBe(0);
      // The header names the group, so it carries no member's identity bar.
      expect(row.stepColor).toBeUndefined();
    });

    it("counts an active step as running before its status lands", () => {
      const row = headerRow(
        buildParallelRows({
          steps: [{ name: "auth" }, { name: "database" }] as WorkflowStep[],
          activeStepIndices: [0, 1],
        })
      );

      if (row?.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER) {
        throw new Error("expected a parallel group header row");
      }
      expect(row.running).toBe(2);
    });

    it("marks the surviving member soloed when every other member is hidden", () => {
      const row = headerRow(
        buildParallelRows({ hiddenTargetKeys: new Set(["queue:0"]) })
      );

      if (row?.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER) {
        throw new Error("expected a parallel group header row");
      }
      expect(row.isAllVisible).toBe(false);
      expect(
        row.members.map((member) => [member.targetKey, member.isSoloed])
      ).toEqual([
        ["queue:0", false],
        ["queue:1", true],
      ]);
    });

    describe("lane members", () => {
      const laneSteps = ["Lint rules", "Palette"].map((name) => ({
        type: STEP_TYPES.WORKFLOW,
        name,
        status: STEP_STATUS.COMPLETED,
        workflow: {
          prompt: `Implement ${name}.`,
          worktree: { mode: "managed" },
        },
      })) as unknown as WorkflowStep[];
      const settlement = (stepIndex: number, order: number) => ({
        kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex } as const,
        timestampMs: 2000 + order,
        sequence: 10 + order,
        subWorkflowOutput: {
          child: { segment: `lane-${stepIndex}`, attempt: 1 },
          outcome: { status: "completed" as const },
          worktree: {
            mode: "managed" as const,
            branchName: `ctrlyoke/lane-${stepIndex}`,
            baseCommit: "base",
            mergeOutcome: "fast-forward" as const,
          },
        },
      });
      const laneMessages = () =>
        mapOrderedHistoryEntriesToMessages(
          [settlement(0, 0), settlement(1, 1)],
          // A recorded status message at lane 1 must not swallow its block.
          [
            {
              timestampMs: 1500,
              sequence: 5,
              target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
              runIndex: 0,
              attemptIndex: 0,
              kind: OUTPUT_ACTIVITY_KINDS.STATUS,
              text: "Lane started",
            },
          ]
        );
      const settlementTexts = (result: ReturnType<typeof buildOutputRows>) =>
        result.rows.flatMap((row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STATUS &&
          row.status.message.startsWith("Outcome:")
            ? [row.status.message]
            : []
        );

      it("gives each lane a chip and renders its metadata block", () => {
        const result = buildParallelRows({
          steps: laneSteps,
          allMessages: laneMessages(),
        });
        const row = headerRow(result);
        if (row?.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER) {
          throw new Error("expected a parallel group header row");
        }

        expect(row.members.map((member) => member.label)).toEqual([
          "Lint rules",
          "Palette",
        ]);
        expect(settlementTexts(result)).toEqual([
          "Outcome: completed · Branch: ctrlyoke/lane-0 · Merge: fast-forward",
          "Outcome: completed · Branch: ctrlyoke/lane-1 · Merge: fast-forward",
        ]);
      });

      it("filters a hidden lane's metadata block", () => {
        const result = buildParallelRows({
          steps: laneSteps,
          allMessages: laneMessages(),
          hiddenTargetKeys: new Set(["queue:1"]),
        });

        expect(settlementTexts(result)).toEqual([
          "Outcome: completed · Branch: ctrlyoke/lane-0 · Merge: fast-forward",
        ]);
      });
    });

    it("grows its estimate when the chip row wraps", () => {
      const row = headerRow(buildParallelRows());
      if (row?.rowKind !== OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER) {
        throw new Error("expected a parallel group header row");
      }

      const wide = estimateOutputRowHeight(row, 13, 900);
      const narrow = estimateOutputRowHeight(row, 13, 260);

      expect(wide).toBeGreaterThan(0);
      expect(narrow).toBeGreaterThan(wide);
    });
  });

  describe("hiding attempts", () => {
    const STEPS = [{ name: "First" }, { name: "Second" }] as WorkflowStep[];
    const HIDDEN = OUTPUT_ROW_KINDS.STEP_HIDDEN;
    const keyOf = (stepIndex: number, attempt: number, run = 0) =>
      `queue:${stepIndex}:run${run}:attempt${attempt}`;

    const cli = (
      stepIndex: number,
      attemptIndex: number,
      timestamp: number,
      extra: Partial<OutputMessage> = {}
    ): OutputMessage => ({
      type: OUTPUT_MESSAGE_TYPES.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: stepIndex },
      timestamp,
      attemptIndex,
      runIndex: 0,
      data: {
        structured: {
          events: [
            { type: CLI_EVENT_TYPES.TEXT, data: { text: `at ${timestamp}` } },
          ],
          metadata: {},
        },
        elapsed: 1,
        isStreaming: false,
      },
      ...extra,
    });
    const status = (
      stepIndex: number,
      timestamp: number,
      attemptIndex?: number
    ): OutputMessage => ({
      type: OUTPUT_MESSAGE_TYPES.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: stepIndex },
      timestamp,
      ...(attemptIndex === undefined ? {} : { attemptIndex }),
      data: {
        message: `status ${timestamp}`,
        severity: STATUS_MESSAGE_SEVERITY.INFO,
        timestamp: "",
        timestampMs: timestamp,
      },
    });
    const threeAttempts = [cli(0, 0, 1), cli(0, 1, 2), cli(0, 2, 3)];

    const build = (
      allMessages: readonly OutputMessage[],
      overrides: Partial<Parameters<typeof buildOutputRows>[0]> = {}
    ) =>
      buildOutputRows({
        allMessages,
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
      });
    const hiddenRows = (result: ReturnType<typeof build>) =>
      result.rows.flatMap((row) => (row.rowKind === HIDDEN ? [row] : []));
    const keys = (result: ReturnType<typeof build>) =>
      result.rows.map((row) => row.key);

    it("lists every attempt of every run with its label", () => {
      const result = build(
        [cli(0, 0, 1), cli(0, 1, 2), cli(0, 0, 3, { runIndex: 1 })],
        { hiddenAttemptKeys: new Set([keyOf(0, 1)]) }
      );
      expect(result.attemptsByTarget.get("queue:0")).toMatchObject([
        { key: keyOf(0, 0), label: "Initial Attempt" },
        { key: keyOf(0, 1), label: "Retry 1" },
        { key: keyOf(0, 0, 1), label: "Re-run 1 · Initial Attempt" },
      ]);
    });

    it("replaces one attempt with a row and keeps the other row keys", () => {
      const visible = build(threeAttempts);
      const result = build(threeAttempts, {
        hiddenAttemptKeys: new Set([keyOf(0, 1)]),
      });
      const [hidden] = hiddenRows(result);
      expect(hidden).toMatchObject({
        key: `${keyOf(0, 1)}:hidden`,
        attemptKey: keyOf(0, 1),
        attemptLabel: "Retry 1",
        attemptIndex: 1,
        presentAttemptKeys: [keyOf(0, 0), keyOf(0, 1), keyOf(0, 2)],
      });
      expect(keys(result).filter((key) => key !== hidden.key)).toEqual(
        keys(visible).filter((key) => !key.startsWith(`${keyOf(0, 1)}:`))
      );
      expect(
        result.rows[result.anchorRowIndexByAttempt.get(keyOf(0, 1))!]
      ).toBe(hidden);
    });

    it("gives a hidden step one row per attempt, a new retry included", () => {
      const result = build(threeAttempts, {
        hiddenTargetKeys: new Set(["queue:0"]),
      });
      expect(result.rows.map((row) => row.rowKind)).toEqual([
        OUTPUT_ROW_KINDS.STEP_ANCHOR,
        HIDDEN,
        HIDDEN,
        HIDDEN,
      ]);
      expect(hiddenRows(result).map((row) => row.attemptLabel)).toEqual([
        "Initial Attempt",
        "Retry 1",
        "Retry 2",
      ]);
      expect(
        hiddenRows(
          build([...threeAttempts, cli(0, 3, 4)], {
            hiddenTargetKeys: new Set(["queue:0"]),
          })
        )
      ).toHaveLength(4);
    });

    it("keeps the step's single row for a step with one attempt", () => {
      const result = build([cli(0, 0, 1)], {
        hiddenTargetKeys: new Set(["queue:0"]),
      });
      const [hidden] = hiddenRows(result);
      expect(hidden.key).toBe("queue:0:hidden");
      expect(hidden.attemptLabel).toBeUndefined();
      expect(result.anchorRowIndexByAttempt.get(keyOf(0, 0))).toBe(1);
    });

    it("hides an attempt's condition scripts with it", () => {
      const pre = cli(0, 1, 2, { phase: EXECUTION_PHASES.PRE_CONDITION });
      const result = build([cli(0, 0, 1), pre, cli(0, 1, 3)], {
        hiddenAttemptKeys: new Set([keyOf(0, 1)]),
      });
      expect(hiddenRows(result)).toHaveLength(1);
      expect(
        result.rows.some((row) =>
          row.key.startsWith(`${keyOf(0, 1)}:${EXECUTION_PHASES.PRE_CONDITION}`)
        )
      ).toBe(false);
    });

    it("lets a status follow only the attempt it names", () => {
      const messages = [
        cli(0, 0, 1),
        status(0, 2),
        status(0, 3, 1),
        cli(0, 1, 4),
      ];
      const statuses = (result: ReturnType<typeof build>) =>
        result.rows.flatMap((row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STATUS ? [row.status.message] : []
        );

      expect(
        statuses(build(messages, { hiddenAttemptKeys: new Set([keyOf(0, 0)]) }))
      ).toEqual(["status 2", "status 3"]);
      expect(
        statuses(build(messages, { hiddenAttemptKeys: new Set([keyOf(0, 1)]) }))
      ).toEqual(["status 2"]);
      expect(
        statuses(build(messages, { hiddenTargetKeys: new Set(["queue:0"]) }))
      ).toEqual([]);
    });

    it("keeps approval rows of a hidden step", () => {
      const result = build(threeAttempts, {
        hiddenTargetKeys: new Set(["queue:0"]),
        pendingHeadlessApprovals: [
          { stepIndex: 0, approvalId: "a" } as HeadlessApprovalRequestMessage,
        ],
      });
      expect(result.rows[1].rowKind).toBe(OUTPUT_ROW_KINDS.HEADLESS_APPROVAL);
      expect(hiddenRows(result)).toHaveLength(3);
    });

    it("places each row where its attempt ran among parallel steps", () => {
      const slice = (stepIndex: number, attempt: number, order: number) =>
        cli(stepIndex, attempt, order, {
          isActivity: true,
          activityKind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          activityKey: `${stepIndex}-${order}`,
          activityEvents: [
            { type: CLI_EVENT_TYPES.TEXT, data: { text: `${order}` } },
          ],
        });
      const result = build(
        [slice(0, 0, 1), slice(1, 0, 2), slice(0, 0, 3), slice(0, 1, 4)],
        {
          parallelGroups: [
            { id: "g", startIndex: 0, endIndex: 1, failFast: false },
          ],
          hiddenAttemptKeys: new Set([keyOf(0, 0)]),
        }
      );
      // The later slice of the hidden attempt adds nothing.
      expect(
        result.rows.map((row) => [row.rowKind, row.target.index]).slice(1, 4)
      ).toEqual([
        [OUTPUT_ROW_KINDS.STEP_ANCHOR, 0],
        [HIDDEN, 0],
        [OUTPUT_ROW_KINDS.STEP_ANCHOR, 1],
      ]);
      expect(hiddenRows(result)).toHaveLength(1);
      const header = result.rows[0];
      expect(
        header.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER &&
          header.isAllVisible
      ).toBe(false);
    });

    it("lists a paged run's attempts without any page loaded", () => {
      const events = [
        { type: CLI_EVENT_TYPES.TEXT, data: { text: "x" } },
        {
          type: CLI_EVENT_TYPES.BASH_COMMAND,
          data: {
            command: "ls",
            output: "line\n".repeat(500),
            status: OPERATION_STATUS.COMPLETED,
          },
        },
      ];
      const activityEntries = [0, 1].map((attemptIndex) => ({
        timestampMs: attemptIndex,
        sequence: attemptIndex,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const,
        runIndex: 0,
        attemptIndex,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events,
      }));
      const { history } = buildPagedRunHistory(
        { orderedEntries: [], activityEntries } as never,
        { pageBudgetBytes: 256, nextSequence: 1 }
      );
      const result = build(
        mapOrderedHistoryEntriesToMessages([], history.activityEntries)
      );
      expect(
        result.attemptsByTarget.get("queue:0")?.map(({ key }) => key)
      ).toEqual([keyOf(0, 0), keyOf(0, 1)]);
    });

    it("keeps the same attempt keys when a paged run page is unloaded or loaded", () => {
      const events = [
        { type: CLI_EVENT_TYPES.TEXT, data: { text: "attempt output" } },
        {
          type: CLI_EVENT_TYPES.BASH_COMMAND,
          data: {
            command: "ls",
            output: "line\n".repeat(500),
            status: OPERATION_STATUS.COMPLETED,
          },
        },
      ];
      const history = {
        orderedEntries: [],
        activityEntries: [0, 1, 2].map((attemptIndex) => ({
          timestampMs: attemptIndex,
          sequence: attemptIndex,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const,
          runIndex: 0,
          attemptIndex,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events,
        })),
      } as unknown as WorkflowOutputHistory;
      const paged = buildPagedRunHistory(history, {
        pageBudgetBytes: 256,
        nextSequence: 1,
      });
      const unloadedRows = build(
        mapOrderedHistoryEntriesToMessages(
          paged.history.orderedEntries,
          paged.history.activityEntries
        )
      );
      const loadedHistory = {
        ...paged.history,
        activityEntries: paged.history.activityEntries?.map((entry) =>
          entry.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED
            ? {
                ...entry,
                events:
                  entry.events?.map((event) =>
                    fillEventBody(event, paged.pages)
                  ) ?? [],
              }
            : entry
        ),
      };
      const loadedRows = build(
        mapOrderedHistoryEntriesToMessages(
          loadedHistory.orderedEntries,
          loadedHistory.activityEntries
        )
      );

      expect(Object.keys(paged.pages)).not.toHaveLength(0);
      expect(
        unloadedRows.attemptsByTarget.get("queue:0")?.map(({ key }) => key)
      ).toEqual(
        loadedRows.attemptsByTarget.get("queue:0")?.map(({ key }) => key)
      );
      expect(
        unloadedRows.attemptsByTarget.get("queue:0")?.map(({ key }) => key)
      ).toEqual([keyOf(0, 0), keyOf(0, 1), keyOf(0, 2)]);
    });

    it("reveals only the requested attempt using the paged attempt index", () => {
      const history = {
        orderedEntries: [],
        activityEntries: [0, 1, 2].map((attemptIndex) => ({
          timestampMs: attemptIndex,
          sequence: attemptIndex,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const,
          runIndex: 0,
          attemptIndex,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [
            { type: CLI_EVENT_TYPES.TEXT, data: { text: "match" } },
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: {
                command: "ls",
                output: "line\n".repeat(500),
                status: OPERATION_STATUS.COMPLETED,
              },
            },
          ],
        })),
      } as never;
      const { history: pagedHistory, pages } = buildPagedRunHistory(history, {
        pageBudgetBytes: 256,
        nextSequence: 1,
      });
      const { attemptsByTarget } = build(
        mapOrderedHistoryEntriesToMessages(
          pagedHistory.orderedEntries,
          pagedHistory.activityEntries
        )
      );
      const attempts = attemptsByTarget.get("queue:0")!;
      const address = "paged-history";
      const filterEntry = () =>
        getOutputFilterEntry(useUiStore.getState().outputFilters, address);
      const resetFilter = () => useUiStore.setState({ outputFilters: {} });

      expect(Object.keys(pages)).not.toHaveLength(0);
      resetFilter();
      useUiStore.getState().setOutputAttemptHidden(
        address,
        "queue:0",
        attempts[1].key,
        attempts.map(({ key }) => key),
        true
      );
      const showRetry = findOutputReveal(
        address,
        filterEntry(),
        "queue:0",
        attempts[1].key,
        attempts
      );
      expect(showRetry).toBeTypeOf("function");
      showRetry?.();
      expect(filterEntry().hiddenAttemptKeys).toEqual([]);

      useUiStore.getState().toggleHiddenOutputTarget(address, "queue:0");
      const showFromHiddenStep = findOutputReveal(
        address,
        filterEntry(),
        "queue:0",
        attempts[1].key,
        attempts
      );
      expect(showFromHiddenStep).toBeTypeOf("function");
      showFromHiddenStep?.();
      expect(filterEntry().hiddenTargetKeys).toEqual([]);
      expect(filterEntry().hiddenAttemptKeys).toEqual([
        attempts[0].key,
        attempts[2].key,
      ]);
      resetFilter();
    });

    it("replaces a workflow step's child attempt with its own row", () => {
      const childRunRows = [1, 2].map((attempt): ChildRunRowData => ({
        attemptsTruncated: false,
        child: { segment: "lane", attempt },
        stepId: "lane",
        name: "Lane workflow",
        executionState: EXECUTION_STATES.COMPLETED,
        stepsRun: 1,
        stepCount: 1,
        descendantCount: 0,
        startedAt: attempt,
      }));
      const workflow = {
        childRunRows,
        steps: [
          { name: "lane", _runtime: { stepId: "lane" } },
        ] as unknown as WorkflowStep[],
      };
      // Condition scripts count attempts from 0, child attempts from 1.
      const check = cli(0, 1, 3, { phase: EXECUTION_PHASES.END_CONDITION });
      const visible = build([check], workflow);
      const [child1, child2] = visible.attemptsByTarget.get("queue:0")!;
      expect([child1.label, child2.label]).toEqual(["Attempt 1", "Attempt 2"]);
      expect(child1.key.startsWith("queue:0:child:")).toBe(true);

      const hidden = build([check], {
        ...workflow,
        hiddenAttemptKeys: new Set([child2.key]),
      });
      expect(hiddenRows(hidden)).toMatchObject([
        { attemptKey: child2.key, attemptLabel: "Attempt 2" },
      ]);
      expect(keys(hidden)).not.toContain(child2.key);
      expect(keys(hidden)).toContain(child1.key);
      expect(
        hidden.rows.some((row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER)
      ).toBe(false);
      expect(hidden.presentChildOutputKeys).toContain(child2.key);

      const wholeStep = build([check], {
        ...workflow,
        hiddenTargetKeys: new Set(["queue:0"]),
      });
      expect(hiddenRows(wholeStep).map((row) => row.attemptKey)).toEqual([
        child1.key,
        child2.key,
      ]);
      expect(wholeStep.rows).toHaveLength(3);
    });

    it("hides a re-run workflow step's scripts with the child of that run", () => {
      // Child attempts keep counting across re-runs; the parent's restart at 0.
      const childRunRows = [1, 2].map((attempt): ChildRunRowData => ({
        attemptsTruncated: false,
        child: { segment: "lane", attempt },
        stepId: "lane",
        name: "Lane workflow",
        executionState: EXECUTION_STATES.COMPLETED,
        stepsRun: 1,
        stepCount: 1,
        descendantCount: 0,
        startedAt: attempt * 100,
      }));
      const workflow = {
        childRunRows,
        steps: [
          { name: "lane", _runtime: { stepId: "lane" } },
        ] as unknown as WorkflowStep[],
      };
      const rerun = (timestamp: number, phase: OutputMessage["phase"]) =>
        cli(0, 0, timestamp, { runIndex: 1, phase });
      const checks = [
        rerun(190, EXECUTION_PHASES.PRE_CONDITION),
        rerun(290, EXECUTION_PHASES.END_CONDITION),
      ];
      const [child1, child2] = build(checks, workflow).attemptsByTarget.get(
        "queue:0"
      )!;
      const scriptHeaders = (hiddenKey: string) =>
        build(checks, {
          ...workflow,
          hiddenAttemptKeys: new Set([hiddenKey]),
        }).rows.filter((row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER);

      expect(scriptHeaders(child1.key)).toHaveLength(2);
      expect(scriptHeaders(child2.key)).toHaveLength(0);
    });
  });
});
