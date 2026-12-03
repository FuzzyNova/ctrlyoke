import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { resolveCliSubWorkflowLevels } from "../../cli/CliSubWorkflowLevels";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import {
  inlineAddressOf,
  resolve as resolveInlineChild,
} from "../../core/orchestration/InlineChildRunResolver";
import { readRunLaunch } from "../../core/orchestration/RunLaunchContextReader";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { listStepChildRuns } from "../../core/orchestration/StepChildRunLister";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import {
  childPathKey,
  childSegmentOfInlineSegment,
} from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  assertNoDerivedCopy,
  inlineWrapperStep,
  writeChildRunFixture,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";

const KEY = "fanout-tree" as WorkflowKey;
const RUN = "run-2026-09-20T12-00-00-000Z" as RunRef;

/**
 * Step 17a: every reader below reads a joined child through `ChildRunStore`.
 * The tree has `run.json` and a manifest per child and **no**
 * `workflow.ctrlyoke.json`, which is how 17b leaves it.
 */
suite("child run readers on a joined tree (design §5.2)", () => {
  let root: string;
  const originalHome = process.env.CTRLYOKE_HOME;

  const level1: ChildRunPath = [
    { segment: childSegmentOfInlineSegment("p2"), attempt: 1 },
  ];
  const level2: ChildRunPath = [
    ...level1,
    { segment: childSegmentOfInlineSegment("c2"), attempt: 1 },
  ];
  const address1 = () =>
    WorkflowPaths.childAddressOf({ workflowKey: KEY, runRef: RUN }, level1);
  const address2 = () =>
    WorkflowPaths.childAddressOf({ workflowKey: KEY, runRef: RUN }, level2);

  /** Root `p1`, wrapper `p2` (steps `c1`, wrapper `c2`, pending `c3`), and `c2`'s own child. */
  async function buildTree(): Promise<void> {
    const inner = inlineWrapperStep(
      "c2",
      [{ stepId: "g1", prompt: "grand one" }],
      { startedAt: 5, completedAt: 6, childRun: { attempt: 1 } }
    );
    const wrapper = inlineWrapperStep(
      "p2",
      [
        { stepId: "c1", prompt: "child one" },
        inner,
        { stepId: "c3", prompt: "child pending" },
      ],
      { startedAt: 1, completedAt: 2, childRun: { attempt: 1 } }
    );
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps: [
        {
          prompt: "root first",
          _runtime: { stepId: "p1", startedAt: 1, completedAt: 2 },
        } as WorkflowStep,
        wrapper,
      ],
    });
    const fixture = { stateRoot: root, workflowKey: KEY, runRef: RUN };
    const first = await writeJoinedChildRunFixture({
      ...fixture,
      child: level1,
      wrapper,
      currentIndex: 2,
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4 },
        c2: { startedAt: 5, completedAt: 6, childRun: { attempt: 1 } },
      },
    });
    const second = await writeJoinedChildRunFixture({
      ...fixture,
      child: level2,
      wrapper: inner,
    });
    await assertNoDerivedCopy(first.dir);
    await assertNoDerivedCopy(second.dir);
  }

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "child-fanout-"));
    // Anchors live under the user state home; keep them out of the real one.
    process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    await buildTree();
  });
  teardown(async () => {
    if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
    else process.env.CTRLYOKE_HOME = originalHome;
    await fs.rm(root, { recursive: true, force: true });
  });

  test("the store joins a child's definition and runtime with no derived copy", async () => {
    const file = await ChildRunStore.readRunFileForDisplay(root, address1());
    assert.deepStrictEqual(
      file.steps?.map((step) => (step as { prompt?: string }).prompt),
      ["child one", undefined, "child pending"]
    );
    assert.strictEqual(file.steps?.[0]._runtime?.completedAt, 4);
    assert.strictEqual(file._runtime?.currentIndex, 2);
    assert.strictEqual(
      file._runtime?.executionState,
      EXECUTION_STATES.COMPLETED
    );
    assert.strictEqual(
      (await ChildRunStore.readJoined(root, address1())).trusted,
      true
    );
  });

  test("readParentStepRecords lists a joined parent's steps, started or not, and a root's", async () => {
    const joined = await ChildRunStore.readParentStepRecords(root, address1());
    assert.deepStrictEqual(
      joined.steps.map((step) => step._runtime?.stepId),
      ["c1", "c2", "c3"]
    );
    assert.strictEqual(
      (joined.steps[1]._runtime as { childRun?: { attempt: number } }).childRun
        ?.attempt,
      1
    );
    const top = await ChildRunStore.readParentStepRecords(root, {
      workflowKey: KEY,
      runRef: RUN,
    });
    assert.deepStrictEqual(
      top.steps.map((step) => step._runtime?.stepId),
      ["p1", "p2"]
    );
  });

  test("runExists answers from run.json for a joined child", async () => {
    assert.strictEqual(await ChildRunStore.runExists(root, address2()), true);
    await fs.rm(WorkflowPaths.childRunStatePath(root, address2()));
    assert.strictEqual(await ChildRunStore.runExists(root, address2()), false);
  });

  test("InlineChildRunResolver resolves and reverses an address through a joined parent", async () => {
    const view = {
      workflowKey: KEY,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: {
        workflowKey: KEY,
        runRef: RUN,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      },
      inlinePath: ["p2", "c2"],
    } as const;
    const resolved = await resolveInlineChild(root, view);
    assert.strictEqual(resolved.notice, undefined);
    assert.deepStrictEqual(
      resolved.runAddress?.child.map((entry) => entry.attempt),
      [1, 1]
    );
    const reverse = await inlineAddressOf(root, resolved.runAddress!);
    assert.deepStrictEqual(reverse?.inlinePath, ["p2", "c2"]);
    // A step the parent has not started still resolves (no attempts, no notice
    // beyond "nothing recorded"), rather than reading as a deleted step.
    const pending = await resolveInlineChild(root, {
      ...view,
      inlinePath: ["p2", "c3"],
    });
    assert.strictEqual(pending.levels.length, 2);
    assert.deepStrictEqual(pending.levels[1].attempts, []);
  });

  test("StepChildRunLister reads the recorded attempt from a joined parent", async () => {
    const entries = await listStepChildRuns(
      { stateRoot: root, listRunRefs: async () => [RUN], maxRuns: -1 },
      { parent: address1(), stepKey: "c2" }
    );
    assert.deepStrictEqual(
      entries.map((entry) => [entry.attempt, entry.current]),
      [[1, true]]
    );
  });

  test("run --json levels read a joined child's steps from the store", async () => {
    const levels = await resolveCliSubWorkflowLevels(
      root,
      WorkflowPaths.manifestPath(root, KEY, RUN),
      new RunOutputResolver(),
      { workspaceRoot: root }
    );
    const level = levels.get(childPathKey(level1));
    assert.ok(level, "the child with a workflow step of its own is listed");
    assert.strictEqual(level.steps.length, 3);
    // The grandchild runs no workflow step, so it is left out.
    assert.strictEqual(levels.has(childPathKey(level2)), false);
  });

  test("a joined child's launch record verifies with no workflow file beside its manifest", async () => {
    const launch = await readRunLaunch(root, address1() as ChildRunAddress, {});
    assert.strictEqual(launch.rejected, false);
    assert.ok(launch.launchContext?.definitionInputs);
  });

  test("run.json names its run to the path parsers", () => {
    const state = WorkflowPaths.childRunStatePath(root, address2());
    assert.deepStrictEqual(
      WorkflowPaths.parseTreeWorkingFileAddressFromPath(state),
      { workflowKey: KEY, runRef: RUN, childPath: level2 }
    );
    assert.deepStrictEqual(
      WorkflowPaths.parseRunAddressFromWorkingFile(root, state),
      address2()
    );
    // A run directory's own `run.json` is no run's address; only a child has one.
    assert.strictEqual(
      WorkflowPaths.parseTreeWorkingFileAddressFromPath(
        path.join(WorkflowPaths.runDir(root, KEY, RUN), "run.json")
      ),
      undefined
    );
    assert.deepStrictEqual(
      WorkflowPaths.parseRunAddressFromManifestPath(
        root,
        WorkflowPaths.runAddressManifestPath(root, address2())
      ),
      address2()
    );
  });

  test("CTRLYOKE_WORKING_FILE names run.json only inside a joined child", async () => {
    const joinedCopy = WorkflowPaths.runAddressFilePath(root, address1());
    assert.strictEqual(
      WorkflowPaths.agentWorkingFilePath(joinedCopy),
      WorkflowPaths.childRunStatePath(root, address1())
    );
    const rootFile = WorkflowPaths.runFilePath(root, KEY, RUN);
    assert.strictEqual(WorkflowPaths.agentWorkingFilePath(rootFile), rootFile);
  });

  test("a self-contained file child keeps reading, and naming, its own file", async () => {
    const fileKey = "file-child-tree" as WorkflowKey;
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: fileKey,
      runRef: RUN,
      steps: [
        {
          type: "workflow",
          workflow: "child.yaml",
          _runtime: { stepId: "f1", childRun: { attempt: 1 } },
        } as WorkflowStep,
      ],
    });
    const child: ChildRunPath = [{ segment: "f1", attempt: 1 }];
    const { runFilePath } = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: fileKey,
      runRef: RUN,
      child,
    });
    const address = WorkflowPaths.childAddressOf(
      { workflowKey: fileKey, runRef: RUN },
      child
    );
    const file = await ChildRunStore.readRunFileForDisplay(root, address);
    assert.strictEqual(
      (file.steps?.[0] as { prompt?: string }).prompt,
      "child step 1"
    );
    assert.strictEqual(await ChildRunStore.runExists(root, address), true);
    assert.strictEqual(
      WorkflowPaths.agentWorkingFilePath(runFilePath),
      runFilePath
    );
    const records = await ChildRunStore.readParentStepRecords(root, {
      workflowKey: fileKey,
      runRef: RUN,
    });
    assert.strictEqual(records.steps[0]._runtime?.stepId, "f1");
  });
});
