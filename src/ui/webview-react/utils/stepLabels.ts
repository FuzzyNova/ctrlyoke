import { emptyStepField } from "@root/types/CtrlYokeTypes";
import { EMPTY_STEP_LABELS, STEP_TYPES } from "@root/types/DashboardConstants";
export { getQueueStepLabel } from "@root/utils/FinalStepLabels";

const emptyStepLabels = {
  [STEP_TYPES.PROMPT]: EMPTY_STEP_LABELS.PROMPT,
  [STEP_TYPES.SCRIPT]: EMPTY_STEP_LABELS.SCRIPT,
} as const;

export function getEmptyStepLabel(step: unknown): string | undefined {
  const field = emptyStepField(step);
  return field ? emptyStepLabels[field] : undefined;
}
