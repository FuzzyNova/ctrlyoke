import * as assert from "assert";
import { suite, test } from "mocha";
import {
  childRunAddressOf,
  runtimeChildKey,
  selectLatestSubWorkflowSettlements,
  settlementChildKey,
  type SubWorkflowSettlement,
} from "../../core/orchestration/SubWorkflowSettlements";
import { FINAL_STEP_PHASES, STEP_TYPES } from "../../types/DashboardConstants";
import type {
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";

function settlement(
  stepIndex: number,
  attempt: number,
  options: {
    stepId?: string;
    timestampMs?: number;
  } = {}
): SubWorkflowSettlement {
  return {
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    output: {
      child: { segment: "step-a", attempt },
      outcome: { status: "completed" },
    },
    ...(options.stepId !== undefined ? { stepId: options.stepId } : {}),
    timestampMs: options.timestampMs ?? 1,
  };
}

function workflowStep(
  stepId: string,
  runtime: Partial<NonNullable<SubWorkflowStep["_runtime"]>> = {}
): SubWorkflowStep {
  return {
    type: STEP_TYPES.WORKFLOW,
    workflow: `${stepId}.ctrlyoke.yaml`,
    _runtime: { stepId, ...runtime },
  };
}

suite("SubWorkflowSettlements", () => {
  test("resolves recorded children", () => {
    const parent = {
      workflowKey: "root" as WorkflowKey,
      runRef: "run-1" as RunRef,
    };
    assert.deepStrictEqual(
      childRunAddressOf({ stepId: "step-a", childRun: { attempt: 2 } }, parent),
      { ...parent, child: [{ segment: "step-a", attempt: 2 }] }
    );
    const uuidRuntime = {
      stepId: "3f9c2a1b-7d4e-4000-8000-000000000001",
      childRun: { attempt: 2 },
    };
    assert.deepStrictEqual(childRunAddressOf(uuidRuntime, parent), {
      ...parent,
      child: [{ segment: "3f9c2a1b7d4e", attempt: 2 }],
    });
    assert.strictEqual(runtimeChildKey(uuidRuntime), "3f9c2a1b7d4e#2");
    assert.deepStrictEqual(
      childRunAddressOf({ childRunsByPass: { 3: { attempt: 1 } } }, parent, 3),
      { ...parent, child: [{ segment: "final-3", attempt: 1 }] }
    );
    // A step that records no child has no address, and no key.
    assert.strictEqual(
      childRunAddressOf({ stepId: "step-a" }, parent),
      undefined
    );
    assert.strictEqual(childRunAddressOf(undefined, parent), undefined);
    assert.strictEqual(
      settlementChildKey({ child: { segment: "step-a", attempt: 2 } }),
      "step-a#2"
    );
    assert.strictEqual(settlementChildKey({}), undefined);
  });

  test("drops an event recorded before stepId whose index no longer holds a workflow step", () => {
    // The CLI already dropped it; MCP used to report it on the prompt step
    // now at that index.
    const steps: WorkflowStep[] = [
      { prompt: "p", _runtime: { stepId: "p" } },
      workflowStep("step-a"),
    ];
    const latest = selectLatestSubWorkflowSettlements([settlement(0, 1)], {
      steps,
    });
    assert.deepStrictEqual([...latest.queue.keys()], []);
  });

  test("attributes an event recorded before stepId to a step without one by its index", () => {
    const step: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "legacy.ctrlyoke.yaml",
    };
    const latest = selectLatestSubWorkflowSettlements([settlement(0, 1)], {
      steps: [step],
    });
    assert.deepStrictEqual([...latest.queue.keys()], [0]);
  });

  test("reports no settlement for a continued child that is running again", () => {
    const step = workflowStep("step-a", {
      childRun: { attempt: 1 },
      startedAt: 100,
    });
    const earlier = settlement(0, 1, {
      stepId: "step-a",
      timestampMs: 50,
    });
    assert.strictEqual(
      selectLatestSubWorkflowSettlements([earlier], { steps: [step] }).queue
        .size,
      0
    );
    // Another attempt of the step is not the child running now, so its
    // settlement stands.
    const otherAttempt = settlement(0, 2, {
      stepId: "step-a",
      timestampMs: 50,
    });
    assert.strictEqual(
      selectLatestSubWorkflowSettlements([otherAttempt], {
        steps: [step],
      }).queue.get(0)?.child?.attempt,
      2
    );
  });

  test("matches a short child segment to its UUID step", () => {
    const id = "3f9c2a1b-7d4e-4000-8000-000000000001";
    const prior: SubWorkflowSettlement = {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      stepId: id,
      timestampMs: 50,
      output: {
        child: { segment: "3f9c2a1b7d4e", attempt: 1 },
        outcome: { status: "completed" },
      },
    };
    assert.strictEqual(
      selectLatestSubWorkflowSettlements([prior], {
        steps: [workflowStep(id, { startedAt: 100, childRun: { attempt: 1 } })],
      }).queue.size,
      0
    );
  });

  test("attributes a childless failure to its step, and drops it once the step runs again", () => {
    const failure: SubWorkflowSettlement = {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      output: {
        outcome: {
          status: "failed",
          failedToStart: true,
          failureMessage: "cycle",
        },
      },
      stepId: "step-a",
      timestampMs: 50,
    };
    // Settled, with no child linked: two absent identities are not a match,
    // so a step that never launched one still owns the failure.
    assert.strictEqual(
      selectLatestSubWorkflowSettlements([failure], {
        steps: [workflowStep("step-a")],
      }).queue.get(0)?.outcome.failureMessage,
      "cycle"
    );
    // Executing again (Continue after the cause was fixed): the earlier
    // execution's failure is not the step's current status.
    assert.strictEqual(
      selectLatestSubWorkflowSettlements([failure], {
        steps: [workflowStep("step-a", { startedAt: 100 })],
      }).queue.size,
      0
    );
  });
});
