import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import {
  WorkflowStepRow,
  WorkflowStepRowFrame,
  type StepHarnessModel,
  type WorkflowStepRowProps,
} from "@components/steps/WorkflowStepRow";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  STEP_STATUS,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKTREE_MERGE_OUTCOMES,
  WORKTREE_MODES,
  type StepStatus,
  type WorktreeMergeOutcome,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { stubOutputNavigation } from "../../fixtures/readOnlyStates";
import { appendStepAttempt } from "../../fixtures/stepAttempts";
import { runViewAddress } from "../../fixtures/viewAddresses";

vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({
    getState: () => null,
    setState: () => {},
    postMessage: () => {},
  }),
}));
vi.mock("@utils/runNavigation", () => ({ navigateToWorkflowAddress: vi.fn() }));

const step = {
  type: STEP_TYPES.WORKFLOW,
  workflow: "workflows/verify.ctrlyoke.yaml",
  status: STEP_STATUS.RUNNING,
  _runtime: { stepId: "child-step", childRun: { attempt: 1 } },
} as never;

describe("WorkflowStepRow start position button", () => {
  it.each([true, false])(
    "with selected: %s, shows without hover only when selected",
    (isSelected) => {
      render(
        <WorkflowStepRow
          step={{ prompt: "a step" }}
          index={0}
          slotNumber={1}
          currentStep={1}
          executionState={EXECUTION_STATES.IDLE}
          status={STEP_STATUS.COMPLETED}
          isCurrent={false}
          isSelected={isSelected}
          canSetStartPosition
          startPositionDirection="rewind"
          setPositionTarget={0}
          isExecutionTargetLocked={false}
          getStepHarnessModel={() => ({})}
          getStepOverrides={() => []}
          onStepClick={vi.fn()}
          onSetStartPosition={vi.fn()}
          onOpenContextMenu={vi.fn()}
        />
      );
      const button = screen.getByRole("button", {
        name: "Set step 1 as start position",
      });
      expect(button.classList.contains("opacity-0")).toBe(!isSelected);
    }
  );
});

function renderWorkflowRow(
  rowStep = step,
  rowStatus: StepStatus = STEP_STATUS.RUNNING,
  harnessModel: StepHarnessModel = {}
) {
  return render(
    <WorkflowStepRow
      step={rowStep}
      index={0}
      slotNumber={1}
      currentStep={0}
      executionState={EXECUTION_STATES.RUNNING}
      status={rowStatus}
      isCurrent
      isSelected={false}
      canSetStartPosition={false}
      startPositionDirection="forward"
      setPositionTarget={0}
      isExecutionTargetLocked={false}
      getStepHarnessModel={() => harnessModel}
      getStepOverrides={() => []}
      onStepClick={vi.fn()}
      onSetStartPosition={vi.fn()}
      onOpenContextMenu={vi.fn()}
    />
  );
}

describe("WorkflowStepRow workflow variant", () => {
  afterEach(() => {
    useUiStore.setState({ loadedWorkflows: [], isViewingHistory: false });
    useWorkflowStore.setState({ liveOrderedEntries: [], historyOutputs: null });
  });

  it("omits the child state badge when the child is not tracked", () => {
    renderWorkflowRow();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("uses the settled child outcome after its live summary is removed", () => {
    useWorkflowStore.setState({
      liveOrderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
          target: { kind: "queue", stepIndex: 0 },
          timestampMs: 10,
          sequence: 3,
          subWorkflowOutput: {
            child: { segment: "child-step", attempt: 1 },
            outcome: { status: "completed" },
          },
        },
      ] as never,
    });

    renderWorkflowRow();

    expect(screen.getByRole("status")).toHaveTextContent("completed");
  });

  it("shows a warning badge for a completed step with a child failure message", () => {
    renderWorkflowRow(
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/verify.ctrlyoke.yaml",
        status: STEP_STATUS.COMPLETED,
        _runtime: {
          stepId: "child-step",
          childRun: { attempt: 1 },
          failureMessage: "child failed but parent continued",
        },
      } as never,
      STEP_STATUS.COMPLETED
    );

    expect(screen.getByText("Completed with a warning")).toBeInTheDocument();
  });
});

