import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  HistoryTrashRepository,
  LiveLineageDeleteError,
} from "../../core/orchestration/HistoryTrashRepository";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { clearRunSummaryCache } from "../../core/orchestration/RunSummaryCache";
import { selectorNamesLineage } from "../../core/orchestration/WorkflowRunSelector";
import {
  EXECUTION_STATES,
  HISTORY_TRASH_ENTRY_KINDS,
  RUNNER_IDS,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
} from "../../types/CtrlYokeTypes";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { removeTempDir } from "../helpers/tempWorkspace";

const REQUESTER = "webview";
const PATH_KEY = "step-1/p2";
const OPTIONS = { nameHint: "test-run", workflowName: "Test run" };
let runOrdinal = 0;

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

suite("Test-run lineage lifecycle (I4)", () => {
  let workspace: string;
  let lineages: WorkflowLineageRepository;
  let recorder: TimelineRecorder;
  let trash: HistoryTrashRepository;

  async function createLineage(name: string): Promise<WorkflowKey> {
    return (await lineages.createLineage(workspace, name, name)).workflowKey;
  }

  async function createTest(
    root: WorkflowKey,
    inlinePath = PATH_KEY
  ): Promise<WorkflowKey> {
    return (
      await lineages.resolveTestLineage(workspace, root, inlinePath, OPTIONS)
    ).workflowKey;
  }

  async function addRun(
    workflowKey: WorkflowKey,
    runId: number
  ): Promise<RunRef> {
    const startedAt = Date.UTC(2026, 0, 1) + runOrdinal++ * 1000;
    const runRef = WorkflowPaths.formatRunRef(startedAt);
    await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspace, workflowKey, runRef),
      workflowKey,
      runId,
      startedAt,
      EXECUTION_STATES.COMPLETED,
      1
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
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-testlife-"));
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

  suite("allocation", () => {
    test("allocates a back-linked test lineage and indexes it without a revision bump", async () => {
      const root = await createLineage("root");
      const before = await lineages.readDescriptor(workspace, root);

      const resolved = await lineages.resolveTestLineage(
        workspace,
        root,
        PATH_KEY,
        OPTIONS
      );

      assert.strictEqual(resolved.created, true);
      assert.deepStrictEqual(resolved.descriptor.testRunOf, {
        workflowKey: root,
        inlinePath: PATH_KEY,
      });
      assert.strictEqual(resolved.descriptor.parentLineage, undefined);
      const after = await lineages.readDescriptor(workspace, root);
      assert.deepStrictEqual(after.testRunLineages, {
        [PATH_KEY]: resolved.workflowKey,
      });
      assert.strictEqual(after.revision, before.revision);
      assert.strictEqual(after.childLineages, undefined);
      assert.ok(
        await lineages.isIndexedTestLineage(workspace, resolved.workflowKey)
      );
      assert.ok(
        !(await lineages.isIndexedChildLineage(workspace, resolved.workflowKey))
      );
      assert.ok(
        await lineages.isIndexedHiddenLineage(workspace, resolved.workflowKey)
      );
    });

    test("reuses the lineage for the same root and path, and splits paths", async () => {
      const root = await createLineage("root");
      const first = await createTest(root);
      const again = await lineages.resolveTestLineage(
        workspace,
        root,
        PATH_KEY,
        OPTIONS
      );
      const other = await createTest(root, "step-1");

      assert.strictEqual(again.created, false);
      assert.strictEqual(again.workflowKey, first);
      assert.notStrictEqual(other, first);
      assert.deepStrictEqual(
        (await lineages.readDescriptor(workspace, root)).testRunLineages,
        {
          [PATH_KEY]: first,
          "step-1": other,
        }
      );
    });

    test("child and test indexes of one parent do not collide on the same entry key", async () => {
      const root = await createLineage("root");
      const child = (
        await lineages.resolveChildLineage(workspace, root, PATH_KEY, OPTIONS)
      ).workflowKey;
      const test = await createTest(root);

      assert.notStrictEqual(child, test);
      const descriptor = await lineages.readDescriptor(workspace, root);
      assert.deepStrictEqual(descriptor.childLineages, { [PATH_KEY]: child });
      assert.deepStrictEqual(descriptor.testRunLineages, { [PATH_KEY]: test });
    });

    test("a root that is itself a child lineage can have test lineages", async () => {
      const top = await createLineage("top");
      const child = (
        await lineages.resolveChildLineage(workspace, top, "a", OPTIONS)
      ).workflowKey;
      const test = await createTest(child);

      assert.deepStrictEqual(
        (await lineages.collectChildLineages(workspace, top)).map((l) => [
          l.workflowKey,
          l.parentWorkflowKey,
        ]),
        [
          [child, top],
          [test, child],
        ]
      );
    });

    test("a mismatched back-link is never adopted", async () => {
      const root = await createLineage("root");
      const first = await createTest(root);
      await lineages.updateDescriptorMetadata(workspace, first, (d) => ({
        ...d,
        testRunOf: { workflowKey: root, inlinePath: "elsewhere" },
      }));
      const stranger = await lineages.createLineage(
        workspace,
        "stranger",
        "Stranger"
      );
      await lineages.updateDescriptorMetadata(workspace, root, (d) => ({
        ...d,
        testRunLineages: { [PATH_KEY]: stranger.workflowKey },
      }));

      const second = await lineages.resolveTestLineage(
        workspace,
        root,
        PATH_KEY,
        OPTIONS
      );

      assert.strictEqual(second.created, true);
      assert.notStrictEqual(second.workflowKey, stranger.workflowKey);
      assert.notStrictEqual(second.workflowKey, first);
      assert.strictEqual(
        (await lineages.readDescriptor(workspace, stranger.workflowKey))
          .testRunOf,
        undefined
      );
      assert.ok(
        !(await lineages.isIndexedTestLineage(workspace, stranger.workflowKey))
      );
    });

    test("recovers an allocation whose index publish failed", async () => {
      class FailingPublishRepository extends WorkflowLineageRepository {
        failNextIndexPublish = true;
        protected override async writeDescriptorDirect(
          workspaceRoot: string,
          workflowKey: WorkflowKey,
          descriptor: WorkflowLineageDescriptor
        ): Promise<void> {
          if (this.failNextIndexPublish && descriptor.testRunLineages) {
            this.failNextIndexPublish = false;
            throw new Error("simulated publish failure");
          }
          return super.writeDescriptorDirect(
            workspaceRoot,
            workflowKey,
            descriptor
          );
        }
      }
      const flaky = new FailingPublishRepository();
      const root = (await flaky.createLineage(workspace, "root", "root"))
        .workflowKey;

      await assert.rejects(
        flaky.resolveTestLineage(workspace, root, PATH_KEY, OPTIONS),
        /simulated publish failure/
      );
      assert.strictEqual((await flaky.listLineageKeys(workspace)).length, 2);

      const resolved = await flaky.resolveTestLineage(
        workspace,
        root,
        PATH_KEY,
        OPTIONS
      );
      assert.strictEqual(resolved.created, false);
      assert.strictEqual((await flaky.listLineageKeys(workspace)).length, 2);
      assert.strictEqual(
        (await flaky.readDescriptor(workspace, root)).testRunLineages?.[
          PATH_KEY
        ],
        resolved.workflowKey
      );
    });

    test("resolving under a trashed root fails and recreates nothing", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      await trash.trashLineage(root, REQUESTER);

      await assert.rejects(() => createTest(root));
      assert.ok(!(await exists(WorkflowPaths.lineageDir(workspace, root))));
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
    });

    test("older-shaped descriptor writers keep the test-lineage fields", async () => {
      const root = await createLineage("root");
      const test = await createTest(root);
      const olderWriter = (
        d: Parameters<typeof lineages.updateDescriptor>[2] extends (
          x: infer D
        ) => unknown
          ? D
          : never
      ) => ({ ...d, isFavorite: true });
      for (const key of [root, test]) {
        await lineages.updateDescriptor(workspace, key, olderWriter);
        await lineages.updateDescriptorMetadata(workspace, key, olderWriter);
      }

      assert.strictEqual(
        (await lineages.readDescriptor(workspace, root)).testRunLineages?.[
          PATH_KEY
        ],
        test
      );
      assert.deepStrictEqual(
        (await lineages.readDescriptor(workspace, test)).testRunOf,
        {
          workflowKey: root,
          inlinePath: PATH_KEY,
        }
      );
    });

    test("child resolution keeps behaving as before alongside test lineages", async () => {
      const root = await createLineage("root");
      await createTest(root);
      const first = await lineages.resolveChildLineage(
        workspace,
        root,
        "a",
        OPTIONS
      );
      const again = await lineages.resolveChildLineage(
        workspace,
        root,
        "a",
        OPTIONS
      );

      assert.strictEqual(first.created, true);
      assert.strictEqual(again.created, false);
      assert.strictEqual(again.workflowKey, first.workflowKey);
      assert.deepStrictEqual(first.descriptor.parentLineage, {
        workflowKey: root,
        stepKey: "a",
      });
      assert.strictEqual(first.descriptor.testRunOf, undefined);
    });
  });

  suite("selectors", () => {
    test("a test lineage contributes no name or slug to selectors", () => {
      const link = {
        testRunOf: { workflowKey: "root" as WorkflowKey, inlinePath: "a" },
      };
      assert.strictEqual(
        selectorNamesLineage(
          "build",
          "build-2026-01-01T00-00-00" as WorkflowKey,
          "Build",
          link
        ),
        false
      );
      assert.strictEqual(
        selectorNamesLineage(
          "build",
          "build-2026-01-01T00-00-00" as WorkflowKey,
          "Build",
          {}
        ),
        true
      );
    });
  });

  suite("trash, restore and retention", () => {
    test("trashing a root takes its test lineages in one entry and restore returns them", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      const test = await createTest(root);
      await addRun(test, 1);
      const other = await createLineage("unrelated");

      const entry = await trash.trashLineage(root, REQUESTER);

      assert.ok(entry);
      assert.strictEqual(entry.kind, HISTORY_TRASH_ENTRY_KINDS.LINEAGE);
      assert.deepStrictEqual(
        entry.items.map((item) => item.workflowKey),
        [root, test]
      );
      assert.strictEqual(entry.items[1].parentWorkflowKey, root);
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
        other,
      ]);

      const result = await trash.restore(entry.id);

      assert.strictEqual(result.restoredLineages, 1);
      assert.deepStrictEqual(result.restoredWorkflowKeys, [root, test]);
      const restoredRoot = await lineages.readDescriptor(workspace, root);
      assert.deepStrictEqual(restoredRoot.testRunLineages, {
        [PATH_KEY]: test,
      });
      assert.ok(await lineages.isIndexedTestLineage(workspace, test));
    });

    test("a live test run refuses the whole trash and moves nothing", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      const test = await createTest(root);
      await holdRunnerLock(test, await addRun(test, 1));

      await assert.rejects(
        () => trash.trashLineage(root, REQUESTER),
        (error: unknown) =>
          error instanceof LiveLineageDeleteError && error.workflowKey === root
      );

      for (const key of [root, test]) {
        assert.ok(await exists(WorkflowPaths.lineageDir(workspace, key)));
      }
    });

    test("a paused test run the caller reports as executing refuses too", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      const test = await createTest(root);
      await addRun(test, 1);

      await assert.rejects(
        () => trash.trashLineage(root, REQUESTER, (key) => key === test),
        LiveLineageDeleteError
      );
      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, test)));
    });

    test("clear all moves a root and its test lineage once, and previews them as one", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      const test = await createTest(root);
      await addRun(test, 1);

      const preview = await trash.previewClearAll();
      assert.strictEqual(preview.lineageCount, 1);
      assert.strictEqual(preview.runCount, 2);

      const result = await trash.trashAllLineages(REQUESTER);

      assert.ok(result.entry);
      assert.deepStrictEqual(
        result.entry.items.map((item) => item.workflowKey),
        [root, test]
      );
      assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
    });

    test("clear all skips a root with a live test run and leaves the whole tree", async () => {
      const root = await createLineage("root");
      await addRun(root, 1);
      const test = await createTest(root);
      await holdRunnerLock(test, await addRun(test, 1));

      const preview = await trash.previewClearAll();
      assert.deepStrictEqual(
        preview.liveLineages.map((l) => l.workflowKey),
        [root]
      );
      const result = await trash.trashAllLineages(REQUESTER);

      assert.strictEqual(result.entry, undefined);
      assert.deepStrictEqual(result.skippedLive, [root]);
      for (const key of [root, test]) {
        assert.ok(await exists(WorkflowPaths.lineageDir(workspace, key)));
      }
    });

    test("deleting a single root run does not cascade to its test lineages", async () => {
      const root = await createLineage("root");
      const rootRun = await addRun(root, 1);
      await addRun(root, 2);
      const test = await createTest(root);
      await addRun(test, 1);

      await new OutputHistoryManager(workspace).deleteRunByRef(root, rootRun);

      assert.ok(await exists(WorkflowPaths.lineageDir(workspace, test)));
      assert.deepStrictEqual(
        (await lineages.readDescriptor(workspace, root)).testRunLineages,
        { [PATH_KEY]: test }
      );
    });

    test("test runs follow runs.maxRuns pruning like any lineage", async () => {
      const root = await createLineage("root");
      const test = await createTest(root);
      await addRun(test, 1);
      await addRun(test, 2);
      const newest = await addRun(test, 3);
      const manager = new OutputHistoryManager(workspace);

      await manager.pruneOldRuns(test, 1);

      assert.deepStrictEqual(await manager.getRunsForWorkflow(test), [newest]);
    });
  });
});
