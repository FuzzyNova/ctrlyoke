import * as assert from "assert";
import { suite, test } from "mocha";
import { announceSubWorkflowChildLaunch } from "../../core/SubWorkflowChildLaunchNotice";
import { PostMessageDashboardSink } from "../../ui/PostMessageDashboardSink";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_STATUS,
} from "../../types/DashboardConstants";

const IDENTITY = {
  childWorkflowKey: "child-key" as WorkflowKey,
  childRunRef: "run-1" as RunRef,
};

/** Records the two sink calls a child launch may make. */
class RecordingSink implements Pick<
  IDashboardSink,
  "updateStepStatus" | "updateFinalStepStatus"
> {
  readonly stepCalls: unknown[][] = [];
  readonly finalCalls: unknown[][] = [];
  updateStepStatus(...args: unknown[]): void {
    this.stepCalls.push(args);
  }
  updateFinalStepStatus(...args: unknown[]): void {
    this.finalCalls.push(args);
  }
}

suite("SubWorkflowChildLaunchNotice", () => {
  test("announces a queue step's child as a RUNNING status push carrying the identity", () => {
    const sink = new RecordingSink();
    announceSubWorkflowChildLaunch(
      sink,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 },
      IDENTITY,
      undefined
    );
    assert.deepStrictEqual(sink.stepCalls, [
      [2, { state: STEP_STATUS.RUNNING }, IDENTITY],
    ]);
    assert.strictEqual(sink.finalCalls.length, 0);
  });

  test("announces a finalStep's child by repeating its runtime with the identity", () => {
    const sink = new RecordingSink();
    announceSubWorkflowChildLaunch(
      sink,
      { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
      IDENTITY,
      {
        status: STEP_STATUS.RUNNING,
        loopCount: 1,
        phase: FINAL_STEP_PHASES.FINAL_STEP,
      }
    );
    assert.deepStrictEqual(sink.finalCalls, [
      [
        STEP_STATUS.RUNNING,
        1,
        FINAL_STEP_PHASES.FINAL_STEP,
        undefined,
        IDENTITY,
      ],
    ]);
    assert.strictEqual(sink.stepCalls.length, 0);
  });

  test("falls back to a RUNNING finalStep when no runtime is recorded, and tolerates no sink", () => {
    const sink = new RecordingSink();
    announceSubWorkflowChildLaunch(
      sink,
      { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      IDENTITY,
      undefined
    );
    assert.deepStrictEqual(sink.finalCalls[0].slice(0, 3), [
      STEP_STATUS.RUNNING,
      0,
      FINAL_STEP_PHASES.FINAL_STEP,
    ]);
    announceSubWorkflowChildLaunch(
      undefined,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      IDENTITY,
      undefined
    );
  });

  test("the dashboard message carries the finalStep details, and omits them when absent", () => {
    const messages: Record<string, unknown>[] = [];
    const sink = new PostMessageDashboardSink((message) =>
      messages.push(message as unknown as Record<string, unknown>)
    );
    sink.updateFinalStepStatus(
      STEP_STATUS.RUNNING,
      0,
      FINAL_STEP_PHASES.FINAL_STEP,
      "wf-1",
      IDENTITY
    );
    sink.updateFinalStepStatus(
      STEP_STATUS.RUNNING,
      0,
      FINAL_STEP_PHASES.FINAL_STEP
    );
    assert.strictEqual(
      messages[0].type,
      MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED
    );
    assert.deepStrictEqual(messages[0].details, IDENTITY);
    assert.strictEqual(messages[0].workflowId, "wf-1");
    assert.ok(!("details" in messages[1]));
  });
});
