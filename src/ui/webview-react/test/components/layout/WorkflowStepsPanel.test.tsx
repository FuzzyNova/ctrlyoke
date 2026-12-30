import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepsPanel } from "@components/layout/WorkflowStepsPanel";
import {
  buildPendingDragState,
  buildPendingReorderPayload,
  computeDisplaySlots,
  computeLivePreviewState,
  describePendingDragState,
  describePendingDragTopology,
  hasTrailingPendingGroup,
  movePendingDragContainer,
  movePendingDragItem,
  pendingDragCollisionDetection,
  resolvePendingDragEnd,
} from "@components/layout/WorkflowStepsPanel";
import { OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS } from "@utils/outputMotion";
import {
  PENDING_TAIL_DRAG_ID,
  livePreviewSortingStrategy,
} from "@utils/dndKit";
import { verticalListSortingStrategy } from "@dnd-kit/sortable";
import { StepCounter } from "@components/steps/StepCounter";
import { ExecutingStepHighlight } from "@components/steps/ExecutingStepHighlight";
import { useEditorStore, useIsStepMultiSelected } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  OUTPUT_HISTORY_KINDS,
  STEP_STATUS,
} from "@/types/messages";
import {
  HARNESS_CHART_COLORS,
  HARNESS_IDS,
  STEP_COLOR_MODES,
  STEP_LIST_READ_ONLY_LABEL,
} from "@root/types/DashboardConstants";
import { getUniqueStepColor, resolveStepColor } from "@utils/stepColor";
import {
  READ_ONLY_STATES,
  stubOutputNavigation,
} from "../../fixtures/readOnlyStates";
import {
  appendFinalPassAttempt,
  appendStepAttempt,
} from "../../fixtures/stepAttempts";

function resetStores() {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    stepsCollapsed: false,
    finalStepFooterExpanded: false,
    loadedWorkflows: [],
    activeWorkflowId: null,
    isViewingHistory: false,
  });
}

function loadSelectedWorkflow() {
  useWorkflowStore.getState().loadWorkflow({
    fileName: "test.prompt.md",
    steps: [{ prompt: "Selected step" }],
  });

  const step = useWorkflowStore.getState().steps[0];
  useEditorStore
    .getState()
    .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, step);
}

