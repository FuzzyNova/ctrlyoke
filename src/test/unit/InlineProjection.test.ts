import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { stripInlineIdentities } from "../../core/InlineIdentity";
import {
  projectInlineDefinition,
  toAuthoredInlineDefinition,
  toRunInlineDefinition,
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
  type WorkflowStep,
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
    const namedDefinition = {
      type: "workflow",
      _runtime: { stepId: "c" },
      workflow: { name: "child1", steps: [{ prompt: "x" }] },
    } as unknown as SubWorkflowStep;
    const parent = {
      steps: [{ prompt: "p" }, unnamed, named, namedDefinition],
    } as PromptFile;
    assert.strictEqual(wrapperLabel(parent, "a"), "Build");
    assert.strictEqual(wrapperLabel(parent, "c"), "child1");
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

  suite("stable inline ids", () => {
    const runBody = (): AuthoredInlineWorkflowDefinition =>
      ({
        steps: [
          { prompt: "a", _runtime: { stepId: "p1" } },
          {
            parallel: [
              { prompt: "b", _runtime: { stepId: "p3" } },
              { prompt: "c", _runtime: { stepId: "p4" } },
            ],
            _runtime: { groupId: "inline-7" },
          },
        ],
      }) as unknown as AuthoredInlineWorkflowDefinition;

    test("a projection takes group and step ids from the body", () => {
      const projection = projectInlineDefinition(runBody());
      assert.deepStrictEqual(
        (projection.steps ?? []).map((step) => step._runtime?.stepId),
        ["p1", "p3", "p4"]
      );
      assert.deepStrictEqual(
        projection.parallelGroups?.map((group) => group.id),
        ["inline-7"]
      );
    });

    test("a projection of a body without ids is the positional one", () => {
      const projection = projectInlineDefinition({
        steps: [
          { prompt: "a" },
          { parallel: [{ prompt: "b" }, { prompt: "c" }] },
        ],
      });
      assert.deepStrictEqual(
        (projection.steps ?? []).map((step) => step._runtime?.stepId),
        ["p1", "p2.1", "p2.2"]
      );
      assert.strictEqual(projection.parallelGroups?.[0].id, "inline-1");
    });

    test("toRunInlineDefinition round trips a run body and toAuthored drops the ids", () => {
      const original = runBody();
      const projection = projectInlineDefinition(original);
      assert.deepStrictEqual(
        toRunInlineDefinition(projection, original),
        original
      );
      assert.deepStrictEqual(
        toAuthoredInlineDefinition(projection, original),
        stripInlineIdentities(original)
      );
    });

    test("toRunInlineDefinition keeps other runtime out of the body", () => {
      const original = runBody();
      const projection = projectInlineDefinition(original);
      (projection.steps ?? [])[0]._runtime = {
        stepId: "p1",
        sessionId: "leak",
      } as WorkflowStep["_runtime"];
      const run = toRunInlineDefinition(projection, original) as unknown as {
        steps: { _runtime: unknown }[];
      };
      assert.deepStrictEqual(run.steps[0]._runtime, { stepId: "p1" });
    });

    test("a shorthand has no ids in either form", () => {
      const original: AuthoredInlineWorkflowDefinition = { prompt: "only" };
      const projection = projectInlineDefinition(original);
      assert.strictEqual((projection.steps ?? [])[0]._runtime?.stepId, "p1");
      assert.deepStrictEqual(
        toRunInlineDefinition(projection, original),
        original
      );
    });

    test("an append to a shorthand turns it into the steps form with ids", () => {
      const original: AuthoredInlineWorkflowDefinition = { prompt: "first" };
      const projection = projectInlineDefinition(original);
      (projection.steps ??= []).push({
        prompt: "second",
        _runtime: { stepId: "p2" },
      } as WorkflowStep);
      assert.deepStrictEqual(toRunInlineDefinition(projection, original), {
        steps: [
          { prompt: "first", _runtime: { stepId: "p1" } },
          { prompt: "second", _runtime: { stepId: "p2" } },
        ],
      });
    });

    test("replaceInlineWrapper keeps the ids of every level only on request", () => {
      const nestedRun = {
        steps: [{ prompt: "n", _runtime: { stepId: "p1" } }],
      } as unknown as AuthoredInlineWorkflowDefinition;
      const outer = {
        type: "workflow",
        workflow: {
          steps: [
            { prompt: "x", _runtime: { stepId: "p1" } },
            {
              type: "workflow",
              workflow: {
                steps: [{ prompt: "old", _runtime: { stepId: "p1" } }],
              },
              _runtime: { stepId: "p4" },
            },
          ],
        },
      } as unknown as SubWorkflowStep;
      const kept = replaceInlineWrapper(outer, ["p4"], nestedRun, {
        keepIdentities: true,
      });
      const steps = (kept.workflow as unknown as { steps: any[] }).steps;
      assert.deepStrictEqual(steps[0]._runtime, { stepId: "p1" });
      assert.deepStrictEqual(steps[1]._runtime, { stepId: "p4" });
      assert.deepStrictEqual(steps[1].workflow, nestedRun);
      const authored = replaceInlineWrapper(outer, ["p4"], {
        steps: [{ prompt: "n" }],
      });
      assert.strictEqual(
        JSON.stringify(authored.workflow).includes("stepId"),
        false
      );
    });
  });
});
