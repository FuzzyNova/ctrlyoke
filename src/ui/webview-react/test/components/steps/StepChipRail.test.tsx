import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StepChipRail } from "@components/steps/StepChipRail";
import {
  HARNESS_CHART_COLORS,
  HARNESS_IDS,
  STEP_COLOR_MODES,
} from "@root/types/DashboardConstants";
import { getUniqueStepColor } from "@utils/stepColor";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
} from "@/types/messages";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import type { StepHarnessModel } from "@components/steps/WorkflowStepRow";
import {
  READ_ONLY_STATES,
  stubOutputNavigation,
} from "../../fixtures/readOnlyStates";
import { appendFinalPassAttempt } from "../../fixtures/stepAttempts";

function resetStores() {
  useWorkflowStore.getState().resetWorkflow();
  useSettingsStore.getState().resetSettings();
  useUiStore.setState({ pendingRewind: null });
}

function getStepHarnessModel(): StepHarnessModel {
  return {
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    harnessLabel: "Claude",
    harnessIsDefault: true,
    modelLabel: undefined,
    modelIsDefault: true,
  };
}

describe("StepChipRail", () => {
  beforeEach(resetStores);

  it("keeps status in an icon and paints the identity border from the resolver", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.HARNESS);
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        { prompt: "Failed prompt" },
        { type: "script", script: "npm test" },
      ],
      executionState: EXECUTION_STATES.IDLE,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(
      <StepChipRail
        onExpand={vi.fn()}
        getStepHarnessModel={getStepHarnessModel}
      />
    );

    const failedChip = document.querySelector('[data-workflow-chip-index="0"]');
    const scriptChip = document.querySelector('[data-workflow-chip-index="1"]');
    expect(failedChip).not.toBeNull();
    expect(scriptChip).not.toBeNull();

    expect(failedChip).toHaveTextContent("1");
    expect(failedChip?.querySelector(".codicon-comment")).not.toBeNull();
    expect(failedChip?.querySelector('[aria-label="failed"]')).not.toBeNull();
    expect(failedChip?.querySelector("[data-chip-identity-bar]")).toHaveStyle(
      `background-color: ${HARNESS_CHART_COLORS[HARNESS_IDS.CLAUDE_CLI]}`
    );
    expect(
      failedChip?.querySelector("[data-chip-identity-bar]")
    ).not.toHaveClass("bg-indicator-error");

    expect(
      scriptChip?.querySelector(".codicon-terminal-powershell")
    ).not.toBeNull();
    expect(scriptChip?.querySelector('[aria-label="pending"]')).not.toBeNull();
  });

  it("expands from the header when Space is pressed", async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    render(<StepChipRail onExpand={onExpand} />);

    const expandButton = screen.getByRole("button", { name: "Expand prompts" });
    expandButton.focus();
    await user.keyboard(" ");

    expect(onExpand).toHaveBeenCalledOnce();
  });

  it("shows the step count under the header icons, stacked while running", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "First" }, { prompt: "Second" }, { prompt: "Third" }],
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
    });
    render(<StepChipRail onExpand={vi.fn()} />);

    const header = screen.getByRole("button", {
      name: "Expand prompts, 1 of 3 done",
    });
    const count = within(header).getByTestId("step-progress-count");
    expect(Array.from(count.children).map((el) => el.textContent)).toEqual([
      "1",
      "",
      "3",
    ]);
    expect(count).toHaveClass("text-description-fg");
  });

  it("selects a prompt chip when Space is pressed", async () => {
    const user = userEvent.setup();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "First prompt" }],
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<StepChipRail onExpand={vi.fn()} />);

    const chip = screen.getByRole("button", { name: "Prompt 1" });
    chip.focus();
    await user.keyboard(" ");

    expect(useEditorStore.getState().selectedPromptIndex).toBe(0);
  });

  it("selects the final-step chip when Space is pressed", async () => {
    const user = userEvent.setup();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [],
      finalStep: { prompt: "Final prompt" },
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<StepChipRail onExpand={vi.fn()} />);

    const chip = screen.getByRole("button", { name: "Final step" });
    chip.focus();
    await user.keyboard(" ");

    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.FINAL_STEP,
    });
  });

  it("offers Discard Continuation for the pending rewind step", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Rewound prompt" }, { prompt: "Later prompt" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      pendingRewind: { fromStepIndex: 0, baseDefinitionRevision: 3 },
    });

    render(<StepChipRail onExpand={vi.fn()} />);

    fireEvent.contextMenu(screen.getByRole("button", { name: "Prompt 1" }), {
      clientX: 10,
      clientY: 10,
    });

    expect(
      screen.getByRole("menuitem", { name: "Discard Continuation" })
    ).toBeInTheDocument();
  });

  it("copies the live context window for a running final step", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [],
      finalStep: {
        prompt: "Final prompt",
        _runtime: { contextWindowUsed: 20_000, contextWindowSize: 100_000 },
      },
      finalStepStatus: STEP_STATUS.RUNNING,
      finalStepLoopCount: 0,
      finalStepPhase: FINAL_STEP_PHASES.FINAL_STEP,
      executionState: EXECUTION_STATES.RUNNING,
    });
    useWorkflowStore
      .getState()
      .updateLiveFinalStepContextWindow(0, 40_000, 200_000);

    render(<StepChipRail onExpand={vi.fn()} />);

    fireEvent.contextMenu(screen.getByRole("button", { name: "Final step" }), {
      clientX: 10,
      clientY: 10,
    });
    await user.click(screen.getByRole("menuitem", { name: "Copy Metadata" }));

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0][0]).toContain(
      "Current context window: 40k/200k (20%)"
    );
    expect(writeText.mock.calls[0][0]).not.toContain(
      "Current context window: 20k/100k (20%)"
    );
  });

  it("restores the status border when identity colors are disabled", () => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      harnessColors: {
        ...useSettingsStore.getState().globalSettings.harnessColors!,
      },
      stepColorMode: STEP_COLOR_MODES.NONE,
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Failed prompt" }],
      executionState: EXECUTION_STATES.IDLE,
      results: [{ status: STEP_STATUS.FAILED }],
    });

    render(
      <StepChipRail
        onExpand={vi.fn()}
        getStepHarnessModel={getStepHarnessModel}
      />
    );

    expect(
      document.querySelector(
        '[data-workflow-chip-index="0"] [data-chip-identity-bar]'
      )
    ).toHaveClass("bg-indicator-error");
    expect(
      document.querySelector(
        '[data-workflow-chip-index="0"] [data-chip-identity-bar]'
      )
    ).not.toHaveAttribute("style");
  });

  it("uses the unique palette for steps instead of harness colors", () => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      stepColorMode: STEP_COLOR_MODES.UNIQUE,
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "First" }, { prompt: "Second" }],
      executionState: EXECUTION_STATES.IDLE,
    });

    render(
      <StepChipRail
        onExpand={vi.fn()}
        getStepHarnessModel={getStepHarnessModel}
      />
    );

    expect(
      document.querySelector(
        '[data-workflow-chip-index="0"] [data-chip-identity-bar]'
      )
    ).toHaveStyle(`background-color: ${getUniqueStepColor(0)}`);
    expect(
      document.querySelector(
        '[data-workflow-chip-index="1"] [data-chip-identity-bar]'
      )
    ).toHaveStyle(`background-color: ${getUniqueStepColor(1)}`);
  });

  it("seeds the final step after the last regular step", () => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      stepColorMode: STEP_COLOR_MODES.UNIQUE,
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Only step" }],
      finalStep: { prompt: "Final step" },
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<StepChipRail onExpand={vi.fn()} />);

    const stepBar = document.querySelector(
      '[data-workflow-chip-index="0"] [data-chip-identity-bar]'
    );
    const finalBar = document.querySelector("[data-final-step-identity-bar]");
    expect(stepBar).toHaveStyle(`background-color: ${getUniqueStepColor(0)}`);
    expect(finalBar).toHaveStyle(`background-color: ${getUniqueStepColor(1)}`);
    expect(finalBar).not.toHaveStyle(
      `background-color: ${getUniqueStepColor(0)}`
    );
  });

  it("renders the status icon before the context fill bar", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [
        {
          prompt: "Context prompt",
          _runtime: { contextWindowUsed: 50, contextWindowSize: 100 },
        },
      ],
    });

    render(
      <StepChipRail
        onExpand={vi.fn()}
        getStepHarnessModel={getStepHarnessModel}
      />
    );

    const chip = document.querySelector('[data-workflow-chip-index="0"]');
    const statusIcon = chip?.querySelector('[aria-label="pending"]');
    const contextFillBar = chip?.querySelector(".animate-ctx-update");
    expect(statusIcon).not.toBeNull();
    expect(contextFillBar).not.toBeNull();
    expect(contextFillBar).toHaveStyle("height: 50%");
    expect(
      (statusIcon?.compareDocumentPosition(contextFillBar!) ?? 0) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("wraps a parallel group's chips in a bordered header with the worktree icon", () => {
    const group = {
      id: "group-1",
      startIndex: 0,
      endIndex: 1,
      failFast: true,
    };
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "first" }, { prompt: "second" }, { prompt: "after" }],
      parallelGroups: [group],
      executionState: EXECUTION_STATES.IDLE,
    });

    render(<StepChipRail onExpand={vi.fn()} />);

    const groupWrapper = screen.getByTestId(`chip-parallel-group-${group.id}`);
    expect(groupWrapper.querySelector(".lucide-split")).not.toBeNull();
    expect(
      within(groupWrapper).getByRole("button", { name: "Prompt 1" })
    ).toBeInTheDocument();
    expect(
      within(groupWrapper).getByRole("button", { name: "Prompt 2" })
    ).toBeInTheDocument();

    // The step after the group renders as its own chip, outside the wrapper.
    const afterChip = screen.getByRole("button", { name: "Prompt 3" });
    expect(groupWrapper.contains(afterChip)).toBe(false);
  });

  it("outlines the whole running group's chips, not an individual chip", () => {
    const group = {
      id: "group-2",
      startIndex: 0,
      endIndex: 1,
      failFast: true,
    };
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

    render(<StepChipRail onExpand={vi.fn()} />);

    const groupWrapper = screen.getByTestId(`chip-parallel-group-${group.id}`);
    expect(
      within(groupWrapper).getByTestId(
        "parallel-group-chip-executing-highlight"
      )
    ).toBeInTheDocument();
    expect(
      within(groupWrapper).queryByTestId("executing-chip-highlight")
    ).not.toBeInTheDocument();
  });
});