describe("WorkflowStepsPanel keyboard shortcuts", () => {
  const readText = vi.fn();
  const writeText = vi.fn();
  const postMessage = vi.fn();

  beforeEach(() => {
    resetStores();
    loadSelectedWorkflow();

    readText.mockReset();
    writeText.mockReset();
    postMessage.mockReset();

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText,
        writeText,
      },
    });

    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: {
        postMessage,
        getState: vi.fn(() => null),
        setState: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("copies the selected queue step when Ctrl+C is pressed on the steps list", async () => {
    writeText.mockResolvedValue(undefined);

    render(<WorkflowStepsPanel />);
    const listbox = screen.getByRole("listbox");

    fireEvent.keyDown(listbox, { key: "c", ctrlKey: true });

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual({
      prompt: "Selected step",
    });
  });

  it("pastes after the selected queue step when Ctrl+V is pressed on the steps list", async () => {
    readText.mockResolvedValue(JSON.stringify({ prompt: "Pasted step" }));

    render(<WorkflowStepsPanel />);
    const listbox = screen.getByRole("listbox");

    fireEvent.keyDown(listbox, { key: "v", ctrlKey: true });

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 0,
        step: { prompt: "Pasted step" },
      })
    );
  });

  it("deletes the selected steps from the Delete key through confirmation", async () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }],
    });
    useEditorStore.getState().selectAllSteps();
    render(<WorkflowStepsPanel />);
    const listbox = screen.getByRole("listbox");

    fireEvent.keyDown(listbox, { key: "Delete" });
    expect(screen.getAllByText("Delete 2 steps?")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.DELETE_PROMPT,
        indices: [0, 1],
      })
    );
    expect(useEditorStore.getState().multiSelection).toBeNull();
  });

  it("does not intercept Delete from an editable target", () => {
    render(<WorkflowStepsPanel />);
    const input = document.createElement("textarea");
    screen.getByRole("listbox").append(input);
    fireEvent.keyDown(input, { key: "Delete" });
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
    );
  });

  it("does not intercept Ctrl+C from textarea targets inside the steps panel", () => {
    render(<WorkflowStepsPanel />);
    const listbox = screen.getByRole("listbox");
    const textarea = document.createElement("textarea");
    listbox.appendChild(textarea);

    fireEvent.keyDown(textarea, {
      key: "c",
      ctrlKey: true,
      bubbles: true,
    });

    expect(writeText).not.toHaveBeenCalled();
  });

  it("selects every queue step with Ctrl+A and leaves the final step out", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }, { prompt: "Three" }],
      finalStep: { prompt: "Final" },
    });
    render(<WorkflowStepsPanel />);

    fireEvent.keyDown(screen.getByRole("listbox"), {
      key: "a",
      ctrlKey: true,
    });

    expect(useEditorStore.getState().multiSelection?.indices).toEqual([
      0, 1, 2,
    ]);
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.FINAL_STEP
    );
    expect(screen.getByText("3 selected")).toBeInTheDocument();
  });

  it("ignores Ctrl+A from an editable target and clears multi-selection on Escape", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }],
    });
    useEditorStore.getState().selectAllSteps();
    render(<WorkflowStepsPanel />);
    const listbox = screen.getByRole("listbox");
    const textarea = document.createElement("textarea");
    listbox.appendChild(textarea);

    fireEvent.keyDown(textarea, { key: "a", ctrlKey: true, bubbles: true });
    expect(useEditorStore.getState().multiSelection?.indices).toEqual([0, 1]);

    fireEvent.keyDown(listbox, { key: "Escape" });
    expect(useEditorStore.getState().multiSelection).toBeNull();
  });

  it("supports Shift+Click and Ctrl+Click on pending rows", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }, { prompt: "Three" }],
    });
    render(<WorkflowStepsPanel />);
    const rows = [1, 2, 3].map((slot) => screen.getByLabelText(`Step ${slot}`));

    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { shiftKey: true });
    expect(useEditorStore.getState().multiSelection?.indices).toEqual([
      0, 1, 2,
    ]);
    expect(rows[1]).toHaveClass("bg-list-active-bg");

    fireEvent.click(rows[1], { ctrlKey: true });
    expect(useEditorStore.getState().multiSelection?.indices).toEqual([0, 2]);
  });

  it("highlights a Shift+Click range across completed, grouped, and pending rows", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "Completed" },
        { prompt: "Group one" },
        { prompt: "Group two" },
        { prompt: "Pending" },
      ],
      parallelGroups: [
        { id: "range-group", startIndex: 1, endIndex: 2, failFast: false },
      ],
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });
    render(<WorkflowStepsPanel />);
    const first = screen.getByLabelText("Step 1");
    const last = screen.getByLabelText("Step 4");

    fireEvent.click(first);
    fireEvent.click(last, { shiftKey: true });

    expect(useEditorStore.getState().multiSelection?.indices).toEqual([
      0, 1, 2, 3,
    ]);
    for (const slot of [1, 2, 3, 4]) {
      expect(screen.getByLabelText(`Step ${slot}`)).toHaveClass(
        "bg-list-active-bg"
      );
    }
  });

  it("only re-renders rows whose selected state changes for a range selection", () => {
    const renderCounts = Array.from({ length: 20 }, () => 0);
    const ProbeRow = React.memo(({ index }: { index: number }) => {
      const selected = useIsStepMultiSelected(index);
      renderCounts[index]++;
      return <div data-selected={selected} />;
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: Array.from({ length: 20 }, (_, index) => ({
        prompt: `Step ${index}`,
      })),
    });
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        useWorkflowStore.getState().steps[0]
      );
    render(
      <>
        {renderCounts.map((_, index) => (
          <ProbeRow key={index} index={index} />
        ))}
      </>
    );
    renderCounts.fill(0);

    // This is the store action the panel routes Shift+Click through.
    act(() => useEditorStore.getState().extendMultiSelectionByRange(3));

    expect(renderCounts.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(renderCounts.slice(4)).toEqual(Array(16).fill(0));
  });

  it("renders disabled steps and disabled final-step state without mutating status", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Disabled step", enabled: false }],
      finalStep: { prompt: "Disabled final step", enabled: false },
    });
    useUiStore.setState({ finalStepFooterExpanded: true });

    render(<WorkflowStepsPanel />);

    expect(screen.getByText("Disabled step")).toBeInTheDocument();
    // Only the queue row carries a "Disabled" badge; the final step shows it
    // by its status icon and tooltip, with no text label.
    expect(screen.getAllByText("Disabled")).toHaveLength(1);
    expect(screen.queryByText("disabled")).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("disabled").length).toBeGreaterThanOrEqual(
      2
    );
  });

  it("shows execution mode badges only for overrides that differ from the inherited mode", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "Inherited mode" },
        { prompt: "Interactive mode", executionMode: "interactive" },
        { prompt: "Headless mode", executionMode: "headless" },
      ],
    });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ executionMode: "interactive" });

    render(<WorkflowStepsPanel />);

    expect(
      screen.queryByTitle("executionMode: undefined")
    ).not.toBeInTheDocument();
    // Matches the inherited mode, so the explicit value changes nothing.
    expect(
      screen.queryByTitle("executionMode: interactive")
    ).not.toBeInTheDocument();

    const headlessBadge = screen.getByTitle("executionMode: headless");
    expect(headlessBadge.querySelector(".codicon-terminal")).not.toBeNull();
  });

  it("disables the final step without deleting it", async () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Queued step" }],
      finalStep: { prompt: "Final step" },
    });

    render(<WorkflowStepsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Disable final step" }));

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
        finalStep: {
          prompt: "Final step",
          enabled: false,
        },
      })
    );
  });

  it("selects a running final step for editing", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Queued step" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      finalStep: { prompt: "Running final step" },
      finalStepStatus: STEP_STATUS.RUNNING,
      finalStepPhase: FINAL_STEP_PHASES.FINAL_STEP,
    });

    render(<WorkflowStepsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Final step" }));

    expect(useEditorStore.getState().isFinalStepMode()).toBe(true);
    expect(useEditorStore.getState().promptText).toBe("Running final step");
  });

  it("shows detailed status counts in the header tooltip and keeps the divider unlabeled", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "Completed step" },
        { prompt: "Failed step" },
        { prompt: "Skipped step" },
        { prompt: "Running step" },
        { prompt: "Pending step" },
      ],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 3,
      results: [
        { status: STEP_STATUS.COMPLETED },
        { status: STEP_STATUS.FAILED },
        { status: STEP_STATUS.SKIPPED },
      ],
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.getByTitle(
        "Completed: 1 | Failed: 1 | Skipped: 1 | No turn started: 0 | Cancelled: 0 | Running: 1 | Sent: 0 | Pending: 1"
      )
    ).toBeInTheDocument();
    const status = screen.getByLabelText("Step status");
    expect(within(status).getByLabelText("1/5 done")).toBeInTheDocument();
    expect(within(status).getByLabelText("Running 1")).toBeInTheDocument();
    expect(within(status).getByLabelText("Failed 1")).toBeInTheDocument();
    expect(within(status).getByLabelText("Skipped 1")).toBeInTheDocument();
    act(() => useEditorStore.getState().selectAllSteps());
    expect(screen.getByText("5 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("Step status")).toBeInTheDocument();
  });

  it("renders the running-step accent as one animated four-sided overlay", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Running step" }, { prompt: "Pending step" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 0,
    });

    render(<WorkflowStepsPanel />);

    const highlight = screen.getByTestId("executing-step-highlight");
    expect(highlight).toHaveClass(
      "border-2",
      "border-status-idle",
      "animate-pulse-custom",
      "inset-0"
    );
    expect(highlight).not.toHaveAttribute("style");
    expect(
      screen.getByText("Running step").closest("[data-workflow-step-index]")
    ).toHaveAttribute("data-workflow-step-index", "0");
  });

  it("renders a thinner running-step overlay around the collapsed chip", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Completed step" }, { prompt: "Running step" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });
    useUiStore.setState({ stepsCollapsed: true });

    render(<WorkflowStepsPanel />);

    const highlight = screen.getByTestId("executing-chip-highlight");
    expect(highlight).toHaveClass(
      "border",
      "border-status-idle",
      "animate-pulse-custom",
      "inset-0"
    );
    expect(highlight).not.toHaveClass("border-2");
    expect(highlight).not.toHaveAttribute("style");
    expect(
      document.querySelector('[data-workflow-chip-index="1"]')
    ).toBeInTheDocument();
  });

  it("outlines the running final step instead of the step after the queue", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Queued step" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
      finalStep: { prompt: "Running final step" },
      finalStepStatus: STEP_STATUS.RUNNING,
      finalStepPhase: FINAL_STEP_PHASES.FINAL_STEP,
    });

    const { unmount } = render(<WorkflowStepsPanel />);

    expect(screen.getByTestId("final-step-executing-highlight")).toHaveClass(
      "border-2",
      "border-status-idle",
      "animate-pulse-custom"
    );
    expect(
      screen.queryByTestId("executing-step-highlight")
    ).not.toBeInTheDocument();
    unmount();

    useUiStore.setState({ stepsCollapsed: true });
    render(<WorkflowStepsPanel />);

    expect(
      screen.getByTestId("final-step-chip-executing-highlight")
    ).toHaveClass("border", "animate-pulse-custom");
    expect(
      screen.queryByTestId("executing-chip-highlight")
    ).not.toBeInTheDocument();
  });

  it("drops the final step's running outline while paused", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Queued step" }],
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 1,
      finalStep: { prompt: "Final step" },
      finalStepStatus: STEP_STATUS.RUNNING,
      finalStepPhase: FINAL_STEP_PHASES.FINAL_STEP,
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.queryByTestId("final-step-executing-highlight")
    ).not.toBeInTheDocument();
  });

  it("renders a yellow pause boundary before the next full-size step", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Completed step" }, { prompt: "Continue here" }],
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });

    render(<WorkflowStepsPanel />);

    const boundary = screen.getByTestId("pause-boundary");
    expect(boundary).toHaveClass("h-[2px]", "bg-(--status-warning)", "top-0");
    expect(boundary.closest("[data-workflow-step-index]")).toHaveAttribute(
      "data-workflow-step-index",
      "1"
    );
    expect(screen.getByLabelText(STEP_STATUS.COMPLETED)).toBeInTheDocument();
  });

  it("renders the same pause boundary before the next collapsed chip", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Completed step" }, { prompt: "Continue here" }],
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });
    useUiStore.setState({ stepsCollapsed: true });

    render(<WorkflowStepsPanel />);

    const boundary = screen.getByTestId("pause-boundary");
    expect(
      boundary.closest('[data-workflow-chip-index="1"]')
    ).toBeInTheDocument();
    // Horizontal, like the expanded panel's: the chip's left edge already
    // belongs to its identity colour bar, which a vertical boundary painted
    // over in yellow.
    expect(boundary).toHaveClass("inset-x-0", "top-0", "h-[2px]");
  });

  it("renders the execution highlight without measured inline geometry", () => {
    render(<ExecutingStepHighlight />);

    const highlight = screen.getByTestId("executing-step-highlight");
    expect(highlight).toHaveClass("absolute", "inset-0");
    expect(highlight).not.toHaveAttribute("style");
  });

  it("does not render the execution highlight while the workflow is idle", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Idle step" }],
      executionState: EXECUTION_STATES.IDLE,
      currentStep: 0,
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.queryByTestId("executing-step-highlight")
    ).not.toBeInTheDocument();
  });

  it("uses the same centered number styling for completed and executing steps", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Completed step" }, { prompt: "Running step" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });

    render(<WorkflowStepsPanel />);

    for (const number of ["1", "2"]) {
      expect(within(screen.getByRole("listbox")).getByText(number)).toHaveClass(
        "w-[26px]",
        "pointer-coarse:w-8",
        "justify-center",
        "text-sm"
      );
    }
    // The panel is a touch-text scope, so text-sm grows on a touchscreen and
    // the number column widens with it.
    expect(
      screen.getByRole("listbox").closest(".cy-touch-text")
    ).not.toBeNull();
  });

  it("shows compact runtime stats for failed steps", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        {
          prompt: "Failed step",
          _runtime: { elapsed: 12.3, sessionId: "session-abc123" },
        } as any,
        { prompt: "Current step" },
      ],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(<WorkflowStepsPanel />);

    expect(screen.getByText("0:12.3")).toBeInTheDocument();
    expect(screen.getByText("abc123")).toBeInTheDocument();
  });

  it("shows a continuation message for failed steps that the workflow moved past", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        {
          prompt: "Failed step",
          _runtime: { failureMessage: "Rate limited by harness" },
        } as any,
        { prompt: "Current step" },
      ],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.getByText(
        "Workflow continued after failure: Rate limited by harness"
      )
    ).toBeInTheDocument();
  });

  it("does not show a continuation message when an error stops on the last step", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        {
          prompt: "Failed final step",
          _runtime: { failureMessage: "Rate limited by harness" },
        } as any,
      ],
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.queryByText(/Workflow continued after failure/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Workflow continued after this step failed/)
    ).not.toBeInTheDocument();
  });

  it("does not show a continuation message when an error stops before the next step", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        {
          prompt: "Failed step",
          _runtime: { failureMessage: "Rate limited by harness" },
        } as any,
        { prompt: "Pending step" },
      ],
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(<WorkflowStepsPanel />);

    expect(
      screen.queryByText(/Workflow continued after failure/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Workflow continued after this step failed/)
    ).not.toBeInTheDocument();
  });

  it("labels a failed parallel member as the terminal failure after the group", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "parallel-failure.prompt.md",
      steps: [
        {
          prompt: "Failed member",
          _runtime: {
            startedAt: Date.now(),
            completedAt: Date.now(),
            failureMessage: "member failed",
            terminalStatus: STEP_STATUS.FAILED,
          },
        } as any,
        {
          prompt: "Completed member",
          _runtime: {
            startedAt: Date.now(),
            terminalStatus: STEP_STATUS.COMPLETED,
            completedAt: Date.now(),
          },
        } as any,
        { prompt: "Pending step" },
        { prompt: "Never executed step" },
      ],
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 2,
      parallelGroups: [
        { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });
    useWorkflowStore.getState().setStepStatus(0, STEP_STATUS.FAILED);
    useWorkflowStore.getState().setStepStatus(1, STEP_STATUS.COMPLETED);

    render(<WorkflowStepsPanel />);

    expect(screen.getByText("member failed")).toBeInTheDocument();
    expect(
      screen.queryByText(/Workflow continued after failure/)
    ).not.toBeInTheDocument();
    const stepRows = screen
      .getByRole("listbox")
      .querySelectorAll<HTMLElement>("[data-workflow-step-index]");
    expect(
      [...stepRows].filter((row) =>
        within(row).queryByLabelText(STEP_STATUS.FAILED)
      )
    ).toHaveLength(1);
    expect(
      within(stepRows[3]).getByLabelText(STEP_STATUS.PENDING)
    ).toBeInTheDocument();
  });

  it("only shows the failed icon on the step that errored, not the next pending step", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Failed step" }, { prompt: "Pending step" }],
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(<WorkflowStepsPanel />);

    expect(screen.getAllByLabelText(STEP_STATUS.FAILED)).toHaveLength(1);
    expect(screen.getByLabelText(STEP_STATUS.PENDING)).toBeInTheDocument();
  });

  it("lets not-yet-run steps be dragged during a run while pinning the running and completed steps", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "Done step" },
        { prompt: "Running step" },
        { prompt: "Pending A" },
        { prompt: "Pending B" },
      ],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });

    render(<WorkflowStepsPanel />);

    // Only the two pending steps after the running step expose a drag handle.
    expect(screen.getAllByLabelText("Drag to reorder")).toHaveLength(2);

    // The running step (current) and the completed step cannot be dragged.
    const runningRow = screen
      .getByText("Running step")
      .closest("[data-workflow-step-index]") as HTMLElement;
    expect(
      within(runningRow).queryByLabelText("Drag to reorder")
    ).not.toBeInTheDocument();
    const doneRow = screen
      .getByText("Done step")
      .closest("[data-workflow-step-index]") as HTMLElement;
    expect(
      within(doneRow).queryByLabelText("Drag to reorder")
    ).not.toBeInTheDocument();
  });

  it("keeps every pending step draggable when idle", () => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Step 1" }, { prompt: "Step 2" }, { prompt: "Step 3" }],
      executionState: EXECUTION_STATES.IDLE,
      currentStep: 0,
    });

    render(<WorkflowStepsPanel />);

    expect(screen.getAllByLabelText("Drag to reorder")).toHaveLength(3);
  });

  it("shows a getting-started CTA when no steps are loaded and posts NEW_WORKFLOW on click", () => {
    resetStores();

    render(<WorkflowStepsPanel />);

    expect(screen.getByText("No workflow steps yet")).toBeInTheDocument();

    expect(screen.queryByLabelText("Step status")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a step" }));
    expect(
      screen.getByRole("menuitem", { name: "New prompt step" })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Create from Template" })
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.NEW_WORKFLOW,
    });
  });
});

