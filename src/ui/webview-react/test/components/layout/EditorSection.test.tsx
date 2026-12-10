import React from "react";
import { fireEvent, render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { EditorSection } from "@components/layout/EditorSection";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSaveStepPresetStore } from "@store/saveStepPresetStore";
import {
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
  STEP_STATUS,
} from "@/types/messages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  PROMPT_PROPERTIES,
  RUNNER_IDS,
  STEP_COLOR_MODES,
  STEP_TYPES,
  HARNESS_IDS,
} from "@root/types/DashboardConstants";

const {
  attachmentTokenCount,
  countedText,
  promptFileAction,
  promptFileContent,
  isElementNarrow,
  headerWidth,
} = vi.hoisted(() => ({
  attachmentTokenCount: { value: 128 },
  countedText: { value: undefined as string | undefined },
  promptFileContent: { value: null as string | null },
  promptFileAction: {
    value: null as null | {
      icon: string;
      tooltip: string;
      disabled: boolean;
      onClick: () => void;
    },
  },
  isElementNarrow: { value: false },
  /** Overrides the width fed to useElementTier (e.g. a compact header). */
  headerWidth: { value: undefined as number | undefined },
}));

vi.mock("../../../components/editor/StepEditor", () => ({
  StepEditor: ({
    onPromptFileActionChange,
    onPromptFileContentChange,
    isExternallyManaged,
    externalReadOnlyLabel,
  }: {
    onPromptFileActionChange?: (action: typeof promptFileAction.value) => void;
    onPromptFileContentChange?: (content: string | null) => void;
    isExternallyManaged?: boolean;
    externalReadOnlyLabel?: string;
  }) => {
    React.useEffect(() => {
      onPromptFileActionChange?.(promptFileAction.value);
      return () => onPromptFileActionChange?.(null);
    }, [onPromptFileActionChange]);
    React.useEffect(() => {
      onPromptFileContentChange?.(promptFileContent.value);
    }, [onPromptFileContentChange]);
    return (
      <div
        data-testid="prompt-editor"
        data-locked={isExternallyManaged ? "true" : undefined}
        data-lock-label={externalReadOnlyLabel}
      />
    );
  },
}));

vi.mock("../../../components/shared", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../components/shared")>();
  return {
    ...actual,
    PanelBar: () => <div data-testid="panel-bar" />,
    IconToggleButton: ({
      active,
      onToggle,
      activeTooltip,
      inactiveTooltip,
    }: {
      active: boolean;
      onToggle: (next: boolean) => void;
      activeTooltip: string;
      inactiveTooltip: string;
    }) => (
      <button
        type="button"
        title={active ? activeTooltip : inactiveTooltip}
        aria-label={active ? activeTooltip : inactiveTooltip}
        aria-pressed={active}
        onClick={() => onToggle(!active)}
      />
    ),
  };
});

vi.mock("../../../hooks/useAttachmentTokenCount", () => ({
  useAttachmentTokenCount: (text: string) => {
    countedText.value = text;
    return attachmentTokenCount.value;
  },
}));

vi.mock("../../../hooks/useElementNarrow", () => ({
  useElementNarrow: () =>
    [React.createRef<HTMLElement>(), isElementNarrow.value] as const,
  // Feed the caller its own resolver a synthetic width rather than returning
  // a fixed tier, so the component's real thresholds stay under test. 500px
  // is narrow but not compact; 900px is wide.
  useElementTier: <Tier,>(resolveTier: (width: number) => Tier) =>
    [
      React.createRef<HTMLElement>(),
      resolveTier(headerWidth.value ?? (isElementNarrow.value ? 500 : 900)),
    ] as const,
}));

function resetStores() {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    editorCollapsed: false,
    loadedWorkflows: [],
    activeWorkflowId: null,
  });
}

