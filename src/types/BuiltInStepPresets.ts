import type { StepPreset } from "./CtrlYokeTypes";
import { effectiveTemplatePresets } from "./TemplatePresets";

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_STEP_PRESETS: Readonly<
  Record<string, Readonly<StepPreset>>
> = Object.freeze({
  "fix-tests": Object.freeze({
    description: "Run the test suite and fix every failure",
    step: {
      name: "Fix tests",
      prompt:
        "Run the project's tests, fix every failure, and commit your changes.",
    },
  } satisfies StepPreset),
  "lint-and-commit": Object.freeze({
    description: "Fix lint errors and commit the changes",
    step: {
      name: "Lint and commit",
      prompt:
        "Run the project's linter, fix every error, and commit your changes.",
    },
  } satisfies StepPreset),
  "merge-branch": Object.freeze({
    description: "Merge a branch and resolve conflicts",
    params: { branch: { description: "Branch to merge", default: "main" } },
    step: {
      name: "Merge {branch}",
      prompt:
        "Merge {branch} into the current branch, resolve any conflicts, and verify the result.",
    },
  } satisfies StepPreset),
});

export function getReservedStepPresetNames(): string[] {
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
