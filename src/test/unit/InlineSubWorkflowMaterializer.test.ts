import * as assert from "assert";
import { suite, test } from "mocha";
import { resolveExecutionProperties } from "../../types/ExecutionPropertyResolver";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import { projectInlineDefinition } from "../../core/InlineProjection";
import {
  EXECUTION_PROPERTY_KEYS,
  type ConditionPreset,
  type PromptStep,
  type AuthoredInlineWorkflowDefinition,
  type PromptFile,
  type SubWorkflowStep,
  type WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  HARNESS_IDS,
  SUB_WORKFLOW_WORKTREE_PLACEMENTS,
} from "../../types/DashboardConstants";
import {
  INLINE_INHERITED_EXECUTION_KEYS,
  classifyInlineChildWorktree,
  getInlineSubWorkflowPosition,
  inheritedParentRootOf,
  inlineParentRoot,
  layerInlineRoot,
  materializeInlineSubWorkflow,
  resolveInlineChildWorktree,
  substituteInlineStepName,
} from "../../utils/InlineSubWorkflowMaterializer";
import { WorktreePresetUnresolvedError } from "../../types/WorktreePresetResolver";

const STEP_2 = { label: "step 2" };

function inlineStep(
  workflow: SubWorkflowStep["workflow"],
  extra: Partial<SubWorkflowStep> = {}
): SubWorkflowStep {
  return { type: "workflow", workflow, ...extra } as SubWorkflowStep;
}

