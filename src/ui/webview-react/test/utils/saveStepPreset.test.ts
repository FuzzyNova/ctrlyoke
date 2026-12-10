import { describe, expect, it } from "vitest";
import {
  buildStepPresetFromForm,
  hasRelativeWorkflowPath,
  paramCandidates,
  shadowWarning,
  suggestStepPresetName,
  validateStepPresetName,
} from "@utils/saveStepPreset";
import { STEP_PRESET_SAVE_TARGETS } from "@root/types/DashboardConstants";
import type { StepPreset, WorkflowStep } from "@root/types/CtrlYokeTypes";

const preset: StepPreset = { step: { prompt: "x" } as WorkflowStep };
const builtIns = { "fix-tests": preset };

describe("saveStepPreset", () => {
  it("refuses a built-in name for library targets only", () => {
    const { WORKFLOW, USER, WORKSPACE } = STEP_PRESET_SAVE_TARGETS;
    expect(
      validateStepPresetName("fix-tests", WORKFLOW, builtIns)
    ).toBeUndefined();
    expect(validateStepPresetName("fix-tests", USER, builtIns)).toMatch(
      /built-in preset/
    );
    expect(validateStepPresetName("fix-tests", WORKSPACE, builtIns)).toMatch(
      /built-in preset/
    );
    expect(validateStepPresetName("1bad", WORKFLOW, builtIns)).toMatch(
      /letter/
    );
    expect(validateStepPresetName("  ", WORKFLOW, builtIns)).toMatch(/name/);
  });

  it("warns about a higher source and a lower one, never about its own", () => {
    const { WORKFLOW, USER } = STEP_PRESET_SAVE_TARGETS;
    expect(shadowWarning("n", USER, { workflow: { n: preset } })).toMatch(
      /this workflow already has a preset named 'n' and takes precedence/i
    );
    expect(shadowWarning("n", WORKFLOW, { user: { n: preset } })).toMatch(
      /hide the preset named 'n' in the user library/i
    );
    expect(shadowWarning("n", USER, { user: { n: preset } })).toBeUndefined();
    expect(shadowWarning("n", USER, {})).toBeUndefined();
  });

  it("suggests a name only when the step's name makes a valid one", () => {
    expect(suggestStepPresetName({ prompt: "x", name: "Lint & Commit" })).toBe(
      "lint-commit"
    );
    expect(suggestStepPresetName({ prompt: "x", name: "42" })).toBe("");
    expect(suggestStepPresetName({ prompt: "x" })).toBe("");
  });

  it("offers env-safe candidates for a script step", () => {
    expect(
      paramCandidates({ prompt: "Merge {branch} and {branch} and {{var}}" })
    ).toEqual(["branch"]);
    expect(
      paramCandidates({
        type: "script",
        script: "run.sh",
        env: { TARGET: "{target}" },
      } as unknown as WorkflowStep)
    ).toEqual(["target"]);
    expect(
      paramCandidates({
        type: "script",
        use: "lint",
        params: { PATHSPEC: "{path}" },
      } as unknown as WorkflowStep)
    ).toEqual(["path"]);
  });

  it("recognizes relative sub-workflow paths", () => {
    const step = (workflow: unknown) =>
      ({ type: "workflow", workflow }) as unknown as WorkflowStep;
    expect(hasRelativeWorkflowPath(step("./a.yaml"))).toBe(true);
    expect(hasRelativeWorkflowPath(step("flows/a.yaml"))).toBe(true);
    expect(hasRelativeWorkflowPath(step("/abs/a.yaml"))).toBe(false);
    expect(hasRelativeWorkflowPath(step("C:\\a.yaml"))).toBe(false);
    expect(hasRelativeWorkflowPath(step("~/a.yaml"))).toBe(false);
    expect(hasRelativeWorkflowPath(step({ steps: [] }))).toBe(false);
    expect(hasRelativeWorkflowPath({ prompt: "x" })).toBe(false);
  });

  it("builds the preset with description, params and mcp via captureStepPreset", () => {
    const built = buildStepPresetFromForm(
      { prompt: "Go {x}", endCondition: { use: "gate" } } as WorkflowStep,
      { gate: { script: "true" } } as never,
      {
        description: "  Does it ",
        params: { x: { description: "", default: "1" } },
        mcp: false,
      }
    );
    expect(built).toEqual({
      description: "Does it",
      params: { x: { default: "1" } },
      mcp: false,
      conditions: { gate: { script: "true" } },
      step: { prompt: "Go {x}", endCondition: { use: "gate" } },
    });
  });
});
