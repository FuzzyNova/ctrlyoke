import { useMemo } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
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
