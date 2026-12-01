import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import {
  projectInlineDefinition,
  toAuthoredInlineDefinition,
  resolveInlineWrapper,
  resolveInlinePath,
  replaceInlineWrapper,
} from "../../core/InlineProjection";
import {
  pendingWrapperLabel,
  wrapperLabel,
} from "../../core/orchestration/InlineProjectionResolution";
import { STEP_KEY_FORMAT } from "../../types/DashboardConstants";
import { getWorkflowStepDisplayText } from "../../utils/InlineWorkflowSummary";
import {
  layerInlineRoot,
  materializeInlineSubWorkflow,
} from "../../utils/InlineSubWorkflowMaterializer";
import {
  type AuthoredInlineWorkflowDefinition,
  type SubWorkflowStep,
  type PromptFile,
} from "../../types/CtrlYokeTypes";

suite("InlineProjection", () => {
  test("round trips fixture definitions and nested topology", () => {
    const fixture = JSON.parse(
      fs.readFileSync(
        path.resolve(
          __dirname,
          "../../../src/test/fixtures/prompts/inline-authored.ctrlyoke.json"
        ),
        "utf8"
      )
    ) as { steps: SubWorkflowStep[] };
    for (const wrapper of fixture.steps) {
      const original = wrapper.workflow as AuthoredInlineWorkflowDefinition;
      assert.deepStrictEqual(
        toAuthoredInlineDefinition(projectInlineDefinition(original), original),
        original
      );
    }
    const nested: AuthoredInlineWorkflowDefinition = {
      steps: [
        {
          parallel: [
            { type: "workflow", workflow: { prompt: "inner" } },
            { prompt: "other" },
          ],
        },
      ],
      finalStep: { type: "workflow", workflow: { prompt: "final" } },
    };
    const projection = projectInlineDefinition(nested);
    assert.deepStrictEqual(
      toAuthoredInlineDefinition(projection, nested),
      nested
    );
    assert.ok(resolveInlineWrapper(projection, "p1.1"));
    assert.ok(resolveInlineWrapper(projection, "finalStep"));
    assert.strictEqual(resolveInlineWrapper(projection, "p1.2"), undefined);
    assert.strictEqual(resolveInlineWrapper(projection, "missing"), undefined);
  });
  test("preserves shorthand and null, strips runtime, and expands when needed", () => {
    const original = {
      prompt: "one",
      worktree: null,
    } as unknown as AuthoredInlineWorkflowDefinition;
    const projection = projectInlineDefinition(original);
    assert.deepStrictEqual(
      toAuthoredInlineDefinition(projection, original),
      original
    );
    projection.steps!.push({ prompt: "two", _runtime: { stepId: "extra" } });
    assert.deepStrictEqual(toAuthoredInlineDefinition(projection, original), {
      worktree: null,
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
  });
  test("walks and replaces nested wrappers without mutation", () => {
    const wrapper: SubWorkflowStep = {
      type: "workflow",
      _runtime: { stepId: "root" },
      workflow: {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "workflow", workflow: { prompt: "old" } }],
            },
          },
        ],
      },
    };
    const before = structuredClone(wrapper);
    const root: PromptFile = { steps: [wrapper] };
    assert.ok(resolveInlinePath(root, ["root", "p1", "p1"]));
    const one = replaceInlineWrapper(wrapper, [], { prompt: "new" });
    assert.deepStrictEqual(one.workflow, { prompt: "new" });
    const two = replaceInlineWrapper(wrapper, ["p1", "p1"], { prompt: "new" });
    assert.deepStrictEqual(
      resolveInlinePath({ steps: [two] }, ["root", "p1", "p1"])?.workflow,
      { prompt: "new" }
    );
    assert.deepStrictEqual(wrapper, before);
  });
  test("shares inheritance with materialization", () => {
    const parent: PromptFile = {
      vars: { a: "parent", b: "parent" },
      maxSteps: 4,
      model: "parent",
      trustedExternalRoots: ["root"],
    };
    const wrapper: SubWorkflowStep = {
      type: "workflow",
      workflow: { steps: [{ prompt: "x" }], vars: { a: "child" } },
    };
    const normalized = projectInlineDefinition(
      wrapper.workflow as AuthoredInlineWorkflowDefinition
    );
    const layered = layerInlineRoot(parent, normalized, { b: "host" });
    const materialized = materializeInlineSubWorkflow(
      parent,
      {},
      wrapper,
      { label: "step 1" },
      undefined,
      undefined,
      { b: "host" }
    ).definition;
    assert.deepStrictEqual(layered.vars, materialized.vars);
    assert.strictEqual(layered.maxSteps, materialized.maxSteps);
    assert.strictEqual(layered.model, materialized.model);
    assert.deepStrictEqual(
      layered.trustedExternalRoots,
      materialized.trustedExternalRoots
    );
  });

  test("breadcrumb labels are the step list's label for the step, not its position", () => {
    const named = {
      type: "workflow",
      name: "Build",
      _runtime: { stepId: "a" },
      workflow: { steps: [{ prompt: "x" }] },
    } as unknown as SubWorkflowStep;
    const unnamed = {
      type: "workflow",
      _runtime: { stepId: "b" },
      workflow: { steps: [{ prompt: "x" }, { prompt: "y" }] },
    } as unknown as SubWorkflowStep;
    const parent = { steps: [{ prompt: "p" }, unnamed, named] } as PromptFile;
    assert.strictEqual(wrapperLabel(parent, "a"), "Build");
    assert.strictEqual(
      wrapperLabel(parent, "b"),
      getWorkflowStepDisplayText(unnamed)
    );
    // Moving the step does not rename it.
    const moved = { steps: [unnamed, { prompt: "p" }, named] } as PromptFile;
    assert.strictEqual(wrapperLabel(moved, "b"), wrapperLabel(parent, "b"));
    const withFinal = {
      steps: [],
      finalStep: unnamed,
    } as unknown as PromptFile;
    assert.strictEqual(
      wrapperLabel(withFinal, STEP_KEY_FORMAT.FINAL_STEP),
      getWorkflowStepDisplayText(unnamed)
    );
    assert.strictEqual(
      pendingWrapperLabel({
        wrapperFields: {},
        placement: { afterIndex: 4 },
      }),
      "Inline workflow: no steps"
    );
  });
});
