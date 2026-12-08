import * as assert from "assert";
import { suite, test } from "mocha";
import { STEP_TYPES } from "../../types/DashboardConstants";
import type {
  MultiStepInlineDefinition,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  countInlineQueueSteps,
  getWorkflowStepDisplayText,
  describeInlineWorkflowDefinition,
  formatInlineWorkflowStepCount,
  summarizeInlineWorkflowDefinition,
} from "../../utils/InlineWorkflowSummary";

const definition = (value: object) => value as MultiStepInlineDefinition;

suite("InlineWorkflowSummary", () => {
  test("counts parallel members individually, like the normalized queue", () => {
    assert.strictEqual(
      countInlineQueueSteps(
        definition({
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }, { prompt: "d" }] },
            { prompt: "e" },
          ],
        })
      ),
      5
    );
  });

  test("resolves child worktrees against the containing catalog", () => {
    const presets = {
      managed: { mode: "managed" as const },
      named: { mode: "named" as const, branch: "middle-branch" },
    };
    assert.strictEqual(
      describeInlineWorkflowDefinition(
        definition({ steps: [], worktree: { use: "managed" } }),
        presets
      ).worktreePlacement,
      "managed"
    );
    const middle = {
      worktreePresets: presets,
      steps: [definition({ steps: [], worktree: { use: "named" } })],
    };
    const nested = describeInlineWorkflowDefinition(
      middle.steps[0],
      middle.worktreePresets
    );
    assert.strictEqual(nested.worktreePlacement, "named");
    assert.strictEqual(nested.worktreeBranch, "middle-branch");
    const missing = describeInlineWorkflowDefinition(
      definition({ steps: [], worktree: { use: "missing" } }),
      presets
    );
    assert.strictEqual(missing.worktreePlacement, undefined);
    assert.match(missing.worktreeWarning!, /missing/);
  });

  test("distinguishes queue-only, queue with final step, final-only and empty", () => {
    const final = { prompt: "f" };
    assert.deepStrictEqual(
      [
        { steps: [{ prompt: "a" }] },
        { steps: [{ prompt: "a" }, { prompt: "b" }] },
        { steps: [{ prompt: "a" }, { prompt: "b" }], finalStep: final },
        { finalStep: final },
        { steps: [], finalStep: final },
        { steps: [] },
      ].map((item) => summarizeInlineWorkflowDefinition(definition(item))),
      [
        "Inline workflow: 1 step",
        "Inline workflow: 2 steps",
        "Inline workflow: 2 steps + final step",
        "Inline workflow: final step only",
        "Inline workflow: final step only",
        "Inline workflow: no steps",
      ]
    );
  });

  test("states the step count alone for a row that already has a title", () => {
    assert.strictEqual(
      formatInlineWorkflowStepCount(
        definition({ steps: [{ prompt: "a" }], finalStep: { prompt: "f" } })
      ),
      "1 step + final step"
    );
    assert.strictEqual(
      formatInlineWorkflowStepCount({ prompt: "only" }),
      "1 step"
    );
  });

  test("display text prefers an inline definition's name, then real text, then the summary", () => {
    const step = (workflow: unknown) =>
      ({ type: STEP_TYPES.WORKFLOW, workflow }) as WorkflowStep;
    assert.strictEqual(getWorkflowStepDisplayText({ prompt: "p" }), "p");
    assert.strictEqual(
      getWorkflowStepDisplayText(step("child.ctrlyoke.yaml")),
      "child.ctrlyoke.yaml"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(step({ prompt: "shorthand" })),
      "shorthand"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(
        step({ type: STEP_TYPES.SCRIPT, script: "npm test" })
      ),
      "npm test"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(step({ prompt: "  " })),
      "Inline workflow: 1 step"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(
        step({ name: "child1", steps: [{ prompt: "a" }] })
      ),
      "child1"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(
        step({ name: "  ", steps: [{ prompt: "a" }] })
      ),
      "Inline workflow: 1 step"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(step({ name: "Lint lane", prompt: "lint" })),
      "Lint lane"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(
        step({
          steps: [{ parallel: [{ prompt: "a" }, { prompt: "b" }] }],
          finalStep: { prompt: "f" },
        })
      ),
      "Inline workflow: 2 steps + final step"
    );
    assert.strictEqual(
      getWorkflowStepDisplayText(step({ finalStep: { prompt: "f" } })),
      "Inline workflow: final step only"
    );
  });
});
