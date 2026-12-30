import { useMemo } from "react";
import { STEP_PRESET_SAVE_TARGETS } from "@root/types/DashboardConstants";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { linkedNodeOf, linkedPresetName } from "@root/types/StepPresetLinks";
import { isUnresolvedPresetLink } from "@root/types/CtrlYokeTypes";
import { selectOwnStepPresets, useSettingsStore } from "@store/settingsStore";
import { openPresetInEditor } from "@utils/presetEditor";
import { useActiveWorkflowExternalOwner } from "./useActiveWorkflowExternalOwner";
import { useIsStepListBlocked } from "./useIsStepListBlocked";

export interface LinkedPresetInfo {
  /** The step preset the step is linked to. */
  name: string;
  /** The reference could not resolve; there is no preset to edit. */
  unresolved: boolean;
  /** The displayed workflow still defines the preset, so it can be edited. */
  canEdit: boolean;
  editPreset: () => void;
}

/**
 * What a step row and its context menu show for a linked step (decisions 6, 8
 * and 11 of `STEP_PRESET_REFERENCES_PLAN.md`): the preset it stands for and
 * **Edit preset**, which opens the preset in the editor's `PRESET` target.
 * Undefined for an ordinary step. A started step still names its preset (its
 * `_runtime.presetLink`); editing the preset then no longer changes the step.
 */
export function useLinkedPreset(step: unknown): LinkedPresetInfo | undefined {
  const ownPresets = useSettingsStore(selectOwnStepPresets);
  const name = linkedPresetName(step);
  // A lane wrapper carries the marker on its inline root.
  const unresolved = isUnresolvedPresetLink(linkedNodeOf(step)?.presetLink);
  const preset = name ? getDeclaredPreset(ownPresets, name) : undefined;
  // Editing the preset writes to the displayed workflow.
  const isStepListBlocked = useIsStepListBlocked();
  const isExternallyManaged = useActiveWorkflowExternalOwner() !== undefined;
  const canEdit =
    preset !== undefined &&
    !unresolved &&
    !isStepListBlocked &&
    !isExternallyManaged;
  return useMemo(() => {
    if (!name) return undefined;
    return {
      name,
      unresolved,
      canEdit,
      editPreset: () => {
        if (preset) {
          openPresetInEditor(STEP_PRESET_SAVE_TARGETS.WORKFLOW, name, preset);
        }
      },
    };
  }, [name, unresolved, canEdit, preset]);
}

/**
 * The linked preset of `step` that **Edit preset…** can open now, read from the
 * store when the menu is built (a menu is not a component, so it cannot use
 * {@link useLinkedPreset}). Undefined for an ordinary step, an unresolved
 * reference, or a preset the displayed workflow no longer defines.
 */
export function getEditableLinkedPreset(
  step: unknown
): { name: string; open: () => void } | undefined {
  const name = linkedPresetName(step);
  if (!name) return undefined;
  if (isUnresolvedPresetLink(linkedNodeOf(step)?.presetLink)) {
    return undefined;
  }
  const preset = getDeclaredPreset(
    selectOwnStepPresets(useSettingsStore.getState()),
    name
  );
  if (!preset) return undefined;
  return {
    name,
    open: () =>
      openPresetInEditor(STEP_PRESET_SAVE_TARGETS.WORKFLOW, name, preset),
  };
}
