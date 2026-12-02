import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  ChildLineageDeleteError,
  HistoryTrashRepository,
  LiveLineageDeleteError,
} from "../../core/orchestration/HistoryTrashRepository";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  ChildLineageBusyError,
  ChildLineageDeletedError,
  claimChildRunForContinuation,
  reserveChildLineage,
} from "../../core/orchestration/ChildLineageReservation";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { clearRunSummaryCache } from "../../core/orchestration/RunSummaryCache";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HISTORY_TRASH_ENTRY_KINDS,
  RUNNER_IDS,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
} from "../../types/CtrlYokeTypes";
import type { SubWorkflowParentLink } from "../../types/SubWorkflowTypes";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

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

suite("Child lineage lifecycle (trash, restore, retention)", () => {
  let workspace: string;
  let lineages: WorkflowLineageRepository;
  let recorder: TimelineRecorder;
  let trash: HistoryTrashRepository;

  async function createLineage(name: string): Promise<WorkflowKey> {
    return (await lineages.createLineage(workspace, name, name)).workflowKey;
  }

  async function createChild(
    parent: WorkflowKey,
    stepKey: string
  ): Promise<WorkflowKey> {
    return (
      await lineages.resolveChildLineage(workspace, parent, stepKey, {
        nameHint: `child-${stepKey}`,
        workflowName: `child ${stepKey}`,
      })
    ).workflowKey;
  }

  async function addRun(
    workflowKey: WorkflowKey,
    runId: number,
    parentRun?: SubWorkflowParentLink
  ): Promise<RunRef> {
    const startedAt = Date.UTC(2026, 0, 1) + runOrdinal++ * 1000;
    const runRef = WorkflowPaths.formatRunRef(startedAt);
    await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspace, workflowKey, runRef),
      workflowKey,
      runId,
      startedAt,
      EXECUTION_STATES.COMPLETED,
      1,
      undefined,
      parentRun
    );
    await lineages.updateDescriptor(workspace, workflowKey, (descriptor) => ({
      ...descriptor,
      latestRunRef: runRef,
      nextRunId: Math.max(descriptor.nextRunId, runId + 1),
    }));
    return runRef;
  }

  /** A parent run whose step recorded `child` and which is in `state`. */
  async function addParentRun(
    parent: WorkflowKey,
    runId: number,
    state: ExecutionState,
    child: { workflowKey: WorkflowKey; runRef: RunRef }
  ): Promise<SubWorkflowParentLink> {
    const runRef = await addRun(parent, runId);
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(workspace, parent, runRef),
      {
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.yaml",
            _runtime: {
              stepId: "step-1",
              childWorkflowKey: child.workflowKey,
              childRunRef: child.runRef,
            },
          },
        ],
        _runtime: { executionState: state },
      }
    );
    return {
      workflowKey: parent,
      runRef,
      phase: FINAL_STEP_PHASES.QUEUE,
      stepId: "step-1",
    };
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
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-childlife-"));
    lineages = new WorkflowLineageRepository();
    recorder = new TimelineRecorder();
    trash = new HistoryTrashRepository(workspace);
  });

  teardown(async () => {
    await new OutputHistoryManager(workspace).flushPendingIndexRefresh();
    clearRunSummaryCache();
    removeTempDir(path.dirname(WorkflowPaths.runsRoot(workspace)));
    removeTempDir(workspace);
  });

  suite("trash and restore", () => {
    test("trashing a parent takes its child lineages, two levels deep, in one entry", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      const grandchild = await createChild(child, "b");
      await addRun(grandchild, 1);
      const other = await createLineage("unrelated");

      const entry = await trash.trashLineage(parent, REQUESTER);

      assert.ok(entry);
      assert.strictEqual(entry.kind, HISTORY_TRASH_ENTRY_KINDS.LINEAGE);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [parent, child, grandchild]
      );
      assert.strictEqual(entry.items[0].parentWorkflowKey, undefined);
      assert.strictEqual(entry.items[1].parentWorkflowKey, parent);
      assert.strictEqual(entry.items[2].parentWorkflowKey, child);
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
        other,
      ]);
      assert.strictEqual((await trash.list(30)).length, 1);

      const result = await trash.restore(entry.id);

      // Hidden children are part of the parent's workflow, not extra ones.
      assert.strictEqual(result.restoredLineages, 1);
      assert.deepStrictEqual(result.restoredWorkflowKeys, [
        parent,
        child,
        grandchild,
      ]);
      assert.strictEqual(result.restoredRuns, 3);
      assert.deepStrictEqual(
        (await lineages.listLineageKeys(workspace)).sort(),
        [parent, child, grandchild, other].sort()
      );
      const restoredParent = await lineages.readDescriptor(workspace, parent);
      const restoredChild = await lineages.readDescriptor(workspace, child);
      assert.deepStrictEqual(restoredParent.childLineages, { a: child });
      assert.deepStrictEqual(restoredChild.parentLineage, {
        workflowKey: parent,
        stepKey: "a",
      });
      assert.deepStrictEqual(restoredChild.childLineages, { b: grandchild });
      assert.strictEqual(
        (await lineages.collectChildLineages(workspace, parent)).length,
        2
      );
    });

    test("a failed child move rolls the tree back", async () => {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      const grandchild = await createChild(child, "b");
      const batch = trash.begin(HISTORY_TRASH_ENTRY_KINDS.LINEAGE, REQUESTER);
      const move = batch.moveLineageDir.bind(batch);
      batch.moveLineageDir = async (key) => {
        if (key === grandchild) throw new Error("simulated EPERM");
        await move(key);
      };
      await assert.rejects(
        () => batch.moveLineageTree(parent),
        /simulated EPERM/
      );
      assert.strictEqual(await batch.commit(), undefined);
      for (const key of [parent, child, grandchild]) {
        assert.ok(await exists(WorkflowPaths.lineageDir(workspace, key)));
      }
    });

    test("a live descendant refuses the whole trash and moves nothing", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      const grandchild = await createChild(child, "b");
      await holdRunnerLock(grandchild, await addRun(grandchild, 1));

      await assert.rejects(
        () => trash.trashLineage(parent, REQUESTER),
        (error: unknown) =>
          error instanceof LiveLineageDeleteError &&
          error.workflowKey === parent
      );

      for (const key of [parent, child, grandchild]) {
        assert.ok(await exists(WorkflowPaths.lineageDir(workspace, key)));
      }
      assert.deepStrictEqual(await trash.list(30), []);
    });

    test("a descendant the caller reports as executing refuses too (a paused run holds no lock)", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);

      await assert.rejects(
        () => trash.trashLineage(parent, REQUESTER, (key) => key === child),
        LiveLineageDeleteError
      );
      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, parent)));
      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, child)));
    });

    test("an index entry whose child does not point back is not taken", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const stranger = await createLineage("stranger");
      await addRun(stranger, 1);
      const mismatched = await createChild(
        await createLineage("elsewhere"),
        "x"
      );
      await lineages.updateDescriptorMetadata(workspace, parent, (d) => ({
        ...d,
        // `stranger` has no back-link; `mismatched` names another parent.
        childLineages: {
          s: stranger,
          m: mismatched,
          gone: "no-such-key" as WorkflowKey,
        },
      }));

      const entry = await trash.trashLineage(parent, REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [parent]
      );
      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, stranger)));
      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, mismatched)));
      assert.strictEqual(
        (await lineages.readDescriptor(workspace, stranger)).parentLineage,
        undefined
      );
    });

    test("clear all moves a parent and its child once, in one entry", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      const standalone = await createLineage("standalone");
      await addRun(standalone, 1);

      const preview = await trash.previewClearAll();
      assert.strictEqual(preview.lineageCount, 2);
      assert.strictEqual(preview.runCount, 3);

      const { entry, failed, skippedLive } =
        await trash.trashAllLineages(REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(failed, []);
      assert.deepStrictEqual(skippedLive, []);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey).sort(),
        [parent, child, standalone].sort()
      );
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);

      const result = await trash.restore(entry.id);
      assert.strictEqual(result.restoredLineages, 2);
      assert.strictEqual(result.restoredRuns, 3);
      assert.deepStrictEqual(
        (await lineages.readDescriptor(workspace, parent)).childLineages,
        { a: child }
      );
    });

    test("clear all skips a parent with a live child and leaves the whole tree", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const idleChild = await createChild(parent, "idle");
      await addRun(idleChild, 1);
      const liveChild = await createChild(parent, "live");
      await holdRunnerLock(liveChild, await addRun(liveChild, 1));
      const standalone = await createLineage("standalone");
      await addRun(standalone, 1);

      const preview = await trash.previewClearAll();
      assert.strictEqual(preview.lineageCount, 1);
      assert.deepStrictEqual(
        preview.liveLineages.map((lineage) => lineage.workflowKey),
        [parent]
      );

      const { entry, skippedLive } = await trash.trashAllLineages(REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [standalone]
      );
      assert.deepStrictEqual(skippedLive, [parent]);
      for (const key of [parent, idleChild, liveChild]) {
        assert.ok(await exists(WorkflowPaths.lineageDir(workspace, key)));
      }
    });

    test("deleting a single parent run does not cascade to child lineages", async () => {
      const parent = await createLineage("parent");
      const parentRun = await addRun(parent, 1);
      await addRun(parent, 2);
      const child = await createChild(parent, "a");
      await addRun(child, 1);

      await new OutputHistoryManager(workspace).deleteRunByRef(
        parent,
        parentRun
      );

      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, child)));
      assert.strictEqual(
        (await new OutputHistoryManager(workspace).getRunsForWorkflow(child))
          .length,
        1
      );
      assert.deepStrictEqual(
        (await lineages.readDescriptor(workspace, parent)).childLineages,
        { a: child }
      );
    });

    test("a lineage without child fields trashes and restores as before", async () => {
      const key = await createLineage("plain");
      await addRun(key, 1);

      const entry = await trash.trashLineage(key, REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [key]
      );
      const result = await trash.restore(entry.id);
      assert.strictEqual(result.restoredLineages, 1);
      assert.deepStrictEqual(result.restoredWorkflowKeys, [key]);
    });

    test("refuses to trash a child lineage on its own and moves nothing", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      const childRun = await addRun(child, 1);

      await assert.rejects(
        () => trash.trashLineage(child, REQUESTER),
        (error: unknown) =>
          error instanceof ChildLineageDeleteError &&
          error.workflowKey === child &&
          error.parentWorkflowKey === parent &&
          error.message ===
            '"child a" is a sub-workflow of "parent". Delete the parent workflow instead.'
      );

      assert.ok(
        await exists(WorkflowPaths.runDir(workspace, child, childRun)),
        "the child's run must stay where it was"
      );
      assert.deepStrictEqual(await trash.list(30), []);
    });

    test("an orphaned child (its parent no longer indexes it) can be trashed", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      await lineages.updateDescriptor(workspace, parent, (descriptor) => ({
        ...descriptor,
        childLineages: {},
      }));

      const entry = await trash.trashLineage(child, REQUESTER);

      assert.ok(entry);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [child]
      );
    });
  });

  suite("a launch that loses the race to a trash", () => {
    test("resolving a child under a trashed parent fails and recreates nothing", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      await trash.trashLineage(parent, REQUESTER);

      await assert.rejects(() => createChild(parent, "late"));

      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
    });

    test("a parent trashed after the child was allocated rolls the child back", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      // Trash the parent between the launch's lock and its index publish.
      class RacingRepository extends WorkflowLineageRepository {
        protected override async writeDescriptorDirect(
          workspaceRoot: string,
          workflowKey: WorkflowKey,
          descriptor: WorkflowLineageDescriptor,
          createDirectory?: boolean
        ): Promise<void> {
          if (workflowKey === parent && descriptor.childLineages) {
            await fs.rm(WorkflowPaths.lineageDir(workspaceRoot, parent), {
              recursive: true,
              force: true,
            });
          }
          return super.writeDescriptorDirect(
            workspaceRoot,
            workflowKey,
            descriptor,
            createDirectory
          );
        }
      }

      await assert.rejects(
        () =>
          new RacingRepository().resolveChildLineage(workspace, parent, "s", {
            nameHint: "child-s",
            workflowName: "child s",
          }),
        /was deleted while its step was launching/
      );

      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
    });
  });

  suite("reserving a trashed child lineage", () => {
    test("fails with a deletion error and leaves no directory behind", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      await trash.trashLineage(parent, REQUESTER);
      const childDir = WorkflowPaths.lineageDir(workspace, child);
      let released = false;

      await assert.rejects(
        () =>
          reserveChildLineage(
            workspace,
            child,
            async () => {
              // Taking a lock recreates the lineage directory.
              await fs.mkdir(childDir, { recursive: true });
            },
            async () => {
              released = true;
            }
          ),
        ChildLineageDeletedError
      );

      assert.strictEqual(released, true);
      assert.strictEqual(await exists(childDir), false);
    });
  });

  suite("claiming a child run to continue it (I7)", () => {
    async function setRunState(
      workflowKey: WorkflowKey,
      runRef: RunRef,
      state: ExecutionState
    ): Promise<void> {
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(workspace, workflowKey, runRef),
        {
          steps: [{ type: "script", script: "echo x" }],
          _runtime: { executionState: state },
        }
      );
    }

    function claim(
      workflowKey: WorkflowKey,
      runRef: RunRef,
      calls: string[]
    ): Promise<void> {
      return claimChildRunForContinuation(
        workspace,
        workflowKey,
        runRef,
        async () => {
          calls.push("acquire");
        },
        async () => {
          calls.push("release");
        }
      );
    }

    test("a trashed lineage refuses the continue with a deletion error and leaves no directory behind", async () => {
      const parent = await createLineage("parent");
      await addRun(parent, 1);
      const child = await createChild(parent, "a");
      const runRef = await addRun(child, 1);
      await trash.trashLineage(parent, REQUESTER);
      const childDir = WorkflowPaths.lineageDir(workspace, child);
      const calls: string[] = [];

      await assert.rejects(
        () =>
          claimChildRunForContinuation(
            workspace,
            child,
            runRef,
            async () => {
              calls.push("acquire");
              // Taking a lock recreates the lineage directory.
              await fs.mkdir(childDir, { recursive: true });
            },
            async () => {
              calls.push("release");
            }
          ),
        ChildLineageDeletedError
      );

      assert.deepStrictEqual(calls, ["acquire", "release"]);
      assert.strictEqual(await exists(childDir), false);
    });

    test("a live runner lock refuses the continue before it acquires anything", async () => {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      const runRef = await addRun(child, 1);
      await setRunState(child, runRef, EXECUTION_STATES.STOPPED);
      await holdRunnerLock(child, runRef);
      const calls: string[] = [];

      await assert.rejects(
        () => claim(child, runRef, calls),
        (error: unknown) =>
          error instanceof ChildLineageBusyError &&
          error.continuedRunRef === runRef &&
          error.message.includes(`cannot continue run ${runRef}`)
      );
      assert.deepStrictEqual(calls, []);
    });

    test("a newer active run of the lineage refuses the continue and gives the lock back", async () => {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      const older = await addRun(child, 1);
      await setRunState(child, older, EXECUTION_STATES.STOPPED);
      const newer = await addRun(child, 2);
      // A paused run holds no lock; its run file says it owns the lineage.
      await setRunState(child, newer, EXECUTION_STATES.PAUSED);
      const calls: string[] = [];

      await assert.rejects(
        () => claim(child, older, calls),
        (error: unknown) =>
          error instanceof ChildLineageBusyError &&
          error.runRef === newer &&
          error.executionState === EXECUTION_STATES.PAUSED
      );
      assert.deepStrictEqual(calls, ["acquire", "release"]);
    });

    test("the continued run may itself be the lineage's latest run", async () => {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      await addRun(child, 1);
      const latest = await addRun(child, 2);
      await setRunState(child, latest, EXECUTION_STATES.PAUSED);
      const calls: string[] = [];

      await claim(child, latest, calls);
      assert.deepStrictEqual(calls, ["acquire"]);
    });

    test("an older settled run continues while the latest run is settled too", async () => {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      const older = await addRun(child, 1);
      await setRunState(child, older, EXECUTION_STATES.STOPPED);
      const newer = await addRun(child, 2);
      await setRunState(child, newer, EXECUTION_STATES.COMPLETED);
      const calls: string[] = [];

      await claim(child, older, calls);
      assert.deepStrictEqual(calls, ["acquire"]);
    });
  });

  suite("retention", () => {
    async function childWithRuns(): Promise<{
      parent: WorkflowKey;
      child: WorkflowKey;
    }> {
      const parent = await createLineage("parent");
      const child = await createChild(parent, "a");
      return { parent, child };
    }

    async function addChildRunFor(
      child: WorkflowKey,
      runId: number,
      parent: WorkflowKey,
      parentState: ExecutionState
    ): Promise<RunRef> {
      // The parent run records the child run it will launch, so reserve the
      // child's RunRef first and write both sides to match.
      const childRunRef = await addRun(child, runId);
      const link = await addParentRun(parent, runId, parentState, {
        workflowKey: child,
        runRef: childRunRef,
      });
      const manifestPath = WorkflowPaths.manifestPath(
        workspace,
        child,
        childRunRef
      );
      await recorder.updateManifest(manifestPath, (manifest) => ({
        ...manifest,
        parentRun: link,
      }));
      return childRunRef;
    }

    test("a child run a paused parent will reattach to survives pruning; one no resumable parent needs does not", async () => {
      const { parent, child } = await childWithRuns();
      const needed = await addChildRunFor(
        child,
        1,
        parent,
        EXECUTION_STATES.PAUSED
      );
      const stopped = await addChildRunFor(
        child,
        2,
        parent,
        EXECUTION_STATES.STOPPED
      );
      const finished = await addChildRunFor(
        child,
        3,
        parent,
        EXECUTION_STATES.COMPLETED
      );
      const newest = await addRun(child, 4);
      const manager = new OutputHistoryManager(workspace);

      await manager.pruneOldRuns(child, 1);

      const remaining = await manager.getRunsForWorkflow(child);
      assert.ok(remaining.includes(newest), "newest is the retention set");
      assert.ok(remaining.includes(needed), "paused parent's child is kept");
      assert.ok(remaining.includes(stopped), "stopped parent's child is kept");
      assert.ok(
        !remaining.includes(finished),
        "a completed parent's child is pruned"
      );
    });

    test("an idle repositioned parent retains its recorded child", async () => {
      const { parent, child } = await childWithRuns();
      const needed = await addChildRunFor(
        child,
        1,
        parent,
        EXECUTION_STATES.IDLE
      );
      const parentRuns = await new OutputHistoryManager(
        workspace
      ).getRunsForWorkflow(parent);
      const file = WorkflowPaths.runFilePath(workspace, parent, parentRuns[0]);
      const data = JSON.parse(await fs.readFile(file, "utf8"));
      data._runtime.currentIndex = 1;
      await fs.writeFile(file, JSON.stringify(data));
      await addRun(child, 2);
      const manager = new OutputHistoryManager(workspace);
      await manager.pruneOldRuns(child, 1);
      assert.ok((await manager.getRunsForWorkflow(child)).includes(needed));
    });

    test("a child run whose parent run is gone or never recorded it is pruned", async () => {
      const { parent, child } = await childWithRuns();
      const orphan = await addRun(child, 1);
      // Parent run exists and is paused, but records a different child run.
      const other = await addRun(child, 2);
      const link = await addParentRun(parent, 1, EXECUTION_STATES.PAUSED, {
        workflowKey: child,
        runRef: other,
      });
      await recorder.updateManifest(
        WorkflowPaths.manifestPath(workspace, child, orphan),
        (manifest) => ({
          ...manifest,
          parentRun: {
            ...link,
            runRef: WorkflowPaths.formatRunRef(Date.UTC(1999, 0, 1)),
          },
        })
      );
      await recorder.updateManifest(
        WorkflowPaths.manifestPath(workspace, child, other),
        (manifest) => ({ ...manifest, parentRun: link })
      );
      // A third run recorded by nobody: this one is the old, plain case.
      const plain = await addRun(child, 3);
      const newest = await addRun(child, 4);
      const manager = new OutputHistoryManager(workspace);

      await manager.pruneOldRuns(child, 1);

      assert.deepStrictEqual(
        (await manager.getRunsForWorkflow(child)).sort(),
        [other, newest].sort()
      );
      assert.ok(!(await manager.getRunsForWorkflow(child)).includes(plain));
    });

    test("a lineage without parent fields prunes exactly as before", async () => {
      const key = await createLineage("plain");
      const oldest = await addRun(key, 1);
      const middle = await addRun(key, 2);
      const newest = await addRun(key, 3);
      const manager = new OutputHistoryManager(workspace);

      await manager.pruneOldRuns(key, 1);

      assert.deepStrictEqual(await manager.getRunsForWorkflow(key), [newest]);
      assert.ok(oldest && middle);
    });
  });
});
