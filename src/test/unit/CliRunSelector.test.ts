import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  createWorkflowLineageNotFoundError,
  resolveCliRunRef,
  resolveCliChildRun,
  resolveCliRunRefAtLineage,
} from "../../cli/CliRunSelector";
import type { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type { RunSummary } from "../../types/WorkflowTimelineTypes";
import { matchWorkflowSelector } from "../../core/orchestration/WorkflowRunSelector";
import type { WorkflowLineageDescriptor } from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

const workflowKey = "release-2026-07-20T10-30-00-000" as WorkflowKey;

function summary(
  runId: number,
  timestamp: number,
  key: WorkflowKey = workflowKey
): RunSummary {
  const runRef = WorkflowPaths.formatRunRef(timestamp);
  return {
    workflowKey: key,
    runRef,
    runDirectory: WorkflowPaths.runDir(".", key, runRef),
    runId,
    startedAt: timestamp,
    executionState: "completed",
    definitionRevision: 1,
    stepCount: 1,
    hasMixedHarnesses: false,
    hasMixedModels: false,
  };
}

function historyWith(summaries: RunSummary[]): OutputHistoryManager {
  return {
    getRunSummaries: async () => summaries,
  } as unknown as OutputHistoryManager;
}

suite("CliRunSelector", () => {
  test("resolves latest and explicit child attempts at each level", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-child-selector-")
    );
    try {
      const address = { workflowKey, runRef: WorkflowPaths.formatRunRef(7000) };
      for (const child of [
        [{ segment: "step", attempt: 1 }],
        [{ segment: "step", attempt: 2 }],
        [
          { segment: "step", attempt: 2 },
          { segment: "nested", attempt: 3 },
        ],
      ]) {
        await fs.mkdir(
          WorkflowPaths.childRunDir(root, workflowKey, address.runRef, child),
          { recursive: true }
        );
      }
      assert.deepStrictEqual(
        (await resolveCliChildRun(root, address, "step/nested")).child,
        [
          { segment: "step", attempt: 2 },
          { segment: "nested", attempt: 3 },
        ]
      );
      assert.deepStrictEqual(
        (await resolveCliChildRun(root, address, "step#1")).child,
        [{ segment: "step", attempt: 1 }]
      );
      const pinned = [{ segment: "step", attempt: 1 }];
      assert.deepStrictEqual(
        (
          await WorkflowPaths.resolveChildRunSelector(
            root,
            address,
            [{ segment: "step" }],
            pinned
          )
        )?.child,
        pinned
      );
      assert.strictEqual(
        await WorkflowPaths.resolveChildRunSelector(
          root,
          address,
          [{ segment: "step", attempt: 2 }],
          pinned
        ),
        undefined
      );
      assert.strictEqual(
        await WorkflowPaths.resolveChildRunSelector(root, address, [
          { segment: "missing" },
        ]),
        undefined
      );
      await assert.rejects(
        resolveCliChildRun(root, address, "step/missing"),
        /No child run/
      );
      await assert.rejects(
        resolveCliChildRun(root, address, "../bad"),
        /Invalid --child/
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("child lineages match keys but do not contribute names or slugs", async () => {
    const parent = "build-2026-07-20T10-30-00-000" as WorkflowKey;
    const child = "build-2026-07-21T10-30-00-000" as WorkflowKey;
    const childOnly = "tests-2026-07-21T10-30-00-000" as WorkflowKey;
    const descriptors = new Map<WorkflowKey, WorkflowLineageDescriptor>([
      [parent, { workflowName: "Build" } as WorkflowLineageDescriptor],
      [
        child,
        {
          workflowName: "Build",
          parentLineage: { workflowKey: parent, stepKey: "build" },
        } as WorkflowLineageDescriptor,
      ],
      [
        childOnly,
        {
          workflowName: "Tests",
          parentLineage: { workflowKey: parent, stepKey: "tests" },
        } as WorkflowLineageDescriptor,
      ],
    ]);
    const lookup = {
      listLineageKeys: async () => [...descriptors.keys()],
      listRunRefs: async () => [],
      tryReadDescriptor: async (_root: string, key: WorkflowKey) =>
        descriptors.get(key),
    };
    assert.deepStrictEqual(await matchWorkflowSelector(".", lookup, child), {
      kind: "key",
      workflowKey: child,
    });
    assert.deepStrictEqual(await matchWorkflowSelector(".", lookup, "build"), {
      kind: "name",
      workflowKey: parent,
    });
    assert.deepStrictEqual(await matchWorkflowSelector(".", lookup, "tests"), {
      kind: "notFound",
    });
    descriptors.set(childOnly, {
      workflowName: "Legacy",
    } as WorkflowLineageDescriptor);
    assert.deepStrictEqual(await matchWorkflowSelector(".", lookup, "legacy"), {
      kind: "name",
      workflowKey: childOnly,
    });
    assert.deepStrictEqual(await matchWorkflowSelector(".", lookup, "tests"), {
      kind: "name",
      workflowKey: childOnly,
    });
  });

  test("parses a stable RunRef selector without treating it as a path", async () => {
    const selected = summary(7, 7_000);
    const resolved = await resolveCliRunRef(
      historyWith([selected]),
      workflowKey,
      selected.runRef,
      "--run"
    );

    assert.strictEqual(resolved, selected.runRef);
  });

  test("resolves numeric run IDs rather than volatile list positions", async () => {
    const newest = summary(9, 9_000);
    const older = summary(3, 3_000);
    const resolved = await resolveCliRunRef(
      historyWith([newest, older]),
      workflowKey,
      "3",
      "--from"
    );

    assert.strictEqual(resolved, older.runRef);
  });

  test("does not fill numeric run-ID gaps from a run-list index", async () => {
    await assert.rejects(
      resolveCliRunRef(
        historyWith([summary(9, 9_000), summary(3, 3_000)]),
        workflowKey,
        "4",
        "--run"
      ),
      /Run ID "4" was not found/
    );
  });

  test("rejects ambiguous numeric selectors", async () => {
    await assert.rejects(
      resolveCliRunRef(
        historyWith([summary(5, 5_000), summary(5, 6_000)]),
        workflowKey,
        "5",
        "--from"
      ),
      /Ambiguous --from run ID/
    );
  });

  test("rejects missing stable selectors and defaults to the newest summary", async () => {
    const latest = summary(8, 8_000);
    const older = summary(2, 2_000);
    assert.strictEqual(
      await resolveCliRunRef(
        historyWith([latest, older]),
        workflowKey,
        undefined,
        "--from"
      ),
      latest.runRef
    );

    const missing = WorkflowPaths.formatRunRef(1_000) as RunRef;
    await assert.rejects(
      resolveCliRunRef(historyWith([latest]), workflowKey, missing, "--run"),
      /was not found/
    );
  });

  test("resolves selectors under the lineage metadata lock", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cli-selector-"));
    try {
      const created = await new WorkflowLineageRepository().createLineage(
        workspace,
        "selector",
        "Selector"
      );
      const selected = summary(1, 1_000, created.workflowKey);
      assert.strictEqual(
        await resolveCliRunRefAtLineage(
          workspace,
          historyWith([selected]),
          created.workflowKey,
          "1",
          "--run"
        ),
        selected.runRef
      );
      await assert.rejects(
        fs.access(
          `${WorkflowPaths.descriptorPath(workspace, created.workflowKey)}.lock`
        )
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("rejects a missing lineage before creating its descriptor lock", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cli-selector-"));
    const missingKey = "missing-workflow" as WorkflowKey;
    try {
      await assert.rejects(
        resolveCliRunRefAtLineage(
          workspace,
          historyWith([]),
          missingKey,
          "1",
          "--run"
        ),
        (error: Error) => {
          assert.strictEqual(
            error.message,
            createWorkflowLineageNotFoundError(missingKey).message
          );
          return true;
        }
      );
      await assert.rejects(
        fs.access(
          `${WorkflowPaths.descriptorPath(workspace, missingKey)}.lock`
        ),
        { code: "ENOENT" }
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});
