import { Profiler } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "@components/layout/Header";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { useSettingsStore } from "@store/settingsStore";
import { usePauseRequestStore } from "@store/pauseRequestStore";
import { useTerminalStore } from "@store/terminalStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import {
  availableStatus,
  updateStatus,
  resetUpdateCheckStore,
} from "../../fixtures/updateCheck";
import { UPDATE_CHECK_STATUSES } from "@root/types/UpdateCheckTypes";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
  type ServerUpdateState,
} from "@root/types/ServerUpdateTypes";
import { PAUSE_REQUEST_FEEDBACK_TIMEOUT_MS } from "@/constants";
import {
  EXECUTION_STATES,
  MESSAGE_TYPES,
  RUNNER_IDS,
  STEP_STATUS,
  type ExecutionState,
  type StepStatus,
} from "@/types/messages";
import type { WorkflowSummary } from "@root/types/CtrlYokeTypes";
import {
  inlineViewAddress,
  runViewAddress,
  testWorkflowKey,
} from "../../fixtures/viewAddresses";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  RERUN_CONFIRMATION_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type RerunConfirmationMode,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();
const runRef = "run-2026-07-20T10-30-00-000Z" as never;

function setViewportWidth(width: number) {
  vi.mocked(window.matchMedia).mockImplementation((query) => {
    const matches = query.includes("min-width: 1024px")
      ? width >= 1024
      : query.includes("max-width: 639px")
        ? width <= 639
        : false;
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
  });
}

