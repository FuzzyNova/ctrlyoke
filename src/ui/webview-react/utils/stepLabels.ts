import { emptyStepField } from "@root/types/CtrlYokeTypes";
import { EMPTY_STEP_LABELS, STEP_TYPES } from "@root/types/DashboardConstants";

const emptyStepLabels = {
  [STEP_TYPES.PROMPT]: EMPTY_STEP_LABELS.PROMPT,
  [STEP_TYPES.SCRIPT]: EMPTY_STEP_LABELS.SCRIPT,
} as const;

export function getEmptyStepLabel(step: unknown): string | undefined {
  const field = emptyStepField(step);
  return field ? emptyStepLabels[field] : undefined;
}

/** Queue-step fallback label shared by output and file-change views. */
export function getQueueStepLabel(
  stepIndex: number,
  stepName?: string | null
): string {
  return stepName?.trim() || `Step ${stepIndex + 1}`;
}
