import * as assert from "assert";
import { suite, test } from "mocha";
import {
  computeParentLaunchScope,
  type ParentLaunchSnapshot,
} from "../../core/SubWorkflowLaunchContext";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";

const base = {
  queueLength: 5,
  completedFinalStepPasses: 0,
  timelineCutoff: 17,
  definitionRevision: 4,
} as const;

function scope(overrides: Partial<ParentLaunchSnapshot> & { target: never }) {
  return computeParentLaunchScope({
    groupStartBoundary: 0,
    ...base,
    ...overrides,
  });
}

suite("computeParentLaunchScope", () => {
  test("a sequential queue step sees the steps before it", () => {
    assert.deepStrictEqual(
      scope({
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 3 },
        groupStartBoundary: 3,
      } as never),
      {
        queueBoundary: 3,
        finalStepPassesVisible: 0,
        timelineCutoff: 17,
        definitionRevision: 4,
      }
    );
  });

  test("a parallel member and an ad-hoc promoted member see the group's start", () => {
    // The runtime's admission boundary is the group's startIndex, whichever
    // member launches and however the group came to exist.
    for (const stepIndex of [1, 2, 3]) {
      assert.strictEqual(
        scope({
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
          groupStartBoundary: 1,
        } as never).queueBoundary,
        1,
        `member ${stepIndex}`
      );
    }
  });

  test("a final-step child sees the whole queue and only passes before its own", () => {
    for (const [loopIndex, visible] of [
      [0, 0],
      [1, 1],
      [2, 2],
    ]) {
      assert.deepStrictEqual(
        scope({
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
          // Pass count includes the launching pass; it must not be used.
          completedFinalStepPasses: loopIndex + 1,
        } as never),
        {
          queueBoundary: 5,
          finalStepPassesVisible: visible,
          timelineCutoff: 17,
          definitionRevision: 4,
        },
        `pass ${loopIndex + 1}`
      );
    }
  });

  test("a queue child launched after earlier final-step passes sees those passes", () => {
    assert.deepStrictEqual(
      scope({
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 6 },
        groupStartBoundary: 6,
        queueLength: 8,
        completedFinalStepPasses: 2,
      } as never),
      {
        queueBoundary: 6,
        finalStepPassesVisible: 2,
        timelineCutoff: 17,
        definitionRevision: 4,
      }
    );
  });
});
