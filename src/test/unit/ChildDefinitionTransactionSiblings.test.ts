import * as assert from "assert";
import { suite, setup, teardown, test } from "mocha";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import type {
  SubWorkflowStep,
  WorkingFile,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  RUN_CONTINUATION_ACTIONS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/WorkflowPaths";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const RAN = { startedAt: 110, completedAt: 120 };
const BODY = ["p1", "p2", "p3"].map((stepId) => ({ stepId, prompt: stepId }));

type Transform = (joined: WorkingFile) => WorkingFile;

/**
 * Sibling attempts and passes share one wrapper body, so a step any of them
 * ran cannot change through another (design note, round 19).
 */
suite("ChildDefinitionTransaction: sibling attempts and passes", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-siblings-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  /**
   * A parent whose wrapper (a queue step, or its `finalStep`) has two joined
   * children: the first ran the first `firstRan` steps, the second only `p1`.
   * Resolves to the second's address and a mutator against it.
   */
  async function twoChildren(inFinalStep: boolean, firstRan: number) {
    const wrapper = inlineWrapperStep("wrapper", BODY);
    const parent = await createRunParent(
      root,
      inFinalStep ? [{ prompt: "head" } as unknown as WorkflowStep] : [wrapper],
      0
    );
    let working = await readWorkingFile(parent.runPath);
    let actual: SubWorkflowStep;
    let segments: [string, string];
    if (!inFinalStep) {
      actual = working.steps![0] as SubWorkflowStep;
      const segment = childSegmentOfInlineSegment(parent.wrapperId);
      segments = [segment, segment];
    } else {
      working = { ...working, finalStep: wrapper } as WorkingFile;
      await writeTrustedRunFile(parent.runPath, working);
      actual = wrapper;
      segments = ["final-1", "final-2"];
    }
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      wrapper: actual,
    };
    const attempts: [number, number] = inFinalStep ? [1, 1] : [1, 2];
    await writeJoinedChildRunFixture({
      ...fixture,
      child: [{ segment: segments[0], attempt: attempts[0] }],
      runtimeById: Object.fromEntries(
        BODY.slice(0, firstRan).map((step) => [step.stepId, RAN])
      ),
      currentIndex: firstRan,
    });
    await writeJoinedChildRunFixture({
      ...fixture,
      child: [{ segment: segments[1], attempt: attempts[1] }],
      runtimeById: { p1: RAN },
      currentIndex: 1,
      state: EXECUTION_STATES.STOPPED,
    });
    const address = childAddressOf(
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      [{ segment: segments[1], attempt: attempts[1] }]
    ) as ChildRunAddress;
    const mutate = async (
      transform: Transform,
      action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.EDIT
    ) =>
      ChildDefinitionTransaction.mutate(
        root,
        address,
        working.definitionRevision ?? 1,
        (joined) => ({ workingFile: transform(joined), result: undefined }),
        { action }
      );
    return { mutate };
  }

  const editStep =
    (id: string): Transform =>
    (joined) => ({
      ...joined,
      steps: joined.steps!.map((step) =>
        step._runtime?.stepId === id
          ? ({ ...step, prompt: "edited" } as WorkflowStep)
          : step
      ),
    });
  const removeStep =
    (id: string): Transform =>
    (joined) => ({
      ...joined,
      steps: joined.steps!.filter((step) => step._runtime?.stepId !== id),
    });
  const swapLast: Transform = (joined) => {
    const steps = [...joined.steps!];
    [steps[1], steps[2]] = [steps[2], steps[1]];
    return { ...joined, steps };
  };
  const append: Transform = (joined) => ({
    ...joined,
    steps: [
      ...joined.steps!,
      {
        prompt: "follow-up",
        _runtime: { stepId: "p4" },
      } as WorkflowStep,
    ],
  });

  test("a step the first attempt ran is refused where one it did not run is not", async () => {
    const { mutate } = await twoChildren(false, 2);
    await assert.rejects(mutate(editStep("p2")), /already run|completed/);
    assert.strictEqual((await mutate(editStep("p3"))).changed, true);
  });

  for (const inFinalStep of [false, true]) {
    const kind = inFinalStep ? "final" : "queue";
    const label = inFinalStep ? "pass 1" : "attempt #1";
    test(`a step ${label} ran cannot be edited, removed or reordered through the other child`, async () => {
      const { mutate } = await twoChildren(inFinalStep, 3);
      await assert.rejects(mutate(editStep("p3")), /already run|completed/);
      await assert.rejects(mutate(removeStep("p3")), /already run|completed/);
      await assert.rejects(mutate(swapLast), /already run|completed/);
    });

    test(`an append through the other ${inFinalStep ? "pass" : "attempt"} still lands`, async () => {
      const { mutate } = await twoChildren(inFinalStep, 3);
      const commit = await mutate(append, RUN_CONTINUATION_ACTIONS.APPEND);
      assert.strictEqual(commit.changed, true);
      assert.strictEqual(commit.workingFile.steps?.length, 4);
    });

    test(`a step no sibling ran can still be edited (${kind})`, async () => {
      const { mutate } = await twoChildren(inFinalStep, 2);
      const commit = await mutate(editStep("p3"));
      assert.strictEqual(commit.changed, true);
    });
  }
});
