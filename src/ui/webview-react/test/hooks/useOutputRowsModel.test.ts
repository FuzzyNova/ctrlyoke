import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useOutputRowsModel } from "@hooks/useOutputRowsModel";
import { resetOutputEventKindFilterWrites } from "@hooks/useOutputEventKindFilter";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import type { WorkflowStep } from "@store/workflowStore";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  HISTORY_EVENT_KINDS,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
  STEP_STATUS,
  SUBAGENT_SPAWN_STATES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { subagentGroupKey } from "@root/utils/SubagentAttribution";
import { workflowViewAddressKey } from "@utils/viewAddress";
import type { CliEvent } from "@root/types/CliOutputTypes";

const STEPS = [
  { name: "one", status: STEP_STATUS.COMPLETED },
  { name: "lane", status: STEP_STATUS.COMPLETED, _runtime: { stepId: "lane" } },
] as unknown as WorkflowStep[];

const SUBAGENT = { parentToolCallId: "spawn", agentId: "a" };

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});
const bash = (command: string, subagent?: CliEvent["subagent"]): CliEvent => ({
  type: CLI_EVENT_TYPES.BASH_COMMAND,
  data: { command },
  ...(subagent ? { subagent } : {}),
});

function entry(events: CliEvent[]): OrderedHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
    runIndex: 0,
    attemptIndex: 0,
    timestampMs: 100,
    sequence: 1,
    cliOutput: {
      elapsed: 1,
      isStreaming: false,
      structured: { events, metadata: {} },
    },
  } as OrderedHistoryEntry;
}

const childRow = (): ChildRunRowData =>
  ({
    attemptsTruncated: false,
    child: { segment: "lane", attempt: 1 },
    stepId: "lane",
    name: "Lane workflow",
    executionState: EXECUTION_STATES.COMPLETED,
    stepsRun: 1,
    stepCount: 1,
    descendantCount: 0,
    startedAt: 5000,
    latestOutput: {
      executionState: EXECUTION_STATES.COMPLETED,
      orderedEntries: [entry([text("child output")])],
      activityEntries: [],
    },
  }) as unknown as ChildRunRowData;

function render(liveOrderedEntries: OrderedHistoryEntry[]) {
  return renderHook(() =>
    useOutputRowsModel({
      isViewingHistory: false,
      historyOutputs: null,
      liveOrderedEntries,
      liveActivityEntries: NO_ACTIVITY,
      steps: STEPS,
      finalStep: null,
      effectiveHarness: HARNESS_IDS.CLAUDE_CLI,
      streamingChunks: {},
      finalStepStreamingChunks: {},
      isExecutionActive: false,
      showChangeActions: false,
      workspaceSnapshots: {},
      finalStepWorkspaceSnapshots: {},
      undoRecords: {},
      diffsCollapsed: false,
      diffResetVersion: 0,
      outputDiffViewType: "unified",
      outputFontSize: 13,
      outputContentWidth: 800,
      collapsedToolOutputLineCount: 10,
      wordWrap: true,
      invalidateMeasuredRow: () => {},
      invalidateMeasuredRowForUserResize: () => {},
      onDiffViewReset: () => {},
    })
  );
}

const NO_ACTIVITY: never[] = [];
const ADDRESS = {
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  workflowKey: "wf-a",
} as never;
const OTHER_ADDRESS = {
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  workflowKey: "wf-b",
} as never;

function setHiddenKinds(kinds: string[]) {
  useSettingsStore.setState((state) => ({
    globalSettings: {
      ...state.globalSettings,
      outputHiddenEventKinds: kinds,
    } as never,
  }));
}