describe("EditorSection", () => {
  beforeEach(() => {
    attachmentTokenCount.value = 128;
    countedText.value = undefined;
    promptFileAction.value = null;
    promptFileContent.value = null;
    isElementNarrow.value = false;
    headerWidth.value = undefined;
    resetStores();
  });

  it.each([
    ["prompt text", "file-symlink-file", "Convert to prompt file"],
    ["empty prompt", "file-symlink-file", "Write this prompt in a file"],
    ["prompt file", "go-to-file", "Open prompt file"],
  ])("renders the prompt-file action for %s", (_state, icon, tooltip) => {
    const onClick = vi.fn();
    promptFileAction.value = { icon, tooltip, disabled: false, onClick };

    render(<EditorSection />);

    const action = screen.getByRole("button", { name: tooltip });
    expect(action).toHaveAttribute("title", tooltip);
    expect(action.querySelector(`.codicon-${icon}`)).not.toBeNull();
    fireEvent.click(action);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("locks the composer while a run-mode frame the host keeps read-only shows a child run", () => {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: INLINE_FRAME_MODES.RUN,
          fileChild: true,
        },
      ],
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message:
          INLINE_PROJECTION_READ_ONLY_MESSAGES[
            INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
          ],
      },
    });

    render(<EditorSection />);

    const editor = screen.getByTestId("prompt-editor");
    expect(editor).toHaveAttribute("data-locked", "true");
    expect(editor).toHaveAttribute(
      "data-lock-label",
      INLINE_PROJECTION_UI_TEXT.RUN_MODE_READ_ONLY_LABEL
    );
  });

  it("leaves the composer open in a joined child's run-mode frame", () => {
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: INLINE_FRAME_MODES.RUN,
        },
      ],
      inlineProjectionReadOnly: null,
    });

    render(<EditorSection />);

    expect(screen.getByTestId("prompt-editor")).not.toHaveAttribute(
      "data-locked"
    );
  });

  it("leaves the composer editable in a definition-mode frame", () => {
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

    render(<EditorSection />);

    expect(screen.getByTestId("prompt-editor")).not.toHaveAttribute(
      "data-locked"
    );
  });

  it("collapses on a touch tap even when the browser drops the click", () => {
    render(<EditorSection />);

    const collapseButton = screen.getByRole("button", {
      name: "Collapse editor",
    });
    fireEvent.touchStart(collapseButton, {
      touches: [{ clientX: 5, clientY: 5 }],
    });
    fireEvent.touchEnd(collapseButton, {
      touches: [],
      changedTouches: [{ clientX: 5, clientY: 5 }],
    });

    expect(useUiStore.getState().editorCollapsed).toBe(true);
  });

  it("activates the collapse control from Space", async () => {
    const user = userEvent.setup();
    render(<EditorSection />);

    const collapseButton = screen.getByRole("button", {
      name: "Collapse editor",
    });
    collapseButton.focus();
    await user.keyboard(" ");

    expect(useUiStore.getState().editorCollapsed).toBe(true);
  });

  it("marks the whole header as non-selectable chrome", () => {
    render(<EditorSection />);

    const collapseButton = screen.getByRole("button", {
      name: "Collapse editor",
    });
    const header = collapseButton.parentElement;
    expect(header).toHaveClass("cy-no-select");
    expect(
      header?.contains(screen.getByRole("button", { name: "Set prompt name" }))
    ).toBe(true);
  });

  it("activates the step-name editor from Space", async () => {
    const user = userEvent.setup();
    render(<EditorSection />);

    const nameButton = screen.getByRole("button", { name: "Set prompt name" });
    nameButton.focus();
    await user.keyboard(" ");

    expect(screen.getByRole("textbox", { name: "Step name" })).toBeVisible();
  });

  it("hides the prompt-file action for script steps and CLI-managed workflows", () => {
    promptFileAction.value = {
      icon: "file-symlink-file",
      tooltip: "Convert to prompt file",
      disabled: false,
      onClick: vi.fn(),
    };
    useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);
    render(<EditorSection />);
    expect(
      screen.queryByRole("button", { name: "Convert to prompt file" })
    ).not.toBeInTheDocument();

    act(() => {
      useEditorStore.getState().setStepType(STEP_TYPES.PROMPT);
      useUiStore.setState({
        loadedWorkflows: [
          {
            id: "cli",
            externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
          } as never,
        ],
        activeWorkflowId: "cli",
      });
    });
    expect(
      screen.queryByRole("button", { name: "Convert to prompt file" })
    ).not.toBeInTheDocument();
  });

  it("defaults new steps to enabled and lets the user disable them", () => {
    render(<EditorSection />);

    // When enabled, button offers to disable; aria-pressed=false (not disabled)
    const toggleButton = screen.getByRole("button", { name: "Disable step" });
    expect(toggleButton).toHaveAttribute("aria-pressed", "false");
    expect(toggleButton).toHaveClass("text-description-fg");

    fireEvent.click(toggleButton);

    expect(useEditorStore.getState().stepEnabled).toBe(false);
    // After disabling, button offers to enable; aria-pressed=true (disabled is active)
    const enableButton = screen.getByRole("button", { name: "Enable step" });
    expect(enableButton).toHaveAttribute("aria-pressed", "true");
    expect(enableButton).toHaveClass("text-warning-fg");
  });

  it("switches between step types from the header's step-type picker", async () => {
    render(<EditorSection />);

    const picker = screen.getByRole("button", { name: "Step type: Prompt" });
    expect(picker).toHaveAttribute("aria-expanded", "false");
    // Wide header: the type's name sits beside its icon.
    expect(picker).toHaveTextContent("Prompt");

    await act(async () => {
      fireEvent.click(picker);
    });
    expect(picker).toHaveAttribute("aria-expanded", "true");
    for (const label of ["Prompt", "Script", "Workflow"]) {
      expect(
        screen.getByRole("button", { name: new RegExp(`^${label}`) })
      ).toBeInTheDocument();
    }

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Script/ }));
    });

    expect(useEditorStore.getState().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(
      screen.getByRole("button", { name: "Step type: Script" })
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("shows only the step type's icon on a narrow header", () => {
    isElementNarrow.value = true;
    render(<EditorSection />);

    const picker = screen.getByRole("button", { name: "Step type: Prompt" });
    expect(picker).not.toHaveTextContent("Prompt");
  });

  it("disables the step-type picker for a CLI-managed workflow", () => {
    useUiStore.setState({
      loadedWorkflows: [
        {
          id: "cli",
          externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
        } as never,
      ],
      activeWorkflowId: "cli",
    });
    render(<EditorSection />);

    expect(
      screen.getByRole("button", { name: "Step type: Prompt" })
    ).toBeDisabled();
  });

  it("offers Workflow as a step type, derived from the stored kind", async () => {
    promptFileAction.value = {
      icon: "file-symlink-file",
      tooltip: "Convert to prompt file",
      disabled: false,
      onClick: vi.fn(),
    };
    render(<EditorSection />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Step type: Prompt" })
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Workflow/ }));
    });

    expect(useEditorStore.getState().stepType).toBe(STEP_TYPES.WORKFLOW);
    expect(
      screen.getByRole("button", { name: "Step type: Workflow" })
    ).toBeInTheDocument();
    expect(screen.getByTestId("editor-mode")).toHaveTextContent(
      "New Workflow Step"
    );
    // Prompt-only header chrome stays out of Workflow mode.
    expect(
      screen.queryByRole("button", { name: "Convert to prompt file" })
    ).not.toBeInTheDocument();
  });

  it("hides the execution-mode picker for a file child and for an inline workflow", () => {
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    });
    const { unmount } = render(<EditorSection />);
    expect(
      screen.queryByRole("button", { name: "Execution mode" })
    ).not.toBeInTheDocument();
    unmount();

    // An inline workflow's prompts are edited in its projection.
    useEditorStore.getState().resetEditor();
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "Implement the lane" },
    });
    render(<EditorSection />);
    expect(
      screen.queryByRole("button", { name: "Execution mode" })
    ).not.toBeInTheDocument();
  });

  it("labels an existing workflow step and its final-step form", () => {
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    });
    const { unmount } = render(<EditorSection />);
    expect(screen.getByTestId("editor-mode")).toHaveTextContent(
      "Editing: Workflow Step"
    );
    unmount();

    useEditorStore.getState().selectFinalStep({
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    });
    render(<EditorSection />);
    expect(screen.getByTestId("editor-mode")).toHaveTextContent(
      "Editing: Final Workflow Step"
    );
  });

  it("loads the disabled state when editing an existing disabled step", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Disabled step", enabled: false }],
    });

    const step = useWorkflowStore.getState().steps[0];
    useEditorStore.getState().enterEditMode(0, step);

    render(<EditorSection />);

    // When disabled, button offers to enable; aria-pressed=true (disabled is active)
    const toggleButton = screen.getByRole("button", { name: "Enable step" });
    expect(toggleButton).toHaveAttribute("aria-pressed", "true");
    expect(toggleButton).toHaveClass("text-warning-fg");
    expect(screen.getByText("Editing: Prompt 1 of 1")).toBeInTheDocument();
  });

  it("uses the shared magnitude formatter for large token counts", () => {
    attachmentTokenCount.value = 1_234_567;

    render(<EditorSection />);

    expect(screen.getByText("1.2M tokens")).toBeInTheDocument();
  });

  it("counts tokens from the prompt text when no prompt file has resolved", () => {
    useEditorStore.getState().setPromptText("Review @src/app.ts");

    render(<EditorSection />);

    expect(countedText.value).toBe("Review @src/app.ts");
  });

  it("counts a file-reference prompt's resolved content instead of its path", () => {
    useEditorStore
      .getState()
      .setPromptText(".ctrlyoke/prompts/review.prompt.md");
    promptFileContent.value = "Review @src/app.ts and @src/util.ts";

    render(<EditorSection />);

    expect(countedText.value).toBe("Review @src/app.ts and @src/util.ts");
  });

  it("abbreviates the token label to 'tks' at narrow width", () => {
    isElementNarrow.value = true;

    render(<EditorSection />);

    expect(screen.getByText("128 tks")).toBeInTheDocument();
    expect(screen.queryByText("128 tokens")).not.toBeInTheDocument();
  });

  it("shows a dimmed inherited icon for the execution mode picker by default", () => {
    render(<EditorSection />);

    // Global default execution mode is interactive (see settingsStore defaults)
    const picker = screen.getByRole("button", { name: "Execution mode" });
    expect(picker).toHaveAttribute("aria-pressed", "false");
    expect(picker).toHaveClass("text-description-fg");
    expect(picker.querySelector(".codicon-debug-console")).not.toBeNull();
  });

  it("lets the user override the execution mode from the header picker", async () => {
    render(<EditorSection />);

    const picker = screen.getByRole("button", { name: "Execution mode" });
    await act(async () => {
      fireEvent.click(picker);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Headless/ }));
    });

    expect(useEditorStore.getState().properties.executionMode).toBe("headless");
    expect(picker).toHaveAttribute("aria-pressed", "true");
    expect(picker).toHaveClass("text-widget-highlight-fg");
    expect(picker.querySelector(".codicon-terminal")).not.toBeNull();
  });

  it("lets both step types override the header step color", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.HARNESS);
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.COPILOT_CLI);
    render(<EditorSection />);

    const color = screen.getByLabelText("Step color");
    expect(color).toHaveValue("#59a4f9");

    fireEvent.change(color, { target: { value: "#123456" } });
    fireEvent.blur(color);
    expect(useEditorStore.getState().properties.color).toBe("#123456");

    act(() => {
      useEditorStore.getState().setProperty(PROMPT_PROPERTIES.COLOR, undefined);
      useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);
    });
    expect(screen.getByLabelText("Step color")).toHaveValue("#808080");
  });

  it("hides the header step color quick picker when step colors are off", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.NONE);
    render(<EditorSection />);

    expect(screen.queryByLabelText("Step color")).not.toBeInTheDocument();
  });

  it("shows the reply banner with a truncated session ID and full ID title", () => {
    const sessionId = "3f2a9c1e-1234-4567-89ab-cdef01234567";
    useEditorStore.getState().startReplyToStep({
      properties: { ...useEditorStore.getState().properties },
      sessionId,
      harness: HARNESS_IDS.CLAUDE_CLI,
      sourceLabel: "Step 3",
    });

    render(<EditorSection />);

    expect(
      screen.getByRole("status", {
        name: `Replying to Claude Code session ${sessionId} (Step 3)`,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Replying to Claude Code session", { exact: false })
    ).toBeInTheDocument();
    expect(screen.getByText("3f2a9c1e…")).toHaveAttribute("title", sessionId);
    expect(screen.getByText("(Step 3)")).toBeInTheDocument();
  });

  it("hides the reply banner without reply context and while editing", () => {
    const sessionId = "3f2a9c1e-1234-4567-89ab-cdef01234567";
    useEditorStore.getState().startReplyToStep({
      properties: { ...useEditorStore.getState().properties },
      sessionId,
      harness: HARNESS_IDS.CLAUDE_CLI,
      sourceLabel: "Step 3",
    });
    useEditorStore.getState().cancelReplyToStep();
    const { unmount } = render(<EditorSection />);
    expect(screen.queryByRole("status", { name: /Replying to/ })).toBeNull();
    unmount();

    useEditorStore.getState().startReplyToStep({
      properties: { ...useEditorStore.getState().properties },
      sessionId,
      harness: HARNESS_IDS.CLAUDE_CLI,
      sourceLabel: "Step 3",
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Existing step" }],
    });
    const step = useWorkflowStore.getState().steps[0];
    useEditorStore.getState().enterEditMode(0, step);

    render(<EditorSection />);
    expect(screen.queryByRole("status", { name: /Replying to/ })).toBeNull();
  });

  it("hides the reply banner for script drafts and restores it for prompt drafts", () => {
    const sessionId = "3f2a9c1e-1234-4567-89ab-cdef01234567";
    useEditorStore.getState().startReplyToStep({
      properties: { ...useEditorStore.getState().properties },
      sessionId,
      harness: HARNESS_IDS.CLAUDE_CLI,
      sourceLabel: "Step 3",
    });

    render(<EditorSection />);
    expect(
      screen.getByRole("status", { name: /Replying to/ })
    ).toBeInTheDocument();

    act(() => useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT));
    expect(screen.queryByRole("status", { name: /Replying to/ })).toBeNull();
    expect(useEditorStore.getState().replyContext?.sessionId).toBe(sessionId);

    act(() => useEditorStore.getState().setStepType(STEP_TYPES.PROMPT));
    expect(
      screen.getByRole("status", { name: /Replying to/ })
    ).toBeInTheDocument();
  });

  it("Cancel restores the draft properties and clears the reply banner", () => {
    const store = useEditorStore.getState();
    store.setProperty(PROMPT_PROPERTIES.MODEL, "draft-model");
    store.startReplyToStep({
      properties: {
        ...store.properties,
        model: "reply-model",
        sessionId: "3f2a9c1e-1234-4567-89ab-cdef01234567",
      },
      sessionId: "3f2a9c1e-1234-4567-89ab-cdef01234567",
      harness: HARNESS_IDS.CLAUDE_CLI,
      sourceLabel: "Step 3",
    });

    render(<EditorSection />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));

    expect(useEditorStore.getState().replyContext).toBeNull();
    expect(useEditorStore.getState().properties.model).toBe("draft-model");
    expect(useEditorStore.getState().properties.sessionId).toBe("");
    expect(screen.queryByRole("status", { name: /Replying to/ })).toBeNull();
  });

  it("shows an enabled placeholder as a chip and keeps it on save until cleared", () => {
    useSettingsStore.setState({
      workflowProperties: { vars: { runLint: "false" } },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Lint", enabled: "{{runLint}}" as unknown as boolean }],
    });
    useEditorStore
      .getState()
      .enterEditMode(0, useWorkflowStore.getState().steps[0]);

    render(<EditorSection />);

    const chip = screen.getByRole("group", {
      name: "Enabled uses variable {{runLint}}",
    });
    expect(chip).toHaveTextContent("{{runLint}}→false");
    expect(screen.queryByRole("button", { name: /able step$/ })).toBeNull();
    expect(useEditorStore.getState().getPromptProperties().enabled).toBe(
      "{{runLint}}"
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Clear {{runLint}} from Enabled" })
    );
    expect(useEditorStore.getState().stepEnabled).toBe(true);
    expect(screen.getByRole("button", { name: "Disable step" })).toBeVisible();
  });

  describe("Delete button", () => {
    const postMessage = (
      window as unknown as { vscodeApi: { postMessage: Mock } }
    ).vscodeApi.postMessage;

    function openStep(index: number) {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [{ prompt: "One" }, { prompt: "Two" }],
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: "queue", index },
          useWorkflowStore.getState().steps[index]
        );
    }

    it("is not shown for a new prompt", () => {
      render(<EditorSection />);
      expect(screen.queryByRole("button", { name: "Delete step" })).toBeNull();
    });

    it("is not shown while a preset is open", () => {
      useEditorStore
        .getState()
        .openPresetEditor("user", "fix-tests", { step: { prompt: "Fix" } });
      render(<EditorSection />);
      expect(screen.queryByRole("button", { name: "Delete step" })).toBeNull();
    });

    it("asks, then deletes the open step and returns to a new prompt", () => {
      postMessage.mockClear();
      useSettingsStore
        .getState()
        .updateGlobalSetting("confirmDeleteOperations", true);
      openStep(1);
      render(<EditorSection />);

      fireEvent.click(screen.getByRole("button", { name: "Delete step" }));
      expect(
        screen.getByText("Are you sure you want to delete step 2?")
      ).toBeInTheDocument();
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
      );

      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.DELETE_PROMPT,
          indices: [1],
        })
      );
      expect(useEditorStore.getState().selectionTarget.kind).toBe(
        EDITOR_TARGET_KINDS.NEW_PROMPT
      );
    });

    it("deletes at once when delete confirmation is off", () => {
      postMessage.mockClear();
      useSettingsStore
        .getState()
        .updateGlobalSetting("confirmDeleteOperations", false);
      openStep(0);
      render(<EditorSection />);

      fireEvent.click(screen.getByRole("button", { name: "Delete step" }));
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.DELETE_PROMPT,
          indices: [0],
        })
      );
    });

    it("is disabled while the step is running", () => {
      openStep(0);
      act(() =>
        useWorkflowStore.setState({
          steps: useWorkflowStore
            .getState()
            .steps.map((step, i) =>
              i === 0 ? { ...step, status: STEP_STATUS.RUNNING } : step
            ),
        })
      );
      render(<EditorSection />);
      const button = screen.getByRole("button", { name: "Delete step" });
      expect(button).toBeDisabled();
      expect(button).not.toHaveClass("text-error-fg");
      expect(button).toHaveAttribute(
        "title",
        "Cannot delete a step that is currently running"
      );
    });

    it("is drawn in the error color while enabled, like the menu row", () => {
      openStep(0);
      render(<EditorSection />);
      expect(screen.getByRole("button", { name: "Delete step" })).toHaveClass(
        "text-error-fg"
      );
    });
  });

  describe("Save as preset button", () => {
    it("is disabled for an empty draft", () => {
      render(<EditorSection />);
      const button = screen.getByRole("button", { name: "Save as preset" });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(useSaveStepPresetStore.getState().step).toBeNull();
    });

    it("saves what the editor shows, unsaved edits included", () => {
      useSaveStepPresetStore.getState().close();
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [{ prompt: "Saved text", name: "Saved" }],
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: "queue", index: 0 },
          useWorkflowStore.getState().steps[0]
        );
      act(() => useEditorStore.getState().setPromptText("Edited, not saved"));
      render(<EditorSection />);
      const button = screen.getByRole("button", { name: "Save as preset" });
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(useSaveStepPresetStore.getState().step).toMatchObject({
        prompt: "Edited, not saved",
        name: "Saved",
      });
      useSaveStepPresetStore.getState().close();
    });

    it("saves a new draft as typed", () => {
      useSaveStepPresetStore.getState().close();
      act(() => useEditorStore.getState().setPromptText("Brand new"));
      render(<EditorSection />);
      fireEvent.click(screen.getByRole("button", { name: "Save as preset" }));
      expect(useSaveStepPresetStore.getState().step).toMatchObject({
        prompt: "Brand new",
      });
      useSaveStepPresetStore.getState().close();
    });
  });

  describe("compact header", () => {
    const COMPACT_WIDTH = 400;

    function openQueueStep() {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [{ prompt: "One" }],
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: "queue", index: 0 },
          useWorkflowStore.getState().steps[0]
        );
    }

    it("folds Save as preset, the prompt-file action and Delete into one Step actions menu", () => {
      headerWidth.value = COMPACT_WIDTH;
      useSettingsStore
        .getState()
        .updateGlobalSetting("confirmDeleteOperations", true);
      promptFileAction.value = {
        icon: "file-symlink-file",
        tooltip: "Convert to prompt file",
        disabled: false,
        onClick: vi.fn(),
      };
      openQueueStep();
      render(<EditorSection />);

      expect(screen.queryByRole("button", { name: "Delete step" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Save as preset" })
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Step actions" }));

      const items = screen.getAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Save as preset",
        "Convert to prompt file",
        "Delete step",
      ]);
      // Delete sits below a divider, apart from the other actions.
      expect(screen.getByRole("separator")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("menuitem", { name: "Delete step" }));
      expect(
        screen.getByText("Are you sure you want to delete step 1?")
      ).toBeInTheDocument();
    });

    it("keeps a lone action as a plain icon", () => {
      headerWidth.value = COMPACT_WIDTH;
      act(() => useEditorStore.getState().setPromptText("Draft"));
      render(<EditorSection />);

      expect(screen.queryByRole("button", { name: "Step actions" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Save as preset" })
      ).toBeEnabled();
    });

    it("updates menu actions when the selected step starts running", () => {
      headerWidth.value = COMPACT_WIDTH;
      openQueueStep();
      render(<EditorSection />);

      fireEvent.click(screen.getByRole("button", { name: "Step actions" }));
      expect(
        screen.getByRole("menuitem", { name: "Delete step" })
      ).toBeEnabled();

      act(() =>
        useWorkflowStore.getState().setStepStatus(0, STEP_STATUS.RUNNING)
      );

      expect(
        screen.getByRole("menuitem", { name: "Delete step" })
      ).toBeDisabled();
      expect(
        screen.getByRole("menuitem", { name: "Delete step" })
      ).toHaveAttribute(
        "title",
        "Cannot delete a step that is currently running"
      );
    });
  });

  describe("minimal header", () => {
    const MINIMAL_WIDTH = 250;
    const postMessage = (
      window as unknown as { vscodeApi: { postMessage: Mock } }
    ).vscodeApi.postMessage;

    function openMenu() {
      fireEvent.click(screen.getByRole("button", { name: "Editor actions" }));
      return screen.getByRole("menu");
    }

    it("folds execution mode and .gitignore into the menu ahead of the step actions", () => {
      headerWidth.value = MINIMAL_WIDTH;
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [{ prompt: "One" }],
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: "queue", index: 0 },
          useWorkflowStore.getState().steps[0]
        );
      render(<EditorSection />);

      expect(
        screen.queryByRole("button", { name: "Execution mode" })
      ).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: "Respect .gitignore for completions",
        })
      ).toBeNull();

      const menu = openMenu();
      const rows = Array.from(
        menu.querySelectorAll<HTMLElement>(
          '[role^="menuitem"], [role="separator"]'
        )
      ).map((row) =>
        row.getAttribute("role") === "separator"
          ? "---"
          : row.textContent?.trim()
      );
      expect(rows).toEqual([
        "Execution modeInherit (Interactive)",
        "Respect .gitignore for completions",
        "---",
        "Save as preset",
        "---",
        "Delete step",
      ]);
    });

    it("sets the execution mode from a submenu with the current choice checked", () => {
      headerWidth.value = MINIMAL_WIDTH;
      render(<EditorSection />);

      openMenu();
      fireEvent.click(
        screen.getByRole("menuitem", { name: /^Execution mode/ })
      );
      expect(
        screen.getByRole("menuitemradio", { name: "Inherit (Interactive)" })
      ).toHaveAttribute("aria-checked", "true");
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Headless" }));

      expect(useEditorStore.getState().properties.executionMode).toBe(
        "headless"
      );
    });

    it("toggles .gitignore from a checked menu row", () => {
      headerWidth.value = MINIMAL_WIDTH;
      postMessage.mockClear();
      render(<EditorSection />);

      openMenu();
      const row = screen.getByRole("menuitemcheckbox", {
        name: "Respect .gitignore for completions",
      });
      expect(row).toHaveAttribute("aria-checked", "true");
      fireEvent.click(row);

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          path: "ui.respectGitignoreForCompletions",
          value: false,
        })
      );
    });
  });

  describe("linked step", () => {
    it("shows the linked banner for a linked step and none for an ordinary one", () => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [
          {
            prompt: "Add a CHANGELOG entry.",
            presetLink: { preset: "changelog", fingerprint: "f" },
          } as never,
          { prompt: "Plain" },
        ],
      });
      const { rerender } = render(<EditorSection />);
      act(() =>
        useEditorStore
          .getState()
          .selectPrompt(
            { kind: "queue", index: 1 },
            useWorkflowStore.getState().steps[1]
          )
      );
      rerender(<EditorSection />);
      expect(screen.queryByText(/Linked to preset/)).toBeNull();
      act(() =>
        useEditorStore
          .getState()
          .selectPrompt(
            { kind: "queue", index: 0 },
            useWorkflowStore.getState().steps[0]
          )
      );
      rerender(<EditorSection />);
      expect(
        screen.getByText("Linked to preset 'changelog'")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Unlink" })
      ).toBeInTheDocument();
    });
  });

  describe("preset target", () => {
    const preset = { step: { name: "Fix", prompt: "Fix the tests" } };

    it("shows the banner and the preset's name as the mode, and hides Save as preset", () => {
      useEditorStore.getState().openPresetEditor("user", "fix-tests", preset);
      render(<EditorSection />);

      expect(
        screen.getByText("Editing preset 'fix-tests' (user library)")
      ).toBeInTheDocument();
      expect(screen.getByTestId("editor-mode")).toHaveTextContent(
        "Editing preset: fix-tests"
      );
      expect(
        screen.queryByRole("button", { name: "Save as preset" })
      ).toBeNull();
    });

    it("shows no banner for an ordinary step or draft", () => {
      render(<EditorSection />);
      expect(screen.queryByText(/Editing preset/)).toBeNull();
    });

    it("does not lock a library preset's editor for a read-only workflow", () => {
      useUiStore.setState({
        loadedWorkflows: [
          {
            id: "w1",
            externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
          } as never,
        ],
        activeWorkflowId: "w1",
      });
      useEditorStore.getState().openPresetEditor("user", "fix-tests", preset);
      const { rerender } = render(<EditorSection />);
      expect(screen.getByTestId("prompt-editor")).not.toHaveAttribute(
        "data-locked"
      );

      // The workflow's own preset is written to that workflow, so it locks.
      act(() =>
        useEditorStore
          .getState()
          .openPresetEditor("workflow", "fix-tests", preset)
      );
      rerender(<EditorSection />);
      expect(screen.getByTestId("prompt-editor")).toHaveAttribute(
        "data-locked",
        "true"
      );
    });
  });
});
