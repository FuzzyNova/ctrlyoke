import { effectiveTemplatePresets } from "./TemplatePresets";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
} from "./DashboardConstants";
import type { ConditionPreset } from "./CtrlYokeTypes";

export const COMMITTED_CONDITION_PRESET_NAME = "committed";
export const MADE_COMMITS_CONDITION_PRESET_NAME = "made-commits";
export const CLEAN_TREE_CONDITION_PRESET_NAME = "clean-tree";
export const NO_GIT_OPERATION_CONDITION_PRESET_NAME = "no-git-operation";
export const NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME = "no-conflict-markers";

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_CONDITION_PRESETS: Readonly<
  Record<string, Readonly<ConditionPreset>>
> = Object.freeze({
  [COMMITTED_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain 2>&1",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "You left uncommitted changes. Finish the work, make sure the project's tests pass, and commit your own files with a plain conventional commit message.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
  [MADE_COMMITS_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "ctrlyoke:made-commits",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "No commit was made, or some of your work is still uncommitted. Finish the work, make sure the project's tests pass, and commit your own files with a plain conventional commit message.\n\nIf you believe nothing needs to change, explain why in your reply. That explanation is for a person reading this step; it will not pass the step, which needs a commit.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
  [CLEAN_TREE_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: "ctrlyoke:clean-tree",
    compareSource: "stdout",
    operator: "isEmpty",
    onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
  } satisfies ConditionPreset),
  [NO_GIT_OPERATION_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: "ctrlyoke:no-git-operation",
    compareSource: "stdout",
    operator: "isEmpty",
    onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
  } satisfies ConditionPreset),
  [NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "ctrlyoke:no-conflict-markers",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "Your changes contain unresolved merge conflict markers. Resolve each conflict, remove every marker, make sure the project still builds and its tests pass, and commit the result.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
});

export function getBuiltInConditionPresetNames(): string[] {
  return Object.keys(BUILT_IN_CONDITION_PRESETS);
}

/** Merge template-declared built-ins with authored conditions. */
export function effectiveTemplateConditions(
  template: Record<string, unknown>,
  strict = false
): unknown {
  return effectiveTemplatePresets(
    template,
    "conditions",
    BUILT_IN_CONDITION_PRESETS,
    "condition",
    strict
  );
}