describe("useOutputRowsModel output filters", () => {
  const initialUi = useUiStore.getState();
  const initialSettings = useSettingsStore.getState();

  beforeEach(() => {
    resetOutputEventKindFilterWrites();
    useUiStore.setState({
      displayedViewAddress: ADDRESS,
      outputFilters: {},
      outputHiddenKindsDraft: null,
      childRunRows: [],
    });
  });

  afterEach(() => {
    resetOutputEventKindFilterWrites();
    useUiStore.setState(initialUi, true);
    useSettingsStore.setState(initialSettings, true);
  });

  it("stubs rows of a kind set in globalSettings.outputHiddenEventKinds", () => {
    setHiddenKinds([HISTORY_EVENT_KINDS.BASH]);
    const { result } = render([
      entry([text("answer"), bash("ls"), bash("pwd")]),
    ]);
    const kinds = result.current.rows.map((row) => row.rowKind);
    expect(kinds).toContain(OUTPUT_ROW_KINDS.FILTERED_RUN);
    expect(result.current.contentRowCount).toBeGreaterThan(
      result.current.visibleContentRowCount
    );
  });

  it("expands a stub in place and records its key in the store", () => {
    setHiddenKinds([HISTORY_EVENT_KINDS.BASH]);
    const { result } = render([entry([text("answer"), bash("ls")])]);
    const stub = result.current.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN
    )!;
    const before = result.current.rows.length;

    act(() => {
      useUiStore
        .getState()
        .toggleExpandedHiddenRun(workflowViewAddressKey(ADDRESS), stub.key);
    });

    expect(
      useUiStore.getState().outputFilters[workflowViewAddressKey(ADDRESS)]
        .expandedHiddenRunKeys
    ).toEqual([stub.key]);
    expect(result.current.rows.length).toBeGreaterThan(before);
    expect(result.current.rows.some((row) => row.key === stub.key)).toBe(true);
  });

  it("keeps the label row when a child attempt's output is hidden", () => {
    useUiStore.setState({ childRunRows: [childRow()] });
    const { result } = render([entry([text("answer")])]);
    const label = result.current.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL
    );
    expect(label).toBeDefined();
    const childKey = (label as { childKey: string }).childKey;

    act(() => {
      useUiStore
        .getState()
        .toggleHiddenChildOutput(workflowViewAddressKey(ADDRESS), childKey);
    });

    const hidden = result.current.rows.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL
    );
    expect(hidden).toMatchObject({ hidden: true, childKey });
    expect(
      result.current.rows.filter((row) => row.isChildLatestEvent === true)
    ).toHaveLength(0);
  });

  it("prunes a hidden subagent key that is no longer present", () => {
    const address = workflowViewAddressKey(ADDRESS);
    const present = subagentGroupKey(SUBAGENT);
    useUiStore.getState().toggleHiddenSubagent(address, present);
    useUiStore.getState().toggleHiddenSubagent(address, '["gone",null]');
    render([entry([text("answer"), bash("ls", SUBAGENT)])]);

    expect(
      useUiStore.getState().outputFilters[address].hiddenSubagentKeys
    ).toEqual([present]);
  });

  const spawnCall = (
    id: string,
    children: Array<{ agentId: string; label: string }>,
    subagent?: CliEvent["subagent"]
  ): CliEvent => ({
    type: CLI_EVENT_TYPES.TOOL_CALL,
    data: {
      id,
      name: "task",
      parameters: {},
      subagentSpawn: {
        description: id,
        children,
        state: SUBAGENT_SPAWN_STATES.RUNNING,
      },
    },
    ...(subagent ? { subagent } : {}),
  });

  it("keeps a hide on a subagent that only spawns children", () => {
    const address = workflowViewAddressKey(ADDRESS);
    // "mid" prints nothing itself: its only trace is the spawn call it makes
    // (attributed to it), and its grandchild's rows.
    const mid = { parentToolCallId: "outer", agentId: "mid" };
    const grandchild = { parentToolCallId: "inner", agentId: "leaf" };
    const midKey = subagentGroupKey(mid);
    const leafKey = subagentGroupKey(grandchild);
    useUiStore.getState().toggleHiddenSubagent(address, midKey);
    useUiStore.getState().toggleHiddenSubagent(address, leafKey);
    useUiStore.getState().toggleHiddenSubagent(address, '["gone",null]');
    render([
      entry([
        spawnCall("outer", [{ agentId: "mid", label: "Mid" }]),
        spawnCall("inner", [{ agentId: "leaf", label: "Leaf" }], mid),
        bash("ls", grandchild),
      ]),
    ]);

    expect(
      [
        ...useUiStore.getState().outputFilters[address].hiddenSubagentKeys,
      ].sort()
    ).toEqual([leafKey, midKey].sort());
  });

  it("keeps a hide on a spawned child that has not printed yet", () => {
    const address = workflowViewAddressKey(ADDRESS);
    const pending = subagentGroupKey({
      parentToolCallId: "outer",
      agentId: "late",
    });
    useUiStore.getState().toggleHiddenSubagent(address, pending);
    render([entry([spawnCall("outer", [{ agentId: "late", label: "Late" }])])]);

    expect(
      useUiStore.getState().outputFilters[address].hiddenSubagentKeys
    ).toEqual([pending]);
  });

  it("keeps the kind filter and empties per-address filters on a switch", () => {
    setHiddenKinds([HISTORY_EVENT_KINDS.BASH]);
    const address = workflowViewAddressKey(ADDRESS);
    useUiStore.getState().toggleHiddenSubagent(address, '["x",null]');
    const { result } = render([entry([text("answer"), bash("ls")])]);
    expect(
      result.current.rows.some(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN
      )
    ).toBe(true);

    act(() => {
      useUiStore.setState({ displayedViewAddress: OTHER_ADDRESS });
    });

    expect(
      result.current.rows.some(
        (row) => row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN
      )
    ).toBe(true);
    const other =
      useUiStore.getState().outputFilters[
        workflowViewAddressKey(OTHER_ADDRESS)
      ];
    expect(other).toBeUndefined();
  });
});
