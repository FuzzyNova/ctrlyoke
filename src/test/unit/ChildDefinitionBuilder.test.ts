import * as assert from "assert";
import {
  buildChildDefinition,
  buildChildDefinitionSnapshot,
  childDefinitionOfSnapshot,
  joinChildRun,
  splitChildRun,
} from "../../core/ChildDefinitionBuilder";
import type { SubWorkflowStep, WorkingFile } from "../../types/CtrlYokeTypes";
import type { ChildDefinitionInputs } from "../../types/SubWorkflowTypes";
import { EXECUTION_STATES } from "../../types/DashboardConstants";

suite("ChildDefinitionBuilder", () => {
  const inputs: ChildDefinitionInputs = {
    version: 1,
    builderVersion: 1,
    inherited: { vars: { parent: "p", shared: "parent" } },
    hostVars: { shared: "host" },
    settingsDefaults: { toolPermissions: { mode: "default" } },
    displayName: "child",
    wrapperBodyHash: "body",
    builtDefinitionHash: "definition",
  };
  test("layers vars, stable ids and recorded settings", () => {
    const wrapper = {
      type: "workflow",
      workflow: {
        vars: { shared: "inline" },
        steps: [{ prompt: "hello", _runtime: { stepId: "p7" } }],
      },
    } as SubWorkflowStep;
    const definition = buildChildDefinition(wrapper, inputs);
    assert.deepStrictEqual(definition.vars, { parent: "p", shared: "host" });
    assert.strictEqual(definition.steps?.[0]._runtime?.stepId, "p7");
    assert.deepStrictEqual(definition.toolPermissions, { mode: "default" });
    assert.strictEqual(definition.name, "child");
  });
  test("a rebuilt inline child resolves its worktree reference from the recorded parent catalog", () => {
    const wrapper = {
      type: "workflow",
      workflow: {
        worktree: { use: "lane" },
        worktreePresets: { lane: { mode: "named", branch: "own" } },
        steps: [{ prompt: "hello", _runtime: { stepId: "p7" } }],
      },
    } as SubWorkflowStep;
    const definition = buildChildDefinition(wrapper, {
      ...inputs,
      inherited: {
        ...inputs.inherited,
        worktreePresets: { lane: { mode: "managed", keep: true } },
      },
    });
    assert.deepStrictEqual(definition.worktree, {
      mode: "managed",
      keep: true,
    });
    assert.throws(
      () => buildChildDefinition(wrapper, inputs),
      /worktree: Preset 'lane' isn't defined in this workflow\./
    );
  });
  test("splits and joins execution state by stable id", () => {
    const wrapper = {
      type: "workflow",
      workflow: { steps: [{ prompt: "hello", _runtime: { stepId: "p7" } }] },
    } as SubWorkflowStep;
    const definition = buildChildDefinition(wrapper, inputs);
    const file: WorkingFile = {
      ...definition,
      startedAt: 123,
      definitionRevision: 1,
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.IDLE },
      steps: definition.steps,
    };
    const state = splitChildRun(file, "hash");
    const joined = joinChildRun(definition, state, 2);
    assert.strictEqual(joined.startedAt, 123);
    assert.strictEqual(joined.definitionRevision, 2);
    assert.strictEqual(joined.steps?.[0]._runtime?.stepId, "p7");
    assert.strictEqual(joined._runtime?.executionState, EXECUTION_STATES.IDLE);
  });
  test("an orphan joins its runtime onto the launch snapshot by step id", () => {
    const file: WorkingFile = {
      startedAt: 5,
      definitionRevision: 1,
      steps: [
        { prompt: "one", _runtime: { stepId: "p1", completedAt: 9 } },
        { prompt: "two", _runtime: { stepId: "p2" } },
      ],
      finalStep: { prompt: "final", _runtime: { stepId: "f" } },
      _runtime: { currentIndex: 1, executionState: EXECUTION_STATES.STOPPED },
    };
    const snapshot = buildChildDefinitionSnapshot("child", file);
    assert.deepStrictEqual(
      snapshot.steps.map((step) => step._runtime),
      [{ stepId: "p1" }, { stepId: "p2" }]
    );
    assert.deepStrictEqual(snapshot.finalStep?._runtime, { stepId: "f" });
    const joined = joinChildRun(
      childDefinitionOfSnapshot(snapshot),
      splitChildRun(file, "hash"),
      3
    );
    assert.strictEqual(joined.steps?.[0]._runtime?.completedAt, 9);
    assert.deepStrictEqual(joined.steps?.[1]._runtime, { stepId: "p2" });
    assert.strictEqual(
      joined._runtime?.executionState,
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(joined.definitionRevision, 3);
    assert.strictEqual(joined.name, undefined);
  });
});