describe("Step status row", () => {
  afterEach(cleanup);

  it("shows idle counts and compact icons and numbers", () => {
    resetStores();
    loadSelectedWorkflow();
    const { rerender } = render(<StepCounter />);
    expect(screen.getByText("1 step")).toBeInTheDocument();
    rerender(<StepCounter narrow />);
    expect(screen.getByLabelText("1 step")).toHaveTextContent("1");
    expect(screen.queryByText("1 step")).not.toBeInTheDocument();
  });

  it("hides the template action inside an inline projection", () => {
    resetStores();
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Step",
          summary: "Inline workflow",
        },
      ],
    });
    render(<WorkflowStepsPanel />);
    expect(
      screen.getByRole("button", { name: "Add a step" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create from Template" })
    ).not.toBeInTheDocument();
  });

  it("explains where the editor is on mobile", () => {
    resetStores();
    render(<WorkflowStepsPanel onRequestClose={() => {}} />);
    expect(screen.getByText(/editor below the steps list/)).toBeInTheDocument();
  });
});

describe("WorkflowStepsPanel grouped drag model", () => {
  const steps = [
    { prompt: "one" },
    { prompt: "two" },
    { prompt: "three" },
    { prompt: "four" },
  ];
  const groups = [
    { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
  ];
  const leadingGroups = [
    { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
  ];

  it("moves a step between outer containers", () => {
    const initial = buildPendingDragState(steps, 0, []);
    const next = movePendingDragItem(
      initial,
      "step-pending-0",
      "step-pending-3"
    );

    expect(buildPendingReorderPayload(next, 0, [])).toEqual({
      newPendingOrder: [1, 2, 3, 0],
      pendingGroups: [],
    });
  });

  it("moves a step into a group by dropping it on a member", () => {
    const initial = buildPendingDragState(steps, 0, groups);
    const next = movePendingDragItem(
      initial,
      "step-pending-0",
      "step-pending-2"
    );

    expect(buildPendingReorderPayload(next, 0, groups)).toEqual({
      newPendingOrder: [1, 0, 2, 3],
      pendingGroups: [{ id: "group-1", start: 0, end: 2, failFast: false }],
    });
  });

  // The reported bug: a group pinned to the top of the list left a step no
  // reachable slot above it, because every drop over the group resolved to one
  // of its members and absorbed the step into it.
  it("moves a step above a leading group when dropped on the group itself", () => {
    const initial = buildPendingDragState(steps, 0, leadingGroups);
    const next = movePendingDragItem(
      initial,
      "step-pending-2",
      "group-group-1"
    );

    expect(buildPendingReorderPayload(next, 0, leadingGroups)).toEqual({
      newPendingOrder: [2, 0, 1, 3],
      pendingGroups: [{ id: "group-1", start: 1, end: 2, failFast: false }],
    });
  });

  // A group's own id is only ever reached through the "above the first member"
  // re-point, so it has to mean the same thing from either side. Plain
  // `arrayMove` semantics do not: the group's pre-removal index reads as
  // "after the group" for a downward drag, which sent a step dropped on a
  // group's header past the whole group instead of parking it just above.
  it("parks a step immediately above a group whichever way it was dragged", () => {
    const initial = buildPendingDragState(steps, 0, groups);

    // Downward, from the slot right above the group: nothing to do.
    expect(
      buildPendingReorderPayload(
        movePendingDragItem(initial, "step-pending-0", "group-group-1"),
        0,
        groups
      )
    ).toEqual(buildPendingReorderPayload(initial, 0, groups));

    // Upward, from the slot right below it: the step takes the group's place.
    expect(
      buildPendingReorderPayload(
        movePendingDragItem(initial, "step-pending-3", "group-group-1"),
        0,
        groups
      )
    ).toEqual({
      newPendingOrder: [0, 3, 1, 2],
      pendingGroups: [{ id: "group-1", start: 2, end: 3, failFast: false }],
    });
  });

  it("moves a member between group containers", () => {
    const twoGroups = [
      { id: "group-1", startIndex: 1, endIndex: 2, failFast: true },
      { id: "group-2", startIndex: 3, endIndex: 4, failFast: false },
    ];
    const initial = buildPendingDragState(
      [
        { prompt: "one" },
        { prompt: "two" },
        { prompt: "three" },
        { prompt: "four" },
        { prompt: "five" },
      ],
      0,
      twoGroups
    );
    const next = movePendingDragItem(
      initial,
      "step-pending-1",
      "step-pending-3"
    );

    expect(buildPendingReorderPayload(next, 0, twoGroups)).toEqual({
      newPendingOrder: [0, 2, 1, 3, 4],
      pendingGroups: [{ id: "group-2", start: 2, end: 4, failFast: false }],
    });
  });

  it("drags a whole group to another top-level slot", () => {
    const initial = buildPendingDragState(steps, 0, groups);
    const next = movePendingDragContainer(
      initial,
      "group-group-1",
      "step-pending-3"
    );

    expect(buildPendingReorderPayload(next, 0, groups)).toEqual({
      newPendingOrder: [0, 3, 1, 2],
      pendingGroups: [{ id: "group-1", start: 2, end: 3, failFast: false }],
    });
  });

  it("resolves a group drop inside another group to that group's slot", () => {
    const initial = buildPendingDragState(steps, 0, leadingGroups);
    const next = movePendingDragContainer(
      initial,
      "step-pending-3",
      "step-pending-1"
    );

    expect(buildPendingReorderPayload(next, 0, leadingGroups)).toEqual({
      newPendingOrder: [3, 0, 1, 2],
      pendingGroups: [{ id: "group-1", start: 1, end: 2, failFast: false }],
    });
  });

  // Every drop resolves through the exact same `computeLivePreviewState` a
  // live preview frame would, applied once against the committed baseline —
  // there is no separate in-flight state to have drifted from it.
  it("applies and emits a top-level reorder on drop", () => {
    const committed = buildPendingDragState(steps, 0, []);

    const outcome = resolvePendingDragEnd(
      committed,
      "step-pending-1",
      "step-pending-2",
      0,
      []
    );

    expect(outcome?.payload).toEqual({
      newPendingOrder: [0, 2, 1, 3],
      pendingGroups: [],
    });
  });

  it("computes the same live preview for a plain sibling move, joining a group, and leaving one", () => {
    const committed = buildPendingDragState(steps, 0, groups);

    // Plain sibling reorders, including one that lands beside the group.
    expect(
      computeLivePreviewState(committed, "step-pending-0", "step-pending-3")
    ).toEqual(
      movePendingDragItem(committed, "step-pending-0", "step-pending-3")
    );
    // Joining a group, and leaving one.
    expect(
      computeLivePreviewState(committed, "step-pending-0", "step-pending-2")
    ).toEqual(
      movePendingDragItem(committed, "step-pending-0", "step-pending-2")
    );
    expect(
      computeLivePreviewState(committed, "step-pending-1", "step-pending-3")
    ).toEqual(
      movePendingDragItem(committed, "step-pending-1", "step-pending-3")
    );
    // Dragging the group itself.
    expect(
      computeLivePreviewState(committed, "group-group-1", "step-pending-3")
    ).toEqual(
      movePendingDragContainer(committed, "group-group-1", "step-pending-3")
    );
  });

  it("emits nothing when a drag ends on the committed topology", () => {
    const committed = buildPendingDragState(steps, 0, groups);

    expect(
      resolvePendingDragEnd(
        committed,
        "step-pending-1",
        "step-pending-1",
        0,
        groups
      )
    ).toBeUndefined();
  });

  // The reported bug: a step folded into a group showed its own stale
  // identity number instead of the slot it now occupies, colliding with a
  // standalone sibling below the group that still showed *its* stale number.
  it("renumbers every row consistently, with no collisions, when a step crosses into a group", () => {
    const sixSteps = [
      { prompt: "one" },
      { prompt: "two" },
      { prompt: "three" },
      { prompt: "four" },
      { prompt: "five" },
      { prompt: "six" },
    ];
    // Group spans steps 1-2 (display "2"-"3"); steps 3, 4, 5 are standalone
    // siblings below it.
    const committed = buildPendingDragState(sixSteps, 0, [
      { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
    ]);

    // Drag the last step (originally "6") into the group, landing on its
    // first member.
    const preview = computeLivePreviewState(
      committed,
      "step-pending-5",
      "step-pending-1"
    );
    const slots = computeDisplaySlots(preview, 0);

    const numbers = [...slots.values()].sort((a, b) => a - b);
    // Six steps, six distinct sequential slots — no duplicates, no gaps.
    expect(numbers).toEqual([0, 1, 2, 3, 4, 5]);
    // The standalone siblings that used to sit below the group (originally
    // "4" and "5") shift down by one to make room, rather than keeping their
    // stale numbers and colliding with the group's new size.
    expect(slots.get("step-pending-3")).toBe(4);
    expect(slots.get("step-pending-4")).toBe(5);
  });

  it("emits a payload when a member is dropped into a different group", () => {
    const committed = buildPendingDragState(steps, 0, groups);

    const outcome = resolvePendingDragEnd(
      committed,
      "step-pending-3",
      "step-pending-1",
      0,
      groups
    );

    expect(outcome?.payload.pendingGroups).toEqual([
      { id: "group-1", start: 1, end: 3, failFast: false },
    ]);
  });

  it("moves a member out of a group and unwraps the remainder", () => {
    const initial = buildPendingDragState(steps, 0, groups);
    const next = movePendingDragItem(
      initial,
      "step-pending-1",
      "step-pending-3"
    );

    expect(buildPendingReorderPayload(next, 0, groups)).toEqual({
      newPendingOrder: [0, 2, 1, 3],
      pendingGroups: [],
    });
  });

  it("pulls a member out of its group when dropped on the group's own slot", () => {
    const initial = buildPendingDragState(steps, 0, groups);
    const next = movePendingDragItem(
      initial,
      "step-pending-2",
      "group-group-1"
    );

    expect(buildPendingReorderPayload(next, 0, groups)).toEqual({
      newPendingOrder: [0, 2, 1, 3],
      pendingGroups: [],
    });
  });

  // A group at the *end* of the list has no slot below it: its own id means the
  // position it already occupies, and it keeps that position when a step leaves
  // it, so a drop there inserts the step in front of the group. The tail is the
  // only id that means "after everything".
  describe("trailing group", () => {
    // Steps 0-1 are ungrouped; the group holds 2-3 and ends the list.
    const trailingGroups = [
      { id: "group-1", startIndex: 2, endIndex: 3, failFast: false },
    ];

    it("is the only container that needs a tail slot", () => {
      expect(
        hasTrailingPendingGroup(buildPendingDragState(steps, 0, trailingGroups))
      ).toBe(true);
      expect(
        hasTrailingPendingGroup(buildPendingDragState(steps, 0, groups))
      ).toBe(false);
      expect(hasTrailingPendingGroup(buildPendingDragState(steps, 0, []))).toBe(
        false
      );
    });

    it("takes a step below it when the step is dropped on the tail", () => {
      const initial = buildPendingDragState(steps, 0, trailingGroups);
      const next = movePendingDragItem(
        initial,
        "step-pending-0",
        PENDING_TAIL_DRAG_ID
      );

      expect(buildPendingReorderPayload(next, 0, trailingGroups)).toEqual({
        newPendingOrder: [1, 2, 3, 0],
        pendingGroups: [{ id: "group-1", start: 1, end: 2, failFast: false }],
      });
    });

    // The reported bug (in the old incremental-fold model): dragging a step
    // down past a trailing group and dropping on the tail put it back above
    // the group instead of below it, because the drop re-applied a move on
    // top of a preview that had already moved it. Resolving straight from the
    // committed baseline can't reproduce that class of bug.
    it("releases a step to the slot below the trailing group when dropped on the tail", () => {
      const committed = buildPendingDragState(steps, 0, trailingGroups);

      const outcome = resolvePendingDragEnd(
        committed,
        "step-pending-0",
        PENDING_TAIL_DRAG_ID,
        0,
        trailingGroups
      );

      expect(outcome?.payload).toEqual({
        newPendingOrder: [1, 2, 3, 0],
        pendingGroups: [{ id: "group-1", start: 1, end: 2, failFast: false }],
      });
    });

    it("dissolves when the tail takes its second-to-last member", () => {
      const initial = buildPendingDragState(steps, 0, trailingGroups);
      const next = movePendingDragItem(
        initial,
        "step-pending-2",
        PENDING_TAIL_DRAG_ID
      );

      expect(buildPendingReorderPayload(next, 0, trailingGroups)).toEqual({
        newPendingOrder: [0, 1, 3, 2],
        pendingGroups: [],
      });
    });

    it("moves a member leaving for the tail through the live preview the same as a plain step", () => {
      const committed = buildPendingDragState(steps, 0, trailingGroups);

      expect(
        computeLivePreviewState(
          committed,
          "step-pending-2",
          PENDING_TAIL_DRAG_ID
        )
      ).toEqual(
        movePendingDragItem(committed, "step-pending-2", PENDING_TAIL_DRAG_ID)
      );
      expect(
        computeLivePreviewState(
          committed,
          "step-pending-0",
          PENDING_TAIL_DRAG_ID
        )
      ).toEqual(
        movePendingDragItem(committed, "step-pending-0", PENDING_TAIL_DRAG_ID)
      );
    });

    it("leaves a step already at the tail where it is", () => {
      const initial = buildPendingDragState(steps, 0, trailingGroups);
      const atTail = movePendingDragItem(
        initial,
        "step-pending-0",
        PENDING_TAIL_DRAG_ID
      );

      expect(
        movePendingDragItem(atTail, "step-pending-0", PENDING_TAIL_DRAG_ID)
      ).toEqual(atTail);
    });
  });
});

describe("WorkflowStepsPanel pending drag collision detection", () => {
  const steps = [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }];
  // A group holding steps 0-1 sits at the top of the list; step 2 follows it.
  const leadingGroups = [
    { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
  ];
  const state = buildPendingDragState(steps, 0, leadingGroups);

  function rect(top: number, height: number) {
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 100,
      width: 100,
      height,
    };
  }

  // Header 0-30, members 30-90 and 90-150, then the ungrouped step 150-210.
  const droppableRects = new Map<string, ReturnType<typeof rect>>([
    ["group-group-1", rect(0, 150)],
    ["step-pending-0", rect(30, 60)],
    ["step-pending-1", rect(90, 60)],
    ["step-pending-2", rect(150, 60)],
  ]);
  const droppableContainers = [...droppableRects.keys()].map((id) => ({ id }));

  function firstCollisionFor(activeId: string, draggedTop: number) {
    const detect = pendingDragCollisionDetection(state);
    const collisions = detect({
      active: { id: activeId },
      collisionRect: rect(draggedTop, 60),
      droppableRects,
      droppableContainers,
      pointerCoordinates: null,
    } as never);
    return collisions[0] ? String(collisions[0].id) : undefined;
  }

  it("targets the group itself when a step is dragged over its header", () => {
    // Dragged centre at 0 — above the first member row, so the step belongs
    // beside the group rather than inside it. Plain closestCenter reports the
    // member here, which is why a leading group could not be dragged past.
    expect(firstCollisionFor("step-pending-2", -30)).toBe("group-group-1");
  });

  it("leaves the slot past a non-trailing group's last member to the members", () => {
    // Centre at 150 — level with the ungrouped row that follows the group, so
    // the neighbouring container is already the nearer collision and there is
    // nothing for a re-point to add. Only a *trailing* group has a position
    // below it that no neighbour can express, which is what the tail slot is
    // for (see the trailing-group suite below).
    expect(firstCollisionFor("step-pending-2", 120)).toBe("step-pending-1");
  });

  it("keeps the group's panel-spanning rect out of the member band", () => {
    // The group's own rect covers its header as well as its rows, so its
    // centre (75) sits inside the *first* member's row (30-90) rather than
    // between the two members. Left in `closestCenter` it beat that member on
    // distance across most of the row, and a group id means "beside the
    // group" — which is why a step aimed at the first slot kept being pulled
    // back out of the group instead of landing in it.
    expect(firstCollisionFor("step-pending-2", 45)).toBe("step-pending-0");
    expect(firstCollisionFor("step-pending-2", 60)).toBe("step-pending-0");
  });

  it("still targets a member when the step is dragged over the members", () => {
    // Centre at 60 — squarely on the first member row.
    expect(firstCollisionFor("step-pending-2", 30)).toBe("step-pending-0");
  });

  it("offers a dragged group only top-level slots, never its own members", () => {
    // The group's members sit under the pointer for the whole drag; reporting
    // one would put `over` outside the outer list and kill every transform.
    // Its own container id is offered though — that is what gives the slot it
    // already occupies a band to rest in.
    expect(firstCollisionFor("group-group-1", 30)).toBe("group-group-1");
    // Far below every member, the following step wins on distance.
    expect(firstCollisionFor("group-group-1", 200)).toBe("step-pending-2");
  });

  describe("with the group at the end of the list", () => {
    const trailingSteps = [
      { prompt: "one" },
      { prompt: "two" },
      { prompt: "three" },
      { prompt: "four" },
    ];
    const trailingGroups = [
      { id: "group-1", startIndex: 2, endIndex: 3, failFast: false },
    ];
    const trailingState = buildPendingDragState(
      trailingSteps,
      0,
      trailingGroups
    );

    // Two ungrouped rows (0-60, 60-120), then the group at 120-270: header
    // 120-150, members 150-210 and 210-270, and the tail slot just under it.
    const trailingRects = new Map<string, ReturnType<typeof rect>>([
      ["step-pending-0", rect(0, 60)],
      ["step-pending-1", rect(60, 60)],
      ["group-group-1", rect(120, 150)],
      ["step-pending-2", rect(150, 60)],
      ["step-pending-3", rect(210, 60)],
      [PENDING_TAIL_DRAG_ID, rect(270, 8)],
    ]);

    function trailingCollisionFor(activeId: string, draggedTop: number) {
      const detect = pendingDragCollisionDetection(trailingState);
      const collisions = detect({
        active: { id: activeId },
        collisionRect: rect(draggedTop, 60),
        droppableRects: trailingRects,
        droppableContainers: [...trailingRects.keys()].map((id) => ({ id })),
        pointerCoordinates: null,
      } as never);
      return collisions[0] ? String(collisions[0].id) : undefined;
    }

    it("targets the tail when a step is dragged past the last member", () => {
      // Centre at 270 — clear of the group. The group's own slot would mean
      // "above the group" here, since the group keeps its place in the order
      // when a step leaves it.
      expect(trailingCollisionFor("step-pending-0", 240)).toBe(
        PENDING_TAIL_DRAG_ID
      );
    });

    it("still targets the group itself over its header", () => {
      // Centre at 140 — above the first member row, so still "beside it".
      expect(trailingCollisionFor("step-pending-0", 110)).toBe("group-group-1");
    });

    it("keeps the tail out of the collisions it did not ask for", () => {
      // Centre at 265, inside the last member's own row: the tail's centre is
      // nearer, so plain closestCenter would report it and steal the bottom of
      // a row that is still a perfectly good place to join the group.
      expect(trailingCollisionFor("step-pending-0", 235)).toBe(
        "step-pending-3"
      );
    });

    it("never offers the tail to a dragged group", () => {
      // A group reaches every slot through its top-level neighbours, so the
      // tail would only be a second id for a position it can already take.
      expect(trailingCollisionFor("group-group-1", 240)).not.toBe(
        PENDING_TAIL_DRAG_ID
      );
      // Here the group's own slot is the nearest — it is already last, and its
      // own rect is what lets it rest there instead of being forced onto a
      // neighbour (see the settling suite below).
      expect(trailingCollisionFor("group-group-1", 240)).toBe("group-group-1");
    });
  });

  /**
   * The pieces above are each necessary but none is sufficient on its own: the
   * bug was that the *loop* never settled. Recomputing the live preview moves
   * the dragged row's real DOM node, dnd-kit re-measures, and the next
   * collision at the very same pointer position can resolve somewhere else —
   * so a slot is only usable if holding the pointer still holds the preview
   * still. That is what this walks: the panel's own rules over a modelled
   * layout, one drag position at a time, checking both that the first member
   * slot has a band of its own and that every position in the walk is a fixed
   * point.
   */
  describe("settling over a modelled layout", () => {
    const MEMBER_ROW = 60;
    const GROUP_HEADER = 30;
    const walkSteps = [
      { prompt: "one" },
      { prompt: "two" },
      { prompt: "three" },
    ];

    /** Rects for the list as the live preview currently has it arranged. */
    function layoutOf(state: ReturnType<typeof buildPendingDragState>) {
      const rects = new Map<string, ReturnType<typeof rect>>();
      let y = 0;
      for (const containerId of state.order) {
        const container = state.containers[containerId];
        if (!container) continue;
        if (container.groupId) {
          const top = y;
          y += GROUP_HEADER;
          for (const item of container.items) {
            rects.set(item, rect(y, MEMBER_ROW));
            y += MEMBER_ROW;
          }
          rects.set(containerId, rect(top, y - top));
        } else {
          rects.set(containerId, rect(y, MEMBER_ROW));
          y += MEMBER_ROW;
        }
      }
      const lastId = state.order[state.order.length - 1];
      if (lastId && state.containers[lastId]?.groupId) {
        rects.set(PENDING_TAIL_DRAG_ID, rect(y, 8));
      }
      return rects;
    }

    function overFor(
      state: ReturnType<typeof buildPendingDragState>,
      activeId: string,
      draggedTop: number
    ) {
      const droppableRects = layoutOf(state);
      const collisions = pendingDragCollisionDetection(state)({
        active: { id: activeId },
        collisionRect: rect(draggedTop, MEMBER_ROW),
        droppableRects,
        droppableContainers: [...droppableRects.keys()].map((id) => ({ id })),
        pointerCoordinates: null,
      } as never);
      return collisions[0] ? String(collisions[0].id) : undefined;
    }

    /**
     * One pass of the panel's drag loop per position: resolve `over` against
     * the layout the preview currently paints, apply it, then re-resolve
     * against the layout that produced — the reflow dnd-kit would re-measure.
     * A position has settled when that second pass agrees, or reports the
     * dragged row itself (which `handleDragOver` ignores precisely because the
     * preview already matches the pointer).
     */
    function walk(
      groups: Array<{
        id: string;
        startIndex: number;
        endIndex: number;
        failFast: boolean;
      }>,
      activeId: string,
      positions: number[]
    ) {
      const committed = buildPendingDragState(walkSteps, 0, groups);
      let preview = committed;
      let overId: string | undefined;
      return positions.map((top) => {
        const next = overFor(preview, activeId, top);
        if (next !== undefined && next !== activeId) {
          overId = next;
          preview = computeLivePreviewState(committed, activeId, overId);
        }
        const settled = overFor(preview, activeId, top);
        return {
          top,
          shape: shapeOf(preview),
          slot: buildPendingReorderPayload(
            preview,
            0,
            groups
          ).newPendingOrder.indexOf(Number(activeId.replace(/\D/g, ""))),
          settled:
            settled === undefined || settled === activeId || settled === overId,
        };
      });
    }

    /** The preview's topology as one comparable string, groups in brackets. */
    function shapeOf(state: ReturnType<typeof buildPendingDragState>) {
      return state.order
        .map((containerId) => {
          const container = state.containers[containerId];
          if (!container) return "?";
          const items = container.items
            .map((id) => id.replace("step-pending-", ""))
            .join(",");
          return container.groupId ? `[${items}]` : items;
        })
        .join(" ");
    }

    // A group pinned to the top of the list can only be entered from below,
    // which is the direction the dragged row's previewed position lands
    // squarely under the pointer — the case that never settled.
    it("gives a leading group's first slot a band of its own, dragged upward", () => {
      const groups = [
        { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
      ];
      // Header 0-30, members 30-90 and 90-150, ungrouped step 150-210.
      const positions = [140, 120, 100, 80, 60, 40, 20, 0];
      const frames = walk(groups, "step-pending-2", positions);

      expect(frames.filter((frame) => !frame.settled)).toEqual([]);
      // Reached, and held across more than one position rather than flickering
      // through on a single sample.
      expect(
        frames.filter((frame) => frame.shape === "[2,0,1]").length
      ).toBeGreaterThan(1);
      // Monotonic: the step only ever climbs as the pointer does.
      const slots = frames.map((frame) => frame.slot);
      expect(slots.every((slot, i) => i === 0 || slot <= slots[i - 1])).toBe(
        true
      );
    });

    it("gives a trailing group's first slot a band of its own, dragged downward", () => {
      const groups = [
        { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
      ];
      // Step 0-60, then header 60-90 and members 90-150 and 150-210.
      const positions = [0, 20, 40, 60, 80, 100, 120, 140, 160];
      const frames = walk(groups, "step-pending-0", positions);

      expect(frames.filter((frame) => !frame.settled)).toEqual([]);
      // Above the group, then its first slot, then its second — each held.
      expect(
        frames.filter((frame) => frame.shape === "0 [1,2]").length
      ).toBeGreaterThan(1);
      expect(
        frames.filter((frame) => frame.shape === "[0,1,2]").length
      ).toBeGreaterThan(1);
      expect(
        frames.filter((frame) => frame.shape === "[1,0,2]").length
      ).toBeGreaterThan(1);
      const slots = frames.map((frame) => frame.slot);
      expect(slots.every((slot, i) => i === 0 || slot >= slots[i - 1])).toBe(
        true
      );
    });
  });
});
describe("WorkflowStepsPanel parallel group boundaries", () => {
  const group = {
    id: "group-boundary",
    startIndex: 0,
    endIndex: 1,
    failFast: false,
  };

  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  it("outlines the whole running group, not the individual member row", () => {
    // The state a run reached when one member of a live group settled first
    // and the boundary was published as the settled count: step 2 is done,
    // step 1 is still going, and `currentStep` sits between them. The panel
    // used to outline whichever step it found at `currentStep`, which is how
    // the row showing a completed check ended up wearing the running outline
    // — and how the group container disappeared on the way. The group is now
    // outlined as a whole instead of per member (see ExecutingStepHighlight),
    // so no member row should carry its own outline.
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "still running" }, { prompt: "settled first" }],
      parallelGroups: [group],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      activeStepIndices: [0],
      results: [
        { status: STEP_STATUS.RUNNING },
        { status: STEP_STATUS.COMPLETED },
      ],
    });

    render(<WorkflowStepsPanel />);

    const groupPanel = screen.getByTestId(`parallel-group-${group.id}`);
    expect(groupPanel).toBeInTheDocument();
    expect(
      within(groupPanel).getByTestId("parallel-group-executing-highlight")
    ).toBeInTheDocument();
    expect(
      within(groupPanel).queryByTestId("executing-step-highlight")
    ).not.toBeInTheDocument();
  });

  it("draws a group the done/pending boundary runs through as one container", () => {
    // Reachable without a run: `Set Start Position` onto a group's second
    // member leaves the anchor settled and the rest pending. Split across the
    // two sections the group had no container at all and simply vanished.
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "settled member" },
        { prompt: "pending member" },
        { prompt: "after the group" },
      ],
      parallelGroups: [group],
      currentStep: 1,
      results: [{ status: STEP_STATUS.COMPLETED }],
    });

    render(<WorkflowStepsPanel />);

    const container = screen.getByTestId(`parallel-group-${group.id}`);
    expect(within(container).getByText("settled member")).toBeInTheDocument();
    expect(within(container).getByText("pending member")).toBeInTheDocument();
    // The step below the group keeps its own slot number — the pending list
    // skips the group's members rather than renumbering from the boundary.
    expect(
      screen.getByText("after the group").closest("[data-workflow-step-index]")
    ).toHaveAttribute("data-workflow-step-index", "2");
  });

  it("keeps a group the boundary runs through out of the pending drag order", () => {
    const state = buildPendingDragState(
      [
        { prompt: "settled member" },
        { prompt: "pending member" },
        { prompt: "after the group" },
      ],
      1,
      [group]
    );

    // No container for the group (its anchor is behind the boundary) and no
    // loose row for its pending member either: a reorder payload is relative
    // to `currentStep` and could not describe half a container.
    expect(state.order).toEqual(["step-pending-2"]);
  });
});

