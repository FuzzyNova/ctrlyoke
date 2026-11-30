import {
  getWorkflowStepText,
  isMultiStepInlineDefinition,
  isSubWorkflowStep,
  type MultiStepInlineDefinition,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import { PROMPT_PROPERTIES } from "../types/DashboardConstants";

/**
 * Number of queue members a full inline definition runs: parallel members
 * count individually, exactly as the normalized queue positions them (a
 * `$step:N` inside the definition counts the same way). Tolerant of malformed
 * input, since a display helper must not throw on a draft.
 */
export function countInlineQueueSteps(
  definition: MultiStepInlineDefinition
): number {
  const items: readonly unknown[] = Array.isArray(definition.steps)
    ? definition.steps
    : [];
  return items.reduce<number>((count, item) => {
    const members =
      typeof item === "object" && item !== null
        ? (item as Record<string, unknown>)[PROMPT_PROPERTIES.PARALLEL]
        : undefined;
    return count + (Array.isArray(members) ? members.length : 1);
  }, 0);
}

/**
 * One-line description of a full inline workflow definition for a row or a
 * status preview, e.g. "Inline workflow: 3 steps + final step". A
 * final-step-only definition and an empty draft read differently.
 */
export function summarizeInlineWorkflowDefinition(
  definition: MultiStepInlineDefinition
): string {
  const queueCount = countInlineQueueSteps(definition);
  const hasFinalStep =
    typeof definition.finalStep === "object" && definition.finalStep !== null;
  const label = "Inline workflow";
  if (queueCount === 0) {
    return `${label}: ${hasFinalStep ? "final step only" : "no steps"}`;
  }
  const steps = `${queueCount} ${queueCount === 1 ? "step" : "steps"}`;
  return `${label}: ${steps}${hasFinalStep ? " + final step" : ""}`;
}

/**
 * The text a row or status preview shows for a step. It is
 * {@link getWorkflowStepText} (the real prompt, script or path, including a
 * shorthand inline step's own prompt or script) except for a full inline
 * definition, which has no single text and is summarized instead. Content
 * consumers keep calling `getWorkflowStepText`.
 */
export function getWorkflowStepDisplayText(step: WorkflowStep): string {
  if (
    isSubWorkflowStep(step) &&
    typeof step.workflow !== "string" &&
    isMultiStepInlineDefinition(step.workflow)
  ) {
    return summarizeInlineWorkflowDefinition(step.workflow);
  }
  return getWorkflowStepText(step);
}