function resetViewportWidth() {
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe("Header execution controls", () => {
  beforeEach(() => {
    resetUpdateCheckStore();
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useExecutionPreviewStore.getState().reset();
    useTerminalStore.getState().clearHeadlessControlTargets();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Run view",
      steps: [{ prompt: "first" }, { prompt: "second" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      displayedDefinitionRevision: 3,
      displayedDescriptorRevision: 7,
      pendingRewind: { fromStepIndex: 1, baseDefinitionRevision: 2 },
      runSummaries: [
        {
          workflowKey: "workflow-a" as never,
          runRef,
          runDirectory: "/runs/workflow-a/run",
          runId: 4,
          startedAt: 1,
          executionState: EXECUTION_STATES.IDLE,
          stepCount: 2,
          definitionRevision: 3,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    resetUpdateCheckStore();
    resetViewportWidth();
  });

  it("does not commit for ordinary streamed output", () => {
    let commits = 0;
    render(
      <Profiler id="Header" onRender={() => commits++}>
        <Header />
      </Profiler>
    );
    const initialCommits = commits;
    act(() => {
      useWorkflowStore.getState().appendLiveEntry({
        kind: "status",
        target: { kind: "queue", stepIndex: 0 },
        timestampMs: 10,
        sequence: 1,
        statusMessage: { message: "streaming", severity: "info" },
      } as never);
    });
    expect(commits).toBe(initialCommits);
  });

  it.each([
    { width: 768, breakpoint: "medium" },
    { width: 1280, breakpoint: "wide" },
  ])(
    "mounts one execution-control group at $width px ($breakpoint)",
    ({ width }) => {
      setViewportWidth(width);
      render(<Header />);

      expect(
        screen.getAllByRole("group", { name: "Workflow execution controls" })
      ).toHaveLength(1);
    }
  );

  it("leaves right-clicks on execution controls to the browser", () => {
    render(<Header />);

    const runButton = screen.getByRole("button", { name: "Continue" });
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 80,
    });
    runButton.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("shows Restart/Continue/Stop execution controls", () => {
    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(controls.querySelectorAll("button")).toHaveLength(3);
    expect(
      screen.queryByRole("button", { name: "Start new run instead" })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CONTINUE_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });
  });

  it("renders the suffix-edit confirmation as our own modal (never a native dialog) and confirms via postMessage", () => {
    useUiStore.setState({
      suffixEditConfirmation: {
        action: "discardContinuation",
        address: {
          workflowKey: "workflow-a" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef,
        },
        expectedDefinitionRevision: 3,
        expectedDescriptorRevision: 7,
      },
    });

    render(<Header />);

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(
        "Discard continuation edits? Your changes to the rewound suffix will be lost."
      )
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Discard Continuation" })
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DISCARD_CONTINUATION,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
      confirmEditedSuffix: true,
    });
    expect(useUiStore.getState().suffixEditConfirmation).toBeNull();
  });

  it("clears the suffix-edit confirmation on cancel without posting a message", () => {
    useUiStore.setState({
      suffixEditConfirmation: {
        action: "startNewRunInstead",
        address: {
          workflowKey: "workflow-a" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef,
        },
        expectedDefinitionRevision: 3,
        expectedDescriptorRevision: 7,
      },
    });

    render(<Header />);

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Start New Run" })
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ confirmEditedSuffix: true })
    );
    expect(useUiStore.getState().suffixEditConfirmation).toBeNull();
  });

  it("shows Run, Pause, and Stop for a newly loaded draft", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-b" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });

    render(<Header />);

    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Pause" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.EXECUTE_DRAFT,
      address: {
        workflowKey: "workflow-b",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });
  });

  it("runs a final-step-only draft", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-b" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "final-step-only.ctrlyoke.json",
      workflowName: "Final step only",
      steps: [],
      finalStep: { prompt: "Generate the workflow steps" },
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<Header />);

    const runButton = screen.getByRole("button", { name: "Run" });
    expect(runButton).toBeEnabled();
    for (const saveButton of screen.getAllByRole("button", {
      name: "Save workflow",
    })) {
      expect(saveButton).toBeEnabled();
    }

    fireEvent.click(runButton);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.EXECUTE_DRAFT,
      address: {
        workflowKey: "workflow-b",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });
  });

  // The primary Run affordance must remain discoverable even when an empty new
  // workflow cannot run yet. Saving an empty workflow is valid; secondary
  // inactive execution slots can still collapse where all three slots don't fit. Assert the responsive
  // classes because jsdom does not apply breakpoints.
  it("keeps disabled Run visible but saves an empty draft", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-b" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "new-workflow.ctrlyoke.json",
      workflowName: "New workflow",
      steps: [],
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });

    const runButton = screen.getByRole("button", { name: "Run" });
    expect(runButton).toHaveAttribute("aria-disabled", "true");
    expect(runButton.className).toContain("bg-btn-secondary-bg");
    const [saveButton] = screen.getAllByRole("button", {
      name: "Save workflow",
    });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST,
      requestId: expect.stringMatching(/^save-/),
      address: {
        workflowKey: "workflow-b",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    for (const label of ["Pause", "Stop"]) {
      expect(
        within(controls).getByRole("button", { name: label })
      ).toBeDisabled();
    }
  });

  it("offers Re-run immediately when navigation addresses a completed run", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "completed-workflow" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    // WorkflowSwitcher updates the addressed view optimistically before the
    // asynchronous RUN_VIEW_LOADED definition snapshot arrives.
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.COMPLETED);

    render(<Header />);

    const rerunButton = screen.getByRole("button", { name: "Re-run" });
    expect(rerunButton).toBeEnabled();
    expect(rerunButton.className).toContain("bg-btn-bg");
    for (const label of ["Pause", "Stop"]) {
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
    }
  });

  describe("Re-run confirmation", () => {
    const seedNewRunMessage = {
      type: MESSAGE_TYPES.SEED_NEW_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    };

    const showCompletedRun = (
      mode: RerunConfirmationMode,
      isFavorite: boolean
    ) => {
      useSettingsStore.setState((state) => ({
        globalSettings: {
          ...state.globalSettings,
          confirmRerunOperations: mode,
        },
      }));
      useUiStore.setState({
        executionRunRef: null,
        pendingRewind: null,
        runSummaries: [],
        recentWorkflows: [
          {
            address: {
              workflowKey: "workflow-a" as never,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef,
            },
            workflowName: "Run view",
            executionState: EXECUTION_STATES.COMPLETED,
            isFavorite,
          },
        ],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.COMPLETED);
      render(<Header />);
    };

    beforeEach(() => {
      useSettingsStore.getState().resetSettings();
    });

    it("asks before re-running a workflow that is not a favorite", () => {
      showCompletedRun(RERUN_CONFIRMATION_MODES.EXCEPT_FAVORITES, false);

      fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.SEED_NEW_RUN })
      );

      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByText(
          'Start a new run of "Run view" from its first step?'
        )
      ).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole("button", { name: "Re-run" }));

      expect(postMessage).toHaveBeenCalledWith(seedNewRunMessage);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("re-runs a favorite straight away under Except favorites", () => {
      showCompletedRun(RERUN_CONFIRMATION_MODES.EXCEPT_FAVORITES, true);

      fireEvent.click(screen.getByRole("button", { name: "Re-run" }));

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(postMessage).toHaveBeenCalledWith(seedNewRunMessage);
    });

    it("never asks under Never", () => {
      showCompletedRun(RERUN_CONFIRMATION_MODES.NEVER, false);

      fireEvent.click(screen.getByRole("button", { name: "Re-run" }));

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(postMessage).toHaveBeenCalledWith(seedNewRunMessage);
    });

    it("asks for favorites too under Always, and Cancel re-runs nothing", () => {
      showCompletedRun(RERUN_CONFIRMATION_MODES.ALWAYS, true);

      fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
      const dialog = screen.getByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.SEED_NEW_RUN })
      );
    });

    it("shows every choice with the current one selected, and saves a new pick", () => {
      showCompletedRun(RERUN_CONFIRMATION_MODES.EXCEPT_FAVORITES, false);

      fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
      const dialog = within(screen.getByRole("dialog"));
      const always = dialog.getByRole("radio", { name: /^Always/ });
      const exceptFavorites = dialog.getByRole("radio", {
        name: /^Except favorites/,
      });
      const never = dialog.getByRole("radio", { name: /^Never/ });
      expect(exceptFavorites).toBeChecked();
      expect(always).not.toBeChecked();
      expect(never).not.toBeChecked();

      fireEvent.click(never);
      expect(never).toBeChecked();
      expect(postMessage).toHaveBeenLastCalledWith({
        type: MESSAGE_TYPES.UPDATE_CONFIRM_RERUN,
        value: RERUN_CONFIRMATION_MODES.NEVER,
      });

      fireEvent.click(always);
      expect(postMessage).toHaveBeenLastCalledWith({
        type: MESSAGE_TYPES.UPDATE_CONFIRM_RERUN,
        value: RERUN_CONFIRMATION_MODES.ALWAYS,
      });
      // Changing the choice does not re-run by itself.
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.SEED_NEW_RUN })
      );
    });
  });

  // `Set start position` on the first step seeds a run without executing it, so
  // a run can sit here having run nothing. Re-run would fork yet another empty
  // run; Run executes the one on screen via the same continuation path.
  it("offers Run for a seeded run that has never executed a step", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Seeded run",
      // The real seeded shape: `seedNewRun` strips execution runtime but
      // `ensureStepIds` immediately re-adds `_runtime` to hold each stepId.
      steps: [
        { prompt: "first", _runtime: { stepId: "step-1" } },
        { prompt: "second", _runtime: { stepId: "step-2" } },
      ],
      executionState: EXECUTION_STATES.IDLE,
      currentStep: 0,
    });

    render(<Header />);

    expect(
      screen.queryByRole("button", { name: "Re-run" })
    ).not.toBeInTheDocument();
    const runButton = screen.getByRole("button", { name: "Run" });
    expect(runButton).toBeEnabled();

    fireEvent.click(runButton);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CONTINUE_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });
  });

  it("keeps Re-run for an idle run whose steps already have runtime", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Partially executed run",
      steps: [
        { prompt: "first", _runtime: { startedAt: 1, completedAt: 2 } },
        { prompt: "second" },
      ],
      executionState: EXECUTION_STATES.IDLE,
      currentStep: 0,
    });

    render(<Header />);

    expect(screen.getByRole("button", { name: "Re-run" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Run" })
    ).not.toBeInTheDocument();
  });

  it("offers Re-run and Resume for a stopped run, with Stop disabled", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: null,
      pendingRewind: null,
      runSummaries: [],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.STOPPED);

    render(<Header />);

    expect(screen.getByRole("button", { name: "Re-run" })).toHaveAttribute(
      "aria-disabled",
      "false"
    );
    expect(screen.getByRole("button", { name: "Resume" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
    expect(
      screen
        .getByRole("group", { name: "Workflow execution controls" })
        .querySelectorAll(".cy-button-group-divider")
    ).toHaveLength(2);
  });

  it("opens no menu from the Stop button", () => {
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
    render(<Header />);

    fireEvent.contextMenu(
      within(
        screen.getByRole("group", { name: "Workflow execution controls" })
      ).getByRole("button", { name: "Stop" }),
      { clientX: 120, clientY: 80 }
    );

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("switches from active controls to Re-run as soon as execution completes", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: runRef,
      pendingRewind: null,
      runSummaries: [
        {
          workflowKey: "workflow-a" as never,
          runRef,
          runDirectory: "/runs/workflow-a/run",
          runId: 4,
          startedAt: 1,
          executionState: EXECUTION_STATES.RUNNING,
          stepCount: 2,
          definitionRevision: 3,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
    render(<Header />);

    expect(screen.getByRole("button", { name: "Pause" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();

    act(() => {
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.COMPLETED);
      useUiStore
        .getState()
        .markExecutionRunFinished(EXECUTION_STATES.COMPLETED);
    });

    expect(screen.getByRole("button", { name: "Re-run" })).toBeEnabled();
    for (const label of ["Pause", "Stop"]) {
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
    }
  });

  // `runSummaries` is frozen at the last RUN_VIEW_LOADED. A run seeded and
  // started in one gesture leaves that snapshot reading "idle" for its whole
  // lifetime, which used to win over the live state — hiding the pausing banner
  // and leaving slot 2 on a disabled Pause with no way to resume.
  const stalelyLoadedPausingRun = (
    executionState:
      typeof EXECUTION_STATES.PAUSING | typeof EXECUTION_STATES.PAUSED
  ) => {
    useUiStore.setState({
      activeWorkflowId: "workflow-instance",
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: runRef,
      pendingRewind: null,
      runSummaries: [
        {
          workflowKey: "workflow-a" as never,
          runRef,
          runDirectory: "/runs/workflow-a/run",
          runId: 4,
          startedAt: 1,
          executionState: EXECUTION_STATES.IDLE,
          stepCount: 2,
          definitionRevision: 3,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
      loadedWorkflows: [
        {
          id: "workflow-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "Run view",
          filePath: "workflow.ctrlyoke.json",
          executionState,
          currentStep: 1,
          totalSteps: 2,
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(executionState);
  };

  it("keeps Cancel pause and Stop available while the run snapshot is stale", () => {
    stalelyLoadedPausingRun(EXECUTION_STATES.PAUSING);

    render(<Header />);

    const executionControls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(executionControls).getByRole("button", { name: "Cancel pause" })
    ).toBeEnabled();
    expect(
      within(executionControls).getByRole("button", { name: "Stop" })
    ).toBeEnabled();
  });

  it("offers Resume for a paused run whose snapshot still reads idle", () => {
    stalelyLoadedPausingRun(EXECUTION_STATES.PAUSED);

    render(<Header />);

    expect(
      screen.queryByText("Workflow will pause after the current step completes")
    ).not.toBeInTheDocument();
    const executionControls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    const resumeButton = within(executionControls).getByRole("button", {
      name: "Resume",
    });
    expect(resumeButton).toBeEnabled();
    expect(
      within(executionControls).getByRole("button", { name: "Stop" })
    ).toBeEnabled();

    fireEvent.click(resumeButton);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.RESUME_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
    });
  });

  describe("optimistic pause feedback", () => {
    const runAddress = {
      workflowKey: "workflow-a",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    };
    const pauseRunCalls = () =>
      postMessage.mock.calls.filter(
        ([message]) => message?.type === MESSAGE_TYPES.PAUSE_RUN
      );
    const executionControls = () =>
      screen.getByRole("group", { name: "Workflow execution controls" });
    const liveRun = (executionState: ExecutionState) => ({
      id: "workflow-instance",
      workflowKey: "workflow-a" as never,
      runRef,
      workflowName: "Run view",
      filePath: "workflow.ctrlyoke.json",
      executionState,
      currentStep: 1,
      totalSteps: 2,
    });

    beforeEach(() => {
      usePauseRequestStore.getState().reset();
      useUiStore.setState({
        activeWorkflowId: "workflow-instance",
        executionRunRef: runRef,
        pendingRewind: null,
        loadedWorkflows: [liveRun(EXECUTION_STATES.RUNNING)],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
    });

    afterEach(() => {
      usePauseRequestStore.getState().reset();
      vi.useRealTimers();
    });

    it("shows the pausing state the instant Pause is clicked", () => {
      render(<Header />);

      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      expect(pauseRunCalls()).toEqual([
        [{ type: MESSAGE_TYPES.PAUSE_RUN, address: runAddress }],
      ]);
      expect(
        within(executionControls()).getByRole("button", {
          name: "Cancel pause",
        })
      ).toBeEnabled();
      expect(
        screen.getByText("Workflow will pause after the current step completes")
      ).toBeInTheDocument();
    });

    it("never sends a second PAUSE_RUN while the first is unanswered", () => {
      render(<Header />);

      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );
      // Any other Pause entry point for the same run is a no-op too.
      act(() => {
        expect(
          usePauseRequestStore.getState().requestPause(runAddress as never)
        ).toBe(false);
      });

      expect(pauseRunCalls()).toHaveLength(1);
      expect(
        within(executionControls()).queryByRole("button", { name: "Pause" })
      ).not.toBeInTheDocument();
    });

    it("hands over to the authoritative state once it is applied", () => {
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      act(() => {
        useUiStore.setState({
          loadedWorkflows: [liveRun(EXECUTION_STATES.PAUSED)],
        });
        useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.PAUSED);
      });

      expect(usePauseRequestStore.getState().pending).toEqual({});
      expect(
        within(executionControls()).getByRole("button", { name: "Resume" })
      ).toBeEnabled();
    });

    it("drops the request on any state update, even back to running", () => {
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      // e.g. another client cancelled the pause before this one caught up.
      act(() => {
        useUiStore.setState({
          loadedWorkflows: [liveRun(EXECUTION_STATES.PAUSING)],
        });
      });
      act(() => {
        useUiStore.setState({
          loadedWorkflows: [liveRun(EXECUTION_STATES.RUNNING)],
        });
      });

      expect(
        within(executionControls()).getByRole("button", { name: "Pause" })
      ).toBeEnabled();
    });

    it("keeps the pausing state through same-state summary updates", () => {
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      act(() => {
        useUiStore.setState({
          loadedWorkflows: [
            { ...liveRun(EXECUTION_STATES.RUNNING), currentStep: 2 },
          ],
        });
      });

      expect(
        within(executionControls()).getByRole("button", {
          name: "Cancel pause",
        })
      ).toBeEnabled();
    });

    it("falls back to the real state after the safety timeout", () => {
      vi.useFakeTimers();
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      act(() => {
        vi.advanceTimersByTime(PAUSE_REQUEST_FEEDBACK_TIMEOUT_MS - 1);
      });
      expect(
        within(executionControls()).getByRole("button", {
          name: "Cancel pause",
        })
      ).toBeEnabled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(
        within(executionControls()).getByRole("button", { name: "Pause" })
      ).toBeEnabled();
    });

    it("cancels an unanswered pause and restores Pause", () => {
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );
      fireEvent.click(
        within(executionControls()).getByRole("button", {
          name: "Cancel pause",
        })
      );

      expect(postMessage).toHaveBeenLastCalledWith({
        type: MESSAGE_TYPES.CANCEL_PAUSE_RUN,
        address: runAddress,
      });
      expect(usePauseRequestStore.getState().pending).toEqual({});
      expect(
        within(executionControls()).getByRole("button", { name: "Pause" })
      ).toBeEnabled();
    });

    it("drops the request when the viewed workflow changes", () => {
      render(<Header />);
      fireEvent.click(
        within(executionControls()).getByRole("button", { name: "Pause" })
      );

      act(() => {
        useUiStore.setState({
          displayedViewAddress: {
            workflowKey: "workflow-b" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
        });
      });

      expect(usePauseRequestStore.getState().pending).toEqual({});
    });
  });

  it("targets the active workflow run when an append continuation has not refreshed executionRunRef yet", () => {
    useUiStore.setState({
      activeWorkflowId: "workflow-instance",
      executionRunRef: null,
      pendingRewind: null,
      loadedWorkflows: [
        {
          id: "workflow-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "Run view",
          filePath: "workflow.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);

    render(<Header />);

    const executionControls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    fireEvent.click(
      within(executionControls).getByRole("button", { name: "Stop" })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.STOP_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
    });
  });

  it("locks down sibling-owned runs and sends the sibling stop request", () => {
    useUiStore.setState({
      activeWorkflowId: "sibling-instance",
      executionRunRef: runRef,
      pendingRewind: null,
      loadedWorkflows: [
        {
          id: "sibling-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "Sibling workflow",
          filePath: "workflow.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
          externalOwner: {
            locality: "external",
            runner: RUNNER_IDS.VSCODE,
          },
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);

    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(controls).getByRole("button", { name: "Re-run" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(controls).getByRole("button", { name: "Stop" })
    ).toHaveAttribute("title", "Stop run in another ctrlyoke window");

    fireEvent.click(within(controls).getByRole("button", { name: "Stop" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.STOP_SIBLING_RUN,
      workflowId: "sibling-instance",
    });
  });

  it("locks down CLI-owned runs and sends the CLI stop request", () => {
    useUiStore.setState({
      activeWorkflowId: "cli-instance",
      executionRunRef: runRef,
      pendingRewind: null,
      loadedWorkflows: [
        {
          id: "cli-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "CLI workflow",
          filePath: "workflow.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
          externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);

    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(controls).getByRole("button", { name: "Re-run" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(controls).getByRole("button", { name: "Stop" })
    ).toHaveAttribute("title", "Stop CLI run");

    fireEvent.click(within(controls).getByRole("button", { name: "Stop" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.STOP_CLI_RUN,
      workflowId: "cli-instance",
    });
  });

  it("locks down server-owned runs and sends the sibling stop request", () => {
    useUiStore.setState({
      activeWorkflowId: "server-instance",
      executionRunRef: runRef,
      pendingRewind: null,
      loadedWorkflows: [
        {
          id: "server-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "Server workflow",
          filePath: "workflow.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
          externalOwner: { locality: "external", runner: RUNNER_IDS.SERVER },
        },
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);

    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(controls).getByRole("button", { name: "Re-run" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(controls).getByRole("button", { name: "Stop" })
    ).toHaveAttribute("title", "Stop run in ctrlyoke server");

    fireEvent.click(within(controls).getByRole("button", { name: "Stop" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.STOP_SIBLING_RUN,
      workflowId: "server-instance",
    });
  });

  it("keeps a local workflow local when an unrelated runner field is present", () => {
    useUiStore.setState({
      activeWorkflowId: "local-instance",
      executionRunRef: runRef,
      pendingRewind: null,
      loadedWorkflows: [
        {
          id: "local-instance",
          workflowKey: "workflow-a" as never,
          runRef,
          workflowName: "Local workflow",
          filePath: "workflow.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
          runner: RUNNER_IDS.VSCODE,
        } as never,
      ],
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);

    render(<Header />);

    const controls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(controls).getByRole("button", { name: "Stop" })
    ).toHaveAttribute("title", "Stop for run 4");

    fireEvent.click(within(controls).getByRole("button", { name: "Stop" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.STOP_RUN,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
    });
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.STOP_SIBLING_RUN })
    );
  });
});

describe("Header deleted-workflow banner", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useExecutionPreviewStore.getState().reset();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Deleted One",
      steps: [{ prompt: "first" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      viewingDeletedWorkflow: {
        workflowKey: "workflow-a" as never,
        workflowName: "Deleted One",
      },
    });
  });

  afterEach(cleanup);

  it("locks Save/run controls for a deleted workflow", () => {
    render(<Header />);

    const actionGroup = screen.getByRole("group", {
      name: "Workflow action controls",
    });
    expect(
      within(actionGroup).getByRole("button", { name: "Save workflow" })
    ).toBeDisabled();
    const executionControls = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    expect(
      within(executionControls).getByRole("button", { name: "Run" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("re-enables controls once the view navigates to a different workflow", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-b" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });

    render(<Header />);

    const actionGroup = screen.getByRole("group", {
      name: "Workflow action controls",
    });
    expect(
      within(actionGroup).getByRole("button", { name: "Save workflow" })
    ).toBeEnabled();
  });
});

describe("Header inline projection breadcrumb", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useExecutionPreviewStore.getState().reset();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Outer workflow",
      steps: [{ prompt: "first" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
  });

  afterEach(cleanup);

  it("replaces the workflow title while frames are open", () => {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Step 3",
          summary: "Inline workflow",
        },
      ],
    });
    render(<Header />);

    expect(
      screen.getByRole("navigation", { name: "Inline workflow breadcrumb" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Parent" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
  });

  it("keeps Save in a run-mode frame, saving a copy of the child run's workflow", () => {
    const frameAddress = inlineViewAddress(
      runViewAddress("workflow-a", "run-1"),
      ["step-1"]
    );
    useUiStore.setState({
      displayedViewAddress: frameAddress,
      inlineFrames: [
        {
          depth: 1,
          address: frameAddress,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: INLINE_FRAME_MODES.RUN,
        },
      ],
    });
    render(<Header />);
    const save = screen.getByRole("button", { name: "Save workflow" });
    expect(save).toBeEnabled();
    expect(save).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.SAVE_RUN_COPY_TOOLTIP
    );
    postMessage.mockClear();
    fireEvent.click(save);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST,
        address: frameAddress,
      })
    );
  });

  describe("Stop inside a run-mode frame", () => {
    const BASE = runViewAddress("workflow-a", "run-1");
    const FRAME_ADDRESS = inlineViewAddress(BASE, ["step-1"], [{ attempt: 1 }]);

    function openRunModeFrame(boundLive: boolean) {
      useUiStore.setState({
        displayedViewAddress: FRAME_ADDRESS,
        shownRunBoundLive: boundLive,
        inlineFrames: [
          {
            depth: 1,
            address: FRAME_ADDRESS,
            committed: true,
            label: "Verify",
            summary: "Inline workflow",
            mode: INLINE_FRAME_MODES.RUN,
          },
        ],
      });
    }

    const executionControls = () =>
      screen.getByRole("group", { name: "Workflow execution controls" });

    it("stops only the child the frame shows while it runs live", () => {
      useWorkflowStore.setState({ executionState: EXECUTION_STATES.RUNNING });
      openRunModeFrame(true);
      render(<Header />);

      const stop = within(executionControls()).getByRole("button", {
        name: "Stop",
      });
      expect(stop).toBeEnabled();
      fireEvent.click(stop);

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.STOP_CHILD_RUN,
        address: FRAME_ADDRESS,
      });
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.STOP_RUN })
      );
    });

    it("offers no Stop for a stored child this window does not run", () => {
      useWorkflowStore.setState({ executionState: EXECUTION_STATES.RUNNING });
      openRunModeFrame(false);
      render(<Header />);

      expect(
        within(executionControls()).getByRole("button", { name: "Stop" })
      ).toBeDisabled();
    });

    it("drops Stop once the live child has finished", () => {
      useWorkflowStore.setState({ executionState: EXECUTION_STATES.COMPLETED });
      openRunModeFrame(true);
      render(<Header />);

      expect(
        within(executionControls()).getByRole("button", { name: "Stop" })
      ).toBeDisabled();
    });

    describe("Continue on a joined child", () => {
      const runningRoot: WorkflowSummary = {
        id: "root-instance",
        workflowKey: BASE.workflowKey,
        runRef: BASE.runRef,
        workflowName: "Root",
        filePath: "workflow.ctrlyoke.json",
        executionState: EXECUTION_STATES.RUNNING,
        currentStep: 1,
        totalSteps: 2,
      };

      beforeEach(() => {
        useUiStore.setState({
          inlineProjectionBase: BASE,
          inlineProjectionReadOnly: null,
          displayedDefinitionRevision: 7,
          loadedWorkflows: [],
        });
      });

      it.each([EXECUTION_STATES.STOPPED, EXECUTION_STATES.ERROR])(
        "continues a %s child directly, naming the frame and the root revision",
        (state) => {
          useWorkflowStore.setState({ executionState: state });
          openRunModeFrame(false);
          render(<Header />);

          const continueButton = within(executionControls()).getByRole(
            "button",
            { name: "Continue" }
          );
          expect(continueButton).toBeEnabled();
          expect(continueButton).toHaveAttribute(
            "title",
            INLINE_PROJECTION_UI_TEXT.CONTINUE_CHILD_RUN_TITLE
          );
          fireEvent.click(continueButton);

          expect(postMessage).toHaveBeenCalledWith({
            type: MESSAGE_TYPES.CONTINUE_CHILD_RUN,
            address: FRAME_ADDRESS,
            expectedDefinitionRevision: 7,
          });
        }
      );

      it("disables Continue, with the running-run tooltip, while the root executes", () => {
        useWorkflowStore.setState({ executionState: EXECUTION_STATES.STOPPED });
        useUiStore.setState({ loadedWorkflows: [runningRoot] });
        openRunModeFrame(false);
        render(<Header />);

        const continueButton = within(executionControls()).getByRole("button", {
          name: "Continue",
        });
        expect(continueButton).toBeDisabled();
        expect(continueButton).toHaveAttribute(
          "title",
          `Execution is active for ${INLINE_PROJECTION_UI_TEXT.ROOT_RUN_TARGET}`
        );
      });

      const queueSteps = (...statuses: StepStatus[]) =>
        useWorkflowStore.setState({
          steps: statuses.map((status, index) => ({
            prompt: `step ${index}`,
            status,
          })),
        });

      it("offers Continue for a completed child with a queued step, and not once everything ran", () => {
        useWorkflowStore.setState({
          executionState: EXECUTION_STATES.COMPLETED,
        });
        queueSteps(STEP_STATUS.COMPLETED, STEP_STATUS.PENDING);
        openRunModeFrame(false);
        const { unmount } = render(<Header />);
        const continueButton = within(executionControls()).getByRole("button", {
          name: "Continue",
        });
        expect(continueButton).toBeEnabled();
        fireEvent.click(continueButton);
        expect(postMessage).toHaveBeenCalledWith({
          type: MESSAGE_TYPES.CONTINUE_CHILD_RUN,
          address: FRAME_ADDRESS,
          expectedDefinitionRevision: 7,
        });
        unmount();

        queueSteps(STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED);
        render(<Header />);
        expect(
          within(executionControls()).queryByRole("button", {
            name: "Continue",
          })
        ).not.toBeInTheDocument();
      });

      it("offers no Continue when the only queued step is disabled", () => {
        useWorkflowStore.setState({
          executionState: EXECUTION_STATES.COMPLETED,
          steps: [
            { prompt: "disabled", status: STEP_STATUS.PENDING, enabled: false },
          ],
        });
        openRunModeFrame(false);
        render(<Header />);
        expect(
          within(executionControls()).queryByRole("button", {
            name: "Continue",
          })
        ).not.toBeInTheDocument();
      });

      it("disables Continue on a completed child with a queued step while the root executes", () => {
        useWorkflowStore.setState({
          executionState: EXECUTION_STATES.COMPLETED,
        });
        queueSteps(STEP_STATUS.COMPLETED, STEP_STATUS.PENDING);
        useUiStore.setState({ loadedWorkflows: [runningRoot] });
        openRunModeFrame(false);
        render(<Header />);

        const continueButton = within(executionControls()).getByRole("button", {
          name: "Continue",
        });
        expect(continueButton).toBeDisabled();
        expect(continueButton).toHaveAttribute(
          "title",
          `Execution is active for ${INLINE_PROJECTION_UI_TEXT.ROOT_RUN_TARGET}`
        );
      });

      it("offers no Continue for a stopped child the host keeps read-only", () => {
        useWorkflowStore.setState({ executionState: EXECUTION_STATES.STOPPED });
        useUiStore.setState({
          inlineProjectionReadOnly: {
            reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
            message:
              INLINE_PROJECTION_READ_ONLY_MESSAGES[
                INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
              ],
          },
        });
        render(<Header />);
        expect(
          within(executionControls()).queryByRole("button", {
            name: "Continue",
          })
        ).not.toBeInTheDocument();
      });

      it("keeps Re-run and Resume out of the frame, and Save in it", () => {
        useWorkflowStore.setState({ executionState: EXECUTION_STATES.STOPPED });
        openRunModeFrame(false);
        render(<Header />);

        for (const name of ["Re-run", "Resume"]) {
          expect(
            screen.queryByRole("button", { name })
          ).not.toBeInTheDocument();
        }
        expect(
          screen.getByRole("button", { name: "Save workflow" })
        ).toBeEnabled();
      });
    });
  });

  it("keeps Save for a definition-mode frame", () => {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: INLINE_FRAME_MODES.DEFINITION,
        },
      ],
    });
    render(<Header />);
    expect(
      screen.getByRole("button", { name: "Save workflow" })
    ).toBeInTheDocument();
  });

  it("shows no breadcrumb outside a projection", () => {
    render(<Header />);
    expect(
      screen.queryByRole("navigation", { name: "Inline workflow breadcrumb" })
    ).not.toBeInTheDocument();
  });
});

describe("Header inside an inline workflow", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useExecutionPreviewStore.getState().reset();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Outer workflow",
      steps: [{ prompt: "first" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
  });

  afterEach(cleanup);

  function openProjection(): void {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Step 3",
          summary: "Inline workflow",
        },
      ],
    });
  }

  it("keeps New, Save, the workflow switcher and Undo/Redo, with the trail in its own bar", () => {
    openProjection();
    render(<Header />);

    expect(screen.getByTitle("Create new workflow")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Open workflow menu/i })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Show workflows/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Undo/ })).toBeInTheDocument();
    // The trail sits in its own bar below the header, beside the switcher.
    const bar = screen.getByRole("region", {
      name: INLINE_PROJECTION_UI_TEXT.BREADCRUMB_BAR_LABEL,
    });
    expect(within(bar).getByText("Step 3")).toBeInTheDocument();
  });

  it("saves a copy of the inline workflow shown, not the workflow it belongs to", () => {
    const frameAddress = inlineViewAddress(
      {
        workflowKey: testWorkflowKey("workflow-a"),
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      ["step-3"]
    );
    useUiStore.setState({
      displayedViewAddress: frameAddress,
      inlineFrames: [
        {
          depth: 1,
          address: frameAddress,
          committed: true,
          label: "Step 3",
          summary: "Inline workflow",
        },
      ],
    });
    render(<Header />);

    const save = screen.getByRole("button", { name: "Save workflow" });
    expect(save).toBeEnabled();
    expect(save).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.SAVE_COPY_TOOLTIP
    );
    postMessage.mockClear();
    fireEvent.click(save);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST,
        address: frameAddress,
      })
    );
  });

  it("keeps Save in place, disabled, while the inline workflow is not part of its parent yet", () => {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: false,
          pending: true,
          label: "New inline workflow",
          summary: "Inline workflow",
        },
      ],
    });
    render(<Header />);
    const save = screen.getByRole("button", { name: "Save workflow" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.SAVE_DISABLED_UNCOMMITTED
    );
  });

  it("disables Save inside an inline workflow of a never-saved workflow", () => {
    openProjection();
    useUiStore.setState({ displayedViewAddress: null });
    render(<Header />);
    expect(
      screen.getByRole("button", { name: "Save workflow" })
    ).toBeDisabled();
  });

  it("keeps the standard Run / Pause / Stop group, Run starting a Test run, with no dropdown", () => {
    openProjection();
    render(<Header />);

    const group = screen.getByRole("group", {
      name: "Workflow execution controls",
    });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
      "Pause",
      "Stop",
    ]);
    expect(
      within(group).queryByRole("button", { expanded: false })
    ).not.toBeInTheDocument();
    const testRun = buttons[0];
    expect(testRun.querySelector(".codicon-debug-alt")).not.toBeNull();
    // No visible label: an icon button like Run.
    expect(testRun).toHaveTextContent("");
    expect(testRun).toHaveAttribute("aria-disabled", "true");
    expect(testRun).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_UNCOMMITTED
    );
    postMessage.mockClear();
    fireEvent.click(testRun);
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.RUN_INLINE_TEST })
    );
  });

  it("locks Undo/Redo while the projection is read-only", () => {
    openProjection();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    render(<Header />);
    expect(screen.getByRole("button", { name: /^Undo/ })).toBeDisabled();
  });
});