describe("WorkflowStepsPanel following the output", () => {
  beforeEach(() => {
    resetStores();
    useUiStore.getState().setOutputInViewTargetKeys([]);
  });

  afterEach(() => {
    cleanup();
    useUiStore.getState().setOutputInViewTargetKeys([]);
    vi.restoreAllMocks();
  });

  it("scrolls to a group member being read without rendering the panel", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }],
      parallelGroups: [
        { id: "followed", startIndex: 1, endIndex: 2, failFast: false },
      ],
    });
    let commits = 0;
    render(
      <React.Profiler id="steps" onRender={() => commits++}>
        <WorkflowStepsPanel />
      </React.Profiler>
    );
    const list = screen.getByRole("listbox");
    Object.defineProperties(list, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 200);
    screen
      .getByText("three")
      .closest<HTMLElement>(
        "[data-workflow-step-index]"
      )!.getBoundingClientRect = () => new DOMRect(0, 300, 300, 50);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
      frames.push(callback)
    );
    // Both members are in view before and after: only the step being read
    // changes, so no row's in-view marker has anything to redraw.
    const inView = ["queue:1", "queue:2"];
    const setInView = useUiStore.getState().setOutputInViewTargetKeys;
    act(() => setInView(inView, "queue:1"));
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    const initialCommits = commits;

    act(() => {
      setInView(inView, "queue:2");
    });
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    act(() =>
      frames
        .splice(0)
        .forEach((frame) => frame(OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS))
    );

    // The row's bottom (350) comes up to the bottom of the band (152).
    expect(list.scrollTop).toBe(198);
    expect(commits).toBe(initialCommits);
  });
});

