import * as assert from "assert";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";
import {
  presetPatchForStep,
  presetPatchForSteps,
} from "../../types/PresetPatchForStep";
import type { PresetsPatch } from "../../types/PresetsPatch";
import { mergePresetsPatch } from "../../utils/PresetsPatch";

const gate = (script: string) => ({ usedAs: "any", script }) as any;
const endGate = (script: string) => ({ usedAs: "end", script }) as any;
const tree = (mode: string) => ({ mode }) as any;

const library: PresetsPatch = {
  conditions: {
    committed: endGate("git diff --quiet"),
    tests: gate("npm test"),
    lint: gate("npm run lint"),
  },
  worktreePresets: {
    isolated: tree("isolated"),
    "merge-back": tree("merge-back"),
  },
};

const step = (fields: Record<string, unknown>) =>
  fields as unknown as WorkflowStep;

suite("presetPatchForStep", () => {
  test("a step with no references needs nothing", () => {
    assert.strictEqual(
      presetPatchForStep(step({ prompt: "x" }), {}, library),
      undefined
    );
    assert.strictEqual(presetPatchForStep(undefined, {}, library), undefined);
    assert.strictEqual(presetPatchForStep(null, {}, library), undefined);
  });

  test("patches the library presets an endCondition and a preCondition use", () => {
    const patch = presetPatchForStep(
      step({
        prompt: "x",
        endCondition: { use: "committed" },
        preCondition: { use: "tests", params: { a: "b" } },
      }),
      {},
      library
    );
    assert.deepStrictEqual(patch, {
      conditions: {
        committed: library.conditions!.committed,
        tests: library.conditions!.tests,
      },
    });
  });

  test("patches a script step's use reference", () => {
    const patch = presetPatchForStep(
      step({ type: "script", use: "lint" }),
      {},
      library
    );
    assert.deepStrictEqual(Object.keys(patch!.conditions!), ["lint"]);
  });

  test("a full script step and an inline endCondition object need nothing", () => {
    assert.strictEqual(
      presetPatchForStep(step({ type: "script", script: "echo" }), {}, library),
      undefined
    );
    assert.strictEqual(
      presetPatchForStep(
        step({ prompt: "x", endCondition: { script: "true", usedAs: "end" } }),
        {},
        library
      ),
      undefined
    );
  });

  test("never patches a name the workflow already defines, even a different preset", () => {
    const patch = presetPatchForStep(
      step({
        prompt: "x",
        endCondition: { use: "committed" },
        preCondition: { use: "tests" },
      }),
      { conditions: { committed: gate("my own, not an end gate") } },
      library
    );
    assert.deepStrictEqual(Object.keys(patch!.conditions!), ["tests"]);
  });

  test("patches an inline child's root worktree reference into worktreePresets", () => {
    const patch = presetPatchForStep(
      step({
        type: "workflow",
        workflow: { prompt: "child", worktree: { use: "isolated" } },
      }),
      {},
      library
    );
    assert.deepStrictEqual(patch, {
      worktreePresets: { isolated: library.worktreePresets!.isolated },
    });
  });

  test("a multi-step inline child's root worktree also resolves against the containing map", () => {
    const patch = presetPatchForStep(
      step({
        type: "workflow",
        workflow: { steps: [{ prompt: "a" }], worktree: { use: "merge-back" } },
      }),
      {},
      library
    );
    assert.deepStrictEqual(Object.keys(patch!.worktreePresets!), [
      "merge-back",
    ]);
  });

  test("leaves the child's worktree alone when the containing map defines it", () => {
    assert.strictEqual(
      presetPatchForStep(
        step({
          type: "workflow",
          workflow: { prompt: "child", worktree: { use: "isolated" } },
        }),
        { worktreePresets: { isolated: tree("merge-back") } },
        library
      ),
      undefined
    );
  });

  test("does not patch references that resolve against the inline definition's own map", () => {
    const patch = presetPatchForStep(
      step({
        type: "workflow",
        workflow: {
          steps: [
            { prompt: "a", endCondition: { use: "committed" } },
            {
              type: "workflow",
              workflow: { prompt: "deeper", worktree: { use: "isolated" } },
            },
          ],
        },
      }),
      {},
      library
    );
    assert.strictEqual(patch, undefined);
  });

  test("does not patch a single-step inline child's own condition references", () => {
    assert.strictEqual(
      presetPatchForStep(
        step({
          type: "workflow",
          workflow: { prompt: "child", endCondition: { use: "committed" } },
        }),
        {},
        library
      ),
      undefined
    );
  });

  test("never patches a file child", () => {
    assert.strictEqual(
      presetPatchForStep(
        step({ type: "workflow", workflow: "child.ctrlyoke.yaml" }),
        {},
        library
      ),
      undefined
    );
  });

  test("leaves a name the library lacks alone", () => {
    assert.strictEqual(
      presetPatchForStep(
        step({ prompt: "x", endCondition: { use: "nope" } }),
        {},
        library
      ),
      undefined
    );
    assert.strictEqual(
      presetPatchForStep(
        step({ prompt: "x", endCondition: { use: "toString" } }),
        {},
        {}
      ),
      undefined,
      "an inherited member is never a preset"
    );
  });

  test("copies the preset with the mcp flag as the library wrote it and never aliases it", () => {
    const hidden: PresetsPatch = {
      conditions: { tests: { ...gate("npm test"), mcp: false } },
    };
    const patch = presetPatchForStep(
      step({ prompt: "x", endCondition: { use: "tests" } }),
      {},
      hidden
    );
    assert.strictEqual((patch!.conditions!.tests as any).mcp, false);
    assert.notStrictEqual(patch!.conditions!.tests, hidden.conditions!.tests);
  });

  test("its patch merges into a workflow that lacks the presets and skips ones it holds", () => {
    const patch = presetPatchForStep(
      step({ prompt: "x", endCondition: { use: "committed" } }),
      {},
      library
    );
    const merged = mergePresetsPatch({}, patch);
    assert.deepStrictEqual(Object.keys(merged!.conditions!), ["committed"]);
    assert.strictEqual(mergePresetsPatch(merged, patch), undefined);
  });

  suite("presetPatchForSteps", () => {
    test("unions the patches of several steps, adding a shared name once", () => {
      const patch = presetPatchForSteps(
        [
          step({ prompt: "a", endCondition: { use: "tests" } }),
          step({
            prompt: "b",
            endCondition: { use: "tests" },
            preCondition: { use: "lint" },
          }),
          step({
            type: "workflow",
            workflow: { prompt: "c", worktree: { use: "isolated" } },
          }),
          undefined,
        ],
        {},
        library
      );
      assert.deepStrictEqual(Object.keys(patch!.conditions!), [
        "tests",
        "lint",
      ]);
      assert.deepStrictEqual(Object.keys(patch!.worktreePresets!), [
        "isolated",
      ]);
    });

    test("returns undefined for no steps", () => {
      assert.strictEqual(presetPatchForSteps([], {}, library), undefined);
    });
  });
});