describe("Header narrow layout", () => {
  beforeEach(() => {
    resetUpdateCheckStore();
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useExecutionPreviewStore.getState().reset();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Narrow",
      steps: [{ prompt: "first" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      displayedDefinitionRevision: 1,
      displayedDescriptorRevision: 1,
    });
    setViewportWidth(375);
  });

  afterEach(() => {
    cleanup();
    resetViewportWidth();
  });

  it("keeps one row: New, the switcher and the … menu, with the run controls in the footer", () => {
    render(<Header />);

    expect(
      screen.getByRole("button", { name: "More actions" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Workflow execution controls" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Workflow action controls" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "App navigation controls" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Toggle steps panel/ })
    ).not.toBeInTheDocument();
  });

  it.each([
    [UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE, { latestVersion: "2.0.0" }],
    [
      UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
      { latestVersion: "2.0.0", requiredNodeRange: ">=22" },
    ],
    [
      UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
      { installedVersion: "2.0.0", runningVersion: "1.0.0" },
    ],
  ] as const)(
    "shows the wide update button before Search for %s",
    (status, details) => {
      setViewportWidth(1200);
      useUpdateCheckStore.getState().setStatus(
        updateStatus({
          runningVersion: "1.0.0",
          evaluation: { status, ...details } as never,
        })
      );
      render(<Header />);
      const nav = screen.getByRole("group", {
        name: "App navigation controls",
      });
      const labels = within(nav)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"));
      expect(labels[0]).toMatch(/2\.0\.0/);
      expect(labels[1]).toBe("Search history");
    }
  );

  it.each([
    ["not checked", { status: UPDATE_CHECK_STATUSES.NOT_CHECKED }],
    [
      "up to date",
      { status: UPDATE_CHECK_STATUSES.UP_TO_DATE, latestVersion: "1.0.0" },
    ],
  ] as const)("hides the update button when %s", (_name, evaluation) => {
    setViewportWidth(1200);
    useUpdateCheckStore.getState().setStatus(updateStatus({ evaluation }));
    render(<Header />);
    expect(
      screen.queryByRole("button", { name: /update/i })
    ).not.toBeInTheDocument();
  });

  it("hides update UI before the host sends a status", () => {
    setViewportWidth(1200);
    render(<Header />);
    expect(
      screen.queryByRole("button", { name: /update/i })
    ).not.toBeInTheDocument();
  });

  it("shows the update row before Search history and marks the overflow trigger", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<Header />);
    const trigger = screen.getByRole("button", {
      name: /More actions.*Update available: 2\.0\.0.*waiting/i,
    });
    expect(
      trigger.querySelector("span[aria-hidden='true']")
    ).toBeInTheDocument();
    fireEvent.click(trigger);
    const menu = screen.getByRole("dialog", { name: "More actions" });
    const labels = within(menu)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(labels.indexOf("Update available: 2.0.0")).toBeLessThan(
      labels.indexOf("Search history")
    );
  });

  it("opens and updates the dialog from the header status", () => {
    setViewportWidth(1200);
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<Header />);
    fireEvent.click(
      screen.getByRole("button", { name: "Update available: 2.0.0" })
    );
    expect(
      screen.getByRole("dialog", { name: "Update ctrlyoke" })
    ).toBeVisible();
    act(() =>
      useUpdateCheckStore.getState().setStatus(
        updateStatus({
          evaluation: {
            status: UPDATE_CHECK_STATUSES.UP_TO_DATE,
            latestVersion: "2.0.0",
          },
        })
      )
    );
    expect(
      screen.queryByRole("dialog", { name: "Update ctrlyoke" })
    ).not.toBeInTheDocument();
  });

  const serverStates: [string, ServerUpdateState, RegExp][] = [
    [
      "waiting",
      {
        status: SERVER_UPDATE_STATUSES.WAITING,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        version: "2.0.0",
        installed: false,
        runningWorkflows: 2,
      },
      /^Update waiting for 2 workflows$/,
    ],
    [
      "installing",
      {
        status: SERVER_UPDATE_STATUSES.INSTALLING,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      },
      /^Installing update$/,
    ],
    [
      "checking",
      {
        status: SERVER_UPDATE_STATUSES.CHECKING,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      },
      /^Checking update$/,
    ],
    [
      "restarting",
      {
        status: SERVER_UPDATE_STATUSES.RESTARTING,
        operation: SERVER_UPDATE_OPERATIONS.RESTART,
        version: "2.0.0",
      },
      /^Restarting server$/,
    ],
    [
      "failed",
      {
        status: SERVER_UPDATE_STATUSES.FAILED,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        stage: SERVER_UPDATE_STAGES.INSTALL,
        message: "no",
      },
      /^Update failed$/,
    ],
  ];

  it.each(serverStates)(
    "shows %s in the wide header, announces it, and opens the dialog",
    (_name, state, label) => {
      setViewportWidth(1200);
      // The check offers nothing; the operation alone keeps the button.
      useUpdateCheckStore.getState().setStatus(updateStatus());
      useUpdateCheckStore.getState().setServerUpdateState(state);
      render(<Header />);
      expect(
        screen.getAllByRole("status").map((node) => node.textContent)
      ).toContainEqual(expect.stringMatching(label));
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(screen.getByRole("dialog")).toBeVisible();
    }
  );

  it.each(serverStates)(
    "shows %s in the phone menu and opens the dialog from there",
    (_name, state, label) => {
      useUpdateCheckStore.getState().setStatus(updateStatus());
      useUpdateCheckStore.getState().setServerUpdateState(state);
      render(<Header />);
      const trigger = screen.getByRole("button", { name: /More actions\. / });
      fireEvent.click(trigger);
      const menu = screen.getByRole("dialog", { name: "More actions" });
      const row = within(menu)
        .getAllByRole("button")
        .find((button) => label.test(button.textContent ?? ""));
      fireEvent.click(row!);
      expect(
        screen.getByRole("dialog", { name: /ctrlyoke|failed|Restart/i })
      ).toBeVisible();
    }
  );

  it("shows that a start was asked for before the host answers", () => {
    setViewportWidth(1200);
    useUpdateCheckStore.getState().setStatus(availableStatus());
    useUpdateCheckStore
      .getState()
      .startServerUpdate(SERVER_UPDATE_OPERATIONS.UPDATE, false);
    render(<Header />);
    expect(
      screen.getByRole("button", { name: "Starting update" })
    ).toBeVisible();
  });

  it("holds Save, Undo/Redo and Back/Forward in the wide header's order, then the app views", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));

    const menu = screen.getByRole("dialog", { name: "More actions" });
    const labels = within(menu)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(labels).toEqual([
      "Save workflow",
      "Undo",
      "Redo",
      "Go back",
      "Go forward",
      "Search history",
      "Settings",
    ]);
  });

  it("stays open for Save/Undo/Redo and closes when a view row opens its view", async () => {
    render(<Header />);
    const trigger = screen.getByRole("button", { name: "More actions" });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST })
    );
    expect(screen.getByRole("dialog", { name: "More actions" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Search history" }));
    expect(useUiStore.getState().isHistorySearchOpen).toBe(true);
    // The menu slides up before it unmounts.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "More actions" })
      ).not.toBeInTheDocument()
    );

    // The row shows the open view, as the wide header's pressed button does.
    fireEvent.click(trigger);
    expect(
      screen.getByRole("button", { name: "Search history" })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("closes on Escape and returns focus to the … button", async () => {
    render(<Header />);
    const trigger = screen.getByRole("button", { name: "More actions" });
    fireEvent.click(trigger);

    fireEvent.keyDown(document, { key: "Escape" });

    // The menu slides up before it unmounts.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "More actions" })
      ).not.toBeInTheDocument()
    );
    expect(trigger).toHaveFocus();
  });
});
