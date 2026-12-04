import * as assert from "assert";
import * as fs from "fs/promises";
import { watch } from "fs";
import * as path from "path";
import { withFileLock, lockFilePath } from "../../utils/FileLockUtils";
import { RUN_CONTINUATION_ACTIONS } from "../../types/DashboardConstants";
import { setup, suite, teardown, test } from "mocha";
import { ChildSnapshotRecorder } from "../../core/orchestration/ChildSnapshotRecorder";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import { PromptQueue } from "../../core/PromptQueue";
import type {
  ResolvedWorkflowSnapshot,
  SubWorkflowStep,
  WorkflowStep,
  WorkflowTokenTotals,
} from "../../types/CtrlYokeTypes";
import { STEP_TYPES } from "../../types/DashboardConstants";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

suite("ChildSnapshotRecorder", () => {
  let root: string;
  setup(() => {
    root = makeTempDir("snapshot-recorder-");
  });
  teardown(() => removeTempDir(root));
  const wrapper = (workflow: string): WorkflowStep => ({
    type: STEP_TYPES.WORKFLOW,
    workflow,
  });
  const snapshot = (sourceHash: string): ResolvedWorkflowSnapshot => ({
    definition: { steps: [{ prompt: "child" }] },
    sourcePath: "/child.yaml",
    sourceHash,
    loadedAt: 1,
  });
  test("records a batch once and keeps the first snapshot", async () => {
    const parent = await createRunParent(
      root,
      [wrapper("a"), wrapper("b"), wrapper("c")],
      0
    );
    const file = await readWorkingFile(parent.runPath);
    const entries = file.steps!.map((step, i) => ({
      selector: { stepId: step._runtime!.stepId! },
      workflowRef: ["a", "b", "c"][i],
      snapshot: snapshot("first"),
    }));
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const results = await ChildSnapshotRecorder.record(root, address, entries);
    assert.strictEqual(results.length, 3);
    const recorded = await readWorkingFile(parent.runPath);
    assert.strictEqual(
      recorded.definitionRevision,
      (file.definitionRevision ?? 1) + 1
    );
    assert.deepStrictEqual(
      recorded.steps!.map(
        (step) => (step as SubWorkflowStep).resolvedWorkflow?.sourceHash
      ),
      ["first", "first", "first"]
    );
    const again = await ChildSnapshotRecorder.record(
      root,
      address,
      entries.map((entry) => ({ ...entry, snapshot: snapshot("second") }))
    );
    assert.strictEqual(again[0].sourceHash, "first");
    assert.strictEqual(
      (await readWorkingFile(parent.runPath)).definitionRevision,
      recorded.definitionRevision
    );
    await assert.rejects(
      ChildSnapshotRecorder.record(root, address, [
        { ...entries[0], workflowRef: "changed" },
      ]),
      /changed since/
    );
  });
  test("a runtime flush preserves a record and stale edits resync", async () => {
    const parent = await createRunParent(
      root,
      [wrapper("a"), { prompt: "tail" }],
      0
    );
    const file = await readWorkingFile(parent.runPath);
    file._runtime!.executionState = EXECUTION_STATES.RUNNING;
    await writeTrustedRunFile(parent.runPath, file);
    const queue = new PromptQueue();
    const staleQueue = new PromptQueue();
    await queue.restoreFromWorkingFile(parent.runPath);
    await staleQueue.restoreFromWorkingFile(parent.runPath);
    await ChildSnapshotRecorder.record(
      root,
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      [
        {
          selector: { stepId: parent.wrapperId },
          workflowRef: "a",
          snapshot: snapshot("first"),
        },
      ]
    );
    queue.setTokenTotals({
      total: 42,
      coverage: "complete",
      reportedAttemptCount: 1,
      attemptCount: 1,
      isFinal: false,
    } as WorkflowTokenTotals);
    await queue.updateWorkingFile(true);
    await assert.rejects(
      staleQueue.replaceStep(1, { prompt: "edited" }),
      /revision/i
    );
    assert.strictEqual(
      (staleQueue.getState().steps[0] as SubWorkflowStep).resolvedWorkflow
        ?.sourceHash,
      "first"
    );
    assert.strictEqual(
      ((await readWorkingFile(parent.runPath)).steps![0] as SubWorkflowStep)
        .resolvedWorkflow?.sourceHash,
      "first"
    );
  });
  test("refuses an untrusted root", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const file = await readWorkingFile(parent.runPath);
    file.steps![0].name = "outside";
    await fs.writeFile(parent.runPath, JSON.stringify(file));
    await assert.rejects(
      ChildSnapshotRecorder.record(
        root,
        { workflowKey: parent.workflowKey, runRef: parent.runRef },
        [
          {
            selector: { stepId: parent.wrapperId },
            workflowRef: "a",
            snapshot: snapshot("first"),
          },
        ]
      ),
      /outside ctrlyoke/
    );
  });
  test("racing records use one snapshot", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const record = (hash: string) =>
      ChildSnapshotRecorder.record(root, address, [
        {
          selector: { stepId: parent.wrapperId },
          workflowRef: "a",
          snapshot: snapshot(hash),
        },
      ]);
    const [first, second] = await Promise.all([
      record("first"),
      record("second"),
    ]);
    assert.strictEqual(first[0].sourceHash, second[0].sourceHash);
    assert.strictEqual(
      (await readWorkingFile(parent.runPath)).definitionRevision,
      2
    );
  });
  test("records inside a joined running parent without changing its timeline revision", async () => {
    const nested: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "nested",
      _runtime: { stepId: "p1" },
    };
    const parent = await createRunParent(
      root,
      [inlineWrapperStep("outer", [nested])],
      0
    );
    const rootFile = await readWorkingFile(parent.runPath);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ] as const;
    const address = childAddressOf(
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      child
    ) as ChildRunAddress;
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child,
      wrapper: rootFile.steps![0] as SubWorkflowStep,
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
    });
    const before = await ChildRunStore.readState(root, address);
    const queue = new PromptQueue();
    queue.setWorkingFileWorkspaceRoot(root);
    await queue.restoreFromWorkingFile(
      WorkflowPaths.runAddressFilePath(root, address)
    );
    const listener = ChildDefinitionTransaction.onDidCommit(async (event) => {
      if (event.address === address) await queue.mergeStepsFromDisk();
    });
    try {
      await ChildSnapshotRecorder.record(root, address, [
        {
          selector: { stepId: "p1" },
          workflowRef: "nested",
          snapshot: snapshot("first"),
        },
      ]);
      assert.strictEqual(
        (queue.getState().steps[0] as SubWorkflowStep).resolvedWorkflow
          ?.sourceHash,
        "first"
      );
    } finally {
      listener.dispose();
    }
    const after = await ChildRunStore.readState(root, address);
    assert.strictEqual(after.timelineRevision, before.timelineRevision);
    const joined = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(
      (joined.workingFile.steps![0] as SubWorkflowStep).resolvedWorkflow
        ?.sourceHash,
      "first"
    );
  });
  test("serializes with a child definition transaction in lock order", async () => {
    const nested: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "nested",
      _runtime: { stepId: "p1" },
    };
    const parent = await createRunParent(
      root,
      [inlineWrapperStep("outer", [nested])],
      0
    );
    const rootFile = await readWorkingFile(parent.runPath);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ] as const;
    const address = childAddressOf(
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      child
    ) as ChildRunAddress;
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child,
      wrapper: rootFile.steps![0] as SubWorkflowStep,
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
    });
    const lockPath = lockFilePath(parent.runPath);
    let recording!: Promise<ResolvedWorkflowSnapshot[]>;
    let mutation!: Promise<unknown>;
    await withFileLock(
      WorkflowPaths.childRunStatePath(root, address),
      async () => {
        // Watch before starting the recorder, so the root-lock acquisition is a
        // deterministic barrier while its child-state lock remains held here.
        await new Promise<void>((resolve, reject) => {
          const watcher = watch(path.dirname(lockPath), async () => {
            try {
              await fs.access(lockPath);
              watcher.close();
              resolve();
            } catch {
              /* another directory event */
            }
          });
          watcher.on("error", reject);
          recording = ChildSnapshotRecorder.record(root, address, [
            {
              selector: { stepId: "p1" },
              workflowRef: "nested",
              snapshot: snapshot("first"),
            },
          ]);
        });
        mutation = ChildDefinitionTransaction.mutate(
          root,
          address,
          1,
          (joined) => ({
            workingFile: {
              ...joined,
              steps: [...joined.steps!, { prompt: "added" }],
            },
            result: undefined,
          }),
          { action: RUN_CONTINUATION_ACTIONS.APPEND }
        );
        // Attach the rejection handler before releasing the lock.
        mutation = assert.rejects(mutation, /revision/i);
      }
    );
    await Promise.all([recording, mutation]);
    const joined = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(
      (joined.workingFile.steps![0] as SubWorkflowStep).resolvedWorkflow
        ?.sourceHash,
      "first"
    );
  });
});
