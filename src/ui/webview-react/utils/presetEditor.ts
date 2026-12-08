/**
 * The step editor's `PRESET` target (stage 5 of
 * `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`): opening a preset's step in the
 * full editor, the banner and labels, and writing the edit back.
 */
import type { ConditionPreset, StepPreset } from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  STEP_PRESET_SAVE_TARGETS,
  STEP_PRESET_SAVE_TARGET_LABELS,
  USER_FEEDBACK_SEVERITY,
  type StepPresetSaveTarget,
} from "@root/types/DashboardConstants";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import { resolvablePresets } from "@utils/presetPickerOptions";
import { captureStepPreset } from "@root/types/StepPresetMaterializer";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { useEditorStore, type PresetEditorTarget } from "@store/editorStore";
import {
  selectOwnStepPresets,
  selectStepPresetScope,
  useSettingsStore,
} from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import type { WorkflowStep as WebviewWorkflowStep } from "@store/workflowStore";
import { buildEditorStep } from "@utils/editorStepBuilder";
import { notifyUser } from "@utils/notifyUser";
import { readStepPresetWriteContext } from "@hooks/useStepPresetWriteContext";
import { stepPresetTargetDisabledReason } from "@utils/saveStepPreset";
import { writeStepPresetLibraryEntry } from "@utils/stepPresetLibraryWrite";
import { saveWorkflowStepPreset } from "@utils/workflowStepPresetMutation";

/** "this workflow", "user library" or "workspace library". */
export function presetSourceLabel(source: StepPresetSaveTarget): string {
  return STEP_PRESET_SAVE_TARGET_LABELS[source].toLowerCase();
}

/** "Editing preset 'fix-tests' (user library)", the editor's banner. */
export function presetEditorBanner(target: PresetEditorTarget): string {
  return `Editing preset '${target.name}' (${presetSourceLabel(target.source)})`;
}

/**
 * The workflow's conditions with the ones a preset carries laid over them: a
 * name in both resolves to the carried one, the definition the preset keeps.
 */
export function mergePresetEditorConditions(
  workflowConditions: Record<string, ConditionPreset> | undefined,
  carried: Readonly<Record<string, ConditionPreset>> | undefined
): Record<string, ConditionPreset> | undefined {
  return carried
    ? { ...(workflowConditions ?? {}), ...carried }
    : workflowConditions;
}

/** The preset `target` names as it is stored now, or undefined once it is gone. */
export function readPresetEditorSource(
  target: PresetEditorTarget
): StepPreset | undefined {
  const settings = useSettingsStore.getState();
  const catalog =
    target.source === STEP_PRESET_SAVE_TARGETS.WORKFLOW
      ? selectOwnStepPresets(settings)
      : selectStepPresetScope(settings, target.source);
  return getDeclaredPreset(catalog, target.name);
}

/**
 * Save the edit of the open preset back to its source, then leave the target.
 *
 * The preset is re-read first so its description, params and `mcp` flag,
 * which the step editor does not show, survive an edit made meanwhile. A
 * preset that vanished meanwhile is reported and the edits stay in the
 * editor. Returns whether the edit was written.
 */
export function savePresetEditorEdit(): boolean {
  const editor = useEditorStore.getState();
  const target = editor.selectionTarget;
  if (target.kind !== EDITOR_TARGET_KINDS.PRESET || !editor.originalPreset) {
    return false;
  }
  if (!editor.hasContent()) return false;
  // A library save that settings cannot take would be refused or lost.
  if (
    stepPresetTargetDisabledReason(target.source, readStepPresetWriteContext())
  ) {
    return false;
  }

  const current = readPresetEditorSource(target);
  if (!current) {
    notifyUser(
      `Preset '${target.name}' no longer exists in ${presetSourceLabel(target.source)}. Your edits are kept in the editor.`,
      USER_FEEDBACK_SEVERITY.ERROR
    );
    return false;
  }

  const step = buildEditorStep(
    editor,
    editor.originalPreset.step as unknown as WebviewWorkflowStep
  );
  // A library or built-in preset the step now refers to is copied into the
  // preset's own `conditions`, never into the workflow; the workflow's and
  // the preset's own definitions of a name win over the library's.
  const settingsState = useSettingsStore.getState();
  const conditions = resolvablePresets(
    mergePresetEditorConditions(
      settingsState.workflowProperties.conditions,
      editor.originalPreset.conditions
    ),
    settingsConditionLibrary(settingsState.globalSettings.conditionPresets)
  );
  const preset = captureStepPreset(step, conditions, {
    description: current.description,
    params: current.params,
    mcp: current.mcp,
  });

  if (target.source === STEP_PRESET_SAVE_TARGETS.WORKFLOW) {
    saveWorkflowStepPreset(target.name, preset, { expectExisting: true });
  } else {
    writeStepPresetLibraryEntry(target.source, target.name, preset);
  }
  editor.cancelEdit();
  return true;
}

/**
 * Open a preset's step in the step editor. The settings drawer is an overlay
 * in both layouts, so it closes; on mobile the workflow properties and steps
 * overlays close too, since the editor sits behind them. Closing a mobile
 * overlay that is not open changes nothing, so no layout check is needed.
 */
export function openPresetInEditor(
  source: StepPresetSaveTarget,
  name: string,
  preset: StepPreset
): void {
  const ui = useUiStore.getState();
  ui.closeGlobalSettings();
  ui.closeMobileWorkflowProps();
  ui.closeMobileSteps();
  useEditorStore.getState().openPresetEditor(source, name, preset);
}
