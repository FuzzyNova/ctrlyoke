import { effectiveTemplatePresets } from "./TemplatePresets";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
} from "./DashboardConstants";
import type { ConditionPreset } from "./CtrlYokeTypes";
import {
  BUILT_IN_CHECKER_NAMES,
  CTRLYOKE_SCRIPT_SCHEME,
} from "./BuiltInConditionCheckers";

export const COMMITTED_CONDITION_PRESET_NAME = "committed";
// Each of these presets is named after the built-in check it runs.
export const MADE_COMMITS_CONDITION_PRESET_NAME =
  BUILT_IN_CHECKER_NAMES.MADE_COMMITS;
export const CLEAN_TREE_CONDITION_PRESET_NAME =
  BUILT_IN_CHECKER_NAMES.CLEAN_TREE;
export const NO_GIT_OPERATION_CONDITION_PRESET_NAME =
  BUILT_IN_CHECKER_NAMES.NO_GIT_OPERATION;
export const NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME =
  BUILT_IN_CHECKER_NAMES.NO_CONFLICT_MARKERS;

const checkScript = (name: string): string =>
  `${CTRLYOKE_SCRIPT_SCHEME}${name}`;

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_CONDITION_PRESETS: Readonly<
  Record<string, Readonly<ConditionPreset>>
> = Object.freeze({
  [COMMITTED_CONDITION_PRESET_NAME]: Object.freeze({
    description:
      "Passes when nothing is left uncommitted, even if the step changed nothing. For steps that may make no change, such as reviews or planning.",
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain 2>&1",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "You left uncommitted changes. Finish the work, make sure the project's tests pass, and commit your own files with a plain conventional commit message.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
  [MADE_COMMITS_CONDITION_PRESET_NAME]: Object.freeze({
    description:
      "Passes only when the step made a new commit and left nothing uncommitted. For steps that must change code.",
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: checkScript(MADE_COMMITS_CONDITION_PRESET_NAME),
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "No commit was made, or some of your work is still uncommitted. Finish the work, make sure the project's tests pass, and commit your own files with a plain conventional commit message.\n\nIf you believe nothing needs to change, explain why in your reply. That explanation is for a person reading this step; it will not pass the step, which needs a commit.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
  [CLEAN_TREE_CONDITION_PRESET_NAME]: Object.freeze({
    description:
      "Stops the workflow before the step starts if anything is uncommitted.",
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: checkScript(CLEAN_TREE_CONDITION_PRESET_NAME),
    compareSource: "stdout",
    operator: "isEmpty",
    onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
  } satisfies ConditionPreset),
  [NO_GIT_OPERATION_CONDITION_PRESET_NAME]: Object.freeze({
    description:
      "Stops the workflow before the step starts if a merge, rebase, cherry-pick, revert, or git am is in progress.",
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: checkScript(NO_GIT_OPERATION_CONDITION_PRESET_NAME),
    compareSource: "stdout",
    operator: "isEmpty",
    onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
  } satisfies ConditionPreset),
  [NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME]: Object.freeze({
    description:
      "Retries the step if its changes contain unresolved merge conflict markers.",
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: checkScript(NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME),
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
