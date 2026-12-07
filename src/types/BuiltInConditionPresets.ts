import { effectiveTemplatePresets } from "./TemplatePresets";
import { CONDITION_PRESET_USED_AS } from "./DashboardConstants";
import type { ConditionPreset } from "./CtrlYokeTypes";

export const COMMITTED_CONDITION_PRESET_NAME = "committed";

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
});

export function getReservedConditionPresetNames(): string[] {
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
