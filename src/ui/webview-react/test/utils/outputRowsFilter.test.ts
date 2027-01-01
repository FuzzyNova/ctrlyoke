import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@store/workflowStore";
import {
  filteredRunRowHeight,
  buildOutputRows,
  decideOutputFilter,
  estimateOutputRowHeight,
  type BuildOutputRowsInput,
  type FilteredRunRow,
  type OutputRenderRow,
  type ScriptOutputRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import type { OutputMessage } from "@utils/outputProjection";
import { outputEventKey } from "@utils/hiddenEventKeys";
import { CLI_EVENT_TYPES } from "@/types/cliEvents";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  HARNESS_IDS,
  HISTORY_EVENT_KINDS,
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
  OUTPUT_SUBAGENT_SCOPES,
  SCRIPT_OUTPUT_SOURCES,
  SUBAGENT_SPAWN_STATES,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import type { HeadlessApprovalRequestMessage } from "@root/types/WebviewMessageTypes";
import { subagentGroupKey } from "@root/utils/SubagentAttribution";

const steps = [
  { name: "Analyze" } as WorkflowStep,
  { name: "Review" } as WorkflowStep,
];

const A = { parentToolCallId: "spawn", agentId: "a" };
const B = { parentToolCallId: "spawn", agentId: "b" };
const NESTED = { parentToolCallId: "nested" };
const A_KEY = subagentGroupKey(A);

const text = (value: string, subagent?: CliEvent["subagent"]): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
  ...(subagent ? { subagent } : {}),
});
const bash = (command: string, subagent?: CliEvent["subagent"]): CliEvent => ({
  type: CLI_EVENT_TYPES.BASH_COMMAND,
  data: { command },
  ...(subagent ? { subagent } : {}),
});
const spawn = (): CliEvent => ({
  type: CLI_EVENT_TYPES.TOOL_CALL,
  data: {
    id: "spawn",
    name: "task",
    parameters: {},
    subagentSpawn: {
      description: "Workers",
      children: [
        { agentId: "a", label: "Alpha" },
        { agentId: "b", label: "Beta" },
      ],
      state: SUBAGENT_SPAWN_STATES.RUNNING,
    },
  },
});
const nestedSpawn = (): CliEvent => ({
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
  subagent: A,
});

function cliMessage(
  events: CliEvent[],
  options: {
    stepIndex?: number;
    attemptIndex?: number;
    prompt?: string;
    cliCommand?: string;
    errorMessage?: string;
  } = {}
): OutputMessage {
  return {
    type: "cli",
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: options.stepIndex ?? 0 },
    timestamp: 1000,
    attemptIndex: options.attemptIndex ?? 0,
    runIndex: 0,
    prompt: options.prompt,
    data: {
      cliCommand: options.cliCommand,
      errorMessage: options.errorMessage,
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
    },
  } as OutputMessage;
}

function build(
  allMessages: OutputMessage[],
  filters: Partial<BuildOutputRowsInput> = {}
) {
  return buildOutputRows({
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
    ...filters,
  });
}

const allKindsExcept = (
  ...shown: HistoryEventKind[]
): ReadonlySet<HistoryEventKind> =>
  new Set(
    Object.values(HISTORY_EVENT_KINDS).filter((kind) => !shown.includes(kind))
  );

const isStub = (row: OutputRenderRow): row is FilteredRunRow =>
  row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN;

/** A compact picture of a row list: kinds, with the event type or stub count. */
function describeRows(rows: readonly OutputRenderRow[]): string[] {
  return rows.map((row) => {
    if (isStub(row)) return `stub(${row.reason}:${row.hiddenCount})`;
    if (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
      const data = row.event.data as { text?: string; command?: string };
      return `${row.event.type}:${data.text ?? data.command ?? (row.event.data as { id?: string }).id}`;
    }
    return row.rowKind;
  });
}

