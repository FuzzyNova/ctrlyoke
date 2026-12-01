import * as assert from "assert";
import { suite, test } from "mocha";
import {
  computeParentLaunchScope,
  computeReferenceParentScope,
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

suite("computeReferenceParentScope", () => {
  const step = (stepId: string) => ({ prompt: stepId, _runtime: { stepId } });
  const definition = {
    steps: [step("a"), step("b"), step("c"), step("d")],
    parallelGroups: [{ id: "g", startIndex: 1, endIndex: 2, failFast: false }],
    _runtime: { finalStep: { phase: FINAL_STEP_PHASES.QUEUE, loopCount: 2 } },
  } as never;
  const at = (segment: string, def: unknown = definition) =>
    computeReferenceParentScope({
      definition: def as never,
      segment,
      nextSequence: 18,
      definitionRevision: 4,
    });

  test("a queue step sees the steps before it, as a real launch would", () => {
    assert.deepStrictEqual(at("d"), {
      queueBoundary: 3,
      finalStepPassesVisible: 2,
      timelineCutoff: 17,
      definitionRevision: 4,
    });
  });

  test("a parallel member sees its group's start", () => {
    assert.strictEqual(at("c")?.queueBoundary, 1);
    assert.strictEqual(at("b")?.queueBoundary, 1);
  });

  test("a step the run no longer holds has no scope", () => {
    assert.strictEqual(at("gone"), undefined);
  });

  test("a finalStep wrapper needs a pass under way, and sees the passes before it", () => {
    assert.strictEqual(at("finalStep"), undefined);
    const running = {
      ...(definition as object),
      _runtime: {
        finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
      },
    };
    assert.deepStrictEqual(at("finalStep", running), {
      queueBoundary: 4,
      finalStepPassesVisible: 1,
      timelineCutoff: 17,
      definitionRevision: 4,
    });
  });
});
