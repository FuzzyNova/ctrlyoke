import { Profiler } from "react";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepsPanel } from "@components/layout/WorkflowStepsPanel";
import { StepChipRail } from "@components/steps/StepChipRail";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  HARNESS_CHART_COLORS,
  HARNESS_IDS,
  EXECUTION_PHASES,
  EXECUTION_STATES,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
  PROMPT_TERMINAL_STATUS,
  STEP_COLOR_MODES,
  STEP_STATUS,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKTREE_MODES,
  getHarnessDisplayName,
  type HarnessId,
} from "@root/types/DashboardConstants";
import { FINAL_STEP_PHASES } from "@/types/messages";
import type { OrderedSubWorkflowHistoryEntry } from "@root/types/OutputHistoryTypes";
import type { SubWorkflowRanWith } from "@root/types/SubWorkflowTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import { buildOutputRows } from "@utils/outputRows";
import { useSubWorkflowRanWithIndex } from "@hooks/useSubWorkflowRanWithIndex";
import type { SubWorkflowRanWithIndex } from "@utils/subWorkflowDisplay";

const WORKFLOW_HARNESS = HARNESS_IDS.CLAUDE_CLI;
const GLOBAL_HARNESS = HARNESS_IDS.COPILOT_CLI;
const LANE_HARNESS = HARNESS_IDS.CODEX_CLI;

function lane(
  prompt: string,
  inner: Record<string, unknown> = {},
  runtime?: Record<string, unknown>
): WorkflowStep {
  return {
    type: STEP_TYPES.WORKFLOW,
    workflow: {
      prompt,
      ...inner,
      worktree: { mode: WORKTREE_MODES.MANAGED },
    },
    ...(runtime ? { _runtime: runtime } : {}),
  } as WorkflowStep;
}

/** The runtime a lane records once its child (`run-<attempt>`) has launched. */
function childRuntime(index: number, run: string) {
  return {
    stepId: `lane-${index}`,
    childRun: { attempt: Number(run.replace("run-", "")) },
  };
}

/** A lane whose step has settled: the parent recorded a terminal status. */
function settledLane(prompt: string, run: string): WorkflowStep {
  return {
    ...lane(prompt, {}, childRuntime(0, run)),
    status: STEP_STATUS.COMPLETED,
  } as WorkflowStep;
}

const scriptLane = {
  type: STEP_TYPES.WORKFLOW,
  workflow: {
    type: STEP_TYPES.SCRIPT,
    script: "npm test",
    worktree: { mode: WORKTREE_MODES.MANAGED },
  },
} as WorkflowStep;

function loadSteps(steps: WorkflowStep[]) {
  useWorkflowStore.getState().loadWorkflow({
    fileName: "lanes.ctrlyoke.yaml",
    steps,
    // A snapshot carries each step's status beside it, not on it.
    results: steps.map((step) => ({ status: step.status })),
  });
}

function setSettings(workflowHarness?: HarnessId, workflowModel?: string) {
  const settings = useSettingsStore.getState();
  settings.setGlobalSettings({
    ...settings.globalSettings,
    harness: GLOBAL_HARNESS,
    model: "global-model",
    harnessDefaultModels: {
      [GLOBAL_HARNESS]: "copilot-default",
      [WORKFLOW_HARNESS]: "claude-default",
      [LANE_HARNESS]: "codex-default",
    },
    stepColorMode: STEP_COLOR_MODES.HARNESS,
  });
  settings.setWorkflowProperties({
    ...(workflowHarness ? { harness: workflowHarness } : {}),
    ...(workflowModel ? { model: workflowModel } : {}),
  });
}

