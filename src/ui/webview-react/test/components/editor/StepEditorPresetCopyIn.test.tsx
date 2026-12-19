/**
 * Copy at save (decision 2 of `UNIFIED_PRESET_LIBRARY_PLAN.md`): a library or
 * built-in preset picked in a step only changes the editor, and every save
 * message carries the missing presets with the step. Cancel sends nothing.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@components/shared/HarnessIcon", () => ({
  HarnessIcon: () => null,
}));

import { StepEditor } from "@components/editor/StepEditor";
import type {
  ConditionPreset,
  WorktreePreset,
} from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  SETTING_PATHS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { stepPresetsPatchFields } from "@utils/stepSavePresets";

const postMessage = vi.fn();
const sent = (type: string) =>
  postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter((message) => message.type === type);

const lint: ConditionPreset = { usedAs: "any", script: "npm run lint" };
const merged: WorktreePreset = {
  mode: "managed",
  merge: true,
} as WorktreePreset;

function seed(
  workflow: { conditions?: Record<string, ConditionPreset> } = {},
  library: Record<string, ConditionPreset> = { lint }
) {
  useSettingsStore.setState({
    globalSettings: {
      ...useSettingsStore.getState().globalSettings,
      conditionPresets: library,
      worktreePresets: { merged },
    },
    workflowProperties: {
      ...useSettingsStore.getState().workflowProperties,
      conditions: workflow.conditions,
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

function pickScriptSource(name: string) {
  useEditorStore.setState({
    selectionTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    stepType: STEP_TYPES.SCRIPT,
    scriptCommand: "",
    scriptUse: name,
  });
}

describe("stepPresetsPatchFields", () => {
  it("copies a library preset the displayed definition lacks", () => {
    seed();
    expect(
      stepPresetsPatchFields([{ type: STEP_TYPES.SCRIPT, use: "lint" }])
    ).toEqual({ conditions: { lint } });
  });

  it("copies a built-in preset by its built-in definition", () => {
    seed({}, {});
    expect(
      stepPresetsPatchFields([
        { prompt: "p", endCondition: { use: "committed" } },
      ])
    ).toEqual({
      conditions: { committed: BUILT_IN_CONDITION_PRESETS.committed },
    });
  });

  it("sends nothing for a name the workflow defines, even a different one", () => {
    seed({ conditions: { lint: { usedAs: "any", script: "mine" } } });
    expect(
      stepPresetsPatchFields([{ type: STEP_TYPES.SCRIPT, use: "lint" }])
    ).toEqual({});
  });

  it("copies a library worktree preset an inline child refers to", () => {
    seed();
    expect(
      stepPresetsPatchFields([
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { prompt: "p", worktree: { use: "merged" } },
        },
      ])
    ).toEqual({ worktreePresets: { merged } });
  });
});

describe("StepEditor copy at save", () => {
  it("shows a picked library preset as resolved before it is saved", () => {
    seed();
    pickScriptSource("lint");
    render(<StepEditor />);
    expect(screen.queryByText(/isn.t defined in this workflow/)).toBeNull();
  });

  it("still warns for a name neither the workflow nor the library defines", () => {
    seed();
    pickScriptSource("nowhere");
    render(<StepEditor />);
    expect(
      screen.getByText(/isn.t defined in this workflow/)
    ).toBeInTheDocument();
  });

  it("Update sends the preset with the step in one message", () => {
    seed();
    pickScriptSource("lint");
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    const messages = sent(MESSAGE_TYPES.UPDATE_PROMPT);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ conditions: { lint } });
  });

  it("omits the patch when the workflow already defines the preset", () => {
    seed({ conditions: { lint } });
    pickScriptSource("lint");
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(sent(MESSAGE_TYPES.UPDATE_PROMPT)[0]).not.toHaveProperty(
      "conditions"
    );
  });

  it("an inline projection's own maps decide what is copied", () => {
    // The displayed definition is the projection; its own `lint` wins.
    seed({ conditions: { lint: { usedAs: "any", script: "inner" } } });
    pickScriptSource("lint");
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(sent(MESSAGE_TYPES.UPDATE_PROMPT)[0]).not.toHaveProperty(
      "conditions"
    );
  });

  it("Cancel sends nothing", () => {
    seed();
    pickScriptSource("lint");
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    for (const type of [
      MESSAGE_TYPES.UPDATE_PROMPT,
      MESSAGE_TYPES.EXECUTE_PROMPT,
      MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      MESSAGE_TYPES.UPDATE_STEPS,
    ]) {
      expect(sent(type)).toEqual([]);
    }
    expect(
      postMessage.mock.calls.some(([m]) => "conditions" in (m as object))
    ).toBe(false);
  });

  it("Append carries a picked built-in end condition", () => {
    seed({}, {});
    act(() => {
      useEditorStore.getState().setPromptText("do the work");
      useEditorStore.setState({
        properties: {
          ...useEditorStore.getState().properties,
          endCondition: { use: "committed" },
        } as never,
      });
    });
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: /^Append$/ }));

    expect(sent(MESSAGE_TYPES.EXECUTE_PROMPT)[0]).toMatchObject({
      conditions: { committed: BUILT_IN_CONDITION_PRESETS.committed },
    });
  });

  it("the final step's save carries the patch", () => {
    seed({}, {});
    useEditorStore.getState().selectFinalStep({
      prompt: "wrap up",
      endCondition: { use: "committed" },
    } as never);
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(sent(MESSAGE_TYPES.UPDATE_FINAL_PROMPT)[0]).toMatchObject({
      conditions: { committed: BUILT_IN_CONDITION_PRESETS.committed },
    });
  });

  it("a multi-select edit carries the patch", () => {
    seed({}, {});
    useWorkflowStore.setState({
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
      bulkPatch: { endCondition: { use: "committed" } } as never,
      isDirty: true,
    });
    render(<StepEditor isBulkMode canBulkUpdate />);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(sent(MESSAGE_TYPES.UPDATE_STEPS)[0]).toMatchObject({
      conditions: { committed: BUILT_IN_CONDITION_PRESETS.committed },
    });
  });
});

describe("StepEditor with a step preset open", () => {
  it("copies a picked library preset into the preset's own conditions, not the workflow", () => {
    seed();
    const preset = { step: { type: STEP_TYPES.SCRIPT, script: "x" } };
    useSettingsStore.setState({
      globalSettings: {
        ...useSettingsStore.getState().globalSettings,
        stepPresetLibrary: { user: { gate: preset }, workspace: {} },
      },
    });
    useEditorStore.getState().openPresetEditor("user", "gate", preset as never);
    render(<StepEditor />);
    act(() =>
      useEditorStore.setState({ scriptUse: "lint", scriptCommand: "" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const write = sent(MESSAGE_TYPES.UPDATE_GLOBAL_SETTING).find(
      (message) => message.path === `${SETTING_PATHS.STEP_PRESETS}.gate`
    );
    expect(write?.value).toMatchObject({ conditions: { lint } });
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ conditions: expect.anything() })
    );
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      EDITOR_TARGET_KINDS.NEW_PROMPT
    );
  });
});
