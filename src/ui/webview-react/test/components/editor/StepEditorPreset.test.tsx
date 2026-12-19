/**
 * StepEditor with a step preset open (the `PRESET` editor target): Save writes
 * the step back to the preset, and none of the queue actions are offered.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@components/shared/HarnessIcon", () => ({
  HarnessIcon: () => null,
}));

import { StepEditor } from "@components/editor/StepEditor";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
  SETTING_PATHS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";

const postMessage = vi.fn();
/** The settings writes the editor posted, ignoring its other traffic. */
const settingWrites = () =>
  postMessage.mock.calls
    .map(([message]) => message)
    .filter((m) => m.type === MESSAGE_TYPES.UPDATE_GLOBAL_SETTING);

const fixTests: StepPreset = {
  description: "Fix them",
  step: { name: "Fix tests", prompt: "Run the tests and fix them" },
};

function seed(source: "user" | "workflow", preset: StepPreset) {
  useSettingsStore.setState({
    globalSettings: {
      ...useSettingsStore.getState().globalSettings,
      stepPresetLibrary: {
        user: source === "user" ? { "fix-tests": preset } : {},
        workspace: {},
      },
    },
    workflowProperties: {
      ...useSettingsStore.getState().workflowProperties,
      stepPresets: source === "workflow" ? { "fix-tests": preset } : {},
    },
  });
}

beforeEach(() => {
  useEditorStore.getState().resetEditor();
  useWorkflowStore.getState().resetWorkflow();
  useUiStore.setState({
    displayedViewAddress: null,
    activeWorkflowId: null,
    toastQueue: [],
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});
afterEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState());
});

describe("StepEditor with a preset open", () => {
  it("offers Save and Cancel, and no Send, Append, Update or Delete", () => {
    seed("user", fixTests);
    useEditorStore.getState().openPresetEditor("user", "fix-tests", fixTests);
    render(<StepEditor />);

    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    for (const name of ["Run", "Append", "Update", "Delete", "Disable"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("Save writes the library preset as one entry and returns to the draft", () => {
    seed("user", fixTests);
    useEditorStore.getState().setPromptText("my draft");
    useEditorStore.getState().openPresetEditor("user", "fix-tests", fixTests);
    render(<StepEditor />);
    act(() => useEditorStore.getState().setPromptText("Fix every failure"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(settingWrites()).toEqual([
      {
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: `${SETTING_PATHS.STEP_PRESETS}.fix-tests`,
        value: {
          description: "Fix them",
          step: { name: "Fix tests", prompt: "Fix every failure" },
        },
        scope: "user",
      },
    ]);
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      EDITOR_TARGET_KINDS.NEW_PROMPT
    );
    expect(useEditorStore.getState().promptText).toBe("my draft");
  });

  it("Save writes a workflow preset through the workflow message", () => {
    seed("workflow", fixTests);
    useEditorStore
      .getState()
      .openPresetEditor("workflow", "fix-tests", fixTests);
    render(<StepEditor />);
    act(() => useEditorStore.getState().setPromptText("Fix it"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const sent = postMessage.mock.calls
      .map(([message]) => message)
      .filter((m) => m.type === MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      name: "fix-tests",
      expectExisting: true,
      preset: {
        description: "Fix them",
        step: { name: "Fix tests", prompt: "Fix it" },
      },
    });
  });

  it("saves a script preset with its command", () => {
    const lint: StepPreset = {
      step: { type: STEP_TYPES.SCRIPT, script: "npm run lint" },
    };
    seed("user", lint);
    useEditorStore.getState().openPresetEditor("user", "fix-tests", lint);
    render(<StepEditor />);
    act(() => useEditorStore.getState().setScriptCommand("npm run lint:fix"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(settingWrites()[0].value.step).toMatchObject({
      type: STEP_TYPES.SCRIPT,
      script: "npm run lint:fix",
    });
  });

  it("never sends a run, queue or workflow edit, whatever the Ctrl+Enter shortcut does", () => {
    seed("user", fixTests);
    useEditorStore.getState().openPresetEditor("user", "fix-tests", fixTests);
    render(<StepEditor />);
    const content = document.querySelector(".cm-content") as HTMLElement;

    fireEvent.keyDown(content, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(content, { key: "Enter", ctrlKey: true, shiftKey: true });

    const types = postMessage.mock.calls.map(([message]) => message.type);
    expect(types).not.toContain(MESSAGE_TYPES.EXECUTE_PROMPT);
    expect(types).not.toContain(MESSAGE_TYPES.UPDATE_PROMPT);
  });

  it("disables converting the prompt to a file", () => {
    seed("user", fixTests);
    useEditorStore.getState().openPresetEditor("user", "fix-tests", fixTests);
    const onAction = vi.fn();
    render(<StepEditor onPromptFileActionChange={onAction} />);

    const action = onAction.mock.calls[onAction.mock.calls.length - 1]?.[0];
    expect(action).toMatchObject({ disabled: true });
    act(() => action.onClick());
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE })
    );
  });

  it("Cancel discards the edit and writes nothing", () => {
    seed("user", fixTests);
    useEditorStore.getState().openPresetEditor("user", "fix-tests", fixTests);
    render(<StepEditor />);
    act(() => useEditorStore.getState().setPromptText("changed"));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(settingWrites()).toEqual([]);
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      EDITOR_TARGET_KINDS.NEW_PROMPT
    );
  });
});
