import { useMemo } from "react";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { PresetsPatch } from "@root/types/PresetsPatch";
import {
  useSettingsStore,
  type WorkflowProperties,
} from "@store/settingsStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { defaultModelForHarness } from "@utils/harnessChangeCascade";
import { isEditableRunModeState } from "@utils/viewAddress";
import {
  clearedWorkflowPropertyKeys,
  postWorkflowDefinitionMutation,
} from "@utils/workflowMutation";
import type { HarnessId } from "@/types/messages";

/**
 * Workflow-property writes shared by `WorkflowPropertiesPanel` and the footer
 * quick pickers' `Workflow` target, so both update the store, the undo
 * snapshot and the extension the same way.
 */
export interface WorkflowPropertyUpdater {
  /** Write one workflow property (optimistic store update, undo sync, post). */
  updateWorkflowProperty: <K extends keyof WorkflowProperties>(
    key: K,
    value: WorkflowProperties[K]
  ) => void;
  /**
   * Write several workflow properties in one mutation. An `undefined` member
   * clears that key, so it falls back to the parent's or the global value.
   * `containingPresets` copies presets into the containing workflow's map
   * (inline projections only).
   */
  updateWorkflowProperties: (
    updates: Partial<WorkflowProperties>,
    containingPresets?: PresetsPatch
  ) => void;
  /**
   * Switch the workflow harness, moving its model and additional args to the
   * new harness's settings defaults in the same write.
   */
  setWorkflowHarness: (harness: string) => void;
}

/**
 * A joined child run's settings writes record their authored inverse on the
 * host, so the client-side undo snapshot is skipped there.
 */
function syncUndoSnapshot(containingPresetsChanged: boolean): void {
  if (isEditableRunModeState(useUiStore.getState())) return;
  const settings = useSettingsStore.getState();
  useWorkflowStore
    .getState()
    .setUndoWorkflowProperties(
      settings.workflowProperties,
      containingPresetsChanged ? settings.containingWorktreePresets : undefined
    );
}

/** The workflow-property changes that accompany a harness selection. */
export function buildWorkflowHarnessCascade(
  harness: string
): Partial<WorkflowProperties> {
  const settings = useSettingsStore.getState();
  const updates: Partial<WorkflowProperties> = { harness };
  const defaultModel = defaultModelForHarness(
    harness,
    settings.globalSettings.harnessDefaultModels,
    settings.getModelsForHarness(harness as HarnessId)
  );
  if (defaultModel !== undefined) updates.model = defaultModel;
  // The empty string (not undefined) survives JSON serialization, so the
  // extension receives the clear instruction.
  updates.additionalArgs =
    settings.globalSettings.harnessDefaultAdditionalArgs[harness] ?? "";
  return updates;
}

export function useWorkflowPropertyUpdater(): WorkflowPropertyUpdater {
  const vscode = useVsCodeApi();
  return useMemo(() => {
    const updateWorkflowProperties: WorkflowPropertyUpdater["updateWorkflowProperties"] =
      (updates, containingPresets) => {
        const settingsStore = useSettingsStore.getState();
        for (const [property, value] of Object.entries(updates)) {
          settingsStore.updateWorkflowProperty(
            property as keyof WorkflowProperties,
            value as WorkflowProperties[keyof WorkflowProperties]
          );
        }
        const inheritedLayer = settingsStore.inheritedWorkflowProperties;
        if (containingPresets?.worktreePresets && inheritedLayer) {
          settingsStore.setInheritedWorkflowProperties(inheritedLayer, {
            ...settingsStore.containingWorktreePresets,
            ...containingPresets.worktreePresets,
          });
        }
        syncUndoSnapshot(!!containingPresets?.worktreePresets);
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
          properties: updates,
          // JSON drops `undefined` members, so a patch that only clears
          // properties would arrive empty and be skipped outright.
          clearedProperties: clearedWorkflowPropertyKeys(updates),
          ...(containingPresets ?? {}),
        });
      };

    const updateWorkflowProperty: WorkflowPropertyUpdater["updateWorkflowProperty"] =
      (key, value) => {
        useSettingsStore.getState().updateWorkflowProperty(key, value);
        syncUndoSnapshot(false);
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
          property: key,
          value,
        });
      };

    return {
      updateWorkflowProperty,
      updateWorkflowProperties,
      setWorkflowHarness: (harness) =>
        updateWorkflowProperties(buildWorkflowHarnessCascade(harness)),
    };
  }, [vscode]);
}
