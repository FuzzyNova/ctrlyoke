import * as assert from "assert";
import {
  countPresetReferences,
  countStepPresetReferences,
} from "../../types/ConditionPresetUsage";
import { STEP_TYPES } from "../../types/DashboardConstants";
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
