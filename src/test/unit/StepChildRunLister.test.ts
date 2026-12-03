import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import {
  listStepChildRuns,
  OTHER_RUNS_SCAN_LIMIT,
} from "../../core/orchestration/StepChildRunLister";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  STEP_KEY_FORMAT,
} from "../../types/DashboardConstants";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeChildRunFixture } from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const OTHER_RUN = "run-2099-01-01T00-00-00-000Z" as RunRef;

suite("StepChildRunLister", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("step-child-runs-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  async function parentWithWrapper() {
    const parent = await createRunParent(
      root,
      [
        { type: "workflow", workflow: { steps: [] } } as WorkflowStep,
        { prompt: "later" } as WorkflowStep,
      ],
      0
    );
    return {
      ...parent,
      segment: childSegmentOfInlineSegment(parent.wrapperId),
    };
  }

  /** A second run of the same lineage: a copy of run one, with its own runId and no children. */
  async function addOtherRun(parent: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }): Promise<RunRef> {
    const from = WorkflowPaths.runDir(root, parent.workflowKey, parent.runRef);
    const to = WorkflowPaths.runDir(root, parent.workflowKey, OTHER_RUN);
    await fs.cp(from, to, { recursive: true });
    await fs.rm(path.join(to, "children"), { recursive: true, force: true });
    const recorder = new TimelineRecorder();
    await recorder.updateManifest(
      WorkflowPaths.manifestPath(root, parent.workflowKey, OTHER_RUN),
      (manifest) => ({ ...manifest, runId: 7 })
    );
    return OTHER_RUN;
  }

  const deps = (refs: RunRef[], maxRuns = -1) => ({
    stateRoot: root,
    listRunRefs: async () => refs,
    maxRuns,
  });

  test("lists every attempt of the step in this run, newest first, flagging the recorded one", async () => {
    const parent = await parentWithWrapper();
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment: parent.segment, attempt: 1 }],
      state: EXECUTION_STATES.ERROR,
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment: parent.segment, attempt: 2 }],
    });
    // The step records attempt 1 (a rewind cleared the later pointer).
    const working = await readWorkingFile(parent.runPath);
    working.steps![0]._runtime = {
      ...working.steps![0]._runtime,
      childRun: { attempt: 1 },
    } as never;
    await fs.writeFile(parent.runPath, JSON.stringify(working));

    const entries = await listStepChildRuns(deps([parent.runRef]), {
      parent: { workflowKey: parent.workflowKey, runRef: parent.runRef },
      stepKey: parent.wrapperId,
    });
    assert.deepStrictEqual(
      entries.map((entry) => [entry.attempt, entry.current, entry.inThisRun]),
      [
        [2, false, true],
        [1, true, true],
      ]
    );
    assert.strictEqual(entries[1].executionState, EXECUTION_STATES.ERROR);
    assert.strictEqual(entries[0].startedAt, 100);
    assert.deepStrictEqual(entries[0].child, [
      { segment: parent.segment, attempt: 2 },
    ]);
    assert.strictEqual(entries[0].runRef, parent.runRef);
  });

  test("lists every pass of a final step, or one pass when asked", async () => {
    const parent = await parentWithWrapper();
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    for (const [segment, attempt] of [
      ["final-1", 1],
      ["final-2", 1],
      ["final-2", 2],
    ] as const) {
      await writeChildRunFixture({
        ...fixture,
        child: [{ segment, attempt }],
      });
    }
    const request = {
      parent: { workflowKey: parent.workflowKey, runRef: parent.runRef },
      stepKey: STEP_KEY_FORMAT.FINAL_STEP,
    };
    const all = await listStepChildRuns(deps([parent.runRef]), request);
    assert.deepStrictEqual(
      all.map((entry) => [entry.pass, entry.attempt]),
      [
        [2, 2],
        [2, 1],
        [1, 1],
      ]
    );
    const one = await listStepChildRuns(deps([parent.runRef]), {
      ...request,
      pass: 1,
    });
    assert.deepStrictEqual(
      one.map((entry) => [entry.pass, entry.attempt]),
      [[1, 1]]
    );
  });

  test("adds the lineage's other runs for a level-1 step, never the shown run twice", async () => {
    const parent = await parentWithWrapper();
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
    };
    await writeChildRunFixture({
      ...fixture,
      runRef: parent.runRef,
      child: [{ segment: parent.segment, attempt: 1 }],
    });
    const other = await addOtherRun(parent);
    for (const attempt of [1, 2]) {
      await writeChildRunFixture({
        ...fixture,
        runRef: other,
        child: [{ segment: parent.segment, attempt }],
      });
    }
    const entries = await listStepChildRuns(deps([other, parent.runRef]), {
      parent: { workflowKey: parent.workflowKey, runRef: parent.runRef },
      stepKey: parent.wrapperId,
    });
    assert.deepStrictEqual(
      entries.map((entry) => [entry.runRef, entry.attempt, entry.inThisRun]),
      [
        [parent.runRef, 1, true],
        [other, 2, false],
        [other, 1, false],
      ]
    );
    assert.strictEqual(entries[1].runId, 7);
    assert.strictEqual(
      entries.filter((entry) => entry.current).length,
      0,
      "only the shown run's recorded attempt is current"
    );
  });

  test("a draft base lists only other runs", async () => {
    const parent = await parentWithWrapper();
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment: parent.segment, attempt: 1 }],
    });
    const entries = await listStepChildRuns(deps([parent.runRef]), {
      parent: { workflowKey: parent.workflowKey },
      stepKey: parent.wrapperId,
    });
    assert.deepStrictEqual(
      entries.map((entry) => [entry.runRef, entry.inThisRun, entry.current]),
      [[parent.runRef, false, false]]
    );
  });

  test("a deeper level lists only the current chain, nothing from other runs", async () => {
    const parent = await parentWithWrapper();
    const other = await addOtherRun(parent);
    const level1 = { segment: parent.segment, attempt: 1 };
    const fixture = { stateRoot: root, workflowKey: parent.workflowKey };
    await writeChildRunFixture({
      ...fixture,
      runRef: parent.runRef,
      child: [level1],
    });
    await writeChildRunFixture({
      ...fixture,
      runRef: parent.runRef,
      child: [level1, { segment: "p2", attempt: 1 }],
    });
    // The other run has a same-named positional segment: a different step.
    await writeChildRunFixture({
      ...fixture,
      runRef: other,
      child: [level1],
    });
    await writeChildRunFixture({
      ...fixture,
      runRef: other,
      child: [level1, { segment: "p2", attempt: 1 }],
    });
    const entries = await listStepChildRuns(deps([other, parent.runRef]), {
      parent: {
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
        child: [level1],
      },
      stepKey: "p2",
    });
    assert.deepStrictEqual(
      entries.map((entry) => [entry.runRef, entry.child.length]),
      [[parent.runRef, 2]]
    );
  });

  test("scans at most the retention limit of other runs, newest first", async () => {
    const parent = await parentWithWrapper();
    const other = await addOtherRun(parent);
    const fixture = { stateRoot: root, workflowKey: parent.workflowKey };
    await writeChildRunFixture({
      ...fixture,
      runRef: other,
      child: [{ segment: parent.segment, attempt: 1 }],
    });
    await writeChildRunFixture({
      ...fixture,
      runRef: parent.runRef,
      child: [{ segment: parent.segment, attempt: 1 }],
    });
    const request = {
      parent: { workflowKey: parent.workflowKey },
      stepKey: parent.wrapperId,
    };
    assert.strictEqual(
      (await listStepChildRuns(deps([other, parent.runRef], 1), request))
        .length,
      1,
      "maxRuns of 1 reads only the newest run"
    );
    assert.ok(OTHER_RUNS_SCAN_LIMIT > 1);
  });

  test("a malformed step key or pass lists nothing", async () => {
    const parent = await parentWithWrapper();
    const base = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    for (const request of [
      { parent: base, stepKey: "../escape" },
      { parent: base, stepKey: "" },
      { parent: base, stepKey: parent.wrapperId, pass: 1 },
      { parent: base, stepKey: STEP_KEY_FORMAT.FINAL_STEP, pass: -1 },
    ]) {
      assert.deepStrictEqual(
        await listStepChildRuns(deps([parent.runRef]), request),
        []
      );
    }
  });
});
