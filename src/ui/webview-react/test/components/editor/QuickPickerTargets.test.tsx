/**
 * The footer quick pickers' Prompt/Workflow target: which scope each picker
 * opens on, that the target is remembered (and shared by Harness and Model),
 * and that each target writes where it says it does.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessQuickPicker } from "@components/editor/HarnessQuickPicker";
import { HARNESS_WORKFLOW_TARGET_HINT } from "@components/editor/HarnessQuickPicker";
import { ModelQuickPicker } from "@components/editor/ModelQuickPicker";
import { AgentQuickPicker } from "@components/editor/AgentQuickPicker";
import { SkillsQuickPicker } from "@components/editor/SkillsQuickPicker";
import { ContextQuickPicker } from "@components/editor/ContextQuickPicker";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  FOOTER_PICKERS,
  HARNESS_IDS,
  INHERIT_DEFAULT_OPTION,
  MESSAGE_TYPES,
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_KEYS,
} from "@root/types/DashboardConstants";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";

const postMessage = vi.fn();

function row(value: string): HTMLElement | null {
  return document.querySelector(
    `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}="${value}"]`
  );
}

/** Click an option row, whether the row itself or its inner button is the target. */
function pick(value: string): void {
  const element = row(value);
  if (!element) throw new Error(`no option ${value}`);
  fireEvent.click(element.querySelector("button") ?? element);
}

function open(picker: (typeof FOOTER_PICKERS)[keyof typeof FOOTER_PICKERS]) {
  act(() => useUiStore.getState().setFooterOpenPicker(picker));
}

function lastMessageOfType(type: string): Record<string, unknown> | undefined {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter((message) => message.type === type)
    .slice(-1)[0];
}

const SCOPE_GROUP = (heading: string) =>
  screen.getByRole("group", { name: `${heading} scope` });

