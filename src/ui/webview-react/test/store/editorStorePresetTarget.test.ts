import { beforeEach, describe, expect, it } from "vitest";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  STEP_PRESET_SAVE_TARGETS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import {
  editorTargetKey,
  selectionTargetKey,
  useEditorStore,
} from "@store/editorStore";
import { useUiStore } from "@store/uiStore";

const store = () => useEditorStore.getState();

const fixTests: StepPreset = {
  description: "Fix them",
  step: {
    name: "Fix tests",
    prompt: "Run the tests and fix them",
    model: "m1",
  },
};
const lint: StepPreset = {
  step: { type: STEP_TYPES.SCRIPT, script: "npm run lint" },
};

beforeEach(() => {
  store().resetEditor();
  useUiStore.getState().setEditorCollapsed(false);
});

describe("PRESET editor target", () => {
  it("keys a preset by source and name, so two sources never share edits", () => {
    const user = {
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: STEP_PRESET_SAVE_TARGETS.USER,
      name: "fix-tests",
    } as const;
    const workflow = { ...user, source: STEP_PRESET_SAVE_TARGETS.WORKFLOW };
    expect(selectionTargetKey(user)).toBe("preset:user:fix-tests");
    expect(selectionTargetKey(workflow)).toBe("preset:workflow:fix-tests");
    expect(editorTargetKey(user, [])).toBe("preset:user:fix-tests");
  });

  it("opens the preset's step as an edit, without a queue index", () => {
    store().openPresetEditor("user", "fix-tests", fixTests);

    expect(store().selectionTarget).toEqual({
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: "user",
      name: "fix-tests",
    });
    expect(store().isEditMode()).toBe(true);
    expect(store().isFinalStepMode()).toBe(false);
    expect(store().selectedPromptIndex).toBeNull();
    expect(store().originalPromptData).toBeNull();
    expect(store().originalPreset).toBe(fixTests);
    expect(store().promptText).toBe("Run the tests and fix them");
    expect(store().promptName).toBe("Fix tests");
    expect(store().properties.model).toBe("m1");
    expect(store().isDirty).toBe(false);
  });

  it("loads a script preset in script mode", () => {
    store().openPresetEditor("workspace", "lint", lint);
    expect(store().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(store().scriptCommand).toBe("npm run lint");
  });

  it("keeps the new-step draft and returns to it on cancel", () => {
    store().setPromptText("half-written draft");
    store().openPresetEditor("user", "fix-tests", fixTests);
    store().setPromptText("edited preset text");

    store().cancelEdit();

    expect(store().selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
    expect(store().promptText).toBe("half-written draft");
    expect(store().originalPreset).toBeNull();
    // Cancel discards the preset's cached edit too.
    expect(store().pendingEdits).toEqual({});
  });

  it("caches the preset's edits when a queue step is selected, and restores them", () => {
    store().openPresetEditor("user", "fix-tests", fixTests);
    store().setPromptText("unsaved preset edit");

    store().enterEditMode(0, { prompt: "queue step" });
    expect(store().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
    expect(store().originalPreset).toBeNull();
    expect(store().promptText).toBe("queue step");
    expect(store().pendingEdits["preset:user:fix-tests"]?.promptText).toBe(
      "unsaved preset edit"
    );

    store().openPresetEditor("user", "fix-tests", fixTests);
    expect(store().promptText).toBe("unsaved preset edit");
    expect(store().isDirty).toBe(true);
    expect(store().originalPreset).toBe(fixTests);
    // Opening it brought the queue step's own edit back into the cache.
    expect(store().pendingEdits["queue:0"]?.promptText).toBe("queue step");
  });

  it("deselect leaves the preset for the draft and caches its edits", () => {
    store().setPromptText("draft");
    store().openPresetEditor("user", "fix-tests", fixTests);
    store().setPromptText("edit");

    store().deselect();

    expect(store().selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
    expect(store().promptText).toBe("draft");
    expect(store().originalPreset).toBeNull();
    expect(store().pendingEdits["preset:user:fix-tests"]?.promptText).toBe(
      "edit"
    );
  });

  it("opening a second preset caches the first", () => {
    store().openPresetEditor("user", "fix-tests", fixTests);
    store().setPromptText("first edit");
    store().openPresetEditor("workspace", "lint", lint);

    expect(store().scriptCommand).toBe("npm run lint");
    expect(store().pendingEdits["preset:user:fix-tests"]?.promptText).toBe(
      "first edit"
    );
    store().cancelEdit();
    expect(store().selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
  });

  it("resetEditor leaves the target and drops the preset", () => {
    store().openPresetEditor("user", "fix-tests", fixTests);
    store().resetEditor();
    expect(store().selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
    expect(store().originalPreset).toBeNull();
  });
});