const approval: HeadlessApprovalRequestMessage = {
  type: MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED,
  approvalId: "approval",
  requestId: "request-approval",
  workflowId: "workflow-1",
  controlSessionId: "control-1",
  stepIndex: 0,
  harnessId: HARNESS_IDS.CLAUDE_CLI,
  toolName: "shell",
  inputSummary: "npm test",
  deadline: 120_000,
  isPending: true,
};

/** Step 0: a parent turn that spawns two children, then a failed retry. */
function mixedRun(): OutputMessage[] {
  return [
    cliMessage(
      [
        text("Plan"),
        bash("ls"),
        { type: CLI_EVENT_TYPES.FILE_READ, data: { path: "a.ts" } },
        spawn(),
        text("alpha", A),
        bash("alpha ls", A),
        bash("beta ls", B),
        nestedSpawn(),
        text("grandchild", NESTED),
        bash("beta 2", B),
        text("Done"),
      ],
      { prompt: "Do it", cliCommand: "claude -p" }
    ),
    cliMessage([text("retry")], { attemptIndex: 1, errorMessage: "boom" }),
  ];
}

describe("buildOutputRows output filters", () => {
  it("keeps anchors, headers, errors, approvals and spawn cards under responses-only, and stubs the rest per attempt", () => {
    const { rows } = build(mixedRun(), {
      hiddenEventKinds: allKindsExcept(HISTORY_EVENT_KINDS.RESPONSE),
      pendingHeadlessApprovals: [approval],
    });
    expect(describeRows(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.HEADLESS_APPROVAL,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      "stub(filter:2)",
      "text:Plan",
      "stub(filter:2)",
      "toolCall:spawn",
      "text:alpha",
      // Two children's interleaved rows make one stub.
      "stub(filter:2)",
      "toolCall:nested",
      "text:grandchild",
      "stub(filter:1)",
      "text:Done",
      OUTPUT_ROW_KINDS.STATS,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.ERROR,
      "text:retry",
      OUTPUT_ROW_KINDS.STATS,
    ]);
    const stubs = rows.filter(isStub);
    expect(stubs[0].kindCounts).toEqual({
      [HISTORY_EVENT_KINDS.PROMPT]: 1,
      [HISTORY_EVENT_KINDS.CLI_COMMAND]: 1,
    });
    expect(stubs[1].kindCounts).toEqual({
      [HISTORY_EVENT_KINDS.BASH]: 1,
      [HISTORY_EVENT_KINDS.FILE_READ]: 1,
    });
    // Mixed groups: indented at the shallowest depth, no single identity.
    expect(stubs[2].depth).toBe(1);
    expect(stubs[2].subagent).toBeUndefined();
    // One group: the stub names it, with its ordinal.
    expect(stubs[3].subagent).toEqual({
      groupKey: subagentGroupKey(B),
      label: "Beta",
      ordinal: "2",
    });
    expect(stubs.every((stub) => !stub.expanded)).toBe(true);
  });

  it("merges interleaved parallel children under a kind filter into one stub", () => {
    const { rows } = build(
      [
        cliMessage([
          spawn(),
          bash("a1", A),
          bash("b1", B),
          bash("a2", A),
          bash("b2", B),
          text("summary"),
        ]),
      ],
      { hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]) }
    );
    const stubs = rows.filter(isStub);
    expect(stubs).toHaveLength(1);
    expect(stubs[0]).toMatchObject({
      hiddenCount: 4,
      kindCounts: { [HISTORY_EVENT_KINDS.BASH]: 4 },
      depth: 1,
    });
  });

  it("main-only stubs attributed rows but keeps spawn cards", () => {
    const { rows } = build(mixedRun().slice(0, 1), {
      subagentScope: OUTPUT_SUBAGENT_SCOPES.MAIN,
    });
    expect(describeRows(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      OUTPUT_ROW_KINDS.PROMPT,
      OUTPUT_ROW_KINDS.CLI_COMMAND,
      "text:Plan",
      "bashCommand:ls",
      "fileRead:undefined",
      "toolCall:spawn",
      "stub(filter:3)",
      "toolCall:nested",
      "stub(filter:2)",
      "text:Done",
      OUTPUT_ROW_KINDS.STATS,
    ]);
  });

  it("subagents-only stubs the main agent's content rows and keeps framing", () => {
    const { rows } = build(mixedRun().slice(0, 1), {
      subagentScope: OUTPUT_SUBAGENT_SCOPES.SUBAGENTS,
    });
    expect(describeRows(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      "stub(filter:5)",
      "toolCall:spawn",
      "text:alpha",
      "bashCommand:alpha ls",
      "bashCommand:beta ls",
      "toolCall:nested",
      "text:grandchild",
      "bashCommand:beta 2",
      "stub(filter:1)",
      OUTPUT_ROW_KINDS.STATS,
    ]);
  });

  const subtreeRun = () => [
    cliMessage([
      spawn(),
      text("alpha", A),
      nestedSpawn(),
      text("grandchild", NESTED),
      bash("alpha ls", A),
      text("parent"),
    ]),
  ];

  it("stubs a hidden child's grandchild in the same stub, keeping the child's own card", () => {
    const { rows } = build(subtreeRun(), {
      hiddenSubagentKeys: new Set([A_KEY]),
    });
    expect(describeRows(rows)).toEqual([
      OUTPUT_ROW_KINDS.STEP_ANCHOR,
      OUTPUT_ROW_KINDS.CLI_HEADER,
      "toolCall:spawn",
      "stub(subagent:4)",
      "text:parent",
      OUTPUT_ROW_KINDS.STATS,
    ]);
    const stub = rows.find(isStub)!;
    expect(stub).toMatchObject({
      reason: OUTPUT_FILTERED_RUN_REASONS.SUBAGENT,
      depth: 1,
      subagent: { groupKey: A_KEY, label: "Alpha", ordinal: "1" },
      // The nested spawn card is hidden with its parent but has no kind.
      kindCounts: {
        [HISTORY_EVENT_KINDS.RESPONSE]: 2,
        [HISTORY_EVENT_KINDS.BASH]: 1,
      },
    });
  });

  it("retains filtered file diffs on collapsed stubs and restores them when expanded", () => {
    const messages = [
      cliMessage([
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: { path: "src/a.ts", oldContent: "before", newContent: "after" },
        },
      ]),
    ];
    const filters = {
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.FILE_EDIT]),
    };
    const stub = build(messages, filters).rows.find(isStub)!;
    expect(stub.hiddenDiffRows).toHaveLength(1);
    const expanded = build(messages, {
      ...filters,
      expandedHiddenRunKeys: new Set([stub.key]),
    }).rows;
    expect(expanded.find(isStub)?.hiddenDiffRows).toBeUndefined();
    expect(
      expanded.some((row) => row.key === stub.hiddenDiffRows![0].key)
    ).toBe(true);
  });

  it("exposes the rows a collapsed stub hides, and none once it is expanded", () => {
    const messages = [cliMessage([text("one"), bash("ls"), text("two")])];
    const filters = {
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]),
    };
    const unfiltered = build(messages).rows;
    const collapsed = build(messages, filters).rows;
    const stub = collapsed.find(isStub)!;
    expect(stub.hiddenRows).toHaveLength(1);
    // A reference to the built row, with its unfiltered key.
    expect(stub.hiddenRows![0].key).toBe(
      unfiltered.find(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
      )!.key
    );
    const expanded = build(messages, {
      ...filters,
      expandedHiddenRunKeys: new Set([stub.key]),
    }).rows;
    expect(expanded.find(isStub)?.hiddenRows).toBeUndefined();
  });

  it("emits an expanded stub's rows after it with their unfiltered keys", () => {
    const unfiltered = build(subtreeRun()).rows;
    const collapsed = build(subtreeRun(), {
      hiddenSubagentKeys: new Set([A_KEY]),
    }).rows;
    const stubKey = collapsed.find(isStub)!.key;
    const expanded = build(subtreeRun(), {
      hiddenSubagentKeys: new Set([A_KEY]),
      expandedHiddenRunKeys: new Set([stubKey]),
    }).rows;
    const expandedStub = expanded.find(isStub)!;
    expect(expandedStub).toMatchObject({ key: stubKey, expanded: true });
    expect(
      expanded.filter((row) => !isStub(row)).map((row) => row.key)
    ).toEqual(unfiltered.map((row) => row.key));
    expect(expanded.indexOf(expandedStub)).toBe(3);
  });

  it("shows one subagent strip for an expanded stub, not one on the stub and its first row", () => {
    const events = [spawn(), bash("a1", A), text("alpha", A)];
    const hiddenSubagentKeys = new Set([A_KEY]);
    const stubKey = build([cliMessage(events)], {
      hiddenSubagentKeys,
    }).rows.find(isStub)!.key;
    const subagentExpanded = build([cliMessage(events)], {
      hiddenSubagentKeys,
      expandedHiddenRunKeys: new Set([stubKey]),
    }).rows;
    expect(subagentExpanded.find(isStub)?.subagent?.groupKey).toBe(A_KEY);
    const firstShown = subagentExpanded.find(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.subagent?.groupKey === A_KEY
    )!;
    expect(firstShown.subagent?.showLabel).toBe(false);

    const hiddenEventKinds = new Set([HISTORY_EVENT_KINDS.BASH]);
    const filterKey = build([cliMessage(events)], {
      hiddenEventKinds,
    }).rows.find(isStub)!.key;
    const filterExpanded = build([cliMessage(events)], {
      hiddenEventKinds,
      expandedHiddenRunKeys: new Set([filterKey]),
    }).rows;
    expect(filterExpanded.find(isStub)?.subagent).toBeUndefined();
    const bashRow = filterExpanded.find(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
    )!;
    expect(bashRow.subagent?.showLabel).toBe(true);
  });

  it("labels the first surviving row of a subagent after a stub that mixed groups", () => {
    const events = [spawn(), bash("a1", A), bash("b1", B), text("beta", B)];
    const unfiltered = build([cliMessage(events)]).rows.filter(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
    );
    expect(unfiltered[unfiltered.length - 1]?.subagent?.showLabel).toBe(false);

    const { rows } = build([cliMessage(events)], {
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]),
    });
    const beta = rows[rows.length - 2] as StructuredEventRow;
    expect(describeRows([beta])).toEqual(["text:beta"]);
    expect(beta.subagent).toMatchObject({ showLabel: true, ordinal: "2" });
  });

  it("counts a one-group stub as a row of its group, so the next row repeats no label", () => {
    const { rows } = build(
      [cliMessage([spawn(), bash("a1", A), text("alpha", A)])],
      { hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]) }
    );
    const alpha = rows[rows.length - 2] as StructuredEventRow;
    expect(rows[rows.length - 3]?.rowKind).toBe(OUTPUT_ROW_KINDS.FILTERED_RUN);
    expect(alpha.subagent?.showLabel).toBe(false);
  });

  it("holds a stub's key while its run grows at the tail", () => {
    const filters = { hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]) };
    const before = build(
      [cliMessage([text("start"), bash("one")])],
      filters
    ).rows.filter(isStub);
    const after = build(
      [cliMessage([text("start"), bash("one"), bash("two")])],
      filters
    ).rows.filter(isStub);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(after[0].key).toBe(before[0].key);
    expect(before[0].hiddenCount).toBe(1);
    expect(after[0].hiddenCount).toBe(2);
  });

  it("keeps every visible row's key across a filter toggle", () => {
    const unfilteredKeys = build(mixedRun()).rows.map((row) => row.key);
    const filteredKeys = build(mixedRun(), {
      hiddenEventKinds: allKindsExcept(HISTORY_EVENT_KINDS.RESPONSE),
    })
      .rows.filter((row) => !isStub(row))
      .map((row) => row.key);
    expect(filteredKeys).toEqual(
      unfilteredKeys.filter((key) => filteredKeys.includes(key))
    );
    expect(filteredKeys.length).toBeGreaterThan(0);
  });

  it("returns content row counts and moves target anchors to the filtered rows", () => {
    const messages = [
      ...mixedRun(),
      cliMessage([text("step two"), bash("pwd")], { stepIndex: 1 }),
    ];
    const unfiltered = build(messages);
    // Step 0: prompt, command, 11 events; retry: error and text; step 1: 2.
    expect(unfiltered.contentRowCount).toBe(17);
    expect(unfiltered.visibleContentRowCount).toBe(17);

    const filtered = build(messages, {
      hiddenEventKinds: allKindsExcept(HISTORY_EVENT_KINDS.RESPONSE),
    });
    expect(filtered.contentRowCount).toBe(17);
    // Plan, spawn card, alpha, nested card, grandchild, Done, error, retry, step two.
    expect(filtered.visibleContentRowCount).toBe(9);
    const step1Anchor = filtered.anchorRowIndexByTarget.get("queue:1");
    expect(filtered.rows[step1Anchor!]).toMatchObject({
      rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
      key: "queue:1:anchor",
    });
    expect(
      filtered.rows[filtered.firstRowIndexByTarget.get("queue:1")!].key
    ).toBe("queue:1:anchor");
  });

  it("breaks a stub at a step boundary", () => {
    const { rows } = build(
      [
        cliMessage([text("one"), bash("ls")]),
        cliMessage([bash("pwd"), text("two")], { stepIndex: 1 }),
      ],
      { hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]) }
    );
    const stubs = rows.filter(isStub);
    expect(stubs.map((stub) => stub.target.index)).toEqual([0, 1]);
  });

  it("classifies a result left alone by its call's kind", () => {
    const { rows } = build(
      [
        cliMessage([
          {
            type: CLI_EVENT_TYPES.BASH_COMMAND,
            data: { command: "ls", toolCallId: "call-1" },
          },
        ]),
        cliMessage(
          [
            {
              type: CLI_EVENT_TYPES.TOOL_RESULT,
              data: {
                toolCallId: "call-1",
                result: { success: true, output: "a.ts" },
              },
            },
          ],
          { attemptIndex: 1 }
        ),
      ],
      { hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]) }
    );
    const stubs = rows.filter(isStub);
    expect(stubs).toHaveLength(2);
    expect(stubs[1].kindCounts).toEqual({ [HISTORY_EVENT_KINDS.BASH]: 1 });
  });

  it("puts the subagent ordinal on event rows and estimates stubs at their one-line height", () => {
    const { rows } = build(mixedRun().slice(0, 1), {
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]),
    });
    const grandchild = rows.find(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.subagent === NESTED
    );
    expect(grandchild?.subagent).toMatchObject({ ordinal: "1.1", depth: 2 });
    const stub = rows.find(isStub)!;
    expect(stub.estimateSize).toBe(28);
    expect(estimateOutputRowHeight(stub, 13)).toBe(
      filteredRunRowHeight(stub, 13)
    );
    expect(estimateOutputRowHeight(stub, 22)).toBe(40);
  });

  it("names the groups a spawn card launched, matching the keys its rows carry", () => {
    const { rows } = build([cliMessage([spawn(), text("alpha", A)])]);
    const card = rows.find(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        (row.event.data as { id?: string }).id === "spawn"
    )!;
    expect(card.spawnGroups).toEqual([
      { groupKey: A_KEY, label: "Alpha" },
      { groupKey: subagentGroupKey(B), label: "Beta" },
    ]);
    const alpha = rows.find(
      (row): row is StructuredEventRow =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.subagent === A
    )!;
    expect(alpha.subagent?.groupKey).toBe(A_KEY);
  });

  it("gives a spawn with no listed children the group its rows are attributed to", () => {
    const journal = { parentToolCallId: "solo", agentId: "agent-1" };
    const soloSpawn: CliEvent = {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      data: {
        id: "solo",
        name: "task",
        parameters: {},
        subagentSpawn: {
          description: "Solo",
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        },
      },
    };
    const withRows = build([
      cliMessage([soloSpawn, text("work", journal)]),
    ]).rows;
    const withoutRows = build([cliMessage([soloSpawn])]).rows;
    const groupsOf = (rows: readonly OutputRenderRow[]) =>
      rows
        .filter(
          (row): row is StructuredEventRow =>
            row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
        )
        .find((row) => row.spawnGroups)?.spawnGroups;
    expect(groupsOf(withRows)).toEqual([
      { groupKey: subagentGroupKey(journal), label: "Solo" },
    ]);
    expect(groupsOf(withoutRows)).toEqual([
      {
        groupKey: subagentGroupKey({ parentToolCallId: "solo" }),
        label: "Solo",
      },
    ]);
  });

  it("builds identical rows when no filter is set", () => {
    const plain = build(mixedRun());
    const empty = build(mixedRun(), {
      hiddenEventKinds: new Set(),
      hiddenSubagentKeys: new Set(),
      subagentScope: OUTPUT_SUBAGENT_SCOPES.ALL,
    });
    expect(empty.rows.map((row) => row.key)).toEqual(
      plain.rows.map((row) => row.key)
    );
    expect(empty.rows.some(isStub)).toBe(false);
  });
});

