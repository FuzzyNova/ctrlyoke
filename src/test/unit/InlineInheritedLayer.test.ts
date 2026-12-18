import * as assert from "assert";
import { suite, test } from "mocha";
import { computeInlineInheritedLayer } from "../../core/InlineInheritedLayer";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
} from "../../types/CtrlYokeTypes";

suite("InlineInheritedLayer", () => {
  const parent: PromptFile = {
    conditions: {
      gate: { usedAs: "endCondition", script: "parent-gate" },
    },
    endCondition: { use: "gate" },
    steps: [],
  };

  test("shows an inherited reference as the parent's resolved condition", () => {
    const layer = computeInlineInheritedLayer(parent, [
      { steps: [{ prompt: "x" }] } as AuthoredInlineWorkflowDefinition,
    ]);
    assert.strictEqual(layer.endCondition?.fromDepth, 0);
    assert.deepStrictEqual(layer.endCondition?.value, {
      script: "parent-gate",
      env: {},
    });
  });

  test("a same-named preset in the inline does not change what it inherits", () => {
    const layer = computeInlineInheritedLayer(parent, [
      {
        conditions: {
          gate: { usedAs: "endCondition", script: "child-gate" },
        },
        steps: [{ prompt: "x" }],
      } as unknown as AuthoredInlineWorkflowDefinition,
    ]);
    assert.strictEqual(
      (layer.endCondition?.value as { script?: string }).script,
      "parent-gate"
    );
  });

  test("an unresolvable reference is inherited as an unresolved marker", () => {
    const layer = computeInlineInheritedLayer(
      { ...parent, endCondition: { use: "missing" } },
      [
        {
          conditions: {
            missing: { usedAs: "endCondition", script: "child" },
          },
          steps: [{ prompt: "x" }],
        } as unknown as AuthoredInlineWorkflowDefinition,
      ]
    );
    const value = layer.endCondition?.value as {
      use?: string;
      script?: string;
    };
    assert.strictEqual(value.script, undefined);
    assert.notStrictEqual(value.use, "missing");
  });

  test("an enclosing level's reference resolves against that level, not the top root", () => {
    const layer = computeInlineInheritedLayer(parent, [
      {
        conditions: {
          gate: { usedAs: "endCondition", script: "middle-gate" },
        },
        endCondition: { use: "gate" },
        steps: [{ prompt: "x" }],
      } as unknown as AuthoredInlineWorkflowDefinition,
      { steps: [{ prompt: "y" }] } as AuthoredInlineWorkflowDefinition,
    ]);
    assert.strictEqual(layer.endCondition?.fromDepth, 1);
    assert.strictEqual(
      (layer.endCondition?.value as { script?: string }).script,
      "middle-gate"
    );
  });

  test("host variable overrides win over every enclosing level's own vars, as in a launch", () => {
    const withVars: PromptFile = { vars: { region: "host" }, steps: [] };
    const layer = computeInlineInheritedLayer(
      withVars,
      [
        {
          vars: { region: "middle", tier: "gold" },
          steps: [{ prompt: "x" }],
        } as unknown as AuthoredInlineWorkflowDefinition,
        { steps: [{ prompt: "y" }] } as AuthoredInlineWorkflowDefinition,
      ],
      new Set(),
      { region: "host" }
    );
    assert.deepStrictEqual(layer.vars?.value, { region: "host", tier: "gold" });
  });
});
