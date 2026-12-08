/**
 * The presets a step save copies into the workflow (decision 2 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`, "In a step (copy at save)"). Picking a
 * library or built-in preset in a step only changes the editor; each save
 * message carries the missing presets as a `PresetsPatch`, which the host
 * writes with the step in one mutation. Cancel sends nothing, so nothing is
 * left behind.
 *
 * The target is the displayed definition's own maps
 * (`workflowProperties`): the workflow's, or an inline projection's.
 */
import type { WorkflowStep } from "@root/types/CtrlYokeTypes";
import type {
  PresetsPatch,
  PresetsPatchTarget,
} from "@root/types/PresetsPatch";
import { presetPatchForSteps } from "@root/types/PresetPatchForStep";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import { settingsWorktreeLibrary } from "@root/types/SettingsDefaultWorktree";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import type { WorkflowStep as WebviewWorkflowStep } from "@store/workflowStore";
import { buildEditorStep } from "@utils/editorStepBuilder";

/** The library and built-in presets a step can refer to. */
function libraryMaps(): PresetsPatchTarget {
  const { globalSettings } = useSettingsStore.getState();
  return {
    conditions: settingsConditionLibrary(globalSettings.conditionPresets),
    worktreePresets: settingsWorktreeLibrary(globalSettings.worktreePresets),
  };
}

/** The preset maps the displayed definition defines itself. */
function definitionMaps(): PresetsPatchTarget {
  const { workflowProperties } = useSettingsStore.getState();
  return {
    conditions: workflowProperties.conditions,
    worktreePresets: workflowProperties.worktreePresets,
  };
}

/**
 * The patch fields to spread into a save message for `steps`: the library or
 * built-in presets they refer to that the displayed definition lacks, or `{}`
 * when none are needed.
 */
export function stepPresetsPatchFields(
  steps: readonly (object | undefined | null)[]
): PresetsPatch {
  return (
    presetPatchForSteps(
      steps as readonly (WorkflowStep | undefined | null)[],
      definitionMaps(),
      libraryMaps()
    ) ?? {}
  );
}

/**
 * {@link stepPresetsPatchFields} for the step the editor shows now, built as a
 * save builds it (`existing` is the saved step being edited, if any).
 */
export function editorStepPresetsPatchFields(
  existing?: WebviewWorkflowStep
): PresetsPatch {
  return stepPresetsPatchFields([
    buildEditorStep(useEditorStore.getState(), existing),
  ]);
}