suite("InlineSubWorkflowMaterializer", () => {
  test("inherits every execution property except the run-scoped ones", () => {
    assert.deepStrictEqual(
      [...INLINE_INHERITED_EXECUTION_KEYS].sort(),
      EXECUTION_PROPERTY_KEYS.filter(
        (key) =>
          key !== "sessionId" &&
          key !== "resumeSession" &&
          key !== "priorContext"
      ).sort()
    );
    const parent: PromptFile = {
      name: "Parent",
      harness: "codex-cli",
      model: "parent-model",
      sandbox: true,
      sandboxMode: "read-only",
      reasoningEffort: "high",
      priorContextDetail: "summary",
      toolPermissions: { mode: "allowAll" },
      maxSteps: 7,
      vars: { value: "authored" },
      steps: [],
    };
    const { definition } = materializeInlineSubWorkflow(
      parent,
      { value: "cli-override" },
      inlineStep({ prompt: "{{value}}" }),
      STEP_2
    );
    // Authored vars only: a host re-applies its overrides to the child.
    assert.strictEqual(definition.harness, "codex-cli");
    assert.strictEqual(definition.model, "parent-model");
    assert.strictEqual(definition.sandbox, true);
    assert.strictEqual(definition.sandboxMode, "read-only");
    assert.strictEqual(definition.reasoningEffort, "high");
    assert.strictEqual(definition.priorContextDetail, "summary");
    assert.deepStrictEqual(definition.toolPermissions, { mode: "allowAll" });
    assert.strictEqual(definition.maxSteps, 7);
    assert.deepStrictEqual(definition.vars, { value: "authored" });
  });

  test("keeps the inline step's keys on the step and moves only worktree to the root", () => {
    const parent: PromptFile = { model: "parent-model", steps: [] };
    const { definition } = materializeInlineSubWorkflow(
      parent,
      {},
      inlineStep({
        prompt: "child",
        name: "Inner",
        model: "inline-model",
        enabled: true,
        color: "blue",
        worktree: { mode: "managed" },
      } as SubWorkflowStep["workflow"]),
      STEP_2
    );
    assert.deepStrictEqual(definition.steps, [
      {
        prompt: "child",
        name: "Inner",
        model: "inline-model",
        enabled: true,
        color: "blue",
      },
    ]);
    // The step overrides the inherited root at resolution, like any step.
    assert.strictEqual(definition.model, "parent-model");
    assert.deepStrictEqual(definition.worktree, { mode: "managed" });
    const root = definition as Record<string, unknown>;
    for (const key of ["enabled", "color", "prompt"]) {
      assert.ok(!(key in root), `${key} must not reach the child root`);
    }
  });

  test("a child's worktree reference resolves against the parent's catalog, never its own", () => {
    const parent: PromptFile = {
      worktreePresets: {
        lane: { mode: "named", branch: "parent-lane", setup: "npm ci" },
      },
      steps: [],
    };
    const body = {
      worktree: { use: "lane" },
      worktreePresets: { lane: { mode: "named", branch: "child-lane" } },
      steps: [{ prompt: "child" }],
    } as SubWorkflowStep["workflow"];
    const step = inlineStep(body);
    const { definition } = materializeInlineSubWorkflow(
      parent,
      {},
      step,
      STEP_2
    );
    assert.deepStrictEqual(definition.worktree, {
      mode: "named",
      branch: "parent-lane",
      setup: "npm ci",
    });
    // The child keeps its own catalog for its own agents' lanes.
    assert.deepStrictEqual(definition.worktreePresets, {
      lane: { mode: "named", branch: "child-lane" },
    });
    // The authored inline definition keeps its reference.
    assert.deepStrictEqual((step.workflow as { worktree?: unknown }).worktree, {
      use: "lane",
    });
    assert.deepStrictEqual(classifyInlineChildWorktree(definition).plan, {
      placement: SUB_WORKFLOW_WORKTREE_PLACEMENTS.NAMED,
      mergesIntoParent: false,
      namedBranch: "parent-lane",
    });
  });

  test("a child's reference the parent does not define fails, even when the child defines it", () => {
    assert.throws(
      () =>
        materializeInlineSubWorkflow(
          { steps: [] },
          {},
          inlineStep({
            worktree: { use: "lane" },
            worktreePresets: { lane: { mode: "managed" } },
            steps: [{ prompt: "child" }],
          } as SubWorkflowStep["workflow"]),
          STEP_2
        ),
      (error: Error) =>
        error instanceof WorktreePresetUnresolvedError &&
        error.message ===
          "worktree: Preset 'lane' isn't defined in this workflow."
    );
  });

  test("a catalog settings seeded into the parent root still resolves an inline child's reference", () => {
    const working = {
      worktreePresets: { lane: { mode: "managed", merge: true } },
      steps: [],
      _runtime: { settingsDefaultedKeys: ["worktreePresets"] },
    } as PromptFile;
    const child = inlineStep({
      worktree: { use: "lane" },
      steps: [{ prompt: "child" }],
    } as SubWorkflowStep["workflow"]);
    // Launch, dry run and chain materialization hand the child this root.
    assert.deepStrictEqual(
      materializeInlineSubWorkflow(inlineParentRoot(working), {}, child, STEP_2)
        .definition.worktree,
      { mode: "managed", merge: true }
    );
    // The rebuild path reads the recorded inherited root.
    assert.deepStrictEqual(
      resolveInlineChildWorktree(inheritedParentRootOf(working), {
        worktree: { use: "lane" },
        steps: [],
      }).worktree,
      { mode: "managed", merge: true }
    );
    // Other backfilled keys are still dropped.
    const defaulted = {
      ...working,
      model: "settings-model",
      _runtime: { settingsDefaultedKeys: ["worktreePresets", "model"] },
    } as PromptFile;
    assert.strictEqual(inlineParentRoot(defaulted).model, undefined);
  });

  test("the recorded parent root carries the catalog a rebuild resolves against", () => {
    const working: PromptFile = {
      worktreePresets: { lane: { mode: "managed", merge: true } },
      steps: [],
    };
    const inherited = inheritedParentRootOf(working);
    assert.deepStrictEqual(inherited.worktreePresets, working.worktreePresets);
    assert.notStrictEqual(inherited.worktreePresets, working.worktreePresets);
    assert.deepStrictEqual(
      resolveInlineChildWorktree(inherited, {
        worktree: { use: "lane" },
        steps: [],
      }).worktree,
      { mode: "managed", merge: true }
    );
  });

  test("never hands the child the parent's session or relative prior-context selectors", () => {
    for (const priorContext of [
      "previous",
      "all",
      [1, 2],
      { previous: 2 },
      { parent: "previous" },
      { parent: [1] },
      { parent: { previous: 2 } },
    ] as PromptFile["priorContext"][]) {
      for (const resumeSession of [true, false]) {
        const { definition } = materializeInlineSubWorkflow(
          {
            resumeSession,
            priorContext,
            sessionId: 1,
            steps: [],
          },
          {},
          inlineStep({ prompt: "child" }),
          STEP_2
        );
        assert.strictEqual(definition.resumeSession, undefined);
        assert.strictEqual(definition.priorContext, undefined);
        assert.strictEqual(definition.sessionId, undefined);
      }
    }
    const runAddress = { workflow: "release", run: 2 };
    assert.deepStrictEqual(
      materializeInlineSubWorkflow(
        { priorContext: runAddress, steps: [] },
        {},
        inlineStep({ prompt: "child" }),
        STEP_2
      ).definition.priorContext,
      runAddress
    );
  });

  test("inherits the parent's declared trusted external roots, null included", () => {
    const materialize = (trustedExternalRoots: string[] | null | undefined) =>
      materializeInlineSubWorkflow(
        { trustedExternalRoots, steps: [] },
        {},
        inlineStep({ prompt: "child" }),
        STEP_2
      ).definition;
    assert.deepStrictEqual(materialize(["/approved"]).trustedExternalRoots, [
      "/approved",
    ]);
    assert.strictEqual(materialize(null).trustedExternalRoots, null);
    assert.ok(!("trustedExternalRoots" in materialize(undefined)));
  });

  test("names the child exactly from the step name, else the parent and position", () => {
    const parent: PromptFile = { name: "Parent", steps: [] };
    assert.strictEqual(
      materializeInlineSubWorkflow(
        parent,
        {},
        inlineStep({ prompt: "child" }, { name: "check src/core" }),
        STEP_2,
        "Actual lineage name"
      ).displayName,
      "check src/core"
    );
    const unnamed = materializeInlineSubWorkflow(
      parent,
      {},
      inlineStep({ prompt: "child" }),
      { label: "final step pass 3" },
      "Actual lineage name"
    );
    assert.strictEqual(
      unnamed.displayName,
      "Actual lineage name · final step pass 3"
    );
    assert.strictEqual(unnamed.definition.name, unnamed.displayName);
  });

  test("uses the dispatch-substituted display name without changing child fields", () => {
    const result = materializeInlineSubWorkflow(
      { vars: { name: "run-start" }, steps: [] },
      { name: "dispatch" },
      inlineStep({ prompt: "{{name}}", name: "{{name}}" }),
      STEP_2,
      "Parent",
      "dispatch"
    );
    assert.strictEqual(result.displayName, "dispatch");
    assert.strictEqual(result.definition.steps?.[0].name, "{{name}}");
    assert.strictEqual(
      (result.definition.steps?.[0] as { prompt?: string }).prompt,
      "{{name}}"
    );
  });

  test("a name that substitutes to nothing gets the default label", () => {
    const result = materializeInlineSubWorkflow(
      { vars: { name: "" }, steps: [] },
      { name: "" },
      inlineStep({ prompt: "child", name: "{{name}}" }),
      STEP_2,
      "Parent",
      ""
    );
    assert.strictEqual(result.displayName, "Parent · step 2");
  });

  test("a name that cannot substitute gets the default label, never its {{…}} text", () => {
    const step = inlineStep({ prompt: "child" }, { name: "{{missing}} lane" });
    const name = substituteInlineStepName(step, {}, 1);
    assert.strictEqual(name, "");
    const result = materializeInlineSubWorkflow(
      { steps: [] },
      {},
      step,
      STEP_2,
      "Parent",
      name
    );
    assert.strictEqual(result.displayName, "Parent · step 2");
    assert.strictEqual(result.definition.name, "Parent · step 2");
  });

  test("a name that substitutes is the child's name, and no name stays unnamed", () => {
    assert.strictEqual(
      substituteInlineStepName(
        inlineStep({ prompt: "child" }, { name: "{{area}} lane" }),
        { area: "core" },
        1
      ),
      "core lane"
    );
    assert.strictEqual(
      substituteInlineStepName(inlineStep({ prompt: "child" }), {}, 1),
      undefined
    );
  });

  test("labels a queue step by number and a final step by its pass", () => {
    assert.deepStrictEqual(
      getInlineSubWorkflowPosition({ isFinalStep: false, stepIndex: 2 }),
      { label: "step 3" }
    );
    assert.deepStrictEqual(
      getInlineSubWorkflowPosition({ isFinalStep: true, passNumber: 2 }),
      { label: "final step pass 2" }
    );
  });

  suite("layers", () => {
    const parent: PromptFile = {
      harness: "claude-cli",
      model: "parent-model",
      sandbox: true,
      maxSteps: 7,
      steps: [],
    };
    const materialize = (
      workflow: Record<string, unknown>,
      root: PromptFile = parent
    ) =>
      materializeInlineSubWorkflow(
        root,
        {},
        inlineStep(workflow as SubWorkflowStep["workflow"]),
        STEP_2
      ).definition as PromptFile & { steps: WorkflowStep[] };

    test("inline root keys beat the parent root, and a step key beats both", () => {
      const definition = materialize({
        model: "inline-model",
        steps: [{ prompt: "one" }, { prompt: "two", model: "step-model" }],
      });
      assert.strictEqual(definition.model, "inline-model");
      assert.strictEqual(definition.harness, "claude-cli");
      assert.strictEqual(definition.sandbox, true);
      assert.deepStrictEqual(
        definition.steps.map((step) => (step as { model?: string }).model),
        [undefined, "step-model"]
      );
    });

    test("an inline root null clears an inherited value instead of re-inheriting", () => {
      const definition = materialize({
        toolPermissions: null,
        steps: [{ prompt: "one" }],
      });
      const root = definition as unknown as Record<string, unknown>;
      assert.strictEqual(root.toolPermissions, null);
      assert.strictEqual(
        materialize(
          { steps: [{ prompt: "one" }] },
          { ...parent, toolPermissions: { mode: "allowAll" } }
        ).toolPermissions?.mode,
        "allowAll"
      );
    });

    test("run-scoped keys are kept inside the definition, never taken from the parent", () => {
      const runScopedParent: PromptFile = {
        ...parent,
        resumeSession: true,
        priorContext: "previous",
        sessionId: 1,
      };
      // On the parent's root `{ parent }` means the parent's own parent, so a
      // child that inherited it would read two levels up.
      assert.strictEqual(
        materialize(
          { steps: [{ prompt: "one" }, { prompt: "two" }] },
          { ...parent, priorContext: { parent: "previous" } }
        ).priorContext,
        undefined
      );
      assert.deepStrictEqual(
        materialize(
          {
            priorContext: { parent: [1] },
            steps: [{ prompt: "one" }, { prompt: "two" }],
          },
          { ...parent, priorContext: { parent: "all" } }
        ).priorContext,
        { parent: [1] }
      );
      const inherited = materialize(
        { steps: [{ prompt: "one" }, { prompt: "two" }] },
        runScopedParent
      );
      assert.strictEqual(inherited.resumeSession, undefined);
      assert.strictEqual(inherited.priorContext, undefined);
      assert.strictEqual(inherited.sessionId, undefined);
      const own = materialize(
        {
          resumeSession: false,
          priorContext: "previous",
          steps: [{ prompt: "one" }, { prompt: "two", sessionId: 1 }],
        },
        runScopedParent
      );
      assert.strictEqual(own.resumeSession, false);
      assert.strictEqual(own.priorContext, "previous");
      assert.strictEqual((own.steps[1] as { sessionId?: number }).sessionId, 1);
    });

    test("vars: parent authored, then inline, then host overrides", () => {
      const withVars: PromptFile = {
        ...parent,
        vars: { a: "parent", b: "parent", c: "parent" },
      };
      const run = (hostOverrides?: Record<string, string>) =>
        materializeInlineSubWorkflow(
          withVars,
          // The effective vars never become the child's vars.
          { a: "effective", b: "effective", c: "effective" },
          inlineStep({ prompt: "x", vars: { b: "inline", d: "inline" } }),
          STEP_2,
          undefined,
          undefined,
          hostOverrides
        ).definition.vars;
      assert.deepStrictEqual(run(), {
        a: "parent",
        b: "inline",
        c: "parent",
        d: "inline",
      });
      assert.deepStrictEqual(run({ b: "cli", e: "cli" }), {
        a: "parent",
        b: "cli",
        c: "parent",
        d: "inline",
        e: "cli",
      });
    });

    test("maxSteps: the inline value, else the parent's", () => {
      assert.strictEqual(
        materialize({ steps: [{ prompt: "one" }] }).maxSteps,
        7
      );
      assert.strictEqual(
        materialize({ maxSteps: 3, steps: [{ prompt: "one" }] }).maxSteps,
        3
      );
      assert.strictEqual(materialize({ prompt: "x", maxSteps: 2 }).maxSteps, 2);
      assert.strictEqual(
        materialize({ prompt: "x" }, { steps: [], maxSteps: "{{n}}" as never })
          .maxSteps,
        "{{n}}"
      );
    });

    test("trustedExternalRoots is always the parent's", () => {
      const definition = materialize(
        { steps: [{ prompt: "one" }] },
        { ...parent, trustedExternalRoots: ["/approved"] }
      );
      assert.deepStrictEqual(definition.trustedExternalRoots, ["/approved"]);
      assert.ok(
        !("trustedExternalRoots" in materialize({ steps: [{ prompt: "one" }] }))
      );
    });

    test("worktree: omitted stays omitted, false and explicit values are kept", () => {
      const omitted = materialize(
        { steps: [{ prompt: "one" }] },
        {
          ...parent,
          worktree: { mode: "managed" },
        }
      );
      assert.ok(!("worktree" in omitted));
      assert.strictEqual(
        materialize({ worktree: false, steps: [{ prompt: "one" }] }).worktree,
        false
      );
      assert.strictEqual(
        materialize({ prompt: "x", worktree: false }).worktree,
        false
      );
      assert.deepStrictEqual(
        materialize({ prompt: "x", worktree: { mode: "managed" } }).worktree,
        { mode: "managed" }
      );
    });

    test("a child uses its own usage guard and never inherits its parent's", () => {
      const root = { ...parent, usageGuard: { pauseAtPercentUsed: 80 } };
      assert.strictEqual(
        materialize({ prompt: "one" }, root).usageGuard,
        undefined
      );
      assert.deepStrictEqual(
        materialize(
          { prompt: "one", usageGuard: { pauseAtPercentUsed: 95 } },
          root
        ).usageGuard,
        { pauseAtPercentUsed: 95 }
      );
    });

    test("conditions and worktreePresets are the inline definition's own", () => {
      const definition = materialize(
        {
          conditions: { gate: { usedAs: "endCondition", script: "true" } },
          worktreePresets: { lane: { mode: "managed" } },
          steps: [{ prompt: "one" }],
        },
        {
          ...parent,
          conditions: { other: { usedAs: "endCondition", script: "false" } },
        } as PromptFile
      );
      assert.deepStrictEqual(Object.keys(definition.conditions ?? {}), [
        "gate",
      ]);
      assert.deepStrictEqual(Object.keys(definition.worktreePresets ?? {}), [
        "lane",
      ]);
    });

    test("materializes a parallel group, a final-only definition and a nested shorthand", () => {
      const parallel = materialize({
        steps: [
          { prompt: "setup" },
          { parallel: [{ prompt: "a" }, { prompt: "b" }] },
        ],
      });
      assert.strictEqual(parallel.steps.length, 3);
      assert.strictEqual(parallel.parallelGroups?.length, 1);
      const finalOnly = materialize({
        steps: [],
        finalStep: { prompt: "end" },
      });
      assert.strictEqual(finalOnly.steps.length, 0);
      assert.strictEqual(
        (finalOnly.finalStep as { prompt?: string }).prompt,
        "end"
      );
      const nested = materialize({
        type: "workflow",
        workflow: { prompt: "inner", worktree: false },
      });
      assert.strictEqual(nested.steps.length, 1);
      assert.strictEqual(
        (nested.steps[0] as { type?: string }).type,
        "workflow"
      );
    });

    test("names: wrapper, then the inline definition, then the parent label", () => {
      const named = (
        workflow: Record<string, unknown>,
        stepName?: string,
        substituted?: string
      ) =>
        materializeInlineSubWorkflow(
          { name: "Parent", steps: [] },
          { who: "core" },
          inlineStep(workflow as SubWorkflowStep["workflow"], {
            name: stepName,
          }),
          STEP_2,
          undefined,
          substituted
        );
      assert.strictEqual(
        named({ name: "Inner", steps: [{ prompt: "x" }] }, "Outer", "Outer")
          .displayName,
        "Outer"
      );
      const inner = named({ name: "{{who}} lane", steps: [{ prompt: "x" }] });
      assert.strictEqual(inner.displayName, "core lane");
      assert.strictEqual(inner.definition.name, "core lane");
      assert.strictEqual(
        named({ steps: [{ prompt: "x" }] }).displayName,
        "Parent · step 2"
      );
      // A shorthand name labels the child and stays on its step.
      const shorthand = named({ prompt: "x", name: "Solo" });
      assert.strictEqual(shorthand.displayName, "Solo");
      assert.strictEqual(shorthand.definition.steps?.[0].name, "Solo");
    });
  });

  suite("inherited condition references", () => {
    const parentGate: ConditionPreset = {
      usedAs: "endCondition",
      script: "parent-gate",
      onFail: "stopWorkflow",
    };
    const childGate: ConditionPreset = {
      usedAs: "endCondition",
      script: "child-gate",
      onFail: "stopWorkflow",
    };
    const parentWith = (overrides: Partial<PromptFile> = {}): PromptFile => ({
      conditions: { gate: parentGate },
      endCondition: { use: "gate" },
      steps: [],
      ...overrides,
    });
    const materialize = (parent: PromptFile, workflow: object) =>
      materializeInlineSubWorkflow(
        parent,
        {},
        inlineStep(workflow as SubWorkflowStep["workflow"]),
        STEP_2
      ).definition;
    const resolveChild = (definition: PromptFile) =>
      resolveExecutionProperties(
        (definition.steps?.[0] ?? { prompt: "x" }) as PromptStep,
        definition,
        {
          defaults: {
            harness: HARNESS_IDS.CLAUDE_CLI,
            modelsByHarness: {},
            additionalArgsByHarness: {},
            executionMode: "headless",
            resumeSession: false,
          },
          hostCanProvidePty: false,
        }
      ).properties;

    test("a multi-step inline with no presets gets the parent's gate", () => {
      const definition = materialize(parentWith(), {
        steps: [{ prompt: "one" }, { prompt: "two" }],
      });
      assert.strictEqual(
        (definition.endCondition as { script?: string }).script,
        "parent-gate"
      );
      const properties = resolveChild(definition);
      assert.strictEqual(properties.endCondition?.script, "parent-gate");
      assert.strictEqual(properties.unresolvedConditions, undefined);
    });

    test("a single-step inline without presets gets the parent's gate", () => {
      const definition = materialize(parentWith(), { prompt: "solo" });
      const properties = resolveChild(definition);
      assert.strictEqual(properties.endCondition?.script, "parent-gate");
      assert.strictEqual(properties.unresolvedConditions, undefined);
    });

    test("an inline that defines a different preset of the same name still gets the parent's", () => {
      const definition = materialize(parentWith(), {
        conditions: { gate: childGate },
        steps: [{ prompt: "one" }],
      });
      assert.strictEqual(
        resolveChild(definition).endCondition?.script,
        "parent-gate"
      );
    });

    test("the inline's own reference still resolves against its own presets", () => {
      const definition = materialize(parentWith(), {
        conditions: { gate: childGate },
        endCondition: { use: "gate" },
        steps: [{ prompt: "one" }],
      });
      assert.strictEqual(
        resolveChild(definition).endCondition?.script,
        "child-gate"
      );
    });

    test("a single-step inline resolves its own reference and reports a missing one", () => {
      const definition = materialize(parentWith(), {
        prompt: "solo",
        conditions: { gate: childGate },
        endCondition: { use: "gate" },
      });
      assert.strictEqual(
        resolveChild(definition).endCondition?.script,
        "child-gate"
      );
      const missing = materialize(parentWith(), {
        prompt: "solo",
        conditions: { gate: childGate },
        endCondition: { use: "missing" },
      });
      const properties = resolveChild(missing);
      assert.strictEqual(properties.endCondition, undefined);
      assert.match(
        properties.unresolvedConditions?.endCondition?.message ?? "",
        /missing/
      );
    });

    test("an unresolvable parent reference is reported as the parent's and no child preset satisfies it", () => {
      const parent = parentWith({ endCondition: { use: "missing" } });
      const definition = materialize(parent, {
        conditions: { missing: childGate },
        steps: [{ prompt: "one" }],
      });
      const properties = resolveChild(definition);
      assert.strictEqual(properties.endCondition, undefined);
      const unresolved = properties.unresolvedConditions?.endCondition;
      assert.match(unresolved?.message ?? "", /'missing'.*parent/);
    });

    test("the unresolved marker survives a second inline boundary", () => {
      const parent = parentWith({ preCondition: { use: "missing" } });
      const outer = materialize(parent, {
        steps: [{ prompt: "one" }],
      });
      const inner = layerInlineRoot(outer, {
        conditions: { missing: { ...childGate, usedAs: "preCondition" } },
        steps: [],
      });
      const properties = resolveChild({
        ...inner,
        steps: [{ prompt: "x" }],
      });
      assert.match(
        properties.unresolvedConditions?.preCondition?.message ?? "",
        /'missing'.*parent/
      );
    });

    test("a resolved reference substitutes its params once, in the child", () => {
      const parent = parentWith({
        conditions: {
          gate: { ...parentGate, params: ["TARGET"] },
        },
        endCondition: { use: "gate", params: { TARGET: "{{v}}" } },
        vars: { v: "{{w}}", w: "twice" },
      });
      const definition = materialize(parent, { prompt: "solo" });
      const properties = resolveChild(definition);
      assert.strictEqual(properties.endCondition?.env?.TARGET, "{{v}}");
      const substituted = VarSubstitutor.applyToResolvedProperties(
        properties,
        definition.vars ?? {}
      );
      // A second pass would turn the substituted `{{w}}` into "twice".
      assert.strictEqual(substituted.endCondition?.env?.TARGET, "{{w}}");
    });
  });

  suite("classifyInlineChildWorktree", () => {
    const classify = (workflow: SubWorkflowStep["workflow"], parent = {}) =>
      classifyInlineChildWorktree(
        materializeInlineSubWorkflow(
          parent as PromptFile,
          {},
          inlineStep(workflow),
          STEP_2
        ).definition
      );

    test("an omitted worktree inherits the parent's checkout, even when the parent declares one", () => {
      for (const workflow of [
        { prompt: "x" },
        { steps: [{ prompt: "x" }] },
        { steps: [], finalStep: { prompt: "x" } },
      ]) {
        const result = classify(workflow as SubWorkflowStep["workflow"], {
          worktree: { mode: "managed" },
        });
        assert.strictEqual(result.ownsCheckout, false);
        assert.strictEqual(
          result.plan.placement,
          SUB_WORKFLOW_WORKTREE_PLACEMENTS.INHERITED
        );
      }
    });

    test("an explicit false is the main checkout, not inheritance", () => {
      for (const workflow of [
        { prompt: "x", worktree: false },
        { worktree: false, steps: [{ prompt: "x" }] },
      ]) {
        const result = classify(workflow as SubWorkflowStep["workflow"]);
        assert.strictEqual(result.ownsCheckout, true);
        assert.strictEqual(
          result.plan.placement,
          SUB_WORKFLOW_WORKTREE_PLACEMENTS.MAIN_CHECKOUT
        );
      }
    });

    test("classifies a run-start-resolved selector, not its placeholder", () => {
      const result = classifyInlineChildWorktree({
        steps: [{ prompt: "x" }],
        vars: { branch: "feature/x" },
        worktree: { mode: "named", branch: "{{branch}}" },
      } as PromptFile);
      assert.strictEqual(result.ownsCheckout, true);
      assert.strictEqual(
        result.plan.placement,
        SUB_WORKFLOW_WORKTREE_PLACEMENTS.NAMED
      );
      assert.strictEqual(result.plan.namedBranch, "feature/x");
    });
  });

  suite("stable inline ids", () => {
    const body = {
      steps: [
        { prompt: "a" },
        { parallel: [{ prompt: "b" }, { prompt: "c" }] },
        { prompt: "d" },
        { parallel: [{ prompt: "e" }, { prompt: "f" }] },
      ],
    } as unknown as SubWorkflowStep["workflow"];

    test("a child's step and group ids equal the projection's, built twice alike", () => {
      const build = (workflow: SubWorkflowStep["workflow"]) =>
        materializeInlineSubWorkflow(
          { steps: [] },
          {},
          inlineStep(workflow),
          STEP_2
        ).definition;
      const first = build(body);
      const second = build(body);
      const projection = projectInlineDefinition(
        body as AuthoredInlineWorkflowDefinition
      );
      const ids = (file: PromptFile) => ({
        steps: (file.steps ?? []).map((step) => step._runtime?.stepId),
        groups: (file.parallelGroups ?? []).map((group) => group.id),
      });
      assert.deepStrictEqual(ids(first), ids(projection));
      assert.deepStrictEqual(ids(second), ids(first));
      assert.deepStrictEqual(ids(first).groups, ["inline-1", "inline-2"]);
    });

    test("ids the body holds are the child's ids", () => {
      const held = {
        steps: [
          { prompt: "a", _runtime: { stepId: "p4" } },
          {
            parallel: [
              { prompt: "b", _runtime: { stepId: "p5" } },
              { prompt: "c", _runtime: { stepId: "p6" } },
            ],
            _runtime: { groupId: "inline-8" },
          },
        ],
      } as unknown as SubWorkflowStep["workflow"];
      const { definition } = materializeInlineSubWorkflow(
        { steps: [] },
        {},
        inlineStep(held),
        STEP_2
      );
      assert.deepStrictEqual(
        definition.steps?.map((step) => step._runtime?.stepId),
        ["p4", "p5", "p6"]
      );
      assert.deepStrictEqual(
        definition.parallelGroups?.map((group) => group.id),
        ["inline-8"]
      );
    });

    test("does not change the body it was given", () => {
      const snapshot = structuredClone(body);
      materializeInlineSubWorkflow({ steps: [] }, {}, inlineStep(body), STEP_2);
      assert.deepStrictEqual(body, snapshot);
    });
  });
});