describe("WorkflowStepsPanel inherited model", () => {
  beforeEach(() => {
    resetStores();
    const settings = useSettingsStore.getState();
    settings.updateGlobalSetting("harness", HARNESS_IDS.ANTIGRAVITY_CLI);
    settings.updateGlobalSetting("model", "gemini-3.8-flash-medium");
    settings.updateGlobalSetting("harnessDefaultModels", {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: "gemini-3.8-flash-medium",
      [HARNESS_IDS.CLAUDE_CLI]: "sonnet",
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a step's own harness default, not another harness's model", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.ctrlyoke.yaml",
      steps: [
        { prompt: "Inherits everything" },
        { prompt: "Hunt API bugs", harness: HARNESS_IDS.CLAUDE_CLI },
      ],
      finalStep: { prompt: "Summarize", harness: HARNESS_IDS.CLAUDE_CLI },
    });
    useUiStore.setState({ finalStepFooterExpanded: true });

    render(<WorkflowStepsPanel />);

    expect(
      screen.getAllByTitle("gemini-3.8-flash-medium (default)")
    ).toHaveLength(1);
    expect(screen.getAllByTitle("sonnet (default)")).toHaveLength(2);
  });
});

describe("WorkflowStepsPanel identity rails", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /** Resolve a CSS colour to the form jsdom stores on an inline style. */
  function normalizeColor(value: string): string {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    return probe.style.backgroundColor;
  }

  it("applies group tie-break colors to a completed member of an unfinished parallel group", () => {
    // A group is drawn as one container from its anchor, wherever the
    // done/pending boundary happens to sit, so its members always resolve
    // their colour with group context — the same context the output pane has.
    // Without it the same step reads as a bare harness colour in one pane and
    // a tie-break colour in the other.
    const group = {
      id: "group-identity-rails",
      startIndex: 0,
      endIndex: 1,
      failFast: false,
    };
    const runtime = { harness: HARNESS_IDS.CLAUDE_CLI };
    const steps = [
      { prompt: "first member", _runtime: runtime },
      { prompt: "second member", _runtime: runtime },
      { prompt: "after the group" },
    ];

    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      stepColorMode: STEP_COLOR_MODES.UNIQUE,
    });

    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps,
      parallelGroups: [group],
      currentStep: 1,
    });

    render(<WorkflowStepsPanel />);

    const rail = document.querySelector(
      '[data-workflow-step-index="0"] > div:first-child'
    ) as HTMLElement | null;
    expect(rail).not.toBeNull();

    const withGroupContext = resolveStepColor({
      step: steps[0],
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      stepIndex: 0,
      group,
      offsetInGroup: 0,
      groupMembers: [
        { step: steps[0], harnessId: HARNESS_IDS.CLAUDE_CLI, offsetInGroup: 0 },
        { step: steps[1], harnessId: HARNESS_IDS.CLAUDE_CLI, offsetInGroup: 1 },
      ],
    });

    expect(withGroupContext).toBe(getUniqueStepColor(0));
    expect(rail?.style.backgroundColor).toBe(
      normalizeColor(withGroupContext as string)
    );
    // Without the group the resolver would hand back the bare harness colour,
    // which is exactly the mismatch this call site used to produce.
    expect(rail?.style.backgroundColor).not.toBe(
      normalizeColor(HARNESS_CHART_COLORS[HARNESS_IDS.CLAUDE_CLI])
    );
  });

  it("uses the unique palette in visible step rows", () => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      stepColorMode: STEP_COLOR_MODES.UNIQUE,
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "First" }, { prompt: "Second" }],
    });

    render(<WorkflowStepsPanel />);

    expect(
      document.querySelector('[data-workflow-step-index="0"] > div:first-child')
    ).toHaveStyle(`background-color: ${getUniqueStepColor(0)}`);
    expect(
      document.querySelector('[data-workflow-step-index="1"] > div:first-child')
    ).toHaveStyle(`background-color: ${getUniqueStepColor(1)}`);
  });
});

