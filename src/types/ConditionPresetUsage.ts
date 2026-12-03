/**
 * Counts how many places in a workflow reference each condition preset, for the
 * presets editor (rename rules, "used by N steps" chips).
 *
 * Webview-safe and pure. A reference resolves in the scope where it is written
 * (decision 4 of CONDITION_PRESETS_UX_PLAN.md), so this walks only the
 * workflow's own root, steps, parallel members and final step. It never
 * descends into an inline workflow definition: those resolve against their own
 * `conditions`, never the enclosing file's.
 */
import { STEP_TYPES } from "./DashboardConstants";
import type {
  ConditionPresetReference,
  PromptFile,
  ScriptStepReference,
  WorkflowStep,
} from "./CtrlYokeTypes";

/** An authored `parallel:` container, or a flat step. */
type UsageStepItem = WorkflowStep | { parallel: readonly WorkflowStep[] };

/** The slice of a workflow whose references count against its own `conditions`. */
export type PresetUsageSource = Pick<
  PromptFile,
  "endCondition" | "preCondition"
> & {
  steps?: readonly UsageStepItem[];
  finalStep?: WorkflowStep;
};

function referenceName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const use = (value as { use?: unknown }).use;
  return typeof use === "string" ? use : undefined;
}

function countStep(step: WorkflowStep, add: (name: string) => void): void {
  // A workflow step's inline definition is its own scope; its own condition
  // fields (if any) are not this file's references either.
  if (step.type === STEP_TYPES.WORKFLOW) return;
  if (step.type === STEP_TYPES.SCRIPT) {
    // A script step is a reference (`use`) or a full script; it has no conditions.
    const name = referenceName(step as ScriptStepReference);
    if (name !== undefined) add(name);
    return;
  }
  for (const field of [step.endCondition, step.preCondition]) {
    const name = referenceName(field as ConditionPresetReference | null);
    if (name !== undefined) add(name);
  }
}

/**
 * The number of references to each preset name in `workflow`: root, step,
 * parallel-member and `finalStep` conditions, plus script step `use`. Names
 * nothing references are absent; a name no preset defines is still counted, so
 * callers can also find dangling references.
 */
export function countPresetReferences(
  workflow: PresetUsageSource | undefined
): Record<string, number> {
  const counts: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  if (!workflow) return {};
  const add = (name: string) => {
    counts[name] = (counts[name] ?? 0) + 1;
  };

  for (const field of [workflow.endCondition, workflow.preCondition]) {
    const name = referenceName(field);
    if (name !== undefined) add(name);
  }
  for (const item of workflow.steps ?? []) {
    if ("parallel" in item) {
      for (const member of item.parallel) countStep(member, add);
    } else {
      countStep(item, add);
    }
  }
  if (workflow.finalStep) countStep(workflow.finalStep, add);
  return { ...counts };
}