describe("decideOutputFilter", () => {
  it("keeps protected events and spawn cards visible while filtering kinds and scope", () => {
    const filters = {
      hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.RESPONSE]),
      subagentScope: OUTPUT_SUBAGENT_SCOPES.SUBAGENTS,
    };
    expect(decideOutputFilter(undefined, false, [], filters)).toBeUndefined();
    expect(decideOutputFilter(undefined, true, [], filters)).toBeUndefined();
    expect(
      decideOutputFilter(HISTORY_EVENT_KINDS.RESPONSE, false, [], filters)
        ?.reason
    ).toBe(OUTPUT_FILTERED_RUN_REASONS.FILTER);
  });
});

describe("filteredRunRowHeight", () => {
  const subagent = { groupKey: "g", label: "Alpha", ordinal: "1" };

  it("adds a line for the subagent strip below 40em of the row's font", () => {
    // 12px text: stacks below 480px of row, inside 16px of pane padding.
    expect(filteredRunRowHeight({ depth: 0, subagent }, 13, 496)).toBe(28);
    expect(filteredRunRowHeight({ depth: 0, subagent }, 13, 495)).toBe(50);
    // The indent narrows the row.
    expect(filteredRunRowHeight({ depth: 1, subagent }, 13, 496)).toBe(50);
    // A larger font stacks sooner.
    expect(filteredRunRowHeight({ depth: 0, subagent }, 16, 600)).toBe(58);
  });

  it("keeps one line without a strip, or before the pane is measured", () => {
    expect(filteredRunRowHeight({ depth: 0 }, 13, 300)).toBe(28);
    expect(filteredRunRowHeight({ depth: 0, subagent }, 13)).toBe(28);
  });
});

