import { useIsViewingDeletedWorkflow } from "./useIsViewingDeletedWorkflow";
import { useIsSystemGeneratedWorkflow } from "./useIsSystemGeneratedWorkflow";
import {
  useIsInlineProjectionReadOnly,
  useIsViewingRunModeFrame,
} from "./useIsViewingInlineProjection";

/**
 * True when nothing in the step list may be selected or edited: a deleted or
 * system-generated lineage, or an inline workflow whose wrapper step has
 * started in its parent run. The list still scrolls and navigates.
 *
 * A run-mode frame shows a child run and is never blocked, even when the host
 * keeps it read-only: its steps stay selectable.
 */
export function useIsStepListBlocked(): boolean {
  const isViewingDeletedWorkflow = useIsViewingDeletedWorkflow();
  const isSystemGeneratedWorkflow = useIsSystemGeneratedWorkflow();
  const isInlineProjectionReadOnly = useIsInlineProjectionReadOnly();
  const isRunModeFrame = useIsViewingRunModeFrame();
  return (
    isViewingDeletedWorkflow ||
    isSystemGeneratedWorkflow ||
    (isInlineProjectionReadOnly && !isRunModeFrame)
  );
}
