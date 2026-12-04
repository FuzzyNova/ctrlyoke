import * as assert from "assert";
import { suite, setup, teardown, test } from "mocha";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { PromptQueue } from "../../core/PromptQueue";
import type {
  SubWorkflowStep,
  WorkflowStep,
  WorkflowTokenTotals,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  RUN_CONTINUATION_ACTIONS,
} from "../../types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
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

const TOTALS: WorkflowTokenTotals = {
  total: 42,
  coverage: "complete",
  reportedAttemptCount: 1,
  attemptCount: 1,
  isFinal: false,
  byHarness: {},
  byLocalDay: {},
};

const BODY = ["p1", "p2"].map((stepId) => ({ stepId, prompt: stepId }));
const PARENT_TAIL: WorkflowStep = { prompt: "parent tail" };

const followUp = (joined: WorkingFile): WorkingFile => ({
  ...joined,
  steps: [
    ...joined.steps!,
    { prompt: "follow-up", _runtime: { stepId: "p-follow" } },
  ],
});

/**
 * A running root's queue flushes runtime (token totals) without merging the
 * disk, so a child follow-up committed since its last merge must survive it.
 */
suite("runtime-only flush of a root queue vs child definition commits", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-flush-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  /** A root whose first step wraps a joined child (depth 1 or 2). */
  async function runningRoot(depth: 1 | 2) {
    const inner = inlineWrapperStep("inner", BODY);
    const wrapper =
      depth === 1
        ? inlineWrapperStep("wrapper", BODY)
        : inlineWrapperStep("wrapper", [inner, { stepId: "o2", prompt: "o2" }]);
    const parent = await createRunParent(root, [wrapper, PARENT_TAIL], 0);
    const working = await readWorkingFile(parent.runPath);
    const actual = working.steps![0] as SubWorkflowStep;
    const outerSegment = childSegmentOfInlineSegment(parent.wrapperId);
    const rootAddress = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const fixture = { stateRoot: root, ...rootAddress };
    let path: ChildRunPath = [{ segment: outerSegment, attempt: 1 }];
    await writeJoinedChildRunFixture({
      ...fixture,
      child: path,
      wrapper: actual,
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
    });
    if (depth === 2) {
      const innerStep = (actual.workflow as { steps: SubWorkflowStep[] })
        .steps[0];
      const innerId = innerStep._runtime!.stepId!;
      path = [
        ...path,
        { segment: childSegmentOfInlineSegment(innerId), attempt: 1 },
      ];
      await writeJoinedChildRunFixture({
        ...fixture,
        child: path,
        wrapper: innerStep,
        state: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
      });
    }
    const address = childAddressOf(rootAddress, path) as ChildRunAddress;
    const queue = new PromptQueue();
    await queue.restoreFromWorkingFile(parent.runPath);
    const readChild = async () =>
      (await ChildRunStore.readJoined(root, address)).workingFile.steps ?? [];
    const append = () =>
      ChildDefinitionTransaction.mutate(
        root,
        address,
        queue.getState().definitionRevision ?? 1,
        (joined) => ({ workingFile: followUp(joined), result: undefined }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      );
    return { parent, queue, readChild, append, depth };
  }

  const bodyLength = (file: WorkingFile, depth: 1 | 2): number => {
    const outer = (file.steps![0] as SubWorkflowStep).workflow as {
      steps: SubWorkflowStep[];
    };
    return depth === 1
      ? outer.steps.length
      : (outer.steps[0].workflow as { steps: unknown[] }).steps.length;
  };

  for (const depth of [1, 2] as const) {
    test(`a token-totals flush keeps a depth-${depth} follow-up committed since the queue's last merge`, async () => {
      const { parent, queue, readChild, append } = await runningRoot(depth);
      const before = (await readChild()).length;

      // Lands on the root run file; this queue never merges it.
      const commit = await append();
      assert.strictEqual(commit.changed, true);
      assert.ok(
        (queue.getState().definitionRevision ?? 1) <
          commit.rootDefinitionRevision,
        "the queue lags the commit"
      );

      queue.getState().steps[0]._runtime!.startedAt = 123;

      // What WorkflowInstance's token-totals handler does.
      queue.setTokenTotals(TOTALS);
      await queue.updateWorkingFile(true);

      const persisted = await readWorkingFile(parent.runPath);
      assert.strictEqual(
        bodyLength(persisted, depth),
        BODY.length + 1,
        "the follow-up survives in the root run file"
      );
      assert.strictEqual(
        persisted.definitionRevision,
        commit.rootDefinitionRevision
      );
      assert.strictEqual(persisted._runtime?.tokenTotals?.total, 42);
      assert.strictEqual(persisted.steps![0]._runtime?.startedAt, 123);
      assert.strictEqual(queue.getState().steps[0]._runtime?.startedAt, 123);
      assert.strictEqual((await readChild()).length, before + 1);
      // The queue adopted it, so no later write puts it back.
      assert.strictEqual(
        bodyLength({ steps: queue.getState().steps } as WorkingFile, depth),
        BODY.length + 1
      );
    });
  }

  test("a definition mutation based on the pre-commit revision is still refused", async () => {
    const { parent, queue, append } = await runningRoot(1);
    await append();
    await assert.rejects(
      queue.replaceStep(1, { prompt: "edited tail" }),
      /revision/i
    );
    const persisted = await readWorkingFile(parent.runPath);
    assert.strictEqual(bodyLength(persisted, 1), BODY.length + 1);
    assert.strictEqual(
      (persisted.steps![1] as { prompt: string }).prompt,
      "parent tail"
    );
  });
});
