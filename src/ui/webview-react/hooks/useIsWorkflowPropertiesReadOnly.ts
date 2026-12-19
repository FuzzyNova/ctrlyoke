import { useUiStore } from "@store/uiStore";
import { useIsViewingDeletedWorkflow } from "./useIsViewingDeletedWorkflow";
import { useIsSystemGeneratedWorkflow } from "./useIsSystemGeneratedWorkflow";
import {
  useIsInlineProjectionReadOnly,
  useIsViewingRunModeFrame,
  useIsEditableRunModeFrame,
} from "./useIsViewingInlineProjection";

/**
 * True when Workflow Properties renders read-only for the workflow on screen:
 * CLI-managed (watch mode), deleted while viewed, system-generated, an
 * inline workflow whose wrapper step has started, or a run-mode frame that
 * cannot be edited. The panel and the Inherit-row pencil's tooltip share it,
 * so the pencil never promises an edit the panel refuses.
 */
export function useIsWorkflowPropertiesReadOnly(): boolean {
  const isExternallyManaged = useUiStore(
    (s) =>
      s.loadedWorkflows.find((w) => w.id === s.activeWorkflowId)
        ?.externalOwner != null
  );
  const isViewingDeletedWorkflow = useIsViewingDeletedWorkflow();
  const isSystemGeneratedWorkflow = useIsSystemGeneratedWorkflow();
  const isInlineProjectionReadOnly = useIsInlineProjectionReadOnly();
  const isRunModeFrame = useIsViewingRunModeFrame();
  const isEditableRunModeFrame = useIsEditableRunModeFrame();
  return (
    isExternallyManaged ||
    isViewingDeletedWorkflow ||
    isSystemGeneratedWorkflow ||
    isInlineProjectionReadOnly ||
    (isRunModeFrame && !isEditableRunModeFrame)
  );
}
