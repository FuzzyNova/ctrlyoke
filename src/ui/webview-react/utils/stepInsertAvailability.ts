import { EXECUTION_STATES, type ExecutionState } from "../types/messages";

export interface StepInsertAvailabilityOptions {
  isExternallyManaged: boolean;
  externalReadOnlyLabel?: string;
  /** False while the workflow is cancelling or its lineage is read-only. */
  canPasteStep: boolean;
  executionState: ExecutionState;
}

export interface StepInsertAvailability {
  disabled: boolean;
  disabledTitle?: string;
}

/**
 * Whether a step can be put into the queue from a context menu, and why not.
 * The single source for **Paste Step**, **Add step** and **Insert step after**,
 * which are refused for the same reasons: the three of them end in the same
 * `INSERT_WORKFLOW_STEP` write.
 */
export function getStepInsertAvailability({
  isExternallyManaged,
  externalReadOnlyLabel,
  canPasteStep,
  executionState,
}: StepInsertAvailabilityOptions): StepInsertAvailability {
  const disabledTitle = isExternallyManaged
    ? (externalReadOnlyLabel ?? "Read-only — external workflow")
    : executionState === EXECUTION_STATES.CANCELLING
      ? "Cannot add steps while workflow is cancelling"
      : undefined;
  return { disabled: isExternallyManaged || !canPasteStep, disabledTitle };
}