function row(index: number): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-workflow-step-index="${index}"]`
  );
  if (!element) throw new Error(`No row ${index}`);
  return element;
}

/** The 2px identity rail is the frame's first column. */
function railColor(index: number): string {
  return (row(index).firstElementChild as HTMLElement).style.backgroundColor;
}

function chipColor(index: number): string {
  const bar = document.querySelector<HTMLElement>(
    `[data-workflow-chip-index="${index}"] [data-chip-identity-bar]`
  );
  if (!bar) throw new Error(`No chip ${index}`);
  return bar.style.backgroundColor;
}

/** jsdom normalizes inline colours to rgb(); compare in that form. */
function asStyleColor(color: string): string {
  const probe = document.createElement("div");
  probe.style.backgroundColor = color;
  return probe.style.backgroundColor;
}

/** A settled child's `subWorkflowSettled` entry, as the live store holds it. */
function settlement(
  index: number,
  run: string,
  ranWith?: SubWorkflowRanWith
): OrderedSubWorkflowHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index },
    timestampMs: 2000 + index,
    sequence: 10 + index,
    subWorkflowOutput: {
      child: {
        segment: `lane-${index}`,
        attempt: Number(run.replace("run-", "")),
      },
      outcome: { status: PROMPT_TERMINAL_STATUS.COMPLETED },
      ...(ranWith ? { ranWith } : {}),
    },
  };
}

/** A lane's child-run row, as the host pushes it while the child runs. */
function childRow(
  index: number,
  run: string,
  ranWith?: SubWorkflowRanWith
): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: {
      segment: `lane-${index}`,
      attempt: Number(run.replace("run-", "")),
    },
    stepId: `lane-${index}`,
    name: "Lane",
    executionState: EXECUTION_STATES.RUNNING,
    stepsRun: 0,
    stepCount: 1,
    descendantCount: 0,
    ...(ranWith ? { ranWith } : {}),
  };
}

function outputRowColor(
  steps: WorkflowStep[],
  index: number,
  entries: OrderedSubWorkflowHistoryEntry[] = [],
  childRunRows: ChildRunRowData[] = []
) {
  const allMessages = mapOrderedHistoryEntriesToMessages(entries, [
    {
      timestampMs: 1000,
      sequence: 1,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index },
      runIndex: 0,
      attemptIndex: 0,
      kind: OUTPUT_ACTIVITY_KINDS.TEXT,
      text: "lane output",
    },
  ]);
  const result = buildOutputRows({
    allMessages,
    childRunRows,
    steps,
    finalStep: null,
    effectiveHarness: useSettingsStore.getState().getEffectiveHarness(),
    stepColorMode: STEP_COLOR_MODES.HARNESS,
    harnessColorSettings:
      useSettingsStore.getState().globalSettings.harnessColors,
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
  return result.rows.find((candidate) => candidate.stepColor)?.stepColor;
}

describe("WorkflowStepsPanel lane rows", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
    useUiStore.setState({
      stepsCollapsed: false,
      loadedWorkflows: [],
      isViewingHistory: false,
    });
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: {
        postMessage: vi.fn(),
        getState: vi.fn(() => null),
        setState: vi.fn(),
      },
    });
  });

  afterEach(cleanup);

  it("updates a row when its prompt-phase output arrives", () => {
    loadSteps([
      {
        type: STEP_TYPES.PROMPT,
        prompt: "Step 0",
        status: STEP_STATUS.COMPLETED,
      } as WorkflowStep,
    ]);
    render(<WorkflowStepsPanel />);

    expect(row(0).textContent).not.toContain("00:05");
    act(() => {
      useWorkflowStore.getState().appendLiveEntry({
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        timestampMs: 5000,
        sequence: 1,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PROMPT,
        cliOutput: { output: "done", elapsed: 5 },
      } as never);
    });

    expect(row(0).textContent).toContain("0:05");
  });

  it("resolves a lane's harness and model inner step, then workflow, then global", () => {
    loadSteps([
      lane("Own harness", { harness: LANE_HARNESS }),
      lane("Workflow harness"),
      lane("Own model", { model: "lane-model" }),
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");

    render(<WorkflowStepsPanel />);

    // The inner step's harness wins, and its model is scoped to that
    // harness: the harness default, never the workflow's model.
    const own = within(row(0));
    expect(own.getByText(getHarnessDisplayName(LANE_HARNESS))).toBeVisible();
    expect(own.getByText("codex-default")).toBeVisible();
    expect(own.queryByText("workflow-model")).toBeNull();

    const inherited = within(row(1));
    expect(
      inherited.getByText(getHarnessDisplayName(WORKFLOW_HARNESS))
    ).toBeVisible();
    expect(inherited.getByText("workflow-model")).toBeVisible();

    expect(within(row(2)).getByText("lane-model")).toBeVisible();
  });

  it("falls back to the global harness and its default model", () => {
    loadSteps([lane("Global harness")]);
    setSettings();

    render(<WorkflowStepsPanel />);

    const inherited = within(row(0));
    expect(
      inherited.getByText(getHarnessDisplayName(GLOBAL_HARNESS))
    ).toBeVisible();
    expect(inherited.getByText("copilot-default")).toBeVisible();
  });

  it("gives an inline script lane no harness line", () => {
    loadSteps([scriptLane]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");

    render(<WorkflowStepsPanel />);

    const script = within(row(0));
    expect(script.getByText("npm test")).toBeVisible();
    expect(
      script.queryByText(getHarnessDisplayName(WORKFLOW_HARNESS))
    ).toBeNull();
    expect(script.queryByText("workflow-model")).toBeNull();
  });

  it("gives a one-script steps-form inline lane no harness line", () => {
    loadSteps([
      {
        ...scriptLane,
        workflow: { steps: [{ type: STEP_TYPES.SCRIPT, script: "npm test" }] },
      } as WorkflowStep,
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");

    render(<WorkflowStepsPanel />);

    const script = within(row(0));
    expect(
      script.queryByText(getHarnessDisplayName(WORKFLOW_HARNESS))
    ).toBeNull();
    expect(script.queryByText("workflow-model")).toBeNull();
  });

  it("shows what a running lane's child records it runs with, unmarked", () => {
    loadSteps([
      {
        ...lane("Running", {}, childRuntime(0, "run-1")),
        status: STEP_STATUS.RUNNING,
      } as WorkflowStep,
      lane("Pending"),
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useUiStore.setState({
      childRunRows: [
        childRow(0, "run-1", { harness: LANE_HARNESS, model: "live-model" }),
      ],
    });

    render(<WorkflowStepsPanel />);

    const running = within(row(0));
    expect(
      running.getByText(getHarnessDisplayName(LANE_HARNESS))
    ).toBeVisible();
    expect(running.getByText("live-model")).toBeVisible();
    expect(running.queryByText("workflow-model")).toBeNull();
    expect(running.queryByText("(default)")).toBeNull();
    expect(railColor(0)).toBe(asStyleColor(HARNESS_CHART_COLORS[LANE_HARNESS]));

    const pending = within(row(1));
    expect(pending.getByText("workflow-model")).toBeVisible();
    expect(pending.getAllByText("(default)").length).toBeGreaterThan(0);
  });

  it("shows a lane's own values until its child's prompt step starts", () => {
    // The child exists, but its row records nothing it ran with yet.
    loadSteps([
      {
        ...lane("Launching", {}, childRuntime(0, "run-1")),
        status: STEP_STATUS.RUNNING,
      } as WorkflowStep,
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useUiStore.setState({ childRunRows: [childRow(0, "run-1")] });

    render(<WorkflowStepsPanel />);

    const launching = within(row(0));
    expect(launching.getByText("workflow-model")).toBeVisible();
    expect(launching.getAllByText("(default)").length).toBeGreaterThan(0);
  });

  it("shows what a settled lane's child recorded it ran with, unmarked", () => {
    loadSteps([
      settledLane("Settled", "run-1"),
      lane("Running", {}, childRuntime(1, "run-2")),
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useWorkflowStore
      .getState()
      .appendLiveEntry(
        settlement(0, "run-1", { harness: LANE_HARNESS, model: "ran-model" })
      );

    render(<WorkflowStepsPanel />);

    const settled = within(row(0));
    expect(
      settled.getByText(getHarnessDisplayName(LANE_HARNESS))
    ).toBeVisible();
    expect(settled.getByText("ran-model")).toBeVisible();
    expect(settled.queryByText("workflow-model")).toBeNull();
    expect(settled.queryByText("(default)")).toBeNull();

    // A child still running has no settlement (and here no row): its own
    // values.
    expect(within(row(1)).getByText("workflow-model")).toBeVisible();
  });

  it("shows a lane's own values for a settlement that recorded nothing", () => {
    // A settlement written before ranWith existed, or by a child whose
    // prompt step never started.
    loadSteps([settledLane("Old", "run-1")]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useWorkflowStore.getState().appendLiveEntry(settlement(0, "run-1"));

    render(<WorkflowStepsPanel />);

    expect(within(row(0)).getByText("workflow-model")).toBeVisible();
  });

  it("ignores a settlement recorded for an earlier child run", () => {
    loadSteps([settledLane("Rerun", "run-2")]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useWorkflowStore
      .getState()
      .appendLiveEntry(
        settlement(0, "run-1", { harness: LANE_HARNESS, model: "ran-model" })
      );

    render(<WorkflowStepsPanel />);

    const rerun = within(row(0));
    expect(rerun.queryByText("ran-model")).toBeNull();
    expect(rerun.getByText("workflow-model")).toBeVisible();
  });

  it("ignores an earlier settlement while a lane continued in place runs", () => {
    // D6: continuing the child keeps its recorded child, so the earlier
    // settlement is still in the output while the continuation runs.
    loadSteps([
      {
        ...settledLane("Continued", "run-1"),
        status: STEP_STATUS.RUNNING,
      } as WorkflowStep,
    ]);
    setSettings(WORKFLOW_HARNESS, "workflow-model");
    useWorkflowStore
      .getState()
      .appendLiveEntry(
        settlement(0, "run-1", { harness: LANE_HARNESS, model: "ran-model" })
      );

    render(<WorkflowStepsPanel />);

    const continued = within(row(0));
    expect(continued.queryByText("ran-model")).toBeNull();
    expect(continued.getByText("workflow-model")).toBeVisible();
    expect(railColor(0)).toBe(
      asStyleColor(HARNESS_CHART_COLORS[WORKFLOW_HARNESS])
    );
  });

  it("colours a running lane by its child row's harness in the steps list, chip rail and output", () => {
    const steps = [
      {
        ...lane("Running", {}, childRuntime(0, "run-1")),
        status: STEP_STATUS.RUNNING,
      } as WorkflowStep,
    ];
    loadSteps(steps);
    setSettings(WORKFLOW_HARNESS);
    const rows = [childRow(0, "run-1", { harness: LANE_HARNESS })];
    useUiStore.setState({ childRunRows: rows });
    const loaded = useWorkflowStore.getState().steps;

    const panel = render(<WorkflowStepsPanel />);
    const rail = railColor(0);
    panel.unmount();
    const chips = render(<StepChipRail onExpand={vi.fn()} />);
    const chip = chipColor(0);
    chips.unmount();
    const output = asStyleColor(outputRowColor(loaded, 0, [], rows) ?? "");

    expect(rail).toBe(asStyleColor(HARNESS_CHART_COLORS[LANE_HARNESS]));
    expect(chip).toBe(rail);
    expect(output).toBe(rail);
  });

  it("colours a settled lane by its recorded harness in the steps list, chip rail and output", () => {
    const steps = [settledLane("Settled", "run-1")];
    loadSteps(steps);
    setSettings(WORKFLOW_HARNESS);
    const entry = settlement(0, "run-1", { harness: LANE_HARNESS });
    useWorkflowStore.getState().appendLiveEntry(entry);
    const loaded = useWorkflowStore.getState().steps;

    const panel = render(<WorkflowStepsPanel />);
    const rail = railColor(0);
    panel.unmount();
    const chips = render(<StepChipRail onExpand={vi.fn()} />);
    const chip = chipColor(0);
    chips.unmount();
    const output = asStyleColor(outputRowColor(loaded, 0, [entry]) ?? "");

    expect(rail).toBe(asStyleColor(HARNESS_CHART_COLORS[LANE_HARNESS]));
    expect(chip).toBe(rail);
    expect(output).toBe(rail);
  });

  it("collapses the Workflow badge into the kind icon on a narrow title row", () => {
    loadSteps([lane("Lane title")]);
    setSettings(WORKFLOW_HARNESS);

    render(<WorkflowStepsPanel />);

    const titleRow = within(row(0)).getByTestId("workflow-step-title-row");
    // The row's own width decides, not the panel's: a parallel group
    // narrows it well below the panel width.
    expect(titleRow.className).toContain("@container/step-title");
    const badge = within(titleRow).getByTestId("workflow-step-kind-badge");
    // Visually hidden below 240px but still read, so the accessible name
    // does not change with the width.
    expect(badge.className.split(" ")).toEqual(
      expect.arrayContaining(["sr-only", "@min-[240px]/step-title:not-sr-only"])
    );
    expect(badge).toHaveTextContent(SUB_WORKFLOW_DASHBOARD_LABELS.workflow);
    // The worktree badge still gives way before the name.
    expect(
      within(titleRow).getByTestId("workflow-step-worktree-badge").className
    ).toContain("shrink-1000");
    expect(within(titleRow).getByText("Lane title")).toBeInTheDocument();
  });

  it("colours a lane by the same harness in the steps list, chip rail and output", () => {
    const steps = [
      lane("Own harness", { harness: LANE_HARNESS }),
      lane("Workflow harness"),
      scriptLane,
    ];
    loadSteps(steps);
    setSettings(WORKFLOW_HARNESS);
    const loaded = useWorkflowStore.getState().steps;

    const indices = [0, 1, 2];

    const panel = render(<WorkflowStepsPanel />);
    const rails = indices.map(railColor);
    panel.unmount();

    // The chip rail is coloured alike whether or not the panel hands it its
    // resolver.
    const chips = render(<StepChipRail onExpand={vi.fn()} />);
    const chipColors = indices.map(chipColor);
    chips.unmount();

    const outputs = indices.map((index) =>
      asStyleColor(outputRowColor(loaded, index) ?? "")
    );

    expect(rails.slice(0, 2)).toEqual([
      asStyleColor(HARNESS_CHART_COLORS[LANE_HARNESS]),
      asStyleColor(HARNESS_CHART_COLORS[WORKFLOW_HARNESS]),
    ]);
    expect(chipColors).toEqual(rails);
    expect(outputs).toEqual(rails);
    // An inline script has no harness, so it is not painted as one.
    expect(rails[2]).not.toBe(rails[1]);
  });
});

describe("useSubWorkflowRanWithIndex", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.setState({ isViewingHistory: false });
  });

  afterEach(cleanup);

  /** Streamed output that is not a settlement: a status line and a CLI chunk. */
  function appendOrdinaryOutput(sequence: number) {
    const store = useWorkflowStore.getState();
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      timestampMs: 5000 + sequence,
      sequence,
      statusMessage: { message: `status ${sequence}`, severity: "info" },
    } as never);
    store.appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      timestampMs: 5000 + sequence,
      sequence: sequence + 1000,
      runIndex: 0,
      attemptIndex: sequence,
      phase: EXECUTION_PHASES.END_CONDITION,
      cliOutput: { output: `chunk ${sequence}` },
    } as never);
  }

  it("does not commit the steps panel for ordinary streamed output", () => {
    let commits = 0;
    render(
      <Profiler id="WorkflowStepsPanel" onRender={() => commits++}>
        <WorkflowStepsPanel />
      </Profiler>
    );
    const initialCommits = commits;
    act(() => appendOrdinaryOutput(20));
    expect(commits).toBe(initialCommits);
  });

  it("re-renders its subscriber only when a settlement's ran-with data changes", () => {
    let renders = 0;
    const seen: SubWorkflowRanWithIndex[] = [];
    function Probe() {
      renders++;
      seen.push(useSubWorkflowRanWithIndex());
      return null;
    }
    useWorkflowStore
      .getState()
      .appendLiveEntry(settlement(0, "run-1", { harness: LANE_HARNESS }));
    render(<Probe />);
    expect(renders).toBe(1);

    act(() => {
      for (let sequence = 1; sequence <= 5; sequence++) {
        appendOrdinaryOutput(sequence);
      }
    });
    act(() => appendOrdinaryOutput(6));
    expect(useWorkflowStore.getState().liveOrderedEntries.length).toBe(13);
    // Ordinary output replaced the entry array seven times over, and the
    // probe never rendered again.
    expect(renders).toBe(1);

    // A settlement that records nothing new (the same child again) does not
    // change the index either.
    act(() =>
      useWorkflowStore
        .getState()
        .appendLiveEntry(settlement(0, "run-1", { harness: LANE_HARNESS }))
    );
    expect(renders).toBe(1);

    act(() =>
      useWorkflowStore
        .getState()
        .appendLiveEntry(
          settlement(1, "run-2", { harness: WORKFLOW_HARNESS, model: "m" })
        )
    );
    expect(renders).toBe(2);
    expect(seen[1]).not.toBe(seen[0]);
    expect([...seen[1].settled]).toEqual([
      ["lane-0#1", { harness: LANE_HARNESS }],
      ["lane-1#2", { harness: WORKFLOW_HARNESS, model: "m" }],
    ]);
  });

  it("re-renders its subscriber only when a child row's ran-with data changes", () => {
    let renders = 0;
    const seen: SubWorkflowRanWithIndex[] = [];
    function Probe() {
      renders++;
      seen.push(useSubWorkflowRanWithIndex());
      return null;
    }
    useUiStore.setState({
      childRunRows: [childRow(0, "run-1", { harness: LANE_HARNESS })],
    });
    render(<Probe />);
    expect(renders).toBe(1);

    // A row refresh that only moves its other fields (token totals, steps
    // run) replaces the array but not the index.
    act(() =>
      useUiStore.setState({
        childRunRows: [
          {
            ...childRow(0, "run-1", { harness: LANE_HARNESS }),
            stepsRun: 1,
          },
        ],
      })
    );
    expect(renders).toBe(1);

    act(() =>
      useUiStore.setState({
        childRunRows: [
          childRow(0, "run-1", { harness: LANE_HARNESS, model: "m" }),
        ],
      })
    );
    expect(renders).toBe(2);
    expect([...seen[1].live]).toEqual([
      ["lane-0#1", { harness: LANE_HARNESS, model: "m" }],
    ]);
  });
});