describe("WorkflowStepsPanel drag layout tracing", () => {
  const steps = [
    { prompt: "one" },
    { prompt: "two" },
    { prompt: "three" },
    { prompt: "four" },
  ];
  const groups = [
    { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
  ];

  it("renders the committed topology with a group's members bracketed", () => {
    expect(describePendingDragState(buildPendingDragState(steps, 0, []))).toBe(
      "0 1 2 3"
    );
    expect(
      describePendingDragState(buildPendingDragState(steps, 0, groups))
    ).toBe("0 [1,2] 3");
  });

  it("describes where a group drag actually lands", () => {
    const next = movePendingDragContainer(
      buildPendingDragState(steps, 0, groups),
      "group-group-1",
      "step-pending-0"
    );
    // The group took the first slot, so the step it passed is now below it.
    expect(describePendingDragState(next)).toBe("[1,2] 0 3");
  });

  // The committed line compares a *renumbered* drop against the round trip's
  // own layout. `describePendingDragState` renumbers nothing, so a successful
  // in-group swap read `drop=0 [2,1] 3` against `committed=0 [1,2] 3` and the
  // trace reported DIFFERS on every healthy reorder.
  it("renumbers a drop so it is comparable with the committed layout", () => {
    const committed = buildPendingDragState(steps, 0, groups);
    // A swap *inside* a group — `movePendingDragItem` deliberately no-ops on
    // that case, so it has to go through the same entry point a live drag uses.
    const swapped = computeLivePreviewState(
      committed,
      "step-pending-1",
      "step-pending-2"
    );

    expect(describePendingDragState(swapped)).toBe("0 [2,1] 3");
    expect(describePendingDragTopology(swapped, 0)).toBe("0 [1,2] 3");
    expect(describePendingDragTopology(swapped, 0)).toBe(
      describePendingDragTopology(
        // What `buildPendingDragState` mints once the swap lands on disk.
        buildPendingDragState(steps, 0, groups),
        0
      )
    );
  });

  it("still reports a topology the round trip did not produce", () => {
    const committed = buildPendingDragState(steps, 0, groups);
    // Dragging the group's last member out dissolves nothing but does shrink
    // the group — a shape change the committed line must still catch.
    const pulledOut = movePendingDragItem(
      committed,
      "step-pending-2",
      "step-pending-3"
    );

    expect(describePendingDragTopology(pulledOut, 0)).not.toBe(
      describePendingDragTopology(committed, 0)
    );
  });

  it("renumbers from the base index the rendered rows used", () => {
    const pending = buildPendingDragState(steps, 2, []);
    expect(describePendingDragTopology(pending, 2)).toBe("2 3");
  });
});

describe("WorkflowStepsPanel sorting strategy", () => {
  // The state above, after the group has been dragged into the first slot:
  // the model is `[group] step step`, and the panel has already re-rendered
  // the list in that order, so index 0 is the group and index 1 is the step
  // it moved past.
  const groupRect = {
    top: 0,
    left: 0,
    right: 100,
    bottom: 300,
    width: 100,
    height: 300,
  };
  const stepRect = {
    top: 300,
    left: 0,
    right: 100,
    bottom: 360,
    width: 100,
    height: 60,
  };
  const args = {
    activeIndex: 0,
    overIndex: 1,
    index: 1,
    rects: [groupRect, stepRect, { ...stepRect, top: 360, bottom: 420 }],
    activeNodeRect: groupRect,
  };

  it("would otherwise paint the step back above the group it sits below", () => {
    // Why the panel cannot use a built-in strategy: it displaces the step by
    // the whole dragged group's height, which is the move the live preview has
    // already made for real. The step is painted at or above the group's top —
    // the opposite order from the one the drop will commit, which is exactly
    // the "preview showed it below, it landed above" report.
    const displaced = verticalListSortingStrategy(args);
    expect(displaced).not.toBeNull();
    expect(stepRect.top + displaced!.y).toBeLessThanOrEqual(groupRect.top);
  });

  it("leaves every sibling where the live preview rendered it", () => {
    expect(livePreviewSortingStrategy(args)).toBeNull();
    expect(livePreviewSortingStrategy({ ...args, index: 2 })).toBeNull();
    // Including the dragged container's own slot — the drag source is
    // displaced by `shouldDisplaceDragSource`, which never consults this.
    expect(livePreviewSortingStrategy({ ...args, index: 0 })).toBeNull();
  });
});

describe("WorkflowStepsPanel group drag settling", () => {
  // The reported layout: two loose steps, a two-member group, then four more
  // loose steps — `0 1 [2,3] 4 5 6 7`.
  const steps = Array.from({ length: 8 }, (_, index) => ({
    prompt: `step ${index}`,
  }));
  const groups = [
    { id: "group-1", startIndex: 2, endIndex: 3, failFast: false },
  ];
  const state = buildPendingDragState(steps, 0, groups);
  const HOME = "0 1 [2,3] 4 5 6 7";
  /** The group starts at this offset; a drag begins with translate 0. */
  const HOME_TOP = 120;

  const ROW = 60;
  const HEADER = 30;
  const GROUP = HEADER + ROW * 2;

  function rect(top: number, height: number) {
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 100,
      width: 100,
      height,
    };
  }

  /** Lay the previewed containers out top to bottom, the way the panel does. */
  function layout(preview: ReturnType<typeof buildPendingDragState>) {
    const measured = new Map<string, ReturnType<typeof rect>>();
    let y = 0;
    for (const containerId of preview.order) {
      const container = preview.containers[containerId];
      if (!container) continue;
      if (container.groupId) {
        measured.set(
          containerId,
          rect(y, HEADER + ROW * container.items.length)
        );
        y += HEADER;
        for (const item of container.items) {
          measured.set(item, rect(y, ROW));
          y += ROW;
        }
        continue;
      }
      measured.set(containerId, rect(y, ROW));
      y += ROW;
    }
    return measured;
  }

  /**
   * Walk the dragged group down the list one small step at a time, running the
   * panel's real feedback loop: collisions are resolved against the *previewed*
   * layout (which the preview physically re-renders, so everything is
   * re-measured every time it changes), and `handleDragOver`'s rule that
   * `over === activeId` means "the preview already matches the pointer" keeps
   * the previous target rather than applying a self-drop.
   *
   * `collisionRect` is the group's rect as dnd-kit reports it — the position it
   * had at drag start plus the pointer translate, which is the one quantity in
   * a drag that moves only on real input.
   */
  function walk(tops: number[]) {
    let over: string | null = null;
    return tops.map((top) => {
      const preview =
        over === null
          ? state
          : computeLivePreviewState(state, "group-group-1", over);
      const measured = layout(preview);
      const collisions = pendingDragCollisionDetection(preview)({
        active: { id: "group-group-1" },
        collisionRect: rect(top, GROUP),
        droppableRects: measured,
        droppableContainers: [...measured.keys()].map((id) => ({ id })),
        pointerCoordinates: null,
      } as never);
      const first = collisions[0] ? String(collisions[0].id) : undefined;
      if (first !== undefined && first !== "group-group-1") {
        over = first;
      }
      return describePendingDragState(
        over === null
          ? state
          : computeLivePreviewState(state, "group-group-1", over)
      );
    });
  }

  /** Drag positions from where the group starts (translate 0) downward. */
  const DOWNWARD = Array.from(
    { length: 35 },
    (_, index) => HOME_TOP + index * 10
  );

  it("gives the group's own slot a band instead of a knife-edge", () => {
    // Without its own rect among the candidates the only targets are the rows
    // either side, and at the home position those are equidistant by
    // construction — so one pixel of movement flipped the group from above the
    // previous row to below the next one, and the slot it actually occupies
    // was never previewed at all. The trace from the report showed exactly two
    // layouts alternating for a whole drag, with the committed one absent from
    // every line.
    expect(
      walk([HOME_TOP, HOME_TOP + 20, HOME_TOP + 40, HOME_TOP + 50])
    ).toEqual([HOME, HOME, HOME, HOME]);
  });

  it("advances one slot at a time, never two", () => {
    const slots = walk(DOWNWARD).map((layout) =>
      layout.split(" ").findIndex((entry) => entry.startsWith("["))
    );
    for (const [index, slot] of slots.entries()) {
      if (index === 0) continue;
      expect(slot - slots[index - 1]).toBeGreaterThanOrEqual(0);
      expect(slot - slots[index - 1]).toBeLessThanOrEqual(1);
    }
    // And it really travels, or the assertion above is vacuous.
    expect(slots[0]).toBe(2);
    expect(slots[slots.length - 1]).toBe(6);
  });

  it("lets every slot it passes through hold still", () => {
    // The report could only land between two rows by dragging "very very
    // slowly". Every layout the walk produces must survive several
    // consecutive positions, so none of them is a knife-edge.
    const layouts = walk(DOWNWARD);
    const runs = layouts.reduce<Array<{ layout: string; length: number }>>(
      (accumulated, layout) => {
        const last = accumulated[accumulated.length - 1];
        if (last?.layout === layout) last.length += 1;
        else accumulated.push({ layout, length: 1 });
        return accumulated;
      },
      []
    );
    for (const run of runs) {
      expect(run.length).toBeGreaterThan(1);
    }
    expect(runs.map((run) => run.layout)).toEqual([
      HOME,
      "0 1 4 [2,3] 5 6 7",
      "0 1 4 5 [2,3] 6 7",
      "0 1 4 5 6 [2,3] 7",
      "0 1 4 5 6 7 [2,3]",
    ]);
  });
});

