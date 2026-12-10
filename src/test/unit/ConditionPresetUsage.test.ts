import * as assert from "assert";
import {
  countPresetReferences,
  countStepPresetReferences,
  stepPresetReferenceNames,
} from "../../types/ConditionPresetUsage";
import { STEP_TYPES } from "../../types/DashboardConstants";
import { FINAL_STEP_LABEL } from "../../utils/FinalStepLabels";
import type { PromptFile } from "../../types/CtrlYokeTypes";

suite("countPresetReferences", () => {
  test("returns an empty map for no workflow or no references", () => {
    assert.deepStrictEqual(countPresetReferences(undefined), {});
    assert.deepStrictEqual(
      countPresetReferences({ steps: [{ type: STEP_TYPES.PROMPT }] }),
      {}
    );
  });

  test("accepts a store-shaped step without a cast, with its runtime status", () => {
    // The dashboard store's steps carry extra runtime fields; the util only
    // reads the preset-bearing ones, so a step of that shape is passed as-is.
    const storeStep = {
      type: STEP_TYPES.PROMPT,
      prompt: "a",
      endCondition: { use: "committed" },
      status: "running",
    };
    assert.deepStrictEqual(countPresetReferences({ steps: [storeStep] }), {
      committed: 1,
    });
  });

  test("counts root, step, parallel member, final step and script step references", () => {
    const workflow = {
      endCondition: { use: "committed" },
      preCondition: null,
      steps: [
        { prompt: "a", endCondition: { use: "committed" } },
        { prompt: "b", preCondition: { use: "clean" } },
        { prompt: "c", endCondition: { script: "x" } },
        {
          parallel: [
            { prompt: "d", endCondition: { use: "committed" } },
            { type: "script", use: "typecheck" },
          ],
        },
      ],
      finalStep: { prompt: "f", endCondition: { use: "committed" } },
    } as unknown as PromptFile;
    assert.deepStrictEqual(countPresetReferences(workflow), {
      committed: 4,
      clean: 1,
      typecheck: 1,
    });
  });

  test("counts flat working-file steps the same way", () => {
    const workflow = {
      steps: [
        { type: "script", use: "typecheck" },
        { type: "script", script: "npm test" },
      ],
    } as unknown as PromptFile;
    assert.deepStrictEqual(countPresetReferences(workflow), { typecheck: 1 });
  });

  test("counts step-preset references that are not carried by that preset", () => {
    const workflow = {
      conditions: { committed: { script: "true" } },
      stepPresets: {
        fix: {
          step: { prompt: "fix", endCondition: { use: "committed" } },
        },
        copied: {
          conditions: { committed: { script: "true" } },
          step: { prompt: "copied", endCondition: { use: "committed" } },
        },
        script: { step: { type: "script", use: "committed" } },
        parallel: {
          step: {
            parallel: [
              { prompt: "parallel", preCondition: { use: "committed" } },
            ],
          },
        },
      },
    } as unknown as PromptFile;
    assert.deepStrictEqual(countPresetReferences(workflow), { committed: 3 });
  });

  test("does not count references inside an inline workflow definition", () => {
    const workflow = {
      steps: [
        {
          type: "workflow",
          workflow: {
            conditions: {
              committed: { usedAs: "any", onFail: "stopWorkflow" },
            },
            endCondition: { use: "committed" },
            steps: [{ prompt: "x", endCondition: { use: "committed" } }],
            finalStep: { prompt: "y", endCondition: { use: "committed" } },
          },
        },
        { prompt: "outer", endCondition: { use: "committed" } },
      ],
    } as unknown as PromptFile;
    assert.deepStrictEqual(countPresetReferences(workflow), { committed: 1 });
  });

  test("handles a preset named like an object prototype member", () => {
    const workflow = {
      steps: [{ prompt: "a", endCondition: { use: "constructor" } }],
    } as unknown as PromptFile;
    const counts = countPresetReferences(workflow);
    assert.strictEqual(counts.constructor, 1);
    assert.deepStrictEqual(Object.keys(counts), ["constructor"]);
  });
});

suite("countStepPresetReferences", () => {
  test("counts disabled, parallel, final and single-step inline links in their containing scope", () => {
    const linked = {
      presetLink: { preset: "x", fingerprint: "f" },
      enabled: false,
    };
    const workflow = {
      steps: [
        linked,
        { parallel: [linked] },
        { type: "workflow", workflow: linked },
        { type: "workflow", workflow: { steps: [linked] } },
      ],
      finalStep: linked,
    } as unknown as PromptFile;
    assert.deepStrictEqual(countStepPresetReferences(workflow), { x: 4 });
  });
});

suite("stepPresetReferenceNames", () => {
  const link = (preset = "x") => ({ presetLink: { preset, fingerprint: "f" } });

  test("returns an empty map for no workflow", () => {
    assert.deepStrictEqual(stepPresetReferenceNames(undefined), {});
  });

  test("matches steps-panel labels for queue steps, parallel members, lanes and finalStep", () => {
    const workflow = {
      steps: [
        { name: "  Review diff  ", ...link("x") },
        {
          parallel: [
            { name: "   ", ...link("x") },
            {
              type: STEP_TYPES.WORKFLOW,
              name: "Parser lane",
              workflow: { name: "Preset default", ...link("x") },
            },
          ],
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { name: "Root fallback", ...link("x") },
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { ...link("x") },
        },
        // Nested multi-step inline definition is a different scope.
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [{ name: "Ignored", ...link("x") }] },
        },
      ],
      finalStep: { ...link("x") },
    } as unknown as PromptFile;

    assert.deepStrictEqual(stepPresetReferenceNames(workflow), {
      x: [
        "Review diff",
        "Step 2",
        "Parser lane",
        "Root fallback",
        "Step 5",
        FINAL_STEP_LABEL,
      ],
    });
  });

  test("uses a named finalStep's own name (or wrapper name for a lane finalStep)", () => {
    assert.deepStrictEqual(
      stepPresetReferenceNames({
        steps: [],
        finalStep: { name: "Wrap up", ...link("x") } as never,
      }),
      { x: ["Wrap up"] }
    );
    assert.deepStrictEqual(
      stepPresetReferenceNames({
        steps: [],
        finalStep: {
          type: STEP_TYPES.WORKFLOW,
          name: "Final lane",
          workflow: { name: "Root", ...link("x") },
        } as never,
      }),
      { x: ["Final lane"] }
    );
    assert.deepStrictEqual(
      stepPresetReferenceNames({
        steps: [],
        finalStep: {
          type: STEP_TYPES.WORKFLOW,
          workflow: { ...link("x") },
        } as never,
      }),
      { x: [FINAL_STEP_LABEL] }
    );
  });
});