describe("WorkflowStepRow inline lane variant", () => {
  afterEach(() => {
    useUiStore.setState({ loadedWorkflows: [], isViewingHistory: false });
    useWorkflowStore.setState({ liveOrderedEntries: [], historyOutputs: null });
  });

  it("shows an unnamed definition's current step count", () => {
    renderWorkflowRow({
      type: STEP_TYPES.WORKFLOW,
      workflow: {
        steps: [{ prompt: "a" }, { prompt: "b" }, { prompt: "queued" }],
      },
    } as never);
    expect(screen.getByText("Inline workflow: 3 steps")).toBeInTheDocument();
  });

  it("shows a named definition's own name", () => {
    renderWorkflowRow({
      type: STEP_TYPES.WORKFLOW,
      workflow: { name: "grandchild", steps: [{ prompt: "a" }] },
    } as never);
    expect(screen.getByText("grandchild")).toBeInTheDocument();
    expect(screen.queryByText("Inline workflow: 1 step")).toBeNull();
  });

  const lanePrompt = "Implement the lint rules, run the tests, then commit.";

  function laneStep(
    runtime: Record<string, unknown> = {
      stepId: "lane-step",
      childRun: { attempt: 1 },
    },
    name?: string
  ) {
    return {
      type: STEP_TYPES.WORKFLOW,
      ...(name ? { name } : {}),
      workflow: {
        prompt: lanePrompt,
        worktree: { mode: WORKTREE_MODES.MANAGED, merge: true },
      },
      _runtime: runtime,
    } as never;
  }

  function settleLane(
    mergeOutcome?: WorktreeMergeOutcome,
    conflictFiles?: string[]
  ) {
    useWorkflowStore.setState({
      liveOrderedEntries: [
        {
          kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
          target: { kind: "queue", stepIndex: 0 },
          timestampMs: 10,
          sequence: 3,
          subWorkflowOutput: {
            child: { segment: "lane-step", attempt: 1 },
            outcome: { status: "completed" },
            worktree: {
              mode: WORKTREE_MODES.MANAGED,
              branchName: "ctrlyoke/lane/run-1",
              baseCommit: "base",
              ...(mergeOutcome ? { mergeOutcome } : {}),
              ...(conflictFiles ? { conflictFiles } : {}),
            },
          },
        },
      ] as never,
    });
  }

  const laneHarness: StepHarnessModel = {
    harnessId: "claude-cli",
    harnessLabel: "Claude Code",
    harnessIsDefault: true,
    modelLabel: "sonnet",
    modelIsDefault: true,
  };

  it("titles a running lane by its inner prompt with harness, model and a worktree badge", () => {
    renderWorkflowRow(laneStep(), STEP_STATUS.RUNNING, laneHarness);

    expect(screen.getByText(lanePrompt)).toBeInTheDocument();
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("sonnet")).toBeInTheDocument();
    expect(
      screen.getByTestId("workflow-step-worktree-badge")
    ).toHaveTextContent(SUB_WORKFLOW_DASHBOARD_LABELS.worktree);
    expect(
      screen.queryByText(SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict)
    ).toBeNull();
  });

  it("labels the worktree badge generically before the child has a branch", () => {
    renderWorkflowRow(laneStep({}), STEP_STATUS.PENDING, laneHarness);

    expect(
      screen.getByTestId("workflow-step-worktree-badge")
    ).toHaveTextContent(SUB_WORKFLOW_DASHBOARD_LABELS.worktree);
  });

  it("shows a named lane's prompt as its subtitle", () => {
    renderWorkflowRow(laneStep({}, "Lint rules"), STEP_STATUS.PENDING);

    expect(screen.getByText("Lint rules")).toBeInTheDocument();
    expect(screen.getByText(lanePrompt)).toBeInTheDocument();
  });

  it("reports a merged lane quietly, with its branch from the settlement", () => {
    settleLane(WORKTREE_MERGE_OUTCOMES.FAST_FORWARD);

    renderWorkflowRow(laneStep(), STEP_STATUS.COMPLETED, laneHarness);

    expect(
      screen.getByTestId("workflow-step-worktree-badge")
    ).toHaveTextContent("ctrlyoke/lane/run-1");
    expect(screen.getByRole("status")).toHaveTextContent("completed");
    for (const label of [
      SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict,
      SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked,
      SUB_WORKFLOW_DASHBOARD_LABELS.warning,
    ]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("warns about a completed lane whose merge conflicted, naming the files", () => {
    settleLane(WORKTREE_MERGE_OUTCOMES.CONFLICT, ["src/shared.ts"]);

    renderWorkflowRow(laneStep(), STEP_STATUS.COMPLETED, laneHarness);

    const badge = screen.getByText(SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict);
    expect(badge).toHaveAttribute(
      "title",
      expect.stringContaining(SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflictReason)
    );
    expect(badge).toHaveAttribute(
      "title",
      expect.stringContaining("src/shared.ts")
    );
  });

  it("warns about a completed lane whose merge was blocked", () => {
    settleLane(WORKTREE_MERGE_OUTCOMES.BLOCKED);

    renderWorkflowRow(laneStep(), STEP_STATUS.COMPLETED, laneHarness);

    expect(
      screen.getByText(SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked)
    ).toHaveAttribute(
      "title",
      SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlockedReason
    );
  });

  it("uses the latest settlement of a continued lane", () => {
    settleLane(WORKTREE_MERGE_OUTCOMES.BLOCKED);
    useWorkflowStore.setState((state) => ({
      liveOrderedEntries: [
        ...state.liveOrderedEntries,
        {
          kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
          target: { kind: "queue", stepIndex: 0 },
          timestampMs: 20,
          sequence: 7,
          subWorkflowOutput: {
            child: { segment: "lane-step", attempt: 1 },
            outcome: { status: "completed" },
            worktree: {
              mode: WORKTREE_MODES.MANAGED,
              branchName: "ctrlyoke/lane/run-1",
              baseCommit: "base",
              mergeOutcome: WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT,
            },
          },
        },
      ] as never,
    }));

    renderWorkflowRow(laneStep(), STEP_STATUS.COMPLETED);

    expect(
      screen.queryByText(SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked)
    ).toBeNull();
  });

  it.each([STEP_STATUS.FAILED, STEP_STATUS.RUNNING])(
    "shows no merge badge on a %s lane, even with a conflicting settlement",
    (laneStatus) => {
      settleLane(WORKTREE_MERGE_OUTCOMES.CONFLICT, ["src/shared.ts"]);

      renderWorkflowRow(laneStep(), laneStatus, laneHarness);

      for (const label of [
        SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict,
        SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked,
        SUB_WORKFLOW_DASHBOARD_LABELS.mergeAbortFailed,
      ]) {
        expect(screen.queryByText(label)).toBeNull();
      }
    }
  );

  function namedLaneStep(worktree: unknown, runtime: Record<string, unknown>) {
    return {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: lanePrompt, worktree },
      _runtime: runtime,
    } as never;
  }

  it.each([
    ["object", { mode: WORKTREE_MODES.NAMED, branch: "docs/refresh" }],
    ["shorthand", "docs/refresh"],
  ])(
    "names a %s named worktree's branch before its child starts",
    (_form, worktree) => {
      renderWorkflowRow(namedLaneStep(worktree, {}), STEP_STATUS.PENDING);

      const badge = screen.getByTestId("workflow-step-worktree-badge");
      expect(badge).toHaveTextContent("docs/refresh");
      expect(badge).toHaveAttribute(
        "title",
        expect.stringContaining("docs/refresh")
      );
    }
  );

  it("keeps the lane's title row to its title, with the badges below it", () => {
    renderWorkflowRow(laneStep(), STEP_STATUS.PENDING, laneHarness);

    // jsdom does no layout, so this pins the contract the layout relies on:
    // nothing shares the title's line, so no badge can take its width.
    const titleRow = screen.getByTestId("workflow-step-title-row");
    expect(
      within(titleRow).queryByTestId("workflow-step-worktree-badge")
    ).toBeNull();
    const badge = within(screen.getByTestId("workflow-step-chips")).getByTestId(
      "workflow-step-worktree-badge"
    );
    // The full branch truncates only once it alone outgrows the row.
    expect(badge).toHaveClass("max-w-full", "min-w-0");
    expect(badge.lastElementChild).toHaveClass("min-w-0", "truncate");
  });

  it("keeps a file reference without a worktree badge or harness line", () => {
    renderWorkflowRow(step, STEP_STATUS.RUNNING);

    expect(screen.queryByTestId("workflow-step-worktree-badge")).toBeNull();
    expect(
      screen.getByText("workflows/verify.ctrlyoke.yaml")
    ).toBeInTheDocument();
    // Untitled, it reads "Workflow", plus the kind's screen-reader label.
    expect(
      screen.getAllByText(SUB_WORKFLOW_DASHBOARD_LABELS.workflow)
    ).toHaveLength(2);
  });
});

describe("empty step display", () => {
  it.each([
    [{ prompt: "" }, "Empty prompt"],
    [{ type: STEP_TYPES.SCRIPT, script: "" }, "Empty script"],
  ])("labels and warns for an empty step", (value, label) => {
    const { container } = renderWorkflowRow(value as never);
    expect(screen.getByText(label)).toHaveClass(
      "italic",
      "text-description-fg"
    );
    expect(container.querySelector(".border-warning-fg")).not.toBeNull();
  });

  it("keeps the name and warns for a named empty step", () => {
    const { container } = renderWorkflowRow({
      prompt: "",
      name: "Draft",
    } as never);
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(container.querySelector(".border-warning-fg")).not.toBeNull();
  });

  it("does not warn for a disabled empty step or a filled step", () => {
    const { container, unmount } = renderWorkflowRow({
      prompt: "",
      enabled: false,
    } as never);
    expect(screen.getByText("Empty prompt")).toBeInTheDocument();
    expect(container.querySelector(".border-warning-fg")).toBeNull();
    unmount();
    const filled = renderWorkflowRow({ prompt: "Hello" } as never);
    expect(screen.getByText("Hello")).not.toHaveClass("italic");
    expect(filled.container.querySelector(".border-warning-fg")).toBeNull();
  });
});

describe("WorkflowStepRow attempts list", () => {
  let navigation: ReturnType<typeof stubOutputNavigation>;
  const promptStep = { prompt: "Fix the tests" };
  const onOpenContextMenu = vi.fn();
  const onStepClick = vi.fn();

  function row(props: Partial<WorkflowStepRowProps> = {}) {
    return (
      <WorkflowStepRow
        step={promptStep}
        index={0}
        slotNumber={1}
        currentStep={0}
        executionState={EXECUTION_STATES.IDLE}
        status={STEP_STATUS.COMPLETED}
        isCurrent={false}
        isSelected={false}
        canSetStartPosition={false}
        startPositionDirection="forward"
        setPositionTarget={0}
        isExecutionTargetLocked={false}
        getStepHarnessModel={getStepHarnessModel}
        getStepOverrides={getStepOverrides}
        onStepClick={onStepClick}
        onSetStartPosition={vi.fn()}
        onOpenContextMenu={onOpenContextMenu}
        {...props}
      />
    );
  }

  const getStepHarnessModel = () => ({});
  const getStepOverrides = () => [];
  const chevron = () =>
    screen.queryByRole("button", { name: /attempts of step 1/ });
  const header = () =>
    screen.getByRole("button", { name: /scroll output of step 1/ });
  const attemptRow = (label: string) =>
    within(screen.getByRole("list")).getByRole("button", {
      name: new RegExp(label),
    });
  const running = { status: STEP_STATUS.RUNNING, isCurrent: true };

  beforeEach(() => {
    useWorkflowStore.setState({
      liveOrderedEntries: [],
      historyOutputs: null,
      steps: [promptStep] as never,
    });
    useUiStore.setState({
      expandedAttemptListKeys: new Set(),
      displayedViewAddress: runViewAddress("wf", "run-1"),
      isViewingHistory: false,
    });
    useEditorStore.getState().enterNewPromptMode();
    onOpenContextMenu.mockClear();
    onStepClick.mockClear();
    navigation = stubOutputNavigation();
  });

  afterEach(() => {
    navigation.restore();
    useUiStore.setState({ displayedViewAddress: null });
    useWorkflowStore.setState({ liveOrderedEntries: [], steps: [] });
  });

  it("shows none for one attempt", () => {
    appendStepAttempt(0, 0);
    render(row());
    expect(chevron()).toBeNull();
  });

  it("shows none for a clean re-run of a retried step", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    appendStepAttempt(0, 0, { runIndex: 1 });
    render(row());
    expect(chevron()).toBeNull();
  });

  it("shows none for a step waiting to run again", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row({ status: STEP_STATUS.PENDING }));
    expect(chevron()).toBeNull();
  });

  it("shows none for a workflow step", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row({ step }));
    expect(chevron()).toBeNull();
  });

  it("shows one for a script step", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row({ step: { type: STEP_TYPES.SCRIPT, script: "x" } as never }));
    expect(chevron()).not.toBeNull();
  });

  it("summarizes a finished step", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    // The host leaves the retry state behind when a retried step fails.
    render(
      row({
        retryState: { currentRetry: 1, maxRetries: 5 },
        latestOutput: { elapsed: 31, isStreaming: false },
      })
    );

    expect(header()).toHaveTextContent("Retry 1·2 attempts");
    expect(header()).not.toHaveTextContent("of 5");
    expect(screen.getByTitle("Latest attempt duration")).toBeInTheDocument();
  });

  it("takes both retry numbers from the retry state while running", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    appendStepAttempt(0, 2, { isStreaming: true, elapsed: 0 });
    render(
      row({ ...running, retryState: { currentRetry: 1, maxRetries: -1 } })
    );

    expect(header()).toHaveTextContent("Retry 1 of ∞·");
    expect(header()).not.toHaveTextContent("attempts");
  });

  it("shows a retry announced before its output", () => {
    appendStepAttempt(0, 0);
    render(row({ ...running, retryState: { currentRetry: 1, maxRetries: 5 } }));

    expect(header()).toHaveTextContent(/^Retry 1 of 5$/);
    fireEvent.click(chevron()!);
    expect(
      within(attemptRow("Initial Attempt")).getByRole("img")
    ).toHaveProperty("title", "Retried");
  });

  it("marks each attempt's status", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1, { errorMessage: "boom" });
    appendStepAttempt(0, 2);
    render(row());
    fireEvent.click(chevron()!);

    const icon = (label: string) =>
      within(attemptRow(label)).getByRole("img").getAttribute("aria-label");
    expect(icon("Initial Attempt")).toBe("Retried");
    expect(icon("Retry 1")).toBe(STEP_STATUS.FAILED);
    expect(icon("Retry 2")).toBe(STEP_STATUS.COMPLETED);
  });

  it("scrolls to the latest attempt from the label without selecting", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row());

    fireEvent.click(header());

    expect(navigation.scrollToAttempt).toHaveBeenCalledWith(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      { runIndex: 0, attemptIndex: 1 },
      expect.anything()
    );
    expect(onStepClick).not.toHaveBeenCalled();
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });

  it.each([true, false])(
    "scrolls to a clicked attempt; selects the step: %s",
    (allowSelection) => {
      appendStepAttempt(0, 0);
      appendStepAttempt(0, 1);
      render(row({ allowSelection }));
      fireEvent.click(chevron()!);

      fireEvent.click(attemptRow("Initial Attempt"));

      expect(navigation.scrollToAttempt).toHaveBeenCalledWith(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        { runIndex: 0, attemptIndex: 0 },
        expect.anything()
      );
      expect(
        useEditorStore.getState().selectionTarget.kind ===
          FINAL_STEP_PHASES.QUEUE
      ).toBe(allowSelection);
    }
  );

  it("opens the step's menu on right-click and long press", () => {
    vi.useFakeTimers();
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row());

    fireEvent.contextMenu(header(), { clientX: 3, clientY: 4 });
    expect(onOpenContextMenu).toHaveBeenLastCalledWith(
      3,
      4,
      expect.objectContaining({ deleteIndex: 0 })
    );

    fireEvent.touchStart(chevron()!, {
      touches: [{ clientX: 5, clientY: 6 }],
    });
    act(() => vi.advanceTimersByTime(600));
    fireEvent.touchEnd(chevron()!);
    // The press's own release must not toggle the list.
    fireEvent.click(chevron()!);

    expect(onOpenContextMenu).toHaveBeenCalledTimes(2);
    expect(chevron()).toHaveAttribute("aria-expanded", "false");
    vi.useRealTimers();
  });

  it("draws one row: shared styling and one bottom border", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    const { rerender } = render(row({ isSelected: true }));
    const item = () => screen.getByRole("button", { name: "Step 1" });
    const list = () => screen.getByTestId("step-attempts");

    expect(item()).not.toHaveClass("border-b");
    expect(list()).toHaveClass("border-b", "bg-list-active-bg");
    expect(item()).not.toContainElement(list());

    rerender(row({ dimmed: true, hideBorderBottom: true }));
    expect(list()).not.toHaveClass("border-b");
    expect(list()).toHaveClass("opacity-80");
  });

  it("highlights the step and its list together on hover", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    const { container } = render(
      <WorkflowStepRowFrame
        index={0}
        slotNumber={1}
        status={STEP_STATUS.COMPLETED}
        stepColor={undefined}
        isCurrent={false}
      >
        {row()}
      </WorkflowStepRowFrame>
    );

    const group = container.querySelector(".group\\/step-row");
    for (const half of [
      screen.getByRole("button", { name: "Step 1" }),
      screen.getByTestId("step-attempts"),
    ]) {
      expect(group).toContainElement(half);
      expect(half).toHaveClass("group-hover/step-row:bg-list-hover-bg");
    }
  });

  it("keeps the open state per view address and per run", () => {
    appendStepAttempt(0, 0);
    appendStepAttempt(0, 1);
    render(row());
    fireEvent.click(chevron()!);

    act(() =>
      useUiStore.setState({
        displayedViewAddress: runViewAddress("wf", "run-2"),
      })
    );
    expect(chevron()).toHaveAttribute("aria-expanded", "false");
    act(() =>
      useUiStore.setState({
        displayedViewAddress: runViewAddress("wf", "run-1"),
      })
    );
    expect(chevron()).toHaveAttribute("aria-expanded", "true");

    act(() => {
      appendStepAttempt(0, 0, { runIndex: 1 });
      appendStepAttempt(0, 1, { runIndex: 1 });
    });
    expect(chevron()).toHaveAttribute("aria-expanded", "false");
  });

  it("does not re-render another step's row for streamed output", () => {
    appendStepAttempt(0, 0);
    const renders = vi.fn();
    render(
      <Profiler id="row" onRender={renders}>
        {row()}
      </Profiler>
    );
    renders.mockClear();

    act(() => {
      appendStepAttempt(1, 0);
      appendStepAttempt(1, 1);
    });
    expect(renders).not.toHaveBeenCalled();

    act(() => appendStepAttempt(0, 1));
    expect(renders).toHaveBeenCalled();
  });
});
