import { useMemo } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { resolvablePresets } from "@utils/presetPickerOptions";
import { mergePresetEditorConditions } from "@utils/presetEditor";

type ConditionCatalog = Record<string, ConditionPreset>;

/**
 * The condition presets the step editor offers and resolves: the displayed
 * workflow's `conditions`, plus the ones a step preset carries while that
 * preset is open in the editor. A name in both resolves to the preset's
 * carried one, because that is the definition the preset is saved with.
 * `undefined` when neither has any, as `workflowProperties.conditions` is.
 */
export function useEditorConditionCatalog(): ConditionCatalog | undefined {
  const workflowConditions = useSettingsStore(
    (s) => s.workflowProperties.conditions
  );
  const carried = useEditorStore((s) => s.originalPreset?.conditions);
  return useMemo(
    () => mergePresetEditorConditions(workflowConditions, carried),
    [workflowConditions, carried]
  );
}

/**
 * What a reference in the step editor resolves against until the step is
 * saved: {@link useEditorConditionCatalog} with the settings library and
 * built-ins under it. Picking one of those only changes the editor; saving
 * copies it into the workflow (or, for a step preset, into its carried
 * `conditions`), so the editor treats it as resolved meanwhile. The
 * workflow's own name always wins.
 */
export function useEditorResolvableConditions(): ConditionCatalog {
  const own = useEditorConditionCatalog();
  const libraryPresets = useSettingsStore(
    (s) => s.globalSettings.conditionPresets
  );
  return useMemo(
    () => resolvablePresets(own, settingsConditionLibrary(libraryPresets)),
    [own, libraryPresets]
  );
}
