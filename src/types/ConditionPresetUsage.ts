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
import { isWorktreePresetReference } from "./WorktreePresetResolver";
import { isLinkedStep } from "./StepPresetLinks";
import { STEP_TYPES } from "./DashboardConstants";
import type { PromptFile } from "./CtrlYokeTypes";
import { formatStepDisplayLabel } from "../utils/FinalStepLabels";

/**
 * The fields of a step that can name a preset. Structural on purpose: the
 * engine's steps and the dashboard store's steps both satisfy it, so callers
 * pass them without a cast. Each condition field is a full condition, a
 * `{ use }` reference, `null`, or absent; only the reference's `use` is read.
 */
export interface PresetUsageStep {
  readonly type?: string;
  readonly name?: unknown;
  readonly endCondition?: unknown;
  readonly preCondition?: unknown;
  /** A script step reference's preset name. */
  readonly use?: unknown;
  readonly workflow?: unknown;
}

/** An authored `parallel:` container, or a flat step. */
type UsageStepItem =
  PresetUsageStep | { readonly parallel: readonly PresetUsageStep[] };

/** The slice of a workflow whose references count against its own `conditions`. */
export type PresetUsageSource = Pick<
  PromptFile,
  "endCondition" | "preCondition"
> & {
  steps?: readonly UsageStepItem[];
  finalStep?: PresetUsageStep;
  stepPresets?: Readonly<
    Record<
      string,
      {
        readonly step?: UsageStepItem;
        readonly conditions?: Readonly<Record<string, unknown>>;
      }
    >
  >;
};

function referenceName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const use = (value as { use?: unknown }).use;
  return typeof use === "string" ? use : undefined;
}

function countStep(step: PresetUsageStep, add: (name: string) => void): void {
  // A workflow step's inline definition is its own scope; its own condition
  // fields (if any) are not this file's references either.
  if (step.type === STEP_TYPES.WORKFLOW) return;
  if (step.type === STEP_TYPES.SCRIPT) {
    // A script step is a reference (`use`) or a full script; it has no conditions.
    const name = referenceName(step);
    if (name !== undefined) add(name);
    return;
  }
  for (const field of [step.endCondition, step.preCondition]) {
    const name = referenceName(field);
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
  visitUsageSteps(workflow, (step) => countStep(step, add));
  for (const preset of Object.values(workflow.stepPresets ?? {})) {
    const countIfNotCarried = (step: PresetUsageStep) =>
      countStep(step, (name) => {
        if (
          !Object.prototype.hasOwnProperty.call(preset.conditions ?? {}, name)
        ) {
          add(name);
        }
      });
    const step = preset.step;
    if (!step) continue;
    if ("parallel" in step) {
      for (const member of step.parallel) countIfNotCarried(member);
    } else {
      countIfNotCarried(step);
    }
  }
  return { ...counts };
}

/** Visit only the immediate queue; inline definitions introduce a new scope. */
function visitUsageSteps(
  workflow: Pick<PresetUsageSource, "steps" | "finalStep">,
  visit: (step: PresetUsageStep) => void
): void {
  for (const item of workflow.steps ?? []) {
    if ("parallel" in item) {
      for (const member of item.parallel) visit(member);
    } else {
      visit(item);
    }
  }
  if (workflow.finalStep) visit(workflow.finalStep);
}

/** Count the root and immediate inline child worktree references in this catalog. */
export function countWorktreePresetReferences(
  workflow:
    | (Pick<PresetUsageSource, "steps" | "finalStep"> & {
        readonly worktree?: unknown;
      })
    | undefined
): Record<string, number> {
  if (!workflow) return {};
  const counts: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  const add = (value: unknown) => {
    if (isWorktreePresetReference(value))
      counts[value.use] = (counts[value.use] ?? 0) + 1;
  };
  add(workflow.worktree);
  visitUsageSteps(workflow, (step) => {
    if (
      step.type === STEP_TYPES.WORKFLOW &&
      typeof step.workflow === "object" &&
      step.workflow !== null
    ) {
      add((step.workflow as { worktree?: unknown }).worktree);
    }
  });
  return { ...counts };
}

/** Count linked steps in this definition, including single-step inline roots. */
export function countStepPresetReferences(
  workflow: Pick<PresetUsageSource, "steps" | "finalStep"> | undefined
): Record<string, number> {
  if (!workflow) return {};
  const names = stepPresetReferenceNames(workflow);
  return Object.fromEntries(
    Object.entries(names).map(([key, values]) => [key, values.length])
  );
}

function trimmedStepName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Display labels of linked steps in the same scope as
 * `countStepPresetReferences`, matching what the steps panel shows: trimmed
 * step name (for a single-step inline lane, the wrapper's name before the
 * root's), else 1-based flat queue `Step N`, or `Final Step` for `finalStep`.
 */
export function stepPresetReferenceNames(
  workflow: Pick<PresetUsageSource, "steps" | "finalStep"> | undefined
): Record<string, string[]> {
  if (!workflow) return {};
  const names: Record<string, string[]> = Object.create(null) as Record<
    string,
    string[]
  >;
  const record = (
    step: PresetUsageStep,
    stepIndex: number | undefined
  ): void => {
    const wrapperName = trimmedStepName(step.name);
    if (isLinkedStep(step)) {
      const preset = step.presetLink.preset;
      (names[preset] ??= []).push(
        formatStepDisplayLabel(stepIndex, wrapperName)
      );
    }
    if (
      step.type === STEP_TYPES.WORKFLOW &&
      typeof step.workflow === "object" &&
      step.workflow !== null &&
      !("steps" in step.workflow) &&
      isLinkedStep(step.workflow)
    ) {
      const preset = step.workflow.presetLink.preset;
      const laneName = wrapperName ?? trimmedStepName(step.workflow.name);
      (names[preset] ??= []).push(formatStepDisplayLabel(stepIndex, laneName));
    }
  };
  let stepIndex = 0;
  for (const item of workflow.steps ?? []) {
    if ("parallel" in item) {
      for (const member of item.parallel) {
        record(member, stepIndex);
        stepIndex++;
      }
    } else {
      record(item, stepIndex);
      stepIndex++;
    }
  }
  if (workflow.finalStep) {
    record(workflow.finalStep, undefined);
  }
  return { ...names };
}
