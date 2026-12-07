import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saveWorkflowStepPreset = vi.hoisted(() => vi.fn());
vi.mock("@utils/workflowStepPresetMutation", () => ({
  saveWorkflowStepPreset,
}));
const notifyUser = vi.hoisted(() => vi.fn());
vi.mock("@utils/notifyUser", () => ({ notifyUser }));

import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
  SETTING_PATHS,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  mergePresetEditorConditions,
  openPresetInEditor,
  presetEditorBanner,
  presetSourceLabel,
  savePresetEditorEdit,
} from "@utils/presetEditor";

const postMessage = vi.fn();
const fixTests: StepPreset = {
  description: "Fix them",
  params: { branch: { description: "Branch" } },
  mcp: false,
  step: { name: "Fix {branch}", prompt: "Fix tests on {branch}" },
};
const gated: StepPreset = {
  conditions: {
    green: { script: "npm test", onFail: "retry" } as never,
  },
  step: {
    prompt: "Make it green",
    endCondition: { use: "green" },
  } as never,
};

function seedLibrary(user: Record<string, StepPreset>, workflow = {}) {
  useSettingsStore.setState({
    globalSettings: {
      ...useSettingsStore.getState().globalSettings,
      stepPresetLibrary: { user, workspace: {} },
    },
    workflowProperties: {
      ...useSettingsStore.getState().workflowProperties,
      stepPresets: workflow,
    },
  });
}

beforeEach(() => {
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
  saveWorkflowStepPreset.mockClear();
  notifyUser.mockClear();
  useEditorStore.getState().resetEditor();
  useUiStore.getState().setEditorCollapsed(false);
});
afterEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState());
  useUiStore.setState({
    globalSettingsOpen: false,
    mobileStepsOpen: false,
    mobileWorkflowPropsOpen: false,
  });
});

describe("labels", () => {
  it("names each source and builds the banner from them", () => {
    expect(presetSourceLabel("workflow")).toBe("this workflow");
    expect(presetSourceLabel("user")).toBe("user library");
    expect(presetSourceLabel("workspace")).toBe("workspace library");
    expect(
      presetEditorBanner({
        kind: EDITOR_TARGET_KINDS.PRESET,
        source: "user",
        name: "fix-tests",
      })
    ).toBe("Editing preset 'fix-tests' (user library)");
  });
});

describe("mergePresetEditorConditions", () => {
  it("lets a carried condition win over the workflow's of the same name", () => {
    const merged = mergePresetEditorConditions(
      { a: { script: "wf" } as never, b: { script: "wf-b" } as never },
      { a: { script: "carried" } as never }
    );
    expect(merged).toEqual({
      a: { script: "carried" },
      b: { script: "wf-b" },
    });
  });
  it("returns the workflow's own map when nothing is carried", () => {
    const own = { a: { script: "wf" } as never };
    expect(mergePresetEditorConditions(own, undefined)).toBe(own);
  });
});

describe("openPresetInEditor", () => {
  it("opens the preset and closes the settings drawer and mobile overlays", () => {
    useUiStore.setState({
      globalSettingsOpen: true,
      mobileStepsOpen: true,
      mobileWorkflowPropsOpen: true,
    });
    openPresetInEditor("user", "fix-tests", fixTests);

    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
    expect(useUiStore.getState().mobileStepsOpen).toBe(false);
    expect(useUiStore.getState().mobileWorkflowPropsOpen).toBe(false);
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: "user",
      name: "fix-tests",
    });
    expect(useEditorStore.getState().promptText).toBe("Fix tests on {branch}");
  });

  it("expands a collapsed editor", () => {
    useUiStore.getState().setEditorCollapsed(true);
    openPresetInEditor("user", "fix-tests", fixTests);
    expect(useUiStore.getState().editorCollapsed).toBe(false);
  });
});

