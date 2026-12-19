import { useUiStore } from "@store/uiStore";
import { useIsViewingDeletedWorkflow } from "@hooks/useIsViewingDeletedWorkflow";
import { useIsSystemGeneratedWorkflow } from "@hooks/useIsSystemGeneratedWorkflow";
import {
  useIsEditableRunModeFrame,
  useIsInlineProjectionReadOnly,
  useIsViewingRunModeFrame,
} from "@hooks/useIsViewingInlineProjection";

/**
 * Whether the workflow properties on screen cannot be edited. The single
 * source for `WorkflowPropertiesPanel`'s read-only state and for the footer
 * quick pickers' `Workflow` target, which edits the same properties.
 */
export function useIsWorkflowPropertiesReadOnly(): boolean {
  // A CLI-managed workflow is watched read-only.
  const isExternallyManaged = useUiStore(
    (s) =>
      s.loadedWorkflows.find((w) => w.id === s.activeWorkflowId)
        ?.externalOwner != null
  );
  // The lineage on screen was deleted while being viewed — nothing here has
  // anywhere left to write to.
  const isViewingDeletedWorkflow = useIsViewingDeletedWorkflow();
  // An internal system lineage (e.g. commit message generation) has every
  // property overridden by its owning feature on the next run.
  const isSystemGeneratedWorkflow = useIsSystemGeneratedWorkflow();
  // An inline workflow whose wrapper step has started.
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
