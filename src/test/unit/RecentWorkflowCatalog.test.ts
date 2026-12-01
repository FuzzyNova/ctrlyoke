import * as assert from "assert";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import {
  RecentWorkflowCatalog,
  RecentWorkflowPublisher,
  type RecentWorkflowCatalogHost,
} from "../../core/orchestration/RecentWorkflowCatalog";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import {
  EXECUTION_STATES,
  MESSAGE_TYPES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { WorkflowKey, WorkflowSummary } from "../../types/CtrlYokeTypes";
import type { RecentWorkflowUpdatedMessage } from "../../types/WebviewMessageTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

class TestCatalogHost implements RecentWorkflowCatalogHost {
  summaries: WorkflowSummary[] = [];
  /** Runs on every `getWorkflowSummaries` call, numbered from 1. */
  onSummariesRead?: (call: number) => void;
  private calls = 0;

  getWorkflowSummaries(): readonly WorkflowSummary[] {
    this.calls += 1;
    this.onSummariesRead?.(this.calls);
    return this.summaries;
  }

  async ensureExternalRunWatchSession(): Promise<boolean> {
    return false;
  }

  getOutputHistoryManager(workspaceRoot: string): OutputHistoryManager {
    return new OutputHistoryManager(workspaceRoot);
  }
}

function writeDraft(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  executionState: ExecutionState,
  stepCount = 1
): void {
  fsSync.mkdirSync(WorkflowPaths.draftDir(workspaceRoot, workflowKey), {
    recursive: true,
  });
  fsSync.writeFileSync(
    WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
    JSON.stringify({
      definitionRevision: 1,
      startedAt: 1_000,
      steps: Array.from({ length: stepCount }, () => ({ prompt: "hello" })),
      _runtime: { currentIndex: 0, executionState },
    })
  );
}

function summaryFor(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  executionState: ExecutionState,
  totalSteps = 1
): WorkflowSummary {
  return {
    id: `inst-${workflowKey}`,
    workflowKey,
    workflowName: "Recent",
    filePath: WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
    workingFilePath: WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
    executionState,
    currentStep: 0,
    totalSteps,
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function withRunStorage(
  run: (
    workspaceRoot: string,
    repository: WorkflowLineageRepository
  ) => Promise<void>
): Promise<void> {
  const workspaceRoot = makeTempDir("ctrlyoke-recent-catalog-");
  try {
    await run(workspaceRoot, new WorkflowLineageRepository());
  } finally {
    await fs.rm(path.dirname(WorkflowPaths.runsRoot(workspaceRoot)), {
      recursive: true,
      force: true,
    });
    removeTempDir(workspaceRoot);
  }
}

suite("RecentWorkflowCatalog", () => {
  test("refuses an inline view as an entry file address", () => {
    const catalog = new RecentWorkflowCatalog(
      new WorkflowLineageRepository(),
      new TestCatalogHost()
    );
    assert.throws(
      () =>
        (catalog as any).entryFilePath("/tmp/workspace", {
          workflowKey: "recent-2026-11-30T12-00-00Z",
          kind: "inline",
          base: {
            workflowKey: "recent-2026-11-30T12-00-00Z",
            kind: "draft",
          },
          inlinePath: ["p1"],
        }),
      /inline workflow|view address/i
    );
  });

  test("projects schedule and schedule bookkeeping into the recent row", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-scheduled",
        "Scheduled"
      );
      await repository.updateDescriptor(
        workspaceRoot,
        workflowKey,
        (descriptor) => ({
          ...descriptor,
          schedule: {
            enabled: true,
            trigger: { cron: "0 9 * * 1" },
            hostId: `other-host-${process.pid}`,
          },
          scheduleNextRunAt: 123,
          scheduleLastMissedAt: 100,
        })
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);
      const entry = await new RecentWorkflowCatalog(
        repository,
        new TestCatalogHost()
      ).buildEntry(workspaceRoot, workflowKey);
      assert.deepStrictEqual(entry?.schedule?.trigger, { cron: "0 9 * * 1" });
      assert.strictEqual(entry?.scheduleNextRunAt, 123);
      assert.strictEqual(entry?.scheduleLastMissedAt, 100);
      assert.strictEqual(entry?.scheduleOnOtherHost, true);
    });
  });

  test("a built row takes executing state and step count from the live summary", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-live",
        "Live"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING);
      const catalog = new RecentWorkflowCatalog(
        repository,
        new TestCatalogHost()
      );

      const entry = await catalog.buildEntry(
        workspaceRoot,
        workflowKey,
        summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.COMPLETED, 4)
      );

      assert.strictEqual(entry?.executionState, EXECUTION_STATES.COMPLETED);
      assert.strictEqual(entry?.totalSteps, 4);
      assert.strictEqual(entry?.workflowName, "Live");
    });
  });

  test("a run that finishes while the list is scanning is re-read, not listed as running", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-finishing",
        "Finishing"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING);
      const host = new TestCatalogHost();
      host.summaries = [
        summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING),
      ];
      // The first read seeds the scan; by the second (taken after every row
      // was read) the instance has retired and flushed its final state.
      host.onSummariesRead = (call) => {
        if (call === 2) {
          host.summaries = [];
          writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.COMPLETED);
        }
      };

      const { workflows } = await new RecentWorkflowCatalog(
        repository,
        host
      ).list(workspaceRoot);

      assert.strictEqual(workflows.length, 1);
      assert.strictEqual(
        workflows[0].executionState,
        EXECUTION_STATES.COMPLETED
      );
    });
  });

  test("a cancelling instance keeps its still-running working file active during a scan", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-cancelling",
        "Cancelling"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING);
      const host = new TestCatalogHost();
      host.summaries = [
        summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.CANCELLING),
      ];

      const { workflows } = await new RecentWorkflowCatalog(
        repository,
        host
      ).list(workspaceRoot);

      assert.strictEqual(workflows.length, 1);
      assert.strictEqual(workflows[0].executionState, EXECUTION_STATES.RUNNING);
    });
  });

  test("concurrent list requests share one scan unless a fresh one is asked for", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-shared",
        "Shared"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);
      const catalog = new RecentWorkflowCatalog(
        repository,
        new TestCatalogHost()
      );

      const first = catalog.list(workspaceRoot);
      const joined = catalog.list(workspaceRoot);
      const fresh = catalog.list(workspaceRoot, { fresh: true });

      assert.strictEqual(joined, first);
      assert.notStrictEqual(fresh, first);
      const [firstList, freshList] = await Promise.all([first, fresh]);
      assert.ok(freshList.seq > firstList.seq);
      const later = catalog.list(workspaceRoot);
      assert.notStrictEqual(later, first);
      await later;
    });
  });
});