describe("WorkflowStepsPanel Add step menu", () => {
  const postMessage = vi.fn();

  beforeEach(() => {
    resetStores();
    postMessage.mockReset();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }],
    });
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
  });

  afterEach(() => cleanup());

  it("opens from the header without collapsing the panel and adds at the end", () => {
    render(<WorkflowStepsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));

    expect(useUiStore.getState().stepsCollapsed).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "New prompt step" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
      afterIndex: 1,
      step: { prompt: "" },
      source: "new-step",
    });
    expect(useUiStore.getState().stepsCollapsed).toBe(false);
  });

  it("collapses on a touch tap on the header but not on a tap on Add", () => {
    render(<WorkflowStepsPanel />);
    const tap = (element: HTMLElement) => {
      fireEvent.touchStart(element, { touches: [{ clientX: 5, clientY: 5 }] });
      fireEvent.touchEnd(element, {
        touches: [],
        changedTouches: [{ clientX: 5, clientY: 5 }],
      });
    };

    tap(screen.getByRole("button", { name: "Add step" }));
    expect(useUiStore.getState().stepsCollapsed).toBe(false);

    tap(screen.getByRole("button", { name: /^Collapse steps/ }));
    expect(useUiStore.getState().stepsCollapsed).toBe(true);
  });

  it("does not collapse the panel when Enter is pressed on the button", () => {
    render(<WorkflowStepsPanel />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Add step" }), {
      key: "Enter",
    });
    expect(useUiStore.getState().stepsCollapsed).toBe(false);
  });

  it("adds at index -1 to an empty queue", () => {
    resetStores();
    render(<WorkflowStepsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New script step" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        afterIndex: -1,
        step: { type: "script", script: "" },
      })
    );
  });

  it("disables the header button while the workflow is cancelling", () => {
    useWorkflowStore.setState({ executionState: EXECUTION_STATES.CANCELLING });
    render(<WorkflowStepsPanel />);
    expect(screen.getByRole("button", { name: "Add step" })).toBeDisabled();
  });

  it("closes the mobile overlay when a step is added", () => {
    const onRequestClose = vi.fn();
    render(<WorkflowStepsPanel onRequestClose={onRequestClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New prompt step" }));
    expect(onRequestClose).toHaveBeenCalledTimes(1);
  });

  it("offers Add step beside Paste Step in the blank-area menu, adding at the end", () => {
    render(<WorkflowStepsPanel />);
    fireEvent.contextMenu(screen.getByRole("listbox"));
    expect(
      screen.getByRole("menuitem", { name: "Paste Step" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add step" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "New sub-workflow step" })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        afterIndex: 1,
        step: { type: "workflow", workflow: { steps: [] } },
      })
    );
  });
});