describe("buildOutputRows single hidden events", () => {
  const keyOf = (rows: readonly OutputRenderRow[], label: string) =>
    rows[describeRows(rows).indexOf(label)].key;
  const run = () => [
    cliMessage([text("Plan"), bash("one"), bash("two"), text("Done")]),
  ];
  const middle = (rows: readonly OutputRenderRow[]) =>
    describeRows(rows).slice(2, -1);

  it("gives each event its own stub, even side by side", () => {
    const { rows } = build(run());
    const hiddenEventKeys = new Set([
      keyOf(rows, "bashCommand:one"),
      keyOf(rows, "bashCommand:two"),
    ]);
    const result = build(run(), { hiddenEventKeys });
    expect(middle(result.rows)).toEqual([
      "text:Plan",
      "stub(event:1)",
      "stub(event:1)",
      "text:Done",
    ]);
    expect(result.contentRowCount - result.visibleContentRowCount).toBe(2);
    const stubs = result.rows.filter(isStub);
    expect(stubs[0].kindCounts).toEqual({ [HISTORY_EVENT_KINDS.BASH]: 1 });
    expect(stubs[0].hiddenRows).toHaveLength(1);
    expect(new Set(result.rows.map((row) => row.key)).size).toBe(
      result.rows.length
    );
  });

  it("folds into a filtered run, and stays hidden when that run is expanded", () => {
    const { rows } = build(run());
    const filters = {
      hiddenEventKeys: new Set([keyOf(rows, "bashCommand:two")]),
      hiddenEventKinds: new Set<HistoryEventKind>([HISTORY_EVENT_KINDS.BASH]),
    };
    const folded = build(run(), filters).rows;
    expect(middle(folded)).toEqual([
      "text:Plan",
      "stub(filter:2)",
      "text:Done",
    ]);
    const expanded = build(run(), {
      ...filters,
      expandedHiddenRunKeys: new Set([folded.find(isStub)!.key]),
    }).rows;
    expect(middle(expanded)).toEqual([
      "text:Plan",
      "stub(filter:2)",
      "bashCommand:one",
      "stub(event:1)",
      "text:Done",
    ]);
  });

  it("carries the subagent strip only where the event would have drawn it", () => {
    const messages = () => [
      cliMessage([spawn(), bash("a1", A), bash("a2", A), text("a3", A)]),
    ];
    const { rows } = build(messages());
    const hidden = build(messages(), {
      hiddenEventKeys: new Set([
        keyOf(rows, "bashCommand:a1"),
        keyOf(rows, "bashCommand:a2"),
      ]),
    }).rows;
    const stubs = hidden.filter(isStub);
    expect(stubs.map((row) => row.subagent?.groupKey)).toEqual([
      A_KEY,
      undefined,
    ]);
    expect(stubs.map((row) => row.depth)).toEqual([1, 1]);
    const last = hidden.find(
      (row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        (row.event.data as { text?: string }).text === "a3"
    ) as StructuredEventRow;
    expect(last.subagent?.showLabel).toBe(false);
  });

  it("ignores a hide on a row that is never hidden", () => {
    const messages = () => [cliMessage([text("x")], { errorMessage: "boom" })];
    const { rows } = build(messages());
    const error = rows.find((row) => row.rowKind === OUTPUT_ROW_KINDS.ERROR)!;
    expect(
      describeRows(
        build(messages(), { hiddenEventKeys: new Set([error.key]) }).rows
      )
    ).toEqual(describeRows(rows));
  });

  it("hides a script's output as one event, whatever slices it is drawn in", () => {
    const messages = (): OutputMessage[] => {
      const message = cliMessage([], { cliCommand: "npm test" });
      const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`);
      return [
        {
          ...message,
          data: {
            elapsed: 1,
            isStreaming: false,
            source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
            cliCommand: "npm test",
            scriptOutput: { stdout: lines.join("\n"), stderr: "" },
          },
        } as unknown as OutputMessage,
      ];
    };
    const isScriptOutput = (row: OutputRenderRow) =>
      row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT;
    const tail = build(messages()).rows.find(isScriptOutput) as ScriptOutputRow;
    expect(tail.fullText).toContain("line 0\n");
    const expansion = {
      scriptOutputExpansionState: new Map([[tail.tailToggle!.key, true]]),
    };
    expect(
      build(messages(), expansion).rows.filter(isScriptOutput).length
    ).toBeGreaterThan(1);

    const hiddenEventKeys = new Set([outputEventKey(tail.key)]);
    for (const state of [{}, expansion]) {
      const { rows } = build(messages(), { ...state, hiddenEventKeys });
      expect(rows.some(isScriptOutput)).toBe(false);
      expect(rows.filter(isStub)).toHaveLength(1);
    }
  });
});
