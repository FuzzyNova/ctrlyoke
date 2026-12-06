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