describe("savePresetEditorEdit", () => {
  it("writes a library preset as one entry, keeping description, params and mcp", () => {
    seedLibrary({ "fix-tests": fixTests });
    openPresetInEditor("user", "fix-tests", fixTests);
    useEditorStore.getState().setPromptText("Fix everything on {branch}");

    expect(savePresetEditorEdit()).toBe(true);

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      path: `${SETTING_PATHS.STEP_PRESETS}.fix-tests`,
      value: {
        description: "Fix them",
        params: { branch: { description: "Branch" } },
        mcp: false,
        step: { name: "Fix {branch}", prompt: "Fix everything on {branch}" },
      },
      scope: "user",
    });
    // Leaving the target, as Cancel does.
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      EDITOR_TARGET_KINDS.NEW_PROMPT
    );
    expect(saveWorkflowStepPreset).not.toHaveBeenCalled();
  });

  it("re-reads the preset so a description changed meanwhile survives", () => {
    seedLibrary({ "fix-tests": fixTests });
    openPresetInEditor("user", "fix-tests", fixTests);
    seedLibrary({
      "fix-tests": { ...fixTests, description: "Changed on the settings page" },
    });
    useEditorStore.getState().setPromptText("new text");

    savePresetEditorEdit();

    expect(postMessage.mock.calls[0][0].value.description).toBe(
      "Changed on the settings page"
    );
  });

  it("writes a workflow preset through the workflow message, expecting it to exist", () => {
    seedLibrary({}, { gated });
    openPresetInEditor("workflow", "gated", gated);
    useEditorStore.getState().setPromptText("Make it very green");

    expect(savePresetEditorEdit()).toBe(true);

    expect(postMessage).not.toHaveBeenCalled();
    expect(saveWorkflowStepPreset).toHaveBeenCalledTimes(1);
    const [name, preset, options] = saveWorkflowStepPreset.mock.calls[0];
    expect(name).toBe("gated");
    expect(options).toEqual({ expectExisting: true });
    // The carried condition the step still references is carried again.
    expect(preset).toMatchObject({
      conditions: { green: { script: "npm test" } },
      step: {
        prompt: "Make it very green",
        endCondition: { use: "green" },
      },
    });
  });

  it("carries a workflow condition the edited step now references", () => {
    seedLibrary({ "fix-tests": fixTests });
    useSettingsStore.setState({
      workflowProperties: {
        ...useSettingsStore.getState().workflowProperties,
        conditions: { lint: { script: "npm run lint" } as never },
      },
    });
    openPresetInEditor("user", "fix-tests", fixTests);
    useEditorStore.getState().setEndCondition({ use: "lint" } as never);

    savePresetEditorEdit();

    expect(postMessage.mock.calls[0][0].value).toMatchObject({
      conditions: { lint: { script: "npm run lint" } },
      step: { endCondition: { use: "lint" } },
    });
  });

  it("reports a preset that vanished and keeps the edits", () => {
    seedLibrary({ "fix-tests": fixTests });
    openPresetInEditor("user", "fix-tests", fixTests);
    useEditorStore.getState().setPromptText("my edit");
    seedLibrary({});

    expect(savePresetEditorEdit()).toBe(false);

    expect(postMessage).not.toHaveBeenCalled();
    expect(notifyUser).toHaveBeenCalledWith(
      expect.stringContaining("'fix-tests' no longer exists in user library"),
      USER_FEEDBACK_SEVERITY.ERROR
    );
    const editor = useEditorStore.getState();
    expect(editor.selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.PRESET);
    expect(editor.promptText).toBe("my edit");
  });

  it("does nothing outside a preset", () => {
    expect(savePresetEditorEdit()).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("persists what Update would: changed and cleared fields", () => {
    const rich: StepPreset = {
      step: {
        prompt: "Do it",
        color: "red",
        sandbox: true,
        sandboxMode: "workspace-write",
        additionalArgs: "--foo",
        secrets: ["OLD"],
        endCondition: { script: "npm test" },
      } as never,
    };
    seedLibrary({ rich });
    openPresetInEditor("user", "rich", rich);
    const editor = useEditorStore.getState();
    editor.setProperty("secrets", ["NEW"]);
    editor.setProperty("color", undefined);
    editor.setProperty("sandbox", undefined);
    editor.setProperty("sandboxMode", undefined);
    editor.setProperty("additionalArgs", "");
    editor.setProperty("endCondition", { script: "" } as never);
    editor.setStepEnabled(false);

    expect(savePresetEditorEdit()).toBe(true);

    const step = postMessage.mock.calls[0][0].value.step;
    expect(step).toEqual({ prompt: "Do it", secrets: ["NEW"], enabled: false });
  });

  it("removes secrets cleared in the editor", () => {
    const withSecrets: StepPreset = {
      step: { prompt: "Do it", secrets: ["OLD"] } as never,
    };
    seedLibrary({ s: withSecrets });
    openPresetInEditor("user", "s", withSecrets);
    useEditorStore.getState().setProperty("secrets", undefined);
    savePresetEditorEdit();
    expect(postMessage.mock.calls[0][0].value.step).toEqual({
      prompt: "Do it",
    });
  });

  describe("read-only settings", () => {
    it("refuses a library save when settings are read-only", () => {
      seedLibrary({ "fix-tests": fixTests });
      openPresetInEditor("user", "fix-tests", fixTests);
      useSettingsStore.setState({ globalSettingsReadOnly: true });
      expect(savePresetEditorEdit()).toBe(false);
      expect(postMessage).not.toHaveBeenCalled();
      expect(useEditorStore.getState().selectionTarget.kind).toBe(
        EDITOR_TARGET_KINDS.PRESET
      );
    });

    it("refuses a workspace save while the workspace layer is shared with the user", () => {
      seedLibrary({});
      openPresetInEditor("workspace", "w", fixTests);
      useSettingsStore.setState({
        fullGlobalSettings: {
          workspaceLayerSharedWithUser: true,
        } as never,
      });
      expect(savePresetEditorEdit()).toBe(false);
      expect(postMessage).not.toHaveBeenCalled();
    });

    it("still saves a workflow preset when only settings are read-only", () => {
      seedLibrary({}, { gated });
      openPresetInEditor("workflow", "gated", gated);
      useSettingsStore.setState({ globalSettingsReadOnly: true });
      expect(savePresetEditorEdit()).toBe(true);
      expect(saveWorkflowStepPreset).toHaveBeenCalledTimes(1);
    });
  });
});