describe("footer quick picker targets", () => {
  beforeEach(() => {
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
    useUiStore.setState({
      quickPickerTargets: {},
      harnessWorkflowTargetHintDismissed: true,
      loadedWorkflows: [],
    });
    useWorkflowStore.setState({ undoWorkflowProperties: {} });
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
    useSettingsStore.getState().setModelOptions({
      [HARNESS_IDS.CLAUDE_CLI]: [
        { value: "sonnet", label: "Sonnet" },
        { value: "opus", label: "Opus" },
      ],
      [HARNESS_IDS.CODEX_CLI]: [{ value: "gpt-6", label: "GPT-6" }],
    });
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("opens Harness on the Workflow target, without an Inherit row", () => {
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.HARNESS);

    const scope = SCOPE_GROUP("Harness");
    expect(scope.querySelector('[aria-label="Workflow"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(row(INHERIT_DEFAULT_OPTION)).toBeNull();
  });

  it("writes a Workflow harness change to the workflow, with its model cascade and undo snapshot", () => {
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.HARNESS);
    pick(HARNESS_IDS.CODEX_CLI);

    const workflow = useSettingsStore.getState().workflowProperties;
    expect(workflow.harness).toBe(HARNESS_IDS.CODEX_CLI);
    expect(workflow.model).toBe("gpt-6");
    expect(workflow.additionalArgs).toBe("");
    expect(useWorkflowStore.getState().undoWorkflowProperties.harness).toBe(
      HARNESS_IDS.CODEX_CLI
    );
    expect(lastMessageOfType(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES)).toEqual(
      expect.objectContaining({
        properties: expect.objectContaining({ harness: HARNESS_IDS.CODEX_CLI }),
      })
    );
    // The prompt itself is untouched.
    expect(useEditorStore.getState().properties.harness).toBeUndefined();
  });

  it("writes a Prompt harness change to the prompt only", () => {
    useUiStore.setState({
      quickPickerTargets: {
        [QUICK_PICKER_TARGET_KEYS.HARNESS_MODEL]: QUICK_PICKER_TARGETS.PROMPT,
      },
    });
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.HARNESS);
    expect(row(INHERIT_DEFAULT_OPTION)).not.toBeNull();
    pick(HARNESS_IDS.CODEX_CLI);

    expect(useEditorStore.getState().properties.harness).toBe(
      HARNESS_IDS.CODEX_CLI
    );
    expect(useSettingsStore.getState().workflowProperties.harness).toBe(
      undefined
    );
    expect(lastMessageOfType(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES)).toBe(
      undefined
    );
  });

  it("flips Model with Harness and remembers the target across a remount", () => {
    const { unmount } = render(
      <>
        <HarnessQuickPicker isNarrow={false} showLabel={true} />
        <ModelQuickPicker isNarrow={false} showLabel={true} />
      </>
    );
    open(FOOTER_PICKERS.HARNESS);
    fireEvent.click(
      SCOPE_GROUP("Harness").querySelector('[aria-label="Prompt"]')!
    );
    open(FOOTER_PICKERS.MODEL);
    expect(
      SCOPE_GROUP("Model").querySelector('[aria-label="Prompt"]')
    ).toHaveAttribute("aria-pressed", "true");
    unmount();

    // A send or a switch between composing and editing remounts or resets
    // the editor; neither touches the remembered target.
    useEditorStore.getState().resetEditor();
    render(<ModelQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.MODEL);
    expect(
      SCOPE_GROUP("Model").querySelector('[aria-label="Prompt"]')
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("persists the remembered targets and the hint flag", () => {
    const persisted = useUiStore.persist
      .getOptions()
      .partialize?.(useUiStore.getState()) as Record<string, unknown>;
    expect(persisted).toHaveProperty("quickPickerTargets");
    expect(persisted).toHaveProperty("harnessWorkflowTargetHintDismissed");
  });

  it("writes a Workflow model without an Inherit row or a reset button", () => {
    useSettingsStore.getState().setWorkflowProperties({ model: "sonnet" });
    render(<ModelQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.MODEL);
    expect(row(INHERIT_DEFAULT_OPTION)).toBeNull();
    pick("opus");
    expect(useSettingsStore.getState().workflowProperties.model).toBe("opus");
    expect(useWorkflowStore.getState().undoWorkflowProperties.model).toBe(
      "opus"
    );

    // Resetting to the defaults lives in the Workflow Properties panel.
    open(FOOTER_PICKERS.MODEL);
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("keeps Agent's explicit None on the Workflow target", () => {
    useSettingsStore.getState().updateGlobalSetting("agent", "reviewer");
    render(<AgentQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.AGENT);
    expect(row(INHERIT_DEFAULT_OPTION)).toBeNull();
    pick("");
    expect(useSettingsStore.getState().workflowProperties.agent).toBe("");
  });

  it("writes Workflow skills as an array and None as []", () => {
    useSettingsStore
      .getState()
      .setAvailableSkills([{ name: "lint", description: "Lint" } as never]);
    render(<SkillsQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.SKILLS);
    expect(screen.queryByTestId("inherited-skills-label")).toBeNull();

    fireEvent.click(screen.getByText("lint").closest("button")!);
    expect(useSettingsStore.getState().workflowProperties.skills).toEqual([
      "lint",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^None/ }));
    expect(useSettingsStore.getState().workflowProperties.skills).toEqual([]);
  });

  it("fixes the target to Prompt in bulk edit", () => {
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
    });
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.HARNESS);
    expect(screen.queryByRole("group", { name: "Harness scope" })).toBeNull();
    expect(screen.getByText("Prompt")).toBeInTheDocument();
  });

  it("fixes the target to Prompt while the workflow properties are read-only", () => {
    useUiStore.setState({
      activeWorkflowId: "wf-1",
      loadedWorkflows: [{ id: "wf-1", externalOwner: { pid: 1 } } as never],
    });
    render(<AgentQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.AGENT);
    expect(screen.queryByRole("group", { name: "Agent scope" })).toBeNull();
    expect(row(INHERIT_DEFAULT_OPTION)).not.toBeNull();
  });

  it("shows Resume Session's scope as a fixed Prompt label", () => {
    render(<ContextQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.CONTEXT);
    expect(screen.getByText("Prompt")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Resume Session scope" })
    ).toBeNull();
  });

  it("shows the Workflow-target hint once and dismisses it for good on close", () => {
    useUiStore.setState({ harnessWorkflowTargetHintDismissed: false });
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    open(FOOTER_PICKERS.HARNESS);
    expect(screen.getByText(HARNESS_WORKFLOW_TARGET_HINT)).toBeInTheDocument();

    act(() => useUiStore.getState().setFooterOpenPicker(null));
    expect(useUiStore.getState().harnessWorkflowTargetHintDismissed).toBe(true);
    open(FOOTER_PICKERS.HARNESS);
    expect(screen.queryByText(HARNESS_WORKFLOW_TARGET_HINT)).toBeNull();
  });

  it("marks a workflow value on the trigger without styling it as a prompt override", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ harness: HARNESS_IDS.CODEX_CLI });
    render(<HarnessQuickPicker isNarrow={false} showLabel={true} />);
    expect(
      screen.getByTestId("footer-picker-workflow-badge")
    ).toBeInTheDocument();

    act(() =>
      useEditorStore.getState().setProperty("harness", HARNESS_IDS.CLAUDE_CLI)
    );
    expect(screen.queryByTestId("footer-picker-workflow-badge")).toBeNull();
  });
});
