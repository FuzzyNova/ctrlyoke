import type { ReasoningEffortRuntime } from "@root/types/CtrlYokeTypes";
import {
  REASONING_EFFORT_UI_LABELS,
  STEP_REASONING_EFFORT_LABELS,
} from "@root/types/DashboardConstants";

/**
 * A missing sent level means it was withheld only when a launch decision
 * was recorded. Older runs and attempts without a plan have unknown send
 * status, so the resolved level alone cannot produce a label.
 */
export function stepReasoningEffortLabel(
  runtime: ReasoningEffortRuntime | undefined
): string | undefined {
  const {
    reasoningEffort: requested,
    sentReasoningEffort: sent,
    effectiveReasoningEffort: effective,
    reasoningEffortPlanRecorded,
  } = runtime ?? {};
  const effort = REASONING_EFFORT_UI_LABELS.FIELD.toLowerCase();
  if (sent) {
    return effective && effective !== sent
      ? `${effort} ${effective} (${STEP_REASONING_EFFORT_LABELS.ASKED} ${sent})`
      : `${effort} ${sent}`;
  }
  if (requested && reasoningEffortPlanRecorded) {
    return `${effort} ${requested} (${STEP_REASONING_EFFORT_LABELS.NOT_SENT})`;
  }
  if (!requested && effective) {
    return `${effort} ${effective} (${REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT.toLowerCase()})`;
  }
  return undefined;
}
