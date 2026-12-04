import * as assert from "assert";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  ActiveDescendantDeleteError,
  HistoryTrashRepository,
  LiveLineageDeleteError,
  toHistoryTrashedMessage,
} from "../../core/orchestration/HistoryTrashRepository";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { clearRunSummaryCache } from "../../core/orchestration/RunSummaryCache";
import {
  EXECUTION_STATES,
  HISTORY_TRASH_ENTRY_KINDS,
  MESSAGE_TYPES,
  RUNNER_IDS,
} from "../../types/DashboardConstants";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { writeChildRunFixture } from "../helpers/childRunTree";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import {
  CURRENT_SCHEMA_VERSIONS,
  NewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

const DAY_MS = 24 * 60 * 60 * 1000;
const REQUESTER = "webview";

let runOrdinal = 0;

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

suite("HistoryTrashRepository", () => {
  let workspace: string;
  let lineages: WorkflowLineageRepository;
  let recorder: TimelineRecorder;
  let trash: HistoryTrashRepository;

  async function createLineage(name: string): Promise<WorkflowKey> {
    return (await lineages.createLineage(workspace, name, name)).workflowKey;
  }

  async function addRun(workflowKey: WorkflowKey, runId: number) {
    const startedAt = Date.UTC(2026, 0, 1) + runOrdinal++ * 1000;
    const runRef = WorkflowPaths.formatRunRef(startedAt);
    await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspace, workflowKey, runRef),
      workflowKey,
      runId,
      startedAt,
      EXECUTION_STATES.COMPLETED
    );
    await lineages.updateDescriptor(workspace, workflowKey, (descriptor) => ({
      ...descriptor,
      latestRunRef: runRef,
      nextRunId: Math.max(descriptor.nextRunId, runId + 1),
    }));
    return runRef;
  }

  async function holdRunnerLock(workflowKey: WorkflowKey, runRef: RunRef) {
    await WorkflowLockManager.acquireLock(workspace, workflowKey, {
      schemaVersion: 2,
      workflowKey,
      runRef,
      runner: RUNNER_IDS.VSCODE,
      pid: process.pid,
      ownerToken: WorkflowLockManager.generateOwnerToken(),
      hostInstanceId: "test-host",
      executionInstanceId: "test-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
  }

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-trash-"));
    lineages = new WorkflowLineageRepository();
    recorder = new TimelineRecorder();
    trash = new HistoryTrashRepository(workspace);
  });

  teardown(async () => {
    await new OutputHistoryManager(workspace).flushPendingIndexRefresh();
    clearRunSummaryCache();
    // The runs and trash roots live under the per-project state directory.
    removeTempDir(path.dirname(WorkflowPaths.runsRoot(workspace)));
    removeTempDir(workspace);
  });

  test("keeps the trash beside .runs, not inside it", () => {
    assert.strictEqual(
      path.dirname(trash.root),
      path.dirname(WorkflowPaths.runsRoot(workspace))
    );
    assert.notStrictEqual(trash.root, WorkflowPaths.runsRoot(workspace));
  });

  test("a deleted run can be restored, and the descriptor repaired", async () => {
    const workflowKey = await createLineage("restore-run");
    const older = await addRun(workflowKey, 1);
    const newer = await addRun(workflowKey, 2);
    const manager = new OutputHistoryManager(workspace);

    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await manager.deleteRunByRef(workflowKey, newer, batch);
    const entry = await batch.commit();

    assert.ok(entry);
    assert.deepStrictEqual(await manager.getRunsForWorkflow(workflowKey), [
      older,
    ]);
    assert.deepStrictEqual(entry.items[0].runRefs, [newer]);
    assert.deepStrictEqual(entry.items[0].runIds, [2]);
    assert.strictEqual(entry.items[0].wholeLineage, false);
    assert.match(toHistoryTrashedMessage(entry).message, /Run 2 of/);

    // A new run allocated meanwhile must not take the restored run's ID.
    await lineages.updateDescriptor(workspace, workflowKey, (descriptor) => ({
      ...descriptor,
      nextRunId: 1,
    }));
    const result = await trash.restore(entry.id);

    assert.deepStrictEqual(result, {
      restoredLineages: 0,
      restoredRuns: 1,
      restoredWorkflowKeys: [workflowKey],
      conflicts: [],
    });
    assert.deepStrictEqual(await manager.getRunsForWorkflow(workflowKey), [
      newer,
      older,
    ]);
    const descriptor = await lineages.readDescriptor(workspace, workflowKey);
    assert.strictEqual(descriptor.latestRunRef, newer);
    assert.strictEqual(descriptor.nextRunId, 3);
    assert.deepStrictEqual(await trash.list(30), []);
  });

  test("restoring a run then its lineage keeps trashed metadata and draft", async () => {
    const workflowKey = await createLineage("restore-order");
    const originalFile = "src/original.ctrlyoke.json";
    await lineages.updateDescriptor(workspace, workflowKey, (descriptor) => ({
      ...descriptor,
      originalFile,
      isSystemGenerated: true,
      isFavorite: true,
    }));
    const draftDir = WorkflowPaths.draftDir(workspace, workflowKey);
    await fs.mkdir(draftDir, { recursive: true });
    await fs.writeFile(
      WorkflowPaths.draftFilePath(workspace, workflowKey),
      JSON.stringify({ name: "preserved draft" })
    );
    const originalDescriptor = await lineages.readDescriptor(
      workspace,
      workflowKey
    );
    const firstRun = await addRun(workflowKey, 1);
    const secondRun = await addRun(workflowKey, 2);

    const runBatch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await new OutputHistoryManager(workspace).deleteRunByRef(
      workflowKey,
      firstRun,
      runBatch
    );
    const runEntry = await runBatch.commit();
    assert.ok(runEntry);
    const lineageEntry = await trash.trashLineage(workflowKey, REQUESTER);
    assert.ok(lineageEntry);

    await trash.restore(runEntry.id);
    await trash.restore(lineageEntry.id);

    const restoredDescriptor = await lineages.readDescriptor(
      workspace,
      workflowKey
    );
    assert.strictEqual(restoredDescriptor.originalFile, originalFile);
    assert.strictEqual(restoredDescriptor.isFavorite, true);
    assert.strictEqual(restoredDescriptor.isSystemGenerated, true);
    assert.strictEqual(
      restoredDescriptor.createdAt,
      originalDescriptor.createdAt
    );
    assert.strictEqual(restoredDescriptor.latestRunRef, secondRun);
    assert.strictEqual(
      await fs.readFile(
        WorkflowPaths.draftFilePath(workspace, workflowKey),
        "utf8"
      ),
      JSON.stringify({ name: "preserved draft" })
    );
  });

  test("deleteRunByRef without a batch still goes to Recently deleted", async () => {
    const workflowKey = await createLineage("own-entry");
    const runRef = await addRun(workflowKey, 1);

    await new OutputHistoryManager(workspace).deleteRunByRef(
      workflowKey,
      runRef
    );

    const [entry] = await trash.list(30);
    assert.strictEqual(entry.kind, HISTORY_TRASH_ENTRY_KINDS.RUN);
    assert.deepStrictEqual(entry.items[0].runRefs, [runRef]);
  });

  test("a whole workflow round-trips through Recently deleted", async () => {
    const workflowKey = await createLineage("whole-lineage");
    await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);

    const entry = await trash.trashLineage(workflowKey, REQUESTER);

    assert.ok(entry);
    assert.strictEqual(entry.kind, HISTORY_TRASH_ENTRY_KINDS.LINEAGE);
    assert.strictEqual(entry.items[0].wholeLineage, true);
    assert.strictEqual(entry.items[0].workflowName, "whole-lineage");
    assert.ok(entry.bytes > 0);
    assert.strictEqual(
      await exists(WorkflowPaths.lineageDir(workspace, workflowKey)),
      false
    );
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);

    await trash.restore(entry.id);

    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
      workflowKey,
    ]);
    assert.strictEqual(
      (
        await new OutputHistoryManager(workspace).getRunsForWorkflow(
          workflowKey
        )
      ).length,
      2
    );
  });

  test("moves a workflow whose run directory is being watched", async () => {
    // VS Code watches the directory of every open workflow's run file, and
    // Windows refuses to rename a directory with a watcher inside it.
    const workflowKey = await createLineage("watched");
    const runRef = await addRun(workflowKey, 1);
    const watcher = fsSync.watch(
      WorkflowPaths.runDir(workspace, workflowKey, runRef)
    );
    try {
      const entry = await trash.trashLineage(workflowKey, REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(entry.items[0].runRefs, [runRef]);
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
    } finally {
      watcher.close();
    }
  });

  test("publishes and restores a deleted watched run on Windows", async function () {
    if (process.platform !== "win32") this.skip();

    const workflowKey = await createLineage("watched-single-run");
    const runRef = await addRun(workflowKey, 1);
    const watcher = fsSync.watch(
      WorkflowPaths.runDir(workspace, workflowKey, runRef)
    );
    try {
      const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
      await new OutputHistoryManager(workspace).deleteRunByRef(
        workflowKey,
        runRef,
        batch
      );
      const entry = await batch.commit();

      assert.ok(entry);
      assert.deepStrictEqual(
        (await trash.list(30)).map((listed) => listed.id),
        [entry.id]
      );
      const restored = await trash.restore(entry.id);
      assert.strictEqual(restored.restoredRuns, 1);
      assert.deepStrictEqual(
        await new OutputHistoryManager(workspace).getRunsForWorkflow(
          workflowKey
        ),
        [runRef]
      );
    } finally {
      watcher.close();
    }
  });

  test("refuses to delete a workflow with a live runner lock", async () => {
    const workflowKey = await createLineage("live");
    const runRef = await addRun(workflowKey, 1);
    await holdRunnerLock(workflowKey, runRef);

    await assert.rejects(
      () => trash.trashLineage(workflowKey, REQUESTER),
      LiveLineageDeleteError
    );
    assert.ok(await exists(WorkflowPaths.lineageDir(workspace, workflowKey)));
    assert.deepStrictEqual(await trash.list(30), []);
  });

  test("refuses a workflow the caller reports as executing (a paused run holds no lock)", async () => {
    const workflowKey = await createLineage("paused");
    await addRun(workflowKey, 1);

    await assert.rejects(
      () =>
        trash.trashLineage(
          workflowKey,
          REQUESTER,
          (key) => key === workflowKey
        ),
      LiveLineageDeleteError
    );
  });

  /** A child's `run.json` with `state`; returns its path. */
  async function addChildRun(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    state: string
  ): Promise<string> {
    const statePath = path.join(
      WorkflowPaths.childRunDir(workspace, workflowKey, runRef, [
        { segment: "step-a", attempt: 1 },
      ]),
      WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
    );
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({ runtime: { executionState: state } })
    );
    return statePath;
  }

  test("a legacy child's stale RUNNING copy never blocks trashing its parent (design §8)", async () => {
    const workflowKey = await createLineage("legacy-tree");
    const runRef = await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);
    // Written the phase 2 way: its own full run file and no `run.json`.
    const legacy = await writeChildRunFixture({
      stateRoot: workspace,
      workflowKey,
      runRef,
      child: [{ segment: "step-a", attempt: 1 }],
      state: EXECUTION_STATES.RUNNING,
    });
    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await new OutputHistoryManager(workspace).deleteRunByRef(
      workflowKey,
      runRef,
      batch
    );
    assert.ok(await batch.commit());
    assert.ok(!(await exists(legacy.runFilePath)));
  });

  test("a crashed child (corrupt run.json, active manifest) does not block trashing its parent once no lock is live", async () => {
    const workflowKey = await createLineage("crashed-tree");
    const runRef = await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);
    const statePath = await addChildRun(
      workflowKey,
      runRef,
      EXECUTION_STATES.RUNNING
    );
    await fs.writeFile(statePath, "{not json");
    await fs.writeFile(
      WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, [
        { segment: "step-a", attempt: 1 },
      ]),
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    const manager = new OutputHistoryManager(workspace);
    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await manager.deleteRunByRef(workflowKey, runRef, batch);
    assert.ok(await batch.commit());
    assert.ok(
      !(await exists(WorkflowPaths.runDir(workspace, workflowKey, runRef)))
    );
  });

  test("refuses to trash a run, a lineage or clear-all over a running descendant", async () => {
    const workflowKey = await createLineage("busy-tree");
    const runRef = await addRun(workflowKey, 1);
    await addChildRun(workflowKey, runRef, EXECUTION_STATES.RUNNING);
    const manager = new OutputHistoryManager(workspace);

    await assert.rejects(
      () => manager.deleteRunByRef(workflowKey, runRef),
      ActiveDescendantDeleteError
    );
    await assert.rejects(
      () => trash.trashLineage(workflowKey, REQUESTER),
      (error: unknown) =>
        error instanceof ActiveDescendantDeleteError &&
        /running or paused/.test(error.message)
    );
    assert.deepStrictEqual(
      (await trash.previewClearAll()).liveLineages.length,
      1
    );
    const cleared = await trash.trashAllLineages(REQUESTER);
    assert.strictEqual(cleared.entry, undefined);
    assert.deepStrictEqual(cleared.skippedLive, [workflowKey]);
    assert.ok(
      await exists(WorkflowPaths.runDir(workspace, workflowKey, runRef))
    );
    assert.deepStrictEqual(await trash.list(30), []);
  });

  test("a trashed run takes its children along and restore brings them back intact", async () => {
    const workflowKey = await createLineage("tree-restore");
    const runRef = await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);
    const childFile = await addChildRun(
      workflowKey,
      runRef,
      EXECUTION_STATES.COMPLETED
    );
    const before = await fs.readFile(childFile, "utf8");
    const manager = new OutputHistoryManager(workspace);

    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await manager.deleteRunByRef(workflowKey, runRef, batch);
    const entry = await batch.commit();
    assert.ok(entry);
    assert.ok(!(await exists(childFile)));

    await trash.restore(entry.id);
    assert.strictEqual(await fs.readFile(childFile, "utf8"), before);
  });

  test("clear all moves idle workflows into one entry and keeps live ones", async () => {
    const idleA = await createLineage("idle-a");
    await addRun(idleA, 1);
    const idleB = await createLineage("idle-b");
    await addRun(idleB, 1);
    await addRun(idleB, 2);
    const live = await createLineage("live");
    await holdRunnerLock(live, await addRun(live, 1));

    const preview = await trash.previewClearAll();
    assert.strictEqual(preview.lineageCount, 2);
    assert.strictEqual(preview.runCount, 3);
    assert.deepStrictEqual(
      preview.liveLineages.map((lineage) => lineage.workflowKey),
      [live]
    );

    const { entry, skippedLive, failed } =
      await trash.trashAllLineages(REQUESTER);

    assert.ok(entry);
    assert.strictEqual(entry.kind, HISTORY_TRASH_ENTRY_KINDS.ALL);
    assert.deepStrictEqual(
      entry.items.map((item) => item.workflowKey).sort(),
      [idleA, idleB].sort()
    );
    assert.deepStrictEqual(skippedLive, [live]);
    assert.deepStrictEqual(entry.skippedLive, [live]);
    assert.deepStrictEqual(failed, []);
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [live]);

    // One Undo brings every workflow back.
    const result = await trash.restore(entry.id);
    assert.strictEqual(result.restoredLineages, 2);
    assert.strictEqual(result.restoredRuns, 3);
    assert.deepStrictEqual(
      (await lineages.listLineageKeys(workspace)).sort(),
      [idleA, idleB, live].sort()
    );
  });

  test("clear all with nothing idle leaves no entry behind", async () => {
    const live = await createLineage("only-live");
    await holdRunnerLock(live, await addRun(live, 1));

    const { entry } = await trash.trashAllLineages(REQUESTER);

    assert.strictEqual(entry, undefined);
    assert.deepStrictEqual(await fs.readdir(trash.root).catch(() => []), []);
  });

  test("a restore whose run slot is taken again keeps that run in the entry", async () => {
    const workflowKey = await createLineage("conflict");
    const runRef = await addRun(workflowKey, 1);
    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
    await new OutputHistoryManager(workspace).deleteRunByRef(
      workflowKey,
      runRef,
      batch
    );
    const entry = await batch.commit();
    assert.ok(entry);
    // Something reoccupies the run's directory before the restore.
    await fs.mkdir(WorkflowPaths.runDir(workspace, workflowKey, runRef), {
      recursive: true,
    });

    const result = await trash.restore(entry.id);

    assert.deepStrictEqual(result.conflicts, [`${workflowKey}/${runRef}`]);
    const [remaining] = await trash.list(30);
    assert.strictEqual(remaining.id, entry.id);
  });

  suite("definition anchors", () => {
    async function anchorWorkingFile(workingFilePath: string): Promise<string> {
      await fs.mkdir(path.dirname(workingFilePath), { recursive: true });
      await writeTrustedRunFile(workingFilePath, {
        definitionRevision: 1,
        steps: [{ prompt: "anchored" }],
      });
      const anchorPath = WorkflowPaths.definitionAnchorPath(workingFilePath);
      assert.ok(anchorPath && (await exists(anchorPath)));
      return anchorPath;
    }

    function runFile(workflowKey: WorkflowKey, runRef: RunRef): string {
      return WorkflowPaths.runFilePath(workspace, workflowKey, runRef);
    }

    async function trashRun(workflowKey: WorkflowKey, runRef: RunRef) {
      const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.RUN, REQUESTER);
      await new OutputHistoryManager(workspace).deleteRunByRef(
        workflowKey,
        runRef,
        batch
      );
      const entry = await batch.commit();
      assert.ok(entry);
      return entry;
    }

    test("a trashed run keeps its anchor until it is purged", async () => {
      const workflowKey = await createLineage("anchor-purge");
      const runRef = await addRun(workflowKey, 1);
      const anchorPath = await anchorWorkingFile(runFile(workflowKey, runRef));

      const restorable = await trashRun(workflowKey, runRef);
      assert.ok(await exists(anchorPath));
      await trash.restore(restorable.id);
      assert.ok(await exists(anchorPath));

      const purged = await trashRun(workflowKey, runRef);
      await trash.purge(purged.id, "test");
      assert.strictEqual(await exists(anchorPath), false);
    });

    test("purging a whole workflow removes its anchor directory", async () => {
      const workflowKey = await createLineage("anchor-lineage");
      const runRef = await addRun(workflowKey, 1);
      const runAnchor = await anchorWorkingFile(runFile(workflowKey, runRef));
      const draftAnchor = await anchorWorkingFile(
        WorkflowPaths.draftFilePath(workspace, workflowKey)
      );

      const entry = await trash.trashLineage(workflowKey, REQUESTER);
      assert.ok(entry);
      await trash.purge(entry.id, "test");

      assert.strictEqual(await exists(runAnchor), false);
      assert.strictEqual(await exists(draftAnchor), false);
      assert.strictEqual(await exists(path.dirname(runAnchor)), false);
    });

    suite("run trees", () => {
      const CHILD = [{ segment: "step-a", attempt: 1 }];
      const GRANDCHILD = [...CHILD, { segment: "p0", attempt: 1 }];

      async function seedTree(name: string) {
        const workflowKey = await createLineage(name);
        const runRef = await addRun(workflowKey, 1);
        const files = [];
        for (const child of [CHILD, GRANDCHILD]) {
          const written = await writeChildRunFixture({
            stateRoot: workspace,
            workflowKey,
            runRef,
            child,
            commands: ["tree command"],
          });
          files.push(written.runFilePath);
        }
        const anchors = files.map((file) => {
          const anchorPath =
            WorkflowPaths.childDefinitionAnchorLayout(file)?.anchorPath;
          assert.ok(anchorPath);
          return anchorPath;
        });
        return { workflowKey, runRef, files, anchors };
      }

      async function assertTrusted(files: readonly string[]) {
        for (const file of files) {
          assert.strictEqual(
            (await WorkingFileManager.inspectDefinitionIntegrity(file)).status,
            "trusted",
            file
          );
        }
      }

      test("restoring a trashed run brings back every child with its anchor", async () => {
        const { workflowKey, runRef, files, anchors } =
          await seedTree("tree-a");
        await assertTrusted(files);

        const entry = await trashRun(workflowKey, runRef);
        for (const file of files) assert.strictEqual(await exists(file), false);
        for (const anchor of anchors) assert.ok(await exists(anchor));

        await trash.restore(entry.id);
        for (const file of files) assert.ok(await exists(file));
        await assertTrusted(files);
        assert.ok(
          await exists(
            WorkflowPaths.childManifestPath(
              workspace,
              workflowKey,
              runRef,
              GRANDCHILD
            )
          )
        );
      });

      test("restoring a trashed workflow brings back its trees", async () => {
        const { workflowKey, files } = await seedTree("tree-b");

        const entry = await trash.trashLineage(workflowKey, REQUESTER);
        assert.ok(entry);
        for (const file of files) assert.strictEqual(await exists(file), false);

        await trash.restore(entry.id);
        await assertTrusted(files);
      });

      test("purging a trashed run removes its whole anchor subtree", async () => {
        const { workflowKey, runRef, anchors } = await seedTree("tree-c");
        const runAnchorDir = path.join(
          path.dirname(
            WorkflowPaths.definitionAnchorPath(
              runFile(workflowKey, runRef)
            ) as string
          ),
          runRef
        );
        assert.ok(await exists(runAnchorDir));

        const entry = await trashRun(workflowKey, runRef);
        await trash.purge(entry.id, "test");

        for (const anchor of anchors)
          assert.strictEqual(await exists(anchor), false);
        assert.strictEqual(await exists(runAnchorDir), false);
      });

      test("a paused grandchild blocks trashing the run until it settles", async () => {
        const { workflowKey, runRef, files } = await seedTree("tree-d");
        // The grandchild's state moves to `run.json`: only that is live.
        await writeChildRunFixture({
          stateRoot: workspace,
          workflowKey,
          runRef,
          child: GRANDCHILD,
          state: EXECUTION_STATES.PAUSED,
          runFileOnly: true,
          stateOnly: true,
        });

        await assert.rejects(
          () =>
            new OutputHistoryManager(workspace).deleteRunByRef(
              workflowKey,
              runRef
            ),
          ActiveDescendantDeleteError
        );
        assert.ok(await exists(path.dirname(files[1])));
      });
    });

    test("a purge keeps the anchor of a live run under the same reference", async () => {
      const workflowKey = await createLineage("anchor-conflict");
      const runRef = await addRun(workflowKey, 1);
      await anchorWorkingFile(runFile(workflowKey, runRef));
      const entry = await trashRun(workflowKey, runRef);
      // The run's slot is taken again before the trashed copy is purged.
      const anchorPath = await anchorWorkingFile(runFile(workflowKey, runRef));

      await trash.purge(entry.id, "test");

      assert.ok(await exists(anchorPath));
    });

    test("retention pruning removes the deleted run's anchor", async () => {
      const workflowKey = await createLineage("anchor-retention");
      const older = await addRun(workflowKey, 1);
      const newer = await addRun(workflowKey, 2);
      const olderAnchor = await anchorWorkingFile(runFile(workflowKey, older));
      const newerAnchor = await anchorWorkingFile(runFile(workflowKey, newer));

      await lineages.deleteRun(workspace, workflowKey, older);

      assert.strictEqual(await exists(olderAnchor), false);
      assert.ok(await exists(newerAnchor));
    });
  });

  test("purgeExpired removes entries past the retention window and keeps younger ones", async () => {
    const keep = await createLineage("keep");
    const expire = await createLineage("expire");
    const old = await trash.trashLineage(expire, REQUESTER);
    const recent = await trash.trashLineage(keep, REQUESTER);
    assert.ok(old && recent);

    const removed = await trash.purgeExpired(
      30,
      Math.max(old.deletedAt, recent.deletedAt) + 30 * DAY_MS + 1
    );

    assert.strictEqual(removed, 2);
    assert.deepStrictEqual(await trash.list(30), []);

    const fresh = await trash.trashLineage(
      await createLineage("fresh"),
      REQUESTER
    );
    assert.ok(fresh);
    assert.strictEqual(
      await trash.purgeExpired(30, fresh.deletedAt + DAY_MS),
      0
    );
    assert.strictEqual((await trash.list(30)).length, 1);
  });

  test("finishes a delete that crashed before committing", async () => {
    const workflowKey = await createLineage("crashed");
    await addRun(workflowKey, 1);
    // Simulate a crash between moving the lineage in and committing.
    const pendingDir = WorkflowPaths.pendingTrashEntryDir(
      workspace,
      "2026-01-01T00-00-00-000Z-deadbeef"
    );
    await fs.mkdir(path.join(pendingDir, "payload"), { recursive: true });
    await fs.rename(
      WorkflowPaths.lineageDir(workspace, workflowKey),
      path.join(pendingDir, "payload", workflowKey)
    );
    const longAgo = new Date(Date.now() - DAY_MS);
    await fs.utimes(pendingDir, longAgo, longAgo);

    const [entry] = await trash.list(30);

    assert.ok(entry, "the interrupted delete should be listed");
    assert.strictEqual(entry.items[0].workflowKey, workflowKey);
    assert.strictEqual(entry.items[0].wholeLineage, true);
    await trash.restore(entry.id);
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
      workflowKey,
    ]);
  });

  test("does not recover a backdated pending entry while its owner is alive", async () => {
    const keyA = await createLineage("pending-a");
    const keyB = await createLineage("pending-b");
    await addRun(keyA, 1);
    await addRun(keyB, 2);
    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.ALL, REQUESTER);
    await batch.moveLineageDir(keyA);
    const pendingDir = WorkflowPaths.pendingTrashEntryDir(
      workspace,
      batch.entryId
    );
    const longAgo = new Date(Date.now() - DAY_MS);
    await fs.utimes(pendingDir, longAgo, longAgo);

    assert.deepStrictEqual(await trash.list(30), []);
    await batch.moveLineageDir(keyB);
    const entry = await batch.commit();

    assert.ok(entry);
    assert.deepStrictEqual(
      entry.items.map((item) => item.workflowKey).sort(),
      [keyA, keyB].sort()
    );
    assert.deepStrictEqual(
      await trash.list(30).then((items) => items.length),
      1
    );
    await trash.restore(entry.id);
    assert.deepStrictEqual(
      (await lineages.listLineageKeys(workspace)).sort(),
      [keyA, keyB].sort()
    );
  });

  test("keeps an in-progress published copy while its owner is alive", async () => {
    const entryId = "2026-01-01T00-00-00-000Z-livecopy";
    const pendingDir = WorkflowPaths.pendingTrashEntryDir(workspace, entryId);
    const publishedDir = WorkflowPaths.trashEntryDir(workspace, entryId);
    await fs.mkdir(path.join(pendingDir, "payload"), { recursive: true });
    await fs.writeFile(
      path.join(pendingDir, "owner.json"),
      JSON.stringify({ pid: process.pid, host: os.hostname() })
    );
    await fs.mkdir(path.join(publishedDir, "payload"), { recursive: true });
    const longAgo = new Date(Date.now() - DAY_MS);
    await fs.utimes(pendingDir, longAgo, longAgo);

    await trash.recoverPendingEntries();

    assert.strictEqual(await exists(pendingDir), true);
    assert.strictEqual(await exists(publishedDir), true);
    assert.strictEqual(
      await exists(path.join(publishedDir, "entry.json")),
      false
    );
  });

  test("removes a leftover pending copy once its entry is published, even while its owner lives", async () => {
    const entryId = "2026-01-01T00-00-00-000Z-donecopy";
    const pendingDir = WorkflowPaths.pendingTrashEntryDir(workspace, entryId);
    const publishedDir = WorkflowPaths.trashEntryDir(workspace, entryId);
    await fs.mkdir(path.join(pendingDir, "payload"), { recursive: true });
    await fs.writeFile(
      path.join(pendingDir, "owner.json"),
      JSON.stringify({ pid: process.pid, host: os.hostname() })
    );
    await fs.mkdir(path.join(publishedDir, "payload"), { recursive: true });
    await fs.writeFile(
      path.join(publishedDir, "entry.json"),
      JSON.stringify({ id: entryId, items: [] })
    );

    await trash.recoverPendingEntries();

    assert.strictEqual(await exists(pendingDir), false);
    assert.strictEqual(
      await exists(path.join(publishedDir, "entry.json")),
      true
    );
  });

  test("cleans an unpublished copy after its owner is dead", async () => {
    const entryId = "2026-01-01T00-00-00-000Z-deadcopy";
    const pendingDir = WorkflowPaths.pendingTrashEntryDir(workspace, entryId);
    const publishedDir = WorkflowPaths.trashEntryDir(workspace, entryId);
    await fs.mkdir(path.join(pendingDir, "payload"), { recursive: true });
    await fs.writeFile(
      path.join(pendingDir, "owner.json"),
      JSON.stringify({ pid: 2_147_483_647, host: os.hostname() })
    );
    await fs.mkdir(path.join(publishedDir, "payload"), { recursive: true });
    const longAgo = new Date(Date.now() - DAY_MS);
    await fs.utimes(pendingDir, longAgo, longAgo);

    await trash.recoverPendingEntries();

    assert.strictEqual(await exists(publishedDir), false);
    assert.strictEqual(await exists(pendingDir), false);
  });

  test("publishes under a fresh id when the requested entry directory exists", async () => {
    const workflowKey = await createLineage("publish-collision");
    const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.LINEAGE, REQUESTER);
    await batch.moveLineageDir(workflowKey);
    const occupied = WorkflowPaths.trashEntryDir(workspace, batch.entryId);
    await fs.mkdir(occupied, { recursive: true });
    await fs.writeFile(path.join(occupied, "keep.txt"), "existing entry");

    const entry = await batch.commit();

    assert.ok(entry);
    assert.notStrictEqual(entry.id, batch.entryId);
    assert.strictEqual(await exists(path.join(occupied, "keep.txt")), true);
    assert.deepStrictEqual(
      (await trash.list(30)).map((listed) => listed.id),
      [entry.id]
    );
    await trash.restore(entry.id);
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
      workflowKey,
    ]);
  });

  test("never rewrites an entry written by a newer ctrlyoke", async () => {
    const workflowKey = await createLineage("newer");
    const entry = await trash.trashLineage(workflowKey, REQUESTER);
    assert.ok(entry);
    const entryPath = path.join(
      WorkflowPaths.trashEntryDir(workspace, entry.id),
      "entry.json"
    );
    await fs.writeFile(
      entryPath,
      JSON.stringify({
        ...entry,
        schemaVersion:
          CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.HISTORY_TRASH_ENTRY] + 1,
      })
    );

    await assert.rejects(() => trash.restore(entry.id), NewerSchemaError);
    assert.strictEqual(
      await exists(WorkflowPaths.lineageDir(workspace, workflowKey)),
      false
    );
  });

  test("does not move a lineage with a newer descriptor to Recently deleted", async () => {
    const workflowKey = await createLineage("newer-lineage");
    const descriptorPath = WorkflowPaths.descriptorPath(workspace, workflowKey);
    const descriptor = await lineages.readDescriptor(workspace, workflowKey);
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        ...descriptor,
        schemaVersion:
          CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
      })
    );

    await assert.rejects(
      trash.trashLineage(workflowKey, REQUESTER),
      NewerSchemaError
    );
    assert.strictEqual(
      await exists(WorkflowPaths.lineageDir(workspace, workflowKey)),
      true
    );
    assert.deepStrictEqual(await trash.list(30), []);
  });

  test("does not restore a whole lineage with a newer descriptor", async () => {
    const workflowKey = await createLineage("newer-restore");
    await addRun(workflowKey, 1);
    const entry = await trash.trashLineage(workflowKey, REQUESTER);
    assert.ok(entry);
    const payloadLineageDir = path.join(
      WorkflowPaths.trashEntryDir(workspace, entry.id),
      "payload",
      workflowKey
    );
    const descriptorPath = path.join(payloadLineageDir, "workflow.json");
    const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        ...descriptor,
        schemaVersion:
          CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
      })
    );

    await assert.rejects(trash.restore(entry.id), NewerSchemaError);
    assert.strictEqual(await exists(payloadLineageDir), true);
    assert.strictEqual(
      await exists(WorkflowPaths.lineageDir(workspace, workflowKey)),
      false
    );
  });

  test("trash entry ids cannot escape the trash root", () => {
    assert.throws(() => WorkflowPaths.trashEntryDir(workspace, "../x"));
    assert.throws(() => WorkflowPaths.trashEntryDir(workspace, ""));
    assert.strictEqual(WorkflowPaths.isValidTrashEntryId("..\\x"), false);
  });

  test("toHistoryTrashedMessage carries the entry id for Undo", async () => {
    const entry = await trash.trashLineage(
      await createLineage("message"),
      REQUESTER
    );
    assert.ok(entry);
    assert.deepStrictEqual(toHistoryTrashedMessage(entry), {
      type: MESSAGE_TYPES.HISTORY_TRASHED,
      entryId: entry.id,
      kind: HISTORY_TRASH_ENTRY_KINDS.LINEAGE,
      message: 'Moved "message" to Recently deleted',
      skippedLive: [],
      trashedLineages: [
        {
          workflowKey: entry.items[0].workflowKey,
          workflowName: "message",
        },
      ],
    });
  });
});