suite("RecentWorkflowPublisher", () => {
  test("pushes a lineage's row when its summary changes, and only then", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-pushed",
        "Pushed"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);
      const messages: RecentWorkflowUpdatedMessage[] = [];
      const publisher = new RecentWorkflowPublisher(
        new RecentWorkflowCatalog(repository, new TestCatalogHost()),
        () => workspaceRoot,
        (message) => messages.push(message),
        0
      );
      try {
        publisher.observe(
          summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING)
        );
        await waitFor(() => messages.length === 1);
        assert.strictEqual(
          messages[0].type,
          MESSAGE_TYPES.RECENT_WORKFLOW_UPDATED
        );
        assert.strictEqual(
          messages[0].workflow.address.workflowKey,
          workflowKey
        );
        assert.strictEqual(
          messages[0].workflow.executionState,
          EXECUTION_STATES.RUNNING
        );

        // Live-progress churn that changes nothing the row shows is skipped.
        publisher.observe(
          summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.RUNNING)
        );
        publisher.observe(
          summaryFor(workspaceRoot, workflowKey, EXECUTION_STATES.COMPLETED)
        );
        await waitFor(() => messages.length === 2);
        assert.strictEqual(
          messages[1].workflow.executionState,
          EXECUTION_STATES.COMPLETED
        );
        assert.ok(messages[1].seq > messages[0].seq);
      } finally {
        publisher.dispose();
      }
    });
  });

  test("a lineage with no working file yet is retried on its next summary", async () => {
    await withRunStorage(async (workspaceRoot, repository) => {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-new",
        "New"
      );
      const messages: RecentWorkflowUpdatedMessage[] = [];
      const publisher = new RecentWorkflowPublisher(
        new RecentWorkflowCatalog(repository, new TestCatalogHost()),
        () => workspaceRoot,
        (message) => messages.push(message),
        0
      );
      try {
        const summary = summaryFor(
          workspaceRoot,
          workflowKey,
          EXECUTION_STATES.IDLE
        );
        publisher.observe(summary);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.strictEqual(messages.length, 0);

        writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);
        publisher.observe(summary);
        await waitFor(() => messages.length === 1);
        assert.strictEqual(
          messages[0].workflow.address.workflowKey,
          workflowKey
        );
      } finally {
        publisher.dispose();
      }
    });
  });

  suite("child lineages", () => {
    async function createParent(
      workspaceRoot: string,
      repository: WorkflowLineageRepository,
      stepName?: string
    ): Promise<WorkflowKey> {
      const { workflowKey } = await repository.createLineage(
        workspaceRoot,
        "wf-parent",
        "Parent"
      );
      writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);
      const file = WorkflowPaths.draftFilePath(workspaceRoot, workflowKey);
      const content = JSON.parse(fsSync.readFileSync(file, "utf8"));
      content.steps = [
        { prompt: "a", _runtime: { stepId: "s0" } },
        {
          prompt: "b",
          ...(stepName ? { name: stepName } : {}),
          _runtime: { stepId: "s1" },
        },
      ];
      fsSync.writeFileSync(file, JSON.stringify(content));
      return workflowKey;
    }

    async function createChild(
      workspaceRoot: string,
      repository: WorkflowLineageRepository,
      parentKey: WorkflowKey,
      stepKey: string,
      state: ExecutionState
    ): Promise<WorkflowKey> {
      const { workflowKey } = await repository.resolveChildLineage(
        workspaceRoot,
        parentKey,
        stepKey,
        { nameHint: `child-${stepKey}`, workflowName: `Child ${stepKey}` }
      );
      writeDraft(workspaceRoot, workflowKey, state);
      return workflowKey;
    }

    test("a child row links to its parent and names the launching step", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const parentKey = await createParent(
          workspaceRoot,
          repository,
          "Verify"
        );
        const childKey = await createChild(
          workspaceRoot,
          repository,
          parentKey,
          "s1",
          EXECUTION_STATES.PAUSED
        );
        const catalog = new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        );

        const { workflows } = await catalog.list(workspaceRoot);
        const child = workflows.find((w) => w.address.workflowKey === childKey);
        const parent = workflows.find(
          (w) => w.address.workflowKey === parentKey
        );

        assert.deepStrictEqual(child?.parentLineage, {
          workflowKey: parentKey,
          stepKey: "s1",
          stepLabel: "Verify",
        });
        assert.strictEqual(child?.executionState, EXECUTION_STATES.PAUSED);
        assert.strictEqual(parent?.parentLineage, undefined);
        assert.deepStrictEqual(
          (await catalog.buildEntry(workspaceRoot, childKey))?.parentLineage,
          child?.parentLineage
        );
      });
    });

    test("an unnamed step is labelled by position and the final step by its slot", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const parentKey = await createParent(workspaceRoot, repository);
        const second = await createChild(
          workspaceRoot,
          repository,
          parentKey,
          "s1",
          EXECUTION_STATES.IDLE
        );
        const final = await createChild(
          workspaceRoot,
          repository,
          parentKey,
          "finalStep",
          EXECUTION_STATES.IDLE
        );
        const catalog = new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        );

        assert.strictEqual(
          (await catalog.buildEntry(workspaceRoot, second))?.parentLineage
            ?.stepLabel,
          "Step 2"
        );
        assert.strictEqual(
          (await catalog.buildEntry(workspaceRoot, final))?.parentLineage
            ?.stepLabel,
          "Final Step"
        );
      });
    });

    test("a child whose parent is missing carries no link and stays top-level", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const parentKey = await createParent(workspaceRoot, repository);
        const childKey = await createChild(
          workspaceRoot,
          repository,
          parentKey,
          "s1",
          EXECUTION_STATES.COMPLETED
        );
        await fs.rm(WorkflowPaths.lineageDir(workspaceRoot, parentKey), {
          recursive: true,
          force: true,
        });

        const { workflows } = await new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        ).list(workspaceRoot);

        assert.deepStrictEqual(
          workflows.map((w) => w.address.workflowKey),
          [childKey]
        );
        assert.strictEqual(workflows[0].parentLineage, undefined);
      });
    });

    test("a parent that does not index the child does not claim it", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const parentKey = await createParent(workspaceRoot, repository);
        const childKey = await createChild(
          workspaceRoot,
          repository,
          parentKey,
          "s1",
          EXECUTION_STATES.IDLE
        );
        await repository.updateDescriptor(
          workspaceRoot,
          parentKey,
          (descriptor) => ({ ...descriptor, childLineages: {} })
        );

        const entry = await new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        ).buildEntry(workspaceRoot, childKey);

        assert.strictEqual(entry?.parentLineage, undefined);
      });
    });

    test("an indexed test lineage is left out of the list and its row; an orphan stays", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const rootKey = await createParent(workspaceRoot, repository);
        const { workflowKey: testKey } = await repository.resolveTestLineage(
          workspaceRoot,
          rootKey,
          "s1/p2",
          { nameHint: "test-run", workflowName: "Test run" }
        );
        writeDraft(workspaceRoot, testKey, EXECUTION_STATES.IDLE);
        const catalog = new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        );

        const listed = await catalog.list(workspaceRoot, { fresh: true });
        assert.deepStrictEqual(
          listed.workflows.map((w) => w.address.workflowKey),
          [rootKey]
        );
        assert.strictEqual(
          await catalog.buildEntry(workspaceRoot, testKey),
          null
        );

        // The root no longer indexes it: never unreachable.
        await repository.updateDescriptor(workspaceRoot, rootKey, (d) => ({
          ...d,
          testRunLineages: {},
        }));
        const afterUnindex = await catalog.list(workspaceRoot, { fresh: true });
        assert.ok(
          afterUnindex.workflows.some((w) => w.address.workflowKey === testKey)
        );
      });
    });

    test("lineages without parent fields are unchanged", async () => {
      await withRunStorage(async (workspaceRoot, repository) => {
        const { workflowKey } = await repository.createLineage(
          workspaceRoot,
          "wf-plain",
          "Plain"
        );
        writeDraft(workspaceRoot, workflowKey, EXECUTION_STATES.IDLE);

        const entry = await new RecentWorkflowCatalog(
          repository,
          new TestCatalogHost()
        ).buildEntry(workspaceRoot, workflowKey);

        assert.ok(entry);
        assert.ok(!("parentLineage" in entry));
      });
    });
  });
});
