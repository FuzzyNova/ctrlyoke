import * as assert from "assert";
import { suite, test } from "mocha";
import type {
  PromptStep,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { STEP_TYPES } from "../../types/DashboardConstants";
import {
  agentLaneParts,
  laneOrPromptStep,
  materializeMcpWorktreePreset,
  MCP_NO_WORKTREE_PRESETS_MESSAGE,
  summarizeMcpWorktreePresets,
  wrapPromptStepAsLane,
} from "../../utils/McpWorktreePresetResolver";
import {
  formatUngatedAppendedStepsWarning,
  summarizeMcpConditionPresets,
  materializeMcpConditionPreset,
  materializeMcpScriptPreset,
} from "../../utils/McpConditionPresetResolver";
import {
  formatDeclaredPresetList,
  getDeclaredPreset,
} from "../../utils/McpNamedPresets";

const PROTOTYPE_NAMES = [
  "toString",
  "constructor",
  "__proto__",
  "hasOwnProperty",
];

function workflowWith(
  worktreePresets?: WorkingFile["worktreePresets"]
): WorkingFile {
  return {
    startedAt: 1,
    definitionRevision: 1,
    steps: [{ prompt: "existing" }],
    ...(worktreePresets ? { worktreePresets } : {}),
  };
}

suite("McpNamedPresets", () => {
  test("looks up own properties only", () => {
    const presets = { lane: 1 };
    assert.strictEqual(getDeclaredPreset(presets, "lane"), 1);
    assert.strictEqual(getDeclaredPreset(undefined, "lane"), undefined);
    for (const name of PROTOTYPE_NAMES) {
      assert.strictEqual(getDeclaredPreset(presets, name), undefined, name);
    }
  });

  test("formats declared names in order, or none", () => {
    assert.strictEqual(formatDeclaredPresetList(undefined), "none");
    assert.strictEqual(formatDeclaredPresetList({}), "none");
    assert.strictEqual(
      formatDeclaredPresetList(
        { b: 1, a: 2 },
        (name, value) => `${name}=${value}`
      ),
      "b=1, a=2"
    );
  });

  test("condition presets share the own-property lookup", () => {
    const workingFile: WorkingFile = {
      startedAt: 1,
      definitionRevision: 1,
      steps: [],
      conditions: {
        committed: { usedAs: "endCondition", script: "git status --porcelain" },
      },
    };
    for (const name of PROTOTYPE_NAMES) {
      assert.throws(
        () =>
          materializeMcpConditionPreset(workingFile, "endCondition", {
            use: name,
          }),
        /unknown condition preset .*Available presets: committed\./
      );
    }
  });
});

suite("McpWorktreePresetResolver", () => {
  test("hides presets from agents without changing authored resolution", () => {
    const file = workflowWith({
      hidden: { mode: "managed", mcp: false },
      visible: { mode: "managed" },
    });
    file.conditions = {
      committed: {
        usedAs: "any",
        script: "true",
        onFail: "continue",
        mcp: false,
      },
      visible: { usedAs: "endCondition", script: "true" },
    };
    assert.deepStrictEqual(
      summarizeMcpWorktreePresets(file).map((p) => p.name),
      ["visible"]
    );
    assert.throws(
      () => materializeMcpWorktreePreset(file, { use: "hidden" }),
      /Available presets: visible/
    );
    assert.deepStrictEqual(
      summarizeMcpConditionPresets(file, 0).map((p) => p.name),
      ["visible"]
    );
    assert.throws(
      () =>
        materializeMcpConditionPreset(file, "endCondition", {
          use: "committed",
        }),
      /Available presets: visible/
    );
    assert.throws(
      () => materializeMcpScriptPreset(file, { use: "committed" }),
      /Available script presets: none/
    );
    assert.ok(
      !formatUngatedAppendedStepsWarning(file, [], [1])?.includes(
        '"use": "committed"'
      )
    );
  });

  test("summarizes presets with merge and a first-line setup preview", () => {
    assert.deepStrictEqual(summarizeMcpWorktreePresets(workflowWith()), []);
    assert.deepStrictEqual(
      summarizeMcpWorktreePresets(
        workflowWith({
          lane: { mode: "managed", merge: true, setup: "npm ci\necho done" },
          scratch: { mode: "managed", keep: true },
          docs: { mode: "named", branch: "agent/docs" },
        })
      ),
      [
        { name: "lane", mode: "managed", merge: true, setup: "npm ci" },
        { name: "scratch", mode: "managed", merge: false, setup: "" },
        {
          name: "docs",
          mode: "named",
          branch: "agent/docs",
          merge: false,
          setup: "",
        },
      ]
    );
  });

  test("copies the declared preset by value", () => {
    const workingFile = workflowWith({
      lane: { mode: "managed", merge: true, base: "main", setup: "npm ci" },
    });
    const copy = materializeMcpWorktreePreset(workingFile, { use: "lane" });
    assert.deepStrictEqual(copy, {
      mode: "managed",
      merge: true,
      base: "main",
      setup: "npm ci",
    });
    workingFile.worktreePresets!.lane.setup = "echo later";
    assert.strictEqual(copy.setup, "npm ci");
  });

  test("rejects unknown and prototype names with the available list", () => {
    const workingFile = workflowWith({
      lane: { mode: "managed" },
      review: { mode: "managed" },
    });
    for (const name of ["missing", ...PROTOTYPE_NAMES]) {
      assert.throws(
        () => materializeMcpWorktreePreset(workingFile, { use: name }),
        /unknown worktree preset .*Available presets: lane, review\. workflow_status lists each preset under metadata\.worktreePresets\./,
        name
      );
    }
  });

  test("rejects any reference when the workflow declares no presets", () => {
    for (const workingFile of [workflowWith(), workflowWith({})]) {
      assert.throws(
        () => materializeMcpWorktreePreset(workingFile, { use: "lane" }),
        (error: Error) =>
          error.message === `worktree: ${MCP_NO_WORKTREE_PRESETS_MESSAGE}.`
      );
    }
  });

  test("wraps a prompt step into a lane and reads its prompt step back", () => {
    const step: PromptStep = {
      prompt: "implement",
      name: "API",
      model: "opus",
      endCondition: { script: "git status --porcelain" },
    };
    const lane = wrapPromptStepAsLane(step, { mode: "managed", merge: true });
    assert.deepStrictEqual(lane, {
      type: STEP_TYPES.WORKFLOW,
      name: "API",
      workflow: {
        prompt: "implement",
        model: "opus",
        endCondition: { script: "git status --porcelain" },
        worktree: { mode: "managed", merge: true },
      },
    });
    assert.deepStrictEqual(laneOrPromptStep(lane), {
      prompt: "implement",
      model: "opus",
      endCondition: { script: "git status --porcelain" },
    });
    assert.deepStrictEqual(
      wrapPromptStepAsLane({ prompt: "unnamed" }, { mode: "managed" }),
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "unnamed", worktree: { mode: "managed" } },
      }
    );
    assert.strictEqual(laneOrPromptStep(step), step);
    assert.strictEqual(
      laneOrPromptStep({ type: STEP_TYPES.SCRIPT, script: "npm test" }),
      undefined
    );
    assert.strictEqual(
      laneOrPromptStep({
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
      }),
      undefined
    );
  });

  test("a lane is only a single-step prompt root whose only workflow-only key is a managed worktree", () => {
    const managed = { mode: "managed" } as const;
    const lane = {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "implement", worktree: managed },
    } as WorkflowStep;
    assert.deepStrictEqual(agentLaneParts(lane)?.promptStep, {
      prompt: "implement",
    });
    assert.ok(laneOrPromptStep(lane));

    const named = materializeMcpWorktreePreset(
      workflowWith({ docs: { mode: "named", branch: "agent/docs" } }),
      { use: "docs" }
    );
    const namedLane = wrapPromptStepAsLane({ prompt: "named" }, named);
    assert.deepStrictEqual(agentLaneParts(namedLane)?.worktree, named);
    assert.ok(laneOrPromptStep(namedLane));

    const notLanes: Array<Record<string, unknown>> = [
      { steps: [{ prompt: "one" }], worktree: managed },
      { finalStep: { prompt: "last" }, worktree: managed },
      { prompt: "x", worktree: managed, vars: { a: "1" } },
      { prompt: "x", worktree: managed, maxSteps: 2 },
      { prompt: "x", worktree: managed, conditions: {} },
      { prompt: "x", worktree: managed, worktreePresets: {} },
      { prompt: "x", worktree: managed, stepPresets: {} },
      { prompt: "x", worktree: managed, usageGuard: {} },
      { prompt: "x", worktree: false },
      { prompt: "x" },
    ];
    for (const workflow of notLanes) {
      const step = { type: STEP_TYPES.WORKFLOW, workflow } as WorkflowStep;
      assert.strictEqual(
        agentLaneParts(step),
        undefined,
        JSON.stringify(workflow)
      );
      assert.strictEqual(
        laneOrPromptStep(step),
        undefined,
        JSON.stringify(workflow)
      );
    }
  });
});
