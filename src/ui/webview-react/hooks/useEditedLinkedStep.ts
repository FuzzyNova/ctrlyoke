import { useMemo } from "react";
import {
  getLinkedStepEditState,
  LINKED_STEP_EDIT_KINDS,
  type LinkedStepEditState,
} from "@root/types/LinkedStepEditing";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";

export interface EditedLinkedStep {
  readonly state: LinkedStepEditState;
  /** The saved step the editor has open. */
  readonly step: Record<string, unknown>;
  /** The preset content is read-only (a pending step that follows its preset). */
  readonly contentLocked: boolean;
}

/**
 * How the step the editor has open relates to a step preset, or null for an
 * ordinary step, a new prompt, a preset target or a multi-selection. The step
 * is read from the workflow store, never from the editor's draft: the marker
 * belongs to the saved step.
 */
export function useEditedLinkedStep(): EditedLinkedStep | null {
  const selectionTarget = useEditorStore((s) => s.selectionTarget);
  const multiSelection = useEditorStore((s) => s.multiSelection);
  const queueStep = useWorkflowStore((s) =>
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? s.steps[selectionTarget.index]
      : undefined
  );
  const finalStep = useWorkflowStore((s) =>
    selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
      ? s.finalStep
      : undefined
  );
  const step = multiSelection ? undefined : (queueStep ?? finalStep);
  return useMemo(() => {
    const state = getLinkedStepEditState(step);
    return state
      ? {
          state,
          step: step as unknown as Record<string, unknown>,
          contentLocked: state.kind === LINKED_STEP_EDIT_KINDS.LINKED,
        }
      : null;
  }, [step]);
}
