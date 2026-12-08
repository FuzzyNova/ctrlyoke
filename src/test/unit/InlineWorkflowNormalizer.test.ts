import * as assert from "assert";
import { suite, test } from "mocha";
import {
  describeInvalidInlineSubWorkflowDefinition,
  type AuthoredInlineWorkflowDefinition,
  type PromptFile,
} from "../../types/CtrlYokeTypes";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { normalizeInlineWorkflowDefinition } from "../../core/InlineWorkflowNormalizer";

function authored(
  value: Record<string, unknown>
): AuthoredInlineWorkflowDefinition {
  return value as AuthoredInlineWorkflowDefinition;
}

/** Group ids are generated, so compare the index ranges. */
function groupRanges(promptFile: PromptFile) {
  return promptFile.parallelGroups?.map(({ id: _id, ...range }) => range);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

suite("InlineWorkflowNormalizer", () => {
  suite("shorthand roots", () => {
    test("each shorthand keeps its own preset maps at workflow scope", () => {
      const maps = {
        conditions: { check: { usedAs: "any", script: "true" } },
        worktreePresets: { lane: { mode: "managed" } },
        stepPresets: { task: { step: { prompt: "task" } } },
      };
      for (const step of [
        { prompt: "go", endCondition: { use: "check" } },
        { type: "script", use: "check" },
        {
          type: "workflow",
          workflow: "child.yaml",
          preCondition: { use: "check" },
        },
      ]) {
        const { promptFile } = normalizeInlineWorkflowDefinition(
          authored({ ...step, ...maps })
        );
        for (const [key, value] of Object.entries(maps)) {
          assert.deepStrictEqual(
            promptFile[key as keyof PromptFile],
            value,
            key
          );
          assert.ok(!(key in promptFile.steps[0]), key);
        }
      }
    });

    test("a prompt root keeps its execution properties on the step", () => {
      const { promptFile, name } = normalizeInlineWorkflowDefinition(
        authored({
          prompt: "do the thing",
          name: " Lane ",
          harness: "codex-cli",
          model: "m1",
          worktree: true,
          vars: { A: "1" },
          maxSteps: 5,
        })
      );

      assert.deepStrictEqual(promptFile, {
        steps: [
          {
            prompt: "do the thing",
            name: " Lane ",
            harness: "codex-cli",
            model: "m1",
          },
        ],
        worktree: { mode: "managed" },
        vars: { A: "1" },
        maxSteps: 5,
      });
      assert.strictEqual(name, "Lane");
    });

    test("a script root keeps its script options on the step", () => {
      const { promptFile, name } = normalizeInlineWorkflowDefinition(
        authored({
          type: "script",
          script: "./check.sh",
          compareSource: "stdout",
          expected: "OK",
          ignoreCase: true,
          errorBehavior: { onError: "continue" },
          onFail: "continue",
          worktree: { mode: "managed" },
        })
      );

      assert.deepStrictEqual(promptFile, {
        steps: [
          {
            type: "script",
            script: "./check.sh",
            compareSource: "stdout",
            expected: "OK",
            ignoreCase: true,
            errorBehavior: { onError: "continue" },
            onFail: "continue",
          },
        ],
        worktree: { mode: "managed" },
      });
      assert.strictEqual(name, undefined);
    });

    test("a workflow root with a nested inline definition keeps it authored", () => {
      const nested = {
        steps: [
          { prompt: "a" },
          { parallel: [{ prompt: "b" }, { prompt: "c" }] },
        ],
      };
      const { promptFile, name } = normalizeInlineWorkflowDefinition(
        authored({
          type: "workflow",
          name: "Outer",
          workflow: nested,
          onFail: "continue",
          worktree: false,
          vars: { X: "1" },
          maxSteps: 3,
        })
      );

      assert.deepStrictEqual(promptFile, {
        steps: [
          {
            type: "workflow",
            name: "Outer",
            workflow: nested,
            onFail: "continue",
          },
        ],
        worktree: false,
        vars: { X: "1" },
        maxSteps: 3,
      });
      assert.strictEqual(name, "Outer");
    });

    test("a workflow root with a file path keeps the path", () => {
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({ type: "workflow", workflow: "child.ctrlyoke.yaml" })
      );

      assert.deepStrictEqual(promptFile, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.yaml" }],
      });
    });
  });

  suite("script step references", () => {
    test("a shorthand script root can name its own preset", () => {
      const conditions = { typecheck: { usedAs: "any", script: "tsc" } };
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({ type: "script", use: "typecheck", conditions })
      );
      assert.deepStrictEqual(promptFile.conditions, conditions);
      assert.deepStrictEqual(promptFile.steps, [
        { type: "script", use: "typecheck" },
      ]);
    });

    test("a queue step may name a preset of the definition's conditions", () => {
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({
          conditions: {
            typecheck: { usedAs: "any", script: "tsc", onFail: "stopWorkflow" },
          },
          steps: [{ type: "script", use: "typecheck" }],
        })
      );
      assert.deepStrictEqual(promptFile.steps, [
        { type: "script", use: "typecheck" },
      ]);
    });
  });

  suite("queue definitions", () => {
    test("flattens a parallel group with failFast and carries root keys", () => {
      const { promptFile, name } = normalizeInlineWorkflowDefinition(
        authored({
          name: " Queue ",
          harness: "claude-cli",
          vars: { A: "1" },
          maxSteps: 9,
          worktree: true,
          conditions: { done: { usedAs: "endCondition", script: "true" } },
          worktreePresets: { lane: { mode: "managed" } },
          steps: [
            { prompt: "one" },
            {
              parallel: [{ prompt: "two" }, { type: "script", script: "x" }],
              failFast: false,
            },
            { prompt: "three" },
          ],
          finalStep: { prompt: "wrap up" },
        })
      );

      assert.deepStrictEqual(
        promptFile.steps.map((step) =>
          "prompt" in step ? step.prompt : step.type
        ),
        ["one", "two", "script", "three"]
      );
      assert.deepStrictEqual(groupRanges(promptFile), [
        { startIndex: 1, endIndex: 2, failFast: false },
      ]);
      assert.deepStrictEqual(promptFile.finalStep, { prompt: "wrap up" });
      assert.strictEqual(promptFile.name, "Queue");
      assert.strictEqual(name, "Queue");
      assert.strictEqual(promptFile.harness, "claude-cli");
      assert.deepStrictEqual(promptFile.vars, { A: "1" });
      assert.strictEqual(promptFile.maxSteps, 9);
      assert.deepStrictEqual(promptFile.worktree, { mode: "managed" });
      assert.deepStrictEqual(promptFile.conditions, {
        done: { usedAs: "endCondition", script: "true" },
      });
      assert.deepStrictEqual(promptFile.worktreePresets, {
        lane: { mode: "managed" },
      });
    });

    test("leaves parallelGroups out of a queue with no group", () => {
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({ steps: [{ prompt: "one" }, { prompt: "two" }] })
      );

      assert.strictEqual(promptFile.steps.length, 2);
      assert.strictEqual("parallelGroups" in promptFile, false);
      assert.strictEqual("finalStep" in promptFile, false);
    });

    test("keeps a final-step-only definition runnable", () => {
      for (const definition of [
        { steps: [], finalStep: { prompt: "orchestrate" } },
        { finalStep: { prompt: "orchestrate" } },
      ]) {
        const { promptFile } = normalizeInlineWorkflowDefinition(
          authored(definition)
        );

        assert.deepStrictEqual(promptFile.steps, []);
        assert.deepStrictEqual(promptFile.finalStep, { prompt: "orchestrate" });
      }
    });

    test("keeps a nested inline definition in a parallel member authored", () => {
      const deep = {
        steps: [{ prompt: "deep" }],
        finalStep: { prompt: "end" },
      };
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({
          steps: [
            {
              parallel: [
                { type: "workflow", workflow: deep, name: "lane" },
                { type: "workflow", workflow: "child.ctrlyoke.yaml" },
              ],
            },
          ],
        })
      );

      assert.deepStrictEqual(promptFile.steps, [
        { type: "workflow", workflow: deep, name: "lane" },
        { type: "workflow", workflow: "child.ctrlyoke.yaml" },
      ]);
      assert.deepStrictEqual(groupRanges(promptFile), [
        { startIndex: 0, endIndex: 1, failFast: true },
      ]);
    });

    test("never carries trusted external roots", () => {
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored({
          steps: [{ prompt: "one" }],
          trustedExternalRoots: ["/elsewhere"],
        })
      );

      assert.strictEqual("trustedExternalRoots" in promptFile, false);
    });
  });

  suite("input handling", () => {
    test("does not mutate the input or alias it from the result", () => {
      const definition = deepFreeze({
        name: "Queue",
        vars: { A: "1" },
        steps: [
          { prompt: "one", skills: ["s"] },
          { parallel: [{ prompt: "two" }, { prompt: "three" }] },
        ],
      });
      const before = JSON.stringify(definition);

      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored(definition)
      );
      promptFile.vars!.A = "changed";
      (promptFile.steps[0] as { skills: string[] }).skills.push("t");

      assert.strictEqual(JSON.stringify(definition), before);
    });

    test("rejects shapes that are not definitions or have invalid groups", () => {
      const cases: Record<string, unknown>[] = [
        {},
        { steps: "one" },
        { type: "workflow", workflow: "" },
        { type: "workflow", workflow: { name: "empty" } },
        { steps: [{ parallel: [{ prompt: "alone" }] }] },
        {
          steps: [
            { parallel: [{ prompt: "a" }, { prompt: "b" }], failFast: 1 },
          ],
        },
        { steps: [{ parallel: "nope" }] },
        { steps: [{ prompt: "a" }], parallelGroups: [] },
        {
          steps: [{ prompt: "a" }],
          finalStep: { parallel: [{ prompt: "b" }] },
        },
      ];
      for (const definition of cases) {
        assert.throws(
          () => normalizeInlineWorkflowDefinition(authored(definition)),
          Error,
          JSON.stringify(definition)
        );
      }
    });
  });

  suite("describeInvalidInlineSubWorkflowDefinition", () => {
    test("accepts a workflow step root over a path or an inline definition", () => {
      for (const definition of [
        { type: "workflow", workflow: "child.ctrlyoke.yaml" },
        { type: "workflow", workflow: { prompt: "child" } },
        {
          type: "workflow",
          workflow: { type: "workflow", workflow: { steps: [] } },
        },
      ]) {
        assert.strictEqual(
          describeInvalidInlineSubWorkflowDefinition(definition),
          undefined,
          JSON.stringify(definition)
        );
      }
    });

    test("rejects a workflow step root with no usable target", () => {
      for (const definition of [
        { type: "workflow" },
        { type: "workflow", workflow: "  " },
        { type: "workflow", workflow: null },
        { type: "workflow", workflow: { type: "workflow", workflow: {} } },
      ]) {
        assert.notStrictEqual(
          describeInvalidInlineSubWorkflowDefinition(definition),
          undefined,
          JSON.stringify(definition)
        );
      }
    });

    test("rejects a definition that contains itself", () => {
      const cyclic: Record<string, unknown> = { type: "workflow" };
      cyclic.workflow = cyclic;

      assert.match(
        describeInvalidInlineSubWorkflowDefinition(cyclic) ?? "",
        /contain itself/
      );
    });
  });

  suite("linked lane roots", () => {
    test("a lane's reference root launches the parent's current expansion", () => {
      const parent = (prompt: string) => ({
        stepPresets: { fix: { step: { name: "Fix", prompt } } },
        steps: [
          {
            type: "workflow",
            workflow: { preset: "fix", worktree: { mode: "managed" } },
          },
        ],
      });
      for (const prompt of ["Fix it.", "Fix it twice."]) {
        // The parent's read boundary expands the lane root against its map.
        const expanded = expandStepPresetReferences(parent(prompt));
        const root = (expanded.steps[0] as { workflow: object })
          .workflow as AuthoredInlineWorkflowDefinition;
        const { promptFile } = normalizeInlineWorkflowDefinition(root);
        assert.strictEqual(
          (promptFile.steps[0] as { prompt?: string }).prompt,
          prompt
        );
        assert.ok(!("presetLink" in promptFile.steps[0]));
        assert.deepStrictEqual(promptFile.worktree, { mode: "managed" });
      }
    });
  });
});
