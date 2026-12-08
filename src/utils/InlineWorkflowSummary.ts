import {
  getWorkflowStepText,
  isMultiStepInlineDefinition,
  isSubWorkflowStep,
  type AuthoredInlineWorkflowDefinition,
  type MultiStepInlineDefinition,
  type WorkflowStep,
  type WorktreePresets,
} from "../types/CtrlYokeTypes";
import {
  PROMPT_PROPERTIES,
  type SubWorkflowWorktreePlacement,
} from "../types/DashboardConstants";
import { classifySubWorkflowWorktreeForDisplay } from "./WorktreeConfigShape";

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
 * One-line description of any inline workflow definition for a row or a
 * status preview, e.g. "Inline workflow: 3 steps + final step". A
 * final-step-only definition and an empty draft read differently.
 */
export function summarizeInlineWorkflowDefinition(
  definition: AuthoredInlineWorkflowDefinition
): string {
  return `Inline workflow: ${formatInlineWorkflowStepCount(definition)}`;
}

/**
 * How many steps an inline definition runs, e.g. "3 steps + final step"; a
 * final-step-only definition and an empty draft read differently.
 */
export function formatInlineWorkflowStepCount(
  definition: AuthoredInlineWorkflowDefinition
): string {
  const multi = isMultiStepInlineDefinition(definition);
  const queueCount = multi ? countInlineQueueSteps(definition) : 1;
  const hasFinalStep =
    multi &&
    typeof definition.finalStep === "object" &&
    definition.finalStep !== null;
  if (queueCount === 0) {
    return hasFinalStep ? "final step only" : "no steps";
  }
  const steps = `${queueCount} ${queueCount === 1 ? "step" : "steps"}`;
  return `${steps}${hasFinalStep ? " + final step" : ""}`;
}

/**
 * The text a row or status preview shows for a step. For an inline
 * definition that is its own `name` (the name its child run gets), so a
 * named child reads the same in the step list, the breadcrumb and the child's
 * own title. Otherwise it is {@link getWorkflowStepText} (the real prompt,
 * script or path, including a single-step shorthand's own prompt or script, so
 * a lane row and its status preview keep saying what the lane does), except
 * for an unnamed full definition, which is summarized from its current steps.
 * An empty shorthand falls back to the summary too. Content consumers keep
 * calling `getWorkflowStepText`.
 */
export function getWorkflowStepDisplayText(step: WorkflowStep): string {
  if (isSubWorkflowStep(step) && typeof step.workflow !== "string") {
    const ownName = step.workflow.name;
    if (ownName?.trim()) {
      return ownName;
    }
    if (isMultiStepInlineDefinition(step.workflow)) {
      return summarizeInlineWorkflowDefinition(step.workflow);
    }
    const text = getWorkflowStepText(step);
    return text.trim().length > 0
      ? text
      : summarizeInlineWorkflowDefinition(step.workflow);
  }
  return getWorkflowStepText(step);
}

/** What the step editor's summary card shows for an inline definition. */
export interface InlineWorkflowCardSummary {
  /** Queue members the definition runs; a single-step shorthand counts as one. */
  stepCount: number;
  /** The definition's own `harness`, or undefined when it inherits the parent's. */
  harness: string | undefined;
  /** Where its `worktree` places the child; `inherited` when it names none. */
  worktreePlacement: SubWorkflowWorktreePlacement | undefined;
  worktreeWarning: string | undefined;
  /** The named branch, when the worktree is a named one. */
  worktreeBranch: string | undefined;
  hasFinalStep: boolean;
}

/**
 * The facts the summary card shows for any authored inline form: the full
 * multi-step definition and the single-step and workflow-step shorthands.
 * Tolerant of malformed input, since the card must render while a draft is
 * being edited.
 */
export function describeInlineWorkflowDefinition(
  definition: AuthoredInlineWorkflowDefinition,
  presets?: Readonly<WorktreePresets>
): InlineWorkflowCardSummary {
  const multi = isMultiStepInlineDefinition(definition);
  const { plan, warning } = classifySubWorkflowWorktreeForDisplay(
    definition.worktree,
    presets
  );
  const harness = (definition as { harness?: unknown }).harness;
  return {
    stepCount: multi ? countInlineQueueSteps(definition) : 1,
    harness: typeof harness === "string" ? harness : undefined,
    worktreePlacement: plan?.placement,
    worktreeWarning: warning,
    worktreeBranch: plan?.namedBranch,
    hasFinalStep:
      multi &&
      typeof definition.finalStep === "object" &&
      definition.finalStep !== null,
  };
}