describe("WorkflowStepsPanel navigation in read-only workflows", () => {
  const postMessage = vi.fn();
  let navigation: ReturnType<typeof stubOutputNavigation>;

  beforeEach(() => {
    resetStores();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }],
      parallelGroups: [{ id: "g", startIndex: 0, endIndex: 1, failFast: true }],
      finalStep: { prompt: "Final" },
    });
    useWorkflowStore.getState().appendLiveEntry({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      attemptIndex: 0,
      cliOutput: {
        structured: { events: [], metadata: {} },
        elapsed: 1,
        timestampMs: 1,
        attemptIndex: 0,
        isStreaming: false,
      },
      timestampMs: 1,
      sequence: 1,
    });
    // The next pass's queue is running: it has no output yet.
    useWorkflowStore.setState({ finalStepLoopCount: 1 });
    navigation = stubOutputNavigation();
  });

  afterEach(() => {
    cleanup();
    navigation.restore();
  });

  const editMenuLabels = ["Delete", "Disable", "Move Down", "Paste Step"];

  describe.each(READ_ONLY_STATES)(
    "attempt rows in $name",
    ({ apply, selectable }) => {
      it("places a pass divider after its queue step and navigates on click", () => {
        useWorkflowStore.setState({
          liveOrderedEntries: [],
          currentStep: 2,
          parallelGroups: [],
        });
        appendStepAttempt(0, 0, { timestampMs: 1 });
        appendFinalPassAttempt(0, 0, { timestampMs: 2 });
        appendStepAttempt(1, 0, { timestampMs: 3 });
        act(apply);
        render(<WorkflowStepsPanel />);

        const firstStep = screen.getByRole("button", { name: "Step 1" });
        const divider = screen.getByRole("button", {
          name: "Final Step Pass 1",
        });
        const secondStep = screen.getByRole("button", { name: "Step 2" });
        expect(
          firstStep.compareDocumentPosition(divider) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();
        expect(
          divider.compareDocumentPosition(secondStep) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();

        fireEvent.click(divider);
        expect(navigation.scrollToTarget).toHaveBeenCalledWith(
          { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
          expect.anything()
        );
        expect(useEditorStore.getState().isFinalStepMode()).toBe(selectable);
      });

      it("scroll the output, and select only where allowed", () => {
        // Step 2 is running: a sortable row, which a finished step's is not.
        appendStepAttempt(1, 0);
        appendStepAttempt(1, 1);
        useWorkflowStore.setState({
          executionState: EXECUTION_STATES.RUNNING,
          activeStepIndices: [1],
          finalStepPhase: FINAL_STEP_PHASES.QUEUE,
        });
        useUiStore.setState({ expandedAttemptListKeys: new Set() });
        act(apply);
        render(<WorkflowStepsPanel />);

        fireEvent.click(
          screen.getByRole("button", { name: "Show attempts of step 2" })
        );
        fireEvent.click(
          screen.getByRole("button", { name: /^Initial Attempt/ })
        );

        expect(navigation.scrollToAttempt).toHaveBeenCalledWith(
          { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
          { runIndex: 0, attemptIndex: 0 },
          expect.anything()
        );
        expect(
          useEditorStore.getState().selectionTarget.kind ===
            FINAL_STEP_PHASES.QUEUE
        ).toBe(selectable);
      });
    }
  );

  describe.each(READ_ONLY_STATES)(
    "pass rows in $name",
    ({ apply, selectable }) => {
      it("scroll the output, and select only where allowed", () => {
        appendFinalPassAttempt(1, 0);
        appendFinalPassAttempt(1, 1);
        useUiStore.setState({
          expandedAttemptListKeys: new Set(),
          finalStepFooterExpanded: true,
        });
        act(apply);
        render(<WorkflowStepsPanel />);
        fireEvent.click(
          screen.getByRole("button", { name: "Show passes of final step" })
        );
        const list = screen.getByRole("list", { name: "passes of final step" });

        fireEvent.click(within(list).getByRole("button", { name: /^Pass 1/ }));
        expect(navigation.scrollToTarget).toHaveBeenLastCalledWith(
          { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
          expect.anything()
        );
        fireEvent.click(
          within(list).getByRole("button", { name: /^Pass 2, ?Retry 1/ })
        );
        expect(navigation.scrollToAttempt).toHaveBeenCalledWith(
          { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 1 },
          { runIndex: 0, attemptIndex: 1 },
          expect.anything()
        );
        expect(useEditorStore.getState().isFinalStepMode()).toBe(selectable);
      });
    }
  );

  describe.each(READ_ONLY_STATES)("$name", ({ apply, selectable }) => {
    beforeEach(() => act(apply));

    it("navigates from a step, and selects only where allowed", () => {
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByRole("button", { name: "Step 2" }));

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        expect.anything()
      );
      expect(
        useEditorStore.getState().selectionTarget.kind ===
          FINAL_STEP_PHASES.QUEUE
      ).toBe(selectable);
    });

    it("navigates from the final step to the newest pass with output", () => {
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByRole("button", { name: "Final step" }));

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
        expect.anything()
      );
      expect(useEditorStore.getState().isFinalStepMode()).toBe(selectable);
    });

    it("offers no edit", () => {
      render(<WorkflowStepsPanel />);
      const list = screen.getByRole("listbox");

      expect(list.className).not.toContain("pointer-events-none");
      expect(screen.getByRole("checkbox")).toBeDisabled();
      expect(
        screen.queryByRole("button", { name: /Drag to reorder/ })
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /as start position/ })
      ).toBeNull();

      fireEvent.contextMenu(screen.getByRole("button", { name: "Step 1" }));
      const menu = screen.getByRole("menu");
      for (const label of editMenuLabels) {
        const item = within(menu).queryByRole("menuitem", { name: label });
        if (item) expect(item).toBeDisabled();
      }
      expect(
        within(menu).getByRole("menuitem", { name: "Copy Step" })
      ).toBeEnabled();
      expect(
        within(menu).getByRole("menuitem", { name: "Delete" })
      ).toBeDisabled();
      const selectAll = within(menu).getByRole("menuitem", {
        name: "Select All",
      });
      expect(selectAll.hasAttribute("disabled")).toBe(!selectable);

      fireEvent.keyDown(list, { key: "a", ctrlKey: true });
      expect(useEditorStore.getState().multiSelection !== null).toBe(
        selectable
      );
      fireEvent.keyDown(list, { key: "Delete" });
      for (const type of [
        MESSAGE_TYPES.DELETE_PROMPT,
        MESSAGE_TYPES.REORDER_PROMPTS,
      ]) {
        expect(postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ type })
        );
      }
    });

    it("does nothing on a modifier click where selection is not allowed", () => {
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByRole("button", { name: "Step 2" }), {
        shiftKey: true,
      });

      expect(navigation.scrollToTarget).toHaveBeenCalledTimes(
        selectable ? 1 : 0
      );
      expect(
        useEditorStore.getState().selectionTarget.kind === "newPrompt" &&
          useEditorStore.getState().multiSelection === null
      ).toBe(!selectable);
    });
  });

  it("labels the blank-area menu and disables adding to a read-only workflow", () => {
    useUiStore.setState({ viewedLineageIsSystemGenerated: true });
    render(<WorkflowStepsPanel />);

    fireEvent.contextMenu(screen.getByRole("listbox"));

    const paste = within(screen.getByRole("menu")).getByRole("menuitem", {
      name: "Paste Step",
    });
    expect(paste).toBeDisabled();
    expect(paste).toHaveAttribute("title", STEP_LIST_READ_ONLY_LABEL);
    expect(screen.getByRole("button", { name: "Add step" })).toBeDisabled();
  });

  it("disables the empty state's Add a step in a read-only workflow", () => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.setState({ viewedLineageIsSystemGenerated: true });
    render(<WorkflowStepsPanel />);

    expect(screen.getByRole("button", { name: "Add a step" })).toBeDisabled();
  });

  it("navigates and still selects while an older run is viewed", () => {
    useUiStore.setState({ isViewingHistory: true });
    render(<WorkflowStepsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Step 2" }));

    expect(navigation.scrollToTarget).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });
});
