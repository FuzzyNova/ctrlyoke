import * as assert from "assert";
import { suite, test } from "mocha";
import { stepVariableNames } from "../../utils/VarSubstitutionWalk";

suite("VarSubstitutionWalk", () => {
  suite("stepVariableNames", () => {
    test("lists a prompt step's variables once each, skipping fenced ones", () => {
      assert.deepStrictEqual(
        stepVariableNames({
          prompt: "Fix {{a}} then {{b}}.\n\n```\n{{fenced}}\n```\nAgain {{a}}",
        }),
        ["a", "b"]
      );
    });

    test("reads the step's own property fields", () => {
      assert.deepStrictEqual(
        stepVariableNames({
          prompt: "plain",
          name: "Step for {{ticket}}",
          model: "{{model}}",
          endCondition: {
            type: "script",
            script: "npm test -- {{suite}}",
            env: { TARGET: "{{target}}" },
          },
          hooks: [{ event: "Stop", command: "echo {{hook}}" }],
        }).sort(),
        ["hook", "model", "suite", "target", "ticket"]
      );
    });

    test("reads a script step's script and env, where fenced text still counts", () => {
      assert.deepStrictEqual(
        stepVariableNames({
          type: "script",
          script: "```\n{{inFence}}\n```",
          env: { A: "{{envVar}}" },
        }).sort(),
        ["envVar", "inFence"]
      );
    });

    test("does not read an inline child's definition or a non-step value", () => {
      assert.deepStrictEqual(
        stepVariableNames({
          type: "workflow",
          workflow: { prompt: "{{childOnly}}" },
        }),
        []
      );
      assert.deepStrictEqual(stepVariableNames(undefined), []);
    });
  });
});
