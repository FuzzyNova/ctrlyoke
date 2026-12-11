import * as assert from "assert";
import { BUILT_IN_STEP_PRESETS } from "../../types/BuiltInStepPresets";
import type {
  ConditionPreset,
  ScriptStep,
  StepPreset,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  captureStepPreset,
  findPlaceholderCandidates,
  findStepPreset,
  listStepPresets,
  materializeStepPreset,
  STEP_PRESET_SOURCES,
} from "../../types/StepPresetMaterializer";
import { jsonDeepEqual } from "../../utils/JsonDeepEqual";

const promptPreset = (prompt: string, extra: Partial<StepPreset> = {}) =>
  ({ ...extra, step: { prompt } }) as StepPreset;

const gate = (script: string, extra: Partial<ConditionPreset> = {}) =>
  ({ usedAs: "any", script, ...extra }) as ConditionPreset;

suite("StepPresetMaterializer", () => {
  suite("lookup", () => {
    const catalogs = {
      workflow: { a: promptPreset("wf-a") },
      workspace: { a: promptPreset("ws-a"), b: promptPreset("ws-b") },
      user: { b: promptPreset("user-b"), c: promptPreset("user-c") },
      builtIns: { c: promptPreset("bi-c"), d: promptPreset("bi-d") },
    };

    test("lists in lookup order, first name wins, with sources", () => {
      const entries = listStepPresets(catalogs).map((e) => [e.name, e.source]);
      assert.deepStrictEqual(entries, [
        ["a", STEP_PRESET_SOURCES.WORKFLOW],
        ["b", STEP_PRESET_SOURCES.WORKSPACE],
        ["c", STEP_PRESET_SOURCES.USER],
        ["d", STEP_PRESET_SOURCES.BUILT_IN],
      ]);
      assert.strictEqual(
        (findStepPreset("a", catalogs)?.preset.step as { prompt: string })
          .prompt,
        "wf-a"
      );
      assert.strictEqual(findStepPreset("missing", catalogs), undefined);
    });

    test("an empty or missing catalog list is fine", () => {
      assert.deepStrictEqual(listStepPresets({}), []);
    });

    test("lookup never returns Object.prototype members", () => {
      assert.strictEqual(findStepPreset("toString", catalogs), undefined);
      assert.strictEqual(findStepPreset("constructor", {}), undefined);
    });

    test("forMcp uses only visible workflow presets", () => {
      const mcp = {
        workflow: { hidden: promptPreset("w", { mcp: false }) },
        user: {
          hidden: promptPreset("u"),
          visible: promptPreset("v"),
          off: promptPreset("o", { mcp: false }),
        },
        builtIns: { builtin: promptPreset("b") },
      };
      assert.deepStrictEqual(
        listStepPresets(mcp, { forMcp: true }).map((e) => e.name),
        []
      );
      assert.strictEqual(
        findStepPreset("hidden", mcp, { forMcp: true }),
        undefined
      );
      assert.strictEqual(
        findStepPreset("builtin", mcp, { forMcp: true }),
        undefined
      );
      assert.ok(findStepPreset("builtin", mcp));
      assert.ok(findStepPreset("off", mcp));
    });
  });

  suite("params", () => {
    const merge: StepPreset = {
      params: { branch: { description: "Branch", default: "main" } },
      step: {
        name: "Merge {branch}",
        prompt: "Merge {branch} and keep {other} and {{var}}",
      },
    };

    test("substitutes declared names in prompt and name only", () => {
      const { step, conditionsPatch, literalEnvKeys } = materializeStepPreset(
        merge,
        { params: { branch: "dev" } }
      );
      assert.deepStrictEqual(step, {
        name: "Merge dev",
        prompt: "Merge dev and keep {other} and {{var}}",
      });
      assert.deepStrictEqual(conditionsPatch, {});
      assert.deepStrictEqual(literalEnvKeys, []);
    });

    test("substitutes any legal param name, not only the template form", () => {
      const { step } = materializeStepPreset(
        {
          params: { target_branch: {}, Base: {} },
          step: {
            name: "Merge {target_branch}",
            prompt: "Merge {target_branch} into {Base}; keep {Other_name}",
          },
        },
        { params: { target_branch: "dev", Base: "main" } }
      );
      assert.deepStrictEqual(step, {
        name: "Merge dev",
        prompt: "Merge dev into main; keep {Other_name}",
      });
      assert.deepStrictEqual(
        findPlaceholderCandidates({ prompt: "Use {target_branch} and {x}" }),
        ["target_branch", "x"]
      );
    });

    test("defaults fill missing and blank values", () => {
      assert.strictEqual(
        (materializeStepPreset(merge).step as { name: string }).name,
        "Merge main"
      );
      assert.strictEqual(
        (
          materializeStepPreset(merge, { params: { branch: "  " } }).step as {
            name: string;
          }
        ).name,
        "Merge main"
      );
    });

    test("handles {file:x}, {text:x} and quotes a value after @", () => {
      const preset: StepPreset = {
        params: { spec: {}, note: {} },
        step: { prompt: "Read @{file:spec} then {text:note} and {spec}" },
      };
      const { step } = materializeStepPreset(preset, {
        params: { spec: "docs/my spec.md", note: "hi" },
      });
      assert.strictEqual(
        (step as { prompt: string }).prompt,
        'Read @"docs/my spec.md" then hi and docs/my spec.md'
      );
    });

    test("a value is never re-substituted", () => {
      const preset: StepPreset = {
        params: { a: {}, b: {} },
        step: { prompt: "{a} {b}" },
      };
      const { step } = materializeStepPreset(preset, {
        params: { a: "{b}", b: "x" },
      });
      assert.strictEqual((step as { prompt: string }).prompt, "{b} x");
    });

    test("missing required params are listed with required/optional", () => {
      const preset: StepPreset = {
        params: { target: {}, branch: { default: "main" } },
        step: { prompt: "{target} {branch}" },
      };
      assert.throws(
        () =>
          materializeStepPreset(preset, {
            name: "go",
            params: { target: " " },
          }),
        (error: Error) => {
          assert.match(error.message, /step preset 'go'/);
          assert.match(error.message, /missing required param 'target'/);
          assert.match(
            error.message,
            /Params: target \(required\), branch \(optional, default "main"\)\./
          );
          return true;
        }
      );
    });

    test("rejects an unknown param name", () => {
      assert.throws(
        () => materializeStepPreset(merge, { params: { nope: "x" } }),
        /unknown param 'nope'.*Params: branch/
      );
      assert.throws(
        () => materializeStepPreset(promptPreset("x"), { params: { a: "1" } }),
        /Params: none/
      );
    });

    test("a select param must be one of its options", () => {
      const preset: StepPreset = {
        params: { level: { type: "select", options: ["a", "b"] } },
        step: { prompt: "{level}" },
      };
      assert.throws(
        () => materializeStepPreset(preset, { params: { level: "c" } }),
        /must be one of a, b/
      );
      assert.ok(materializeStepPreset(preset, { params: { level: "a" } }));
    });

    test("the preset is never mutated and the step is a deep copy", () => {
      const preset: StepPreset = {
        params: { branch: { default: "main" } },
        conditions: { g: gate("echo") },
        step: {
          prompt: "Merge {branch}",
          endCondition: { use: "g" },
        } as WorkflowStep,
      };
      const before = structuredClone(preset);
      const { step } = materializeStepPreset(preset, {
        params: { branch: "x" },
      });
      assert.deepStrictEqual(preset, before);
      (step as { endCondition: { use: string } }).endCondition.use = "changed";
      assert.deepStrictEqual(preset, before);
    });

    test("every built-in materializes", () => {
      for (const [name, preset] of Object.entries(BUILT_IN_STEP_PRESETS)) {
        const before = structuredClone(preset);
        const { step } = materializeStepPreset(preset as StepPreset, { name });
        assert.ok((step as { prompt: string }).prompt.length > 0, name);
        assert.doesNotMatch(
          JSON.stringify(step),
          /\{branch\}/,
          `${name} leaves a declared placeholder`
        );
        assert.deepStrictEqual(preset, before);
      }
      const merged = materializeStepPreset(
        BUILT_IN_STEP_PRESETS["merge-branch"] as StepPreset,
        { params: { branch: "release" } }
      ).step as { name: string; prompt: string };
      assert.strictEqual(merged.name, "Merge release");
      assert.match(merged.prompt, /^Merge release into/);

      const reviewPreset = BUILT_IN_STEP_PRESETS[
        "review-changes"
      ] as StepPreset;
      const defaultReview = materializeStepPreset(reviewPreset).step as {
        name: string;
        prompt: string;
      };
      assert.strictEqual(defaultReview.name, "Review changes since main");
      assert.match(defaultReview.prompt, /^Review the changes since main /);
      const suppliedReview = materializeStepPreset(reviewPreset, {
        params: { base: "release/2.x" },
      }).step as { name: string; prompt: string };
      assert.strictEqual(
        suppliedReview.name,
        "Review changes since release/2.x"
      );
      assert.match(
        suppliedReview.prompt,
        /^Review the changes since release\/2\.x /
      );
    });
  });

  suite("script presets", () => {
    test("substitutes referenced env values and adds only unreferenced params", () => {
      const preset: StepPreset = {
        params: { target: {}, mode: { default: "fast" } },
        step: {
          type: "script",
          script: "echo {target} $TARGET; rm -rf {mode}",
          env: { KEEP: "1", TARGET: "{target}" },
        } as ScriptStep,
      };
      const { step, literalEnvKeys } = materializeStepPreset(preset, {
        params: { target: "a; echo pwned" },
      });
      const script = step as ScriptStep;
      assert.strictEqual(script.script, "echo {target} $TARGET; rm -rf {mode}");
      assert.deepStrictEqual(script.env, {
        KEEP: "1",
        TARGET: "a; echo pwned",
        mode: "fast",
      });
      assert.deepStrictEqual(literalEnvKeys, ["TARGET", "mode"]);
    });

    test("a same-key env placeholder is substituted without collision", () => {
      const preset: StepPreset = {
        params: { KEEP: {} },
        step: {
          type: "script",
          script: "x",
          env: { KEEP: "{KEEP}" },
        } as ScriptStep,
      };
      const { step, literalEnvKeys } = materializeStepPreset(preset, {
        params: { KEEP: "2" },
      });
      assert.deepStrictEqual((step as ScriptStep).env, { KEEP: "2" });
      assert.deepStrictEqual(literalEnvKeys, ["KEEP"]);
    });

    test("an unreferenced param colliding with the step's env is rejected", () => {
      const preset: StepPreset = {
        params: { KEEP: {} },
        step: { type: "script", script: "x", env: { KEEP: "1" } } as ScriptStep,
      };
      assert.throws(
        () => materializeStepPreset(preset, { params: { KEEP: "2" } }),
        /collides with the step's own env/
      );
    });

    test("param names must be env-safe and values NUL-free", () => {
      const hyphen: StepPreset = {
        params: { "my-param": {} },
        step: { type: "script", script: "x" } as ScriptStep,
      };
      assert.throws(
        () => materializeStepPreset(hyphen, { params: { "my-param": "v" } }),
        /environment variable name/
      );
      const nul: StepPreset = {
        params: { A: {} },
        step: { type: "script", script: "x" } as ScriptStep,
      };
      assert.throws(
        () => materializeStepPreset(nul, { params: { A: "a\0b" } }),
        /NUL/
      );
    });

    test("a reference script step puts values into the reference's params", () => {
      const preset: StepPreset = {
        params: { PATHSPEC: {} },
        conditions: {
          check: gate("git diff -- $PATHSPEC", { params: ["PATHSPEC"] }),
        },
        step: {
          type: "script",
          use: "check",
          params: { OTHER: "{PATHSPEC}" },
        } as WorkflowStep,
      };
      const { step, conditionsPatch, literalEnvKeys } = materializeStepPreset(
        preset,
        { params: { PATHSPEC: "src" } }
      );
      assert.deepStrictEqual(step, {
        type: "script",
        use: "check",
        params: { OTHER: "src" },
      });
      assert.deepStrictEqual(Object.keys(conditionsPatch), ["check"]);
      assert.deepStrictEqual(literalEnvKeys, []);
    });

    test("a reference script step bakes when the workflow holds a different preset", () => {
      const preset: StepPreset = {
        params: { PATHSPEC: {} },
        conditions: {
          check: gate("git diff -- $PATHSPEC", { params: ["PATHSPEC"] }),
        },
        step: {
          type: "script",
          use: "check",
          params: { PATHSPEC: "{PATHSPEC}" },
          name: "Diff",
        } as WorkflowStep,
      };
      const { step, conditionsPatch } = materializeStepPreset(preset, {
        params: { PATHSPEC: "src" },
        workflowConditions: { check: gate("something else") },
      });
      assert.deepStrictEqual(conditionsPatch, {});
      const baked = step as unknown as Record<string, unknown>;
      assert.strictEqual(baked.use, undefined);
      assert.strictEqual(baked.params, undefined);
      assert.strictEqual(baked.script, "git diff -- $PATHSPEC");
      assert.deepStrictEqual(baked.env, { PATHSPEC: "src" });
      assert.strictEqual(baked.name, "Diff");
      assert.strictEqual(baked.type, "script");
    });
  });

  suite("workflow presets", () => {
    test("a workflow preset with params is rejected", () => {
      const preset: StepPreset = {
        params: { x: {} },
        step: {
          type: "workflow",
          workflow: "./child.ctrlyoke.yaml",
        } as WorkflowStep,
      };
      assert.throws(
        () => materializeStepPreset(preset, { params: { x: "1" } }),
        /workflow step preset cannot declare params/
      );
    });

    test("a workflow preset without params is copied", () => {
      const preset: StepPreset = {
        step: {
          type: "workflow",
          workflow: "./child.ctrlyoke.yaml",
        } as WorkflowStep,
      };
      assert.deepStrictEqual(materializeStepPreset(preset).step, preset.step);
    });
  });

  suite("condition carry-in", () => {
    const carried = gate("npm test", { usedAs: "endCondition", maxRetries: 3 });
    const preset: StepPreset = {
      conditions: { tests: carried, other: gate("echo other") },
      step: {
        prompt: "Fix",
        endCondition: { use: "tests", retryPrompt: "again" },
        preCondition: { use: "unlisted" },
      } as WorkflowStep,
    };

    test("absent in the workflow → added to the patch, reference kept", () => {
      const { step, conditionsPatch } = materializeStepPreset(preset);
      assert.deepStrictEqual(Object.keys(conditionsPatch), ["tests"]);
      assert.deepStrictEqual(conditionsPatch.tests, carried);
      assert.notStrictEqual(conditionsPatch.tests, carried);
      assert.deepStrictEqual((step as { endCondition: unknown }).endCondition, {
        use: "tests",
        retryPrompt: "again",
      });
    });

    test("identical in the workflow → no patch, reference kept", () => {
      const { step, conditionsPatch } = materializeStepPreset(preset, {
        workflowConditions: { tests: structuredClone(carried) },
      });
      assert.deepStrictEqual(conditionsPatch, {});
      assert.deepStrictEqual((step as { endCondition: unknown }).endCondition, {
        use: "tests",
        retryPrompt: "again",
      });
    });

    test("mcp visibility does not bake a carried condition reference", () => {
      const visible = { ...carried };
      const hidden = { ...carried, mcp: false };
      const { step, conditionsPatch } = materializeStepPreset(preset, {
        workflowConditions: { tests: visible },
      });
      assert.deepStrictEqual(conditionsPatch, {});
      assert.deepStrictEqual((step as { endCondition: unknown }).endCondition, {
        use: "tests",
        retryPrompt: "again",
      });
      assert.ok(!jsonDeepEqual(visible, hidden));
    });

    test("different in the workflow → baked with the reference's overrides", () => {
      const { step, conditionsPatch } = materializeStepPreset(preset, {
        workflowConditions: {
          tests: gate("other script", { usedAs: "endCondition" }),
        },
      });
      assert.deepStrictEqual(conditionsPatch, {});
      const end = (step as unknown as { endCondition: Record<string, unknown> })
        .endCondition;
      assert.strictEqual(end.use, undefined);
      assert.strictEqual(end.script, "npm test");
      assert.strictEqual(end.retryPrompt, "again");
      assert.strictEqual(end.maxRetries, 3);
    });

    test("a bake that cannot resolve is an error", () => {
      assert.throws(
        () =>
          materializeStepPreset(
            {
              conditions: { tests: carried },
              step: {
                prompt: "x",
                endCondition: { use: "tests", maxRetries: 9 },
              } as WorkflowStep,
            },
            {
              workflowConditions: {
                tests: gate("different", { usedAs: "endCondition" }),
              },
            }
          ),
        /cannot be baked in/
      );
    });

    test("a reference not carried by the preset stays as written", () => {
      const { step } = materializeStepPreset(preset);
      assert.deepStrictEqual((step as { preCondition: unknown }).preCondition, {
        use: "unlisted",
      });
    });
  });

  suite("capture", () => {
    test("strips run content and collects declared condition presets", () => {
      const step = {
        prompt: "Do {thing}",
        name: "Do",
        id: "row-1",
        status: "pending",
        details: "x",
        _runtime: { stepId: "s1", startedAt: 1 },
        endCondition: { use: "tests" },
        preCondition: { use: "undeclared" },
      } as unknown as WorkflowStep;
      const workflowConditions = {
        tests: gate("npm test", { usedAs: "endCondition" }),
        unused: gate("echo"),
      };
      const preset = captureStepPreset(step, workflowConditions, {
        description: "d",
        mcp: false,
      });
      assert.deepStrictEqual(preset, {
        description: "d",
        mcp: false,
        conditions: { tests: workflowConditions.tests },
        step: {
          prompt: "Do {thing}",
          name: "Do",
          endCondition: { use: "tests" },
          preCondition: { use: "undeclared" },
        },
      });
      assert.notStrictEqual(preset.conditions!.tests, workflowConditions.tests);
      assert.ok((step as { _runtime?: unknown })._runtime, "input untouched");
    });

    test("strips a file child's resolved snapshot and keeps a relative path", () => {
      const preset = captureStepPreset(
        {
          type: "workflow",
          workflow: "./child.ctrlyoke.yaml",
          resolvedWorkflow: { sourcePath: "/x" },
          _runtime: {},
        } as unknown as WorkflowStep,
        undefined
      );
      assert.deepStrictEqual(preset, {
        step: { type: "workflow", workflow: "./child.ctrlyoke.yaml" },
      });
    });

    test("a script reference's preset is collected; omitted meta stays absent", () => {
      const check = gate("echo");
      const preset = captureStepPreset(
        { type: "script", use: "check" } as WorkflowStep,
        { check }
      );
      assert.deepStrictEqual(preset, {
        conditions: { check },
        step: { type: "script", use: "check" },
      });
    });

    test("captured presets round-trip through materialize", () => {
      const captured = captureStepPreset(
        { prompt: "Merge {branch}" } as WorkflowStep,
        undefined,
        { params: { branch: { default: "main" } } }
      );
      assert.deepStrictEqual(materializeStepPreset(captured).step, {
        prompt: "Merge main",
      });
    });

    test("findPlaceholderCandidates reads prompt, name, env and params", () => {
      assert.deepStrictEqual(
        findPlaceholderCandidates({
          name: "Merge {branch}",
          prompt: "{branch} {file:spec} {stdout} {{var}} {text:note}",
        } as WorkflowStep),
        ["branch", "spec", "note"]
      );
      assert.deepStrictEqual(
        findPlaceholderCandidates({
          type: "script",
          script: "{ignored}",
          env: { A: "{one}", B: "x {two} {one}" },
        } as WorkflowStep),
        ["one", "two"]
      );
      assert.deepStrictEqual(
        findPlaceholderCandidates({
          type: "script",
          use: "p",
          params: { A: "{one}" },
        } as WorkflowStep),
        ["one"]
      );
      assert.deepStrictEqual(
        findPlaceholderCandidates({
          type: "workflow",
          workflow: "{x}",
        } as WorkflowStep),
        []
      );
    });
  });

  suite("jsonDeepEqual", () => {
    test("ignores key order and undefined keys, respects arrays", () => {
      assert.ok(
        jsonDeepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })
      );
      assert.ok(jsonDeepEqual({ a: 1, b: undefined }, { a: 1 }));
      assert.ok(!jsonDeepEqual({ a: 1 }, { a: 2 }));
      assert.ok(!jsonDeepEqual([1, 2], [2, 1]));
      assert.ok(!jsonDeepEqual({ a: null }, { a: {} }));
      assert.ok(!jsonDeepEqual([], {}));
    });
  });
});
