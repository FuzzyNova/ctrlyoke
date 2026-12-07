import { useMemo } from "react";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import type { StepPresetWriteContext } from "@utils/saveStepPreset";

/** Whether the displayed workflow is locked by an external run. */
export function isActiveWorkflowReadOnly(
  ui: ReturnType<typeof useUiStore.getState>
): boolean {
  return ui.loadedWorkflows.some(
    (workflow) =>
      workflow.id === ui.activeWorkflowId && !!workflow.externalOwner
  );
}

/** The write context read from the stores now (for non-React callers). */
export function readStepPresetWriteContext(): StepPresetWriteContext {
  const settings = useSettingsStore.getState();
  return {
    workflowReadOnly: isActiveWorkflowReadOnly(useUiStore.getState()),
    globalSettingsReadOnly: settings.globalSettingsReadOnly,
    workspaceLayerSharedWithUser:
      settings.fullGlobalSettings?.workspaceLayerSharedWithUser === true,
  };
}

/** The write context, kept current for a component. */
export function useStepPresetWriteContext(): StepPresetWriteContext {
  const workflowReadOnly = useUiStore(isActiveWorkflowReadOnly);
  const globalSettingsReadOnly = useSettingsStore(
    (s) => s.globalSettingsReadOnly
  );
  const workspaceLayerSharedWithUser = useSettingsStore(
    (s) => s.fullGlobalSettings?.workspaceLayerSharedWithUser === true
  );
  return useMemo(
    () => ({
      workflowReadOnly,
      globalSettingsReadOnly,
      workspaceLayerSharedWithUser,
    }),
    [workflowReadOnly, globalSettingsReadOnly, workspaceLayerSharedWithUser]
  );
}
