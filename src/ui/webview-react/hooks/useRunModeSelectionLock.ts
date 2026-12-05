import { useMemo } from "react";
import {
  FINAL_STEP_PHASES,
  INLINE_PROJECTION_UI_TEXT,
  STEP_STATUS,
} from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { getStepCapabilities } from "../utils/stepCapabilities";
import { useIsEditableRunModeFrame } from "./useIsViewingInlineProjection";
import { useStepCapabilityContext } from "./useBulkSelectionGates";

const NO_INDICES: readonly number[] = [];

/**
 * The reason the step editor is read-only for the selected step in a joined
 * child's run-mode frame, or null when it is not locked (phase 4 design §8.3).
 *
 * A finished top-level run lets the author edit an executed step and rewinds
 * to it; a child refuses a rewind (Q4), so there the executed steps are
 * read-only and only pending steps (and the composer) edit. Executed-ness is
 * the rule the step list already uses, `getStepCapabilities`, not a second
 * one: a step locked for every edit is locked here.
 */
export function useRunModeSelectionLock(): string | null {
  const editable = useIsEditableRunModeFrame();
  const selection = useEditorStore((s) => s.selectionTarget);
  const steps = useWorkflowStore((s) => s.steps);
  const finalStepStatus = useWorkflowStore((s) => s.finalStepStatus);
  const indices = useMemo(
    () =>
      selection.kind === FINAL_STEP_PHASES.QUEUE
        ? [selection.index]
        : NO_INDICES,
    [selection]
  );
  const context = useStepCapabilityContext(indices);
  if (!editable) return null;
  if (selection.kind === FINAL_STEP_PHASES.QUEUE) {
    const step = steps[selection.index];
    if (!step) return null;
    return getStepCapabilities(step, selection.index, context).canToggleEnabled
      ? null
      : INLINE_PROJECTION_UI_TEXT.RUN_MODE_EXECUTED_STEP_LABEL;
  }
  if (selection.kind === FINAL_STEP_PHASES.FINAL_STEP) {
    return finalStepStatus != null && finalStepStatus !== STEP_STATUS.PENDING
      ? INLINE_PROJECTION_UI_TEXT.RUN_MODE_EXECUTED_STEP_LABEL
      : null;
  }
  return null;
}