describe("empty step chips", () => {
  beforeEach(resetStores);
  it("identifies empty steps in their tooltips", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "" }, { type: "script", script: "" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<StepChipRail onExpand={vi.fn()} />);
    expect(
      document.querySelector('[data-workflow-chip-index="0"]')
    ).toHaveAttribute("title", expect.stringContaining("Empty prompt"));
    expect(
      document.querySelector('[data-workflow-chip-index="1"]')
    ).toHaveAttribute("title", expect.stringContaining("Empty script"));
  });
});

describe("StepChipRail navigation in read-only workflows", () => {
  let navigation: ReturnType<typeof stubOutputNavigation>;

  beforeEach(() => {
    cleanup();
    resetStores();
    useUiStore.getState().resetUi();
    useUiStore.setState({ loadedWorkflows: [], activeWorkflowId: null });
    useEditorStore.getState().resetEditor();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }, { prompt: "Two" }],
      finalStep: { prompt: "Final" },
    });
    appendFinalPassAttempt(0, 0);
    navigation = stubOutputNavigation();
  });

  afterEach(() => {
    cleanup();
    navigation.restore();
  });

  it.each(READ_ONLY_STATES)(
    "navigates in $name and selects only where allowed",
    ({ apply, selectable }) => {
      act(apply);
      render(<StepChipRail onExpand={vi.fn()} />);
      const list = screen.getByRole("listbox");

      expect(list.className).not.toContain("pointer-events-none");
      fireEvent.click(
        document.querySelector('[data-workflow-chip-index="1"]')!
      );

      const chip = document.querySelector('[data-workflow-chip-index="1"]')!;
      expect(chip).toHaveAttribute(
        "title",
        expect.stringContaining(
          selectable
            ? "click to edit, right-click for options"
            : "Click to show its output"
        )
      );

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        expect.anything()
      );
      expect(
        useEditorStore.getState().selectionTarget.kind ===
          FINAL_STEP_PHASES.QUEUE
      ).toBe(selectable);

      fireEvent.contextMenu(
        document.querySelector('[data-workflow-chip-index="0"]')!
      );
      expect(
        within(screen.getByRole("menu")).getByRole("menuitem", {
          name: "Delete",
        })
      ).toBeDisabled();
    }
  );

  it.each(READ_ONLY_STATES)(
    "scrolls to the final step in $name and selects only where allowed",
    ({ apply, selectable }) => {
      act(apply);
      render(<StepChipRail onExpand={vi.fn()} />);
      useEditorStore.getState().enterNewPromptMode();

      fireEvent.click(screen.getByRole("button", { name: "Final step" }));

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
        expect.anything()
      );
      expect(useEditorStore.getState().isFinalStepMode()).toBe(selectable);
    }
  );
});
