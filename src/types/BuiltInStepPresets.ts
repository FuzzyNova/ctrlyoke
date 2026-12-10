import type { StepPreset } from "./CtrlYokeTypes";
import {
  BUILT_IN_CONDITION_PRESETS,
  COMMITTED_CONDITION_PRESET_NAME,
} from "./BuiltInConditionPresets";
import { effectiveTemplatePresets } from "./TemplatePresets";

/**
 * Every built-in tells the agent to commit, so each one carries the built-in
 * `committed` gate. Adding the preset copies that condition preset into the
 * workflow along with the step.
 */
const COMMITTED_GATE = {
  conditions: {
    [COMMITTED_CONDITION_PRESET_NAME]:
      BUILT_IN_CONDITION_PRESETS[COMMITTED_CONDITION_PRESET_NAME],
  },
  endCondition: { use: COMMITTED_CONDITION_PRESET_NAME },
} as const;

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_STEP_PRESETS: Readonly<
  Record<string, Readonly<StepPreset>>
> = Object.freeze({
  "fix-tests": Object.freeze({
    description: "Run the test suite and fix every failure",
    conditions: COMMITTED_GATE.conditions,
    step: {
      name: "Fix tests",
      prompt:
        "Run the project's tests, fix every failure, and commit your changes.",
      endCondition: COMMITTED_GATE.endCondition,
    },
  } satisfies StepPreset),
  "fix-lint": Object.freeze({
    description: "Format the code, fix lint errors and commit the changes",
    conditions: COMMITTED_GATE.conditions,
    step: {
      name: "Fix lint",
      prompt:
        "Run the project's formatter, then its linter. Fix every lint error and commit your changes.",
      endCondition: COMMITTED_GATE.endCondition,
    },
  } satisfies StepPreset),
  "fix-build": Object.freeze({
    description: "Run the build or type check and fix every error",
    conditions: COMMITTED_GATE.conditions,
    step: {
      name: "Fix build",
      prompt:
        "Run the project's build or type check, fix every error, and commit your changes.",
      endCondition: COMMITTED_GATE.endCondition,
    },
  } satisfies StepPreset),
  "review-changes": Object.freeze({
    description: "Review changes since a base for bugs and fix what you find",
    params: { base: { description: "Base branch or commit", default: "main" } },
    conditions: COMMITTED_GATE.conditions,
    step: {
      name: "Review changes since {base}",
      prompt:
        "Review the changes since {base} for bugs, fix what you find, make sure the tests still pass, and commit what you change. If nothing needs changing, say so.",
      endCondition: COMMITTED_GATE.endCondition,
    },
  } satisfies StepPreset),
  "merge-branch": Object.freeze({
    description: "Merge a branch, resolve conflicts and commit the merge",
    params: { branch: { description: "Branch to merge", default: "main" } },
    conditions: COMMITTED_GATE.conditions,
    step: {
      name: "Merge {branch}",
      prompt:
        "Merge {branch} into the current branch, resolve every conflict, run the project's tests and fix anything the merge broke, then commit the merge.",
      endCondition: COMMITTED_GATE.endCondition,
    },
  } satisfies StepPreset),
});

export function getBuiltInStepPresetNames(): string[] {
  return Object.keys(BUILT_IN_STEP_PRESETS);
}

export function effectiveTemplateStepPresets(
  template: Record<string, unknown>,
  strict = false
): unknown {
  return effectiveTemplatePresets(
    template,
    "stepPresets",
    BUILT_IN_STEP_PRESETS,
    "step",
    strict
  );
}
