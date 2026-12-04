import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  findActiveDescendant,
  isLiveDescendant,
  listActiveDescendants,
} from "../../core/orchestration/ActiveDescendantScanner";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { removeTempDir } from "../helpers/tempWorkspace";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";

suite("ActiveDescendantScanner", () => {
  let workspace: string;
  const workflowKey = "scan-workflow" as WorkflowKey;
  const runRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 1)) as RunRef;

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-active-desc-"));
    await fs.mkdir(WorkflowPaths.runDir(workspace, workflowKey, runRef), {
      recursive: true,
    });
  });

  teardown(() => {
    removeTempDir(path.dirname(WorkflowPaths.runsRoot(workspace)));
    removeTempDir(workspace);
  });

  const find = () =>
    findActiveDescendant(WorkflowPaths.runDir(workspace, workflowKey, runRef));

  test("requires lock coverage for running children but permits paused roots or locks", () => {
    for (const rootPaused of [false, true]) {
      for (const lockLive of [false, true]) {
        for (const covered of [false, true]) {
          assert.strictEqual(
            isLiveDescendant(
              EXECUTION_STATES.PAUSED,
              rootPaused,
              lockLive,
              covered
            ),
            rootPaused || lockLive
          );
          assert.strictEqual(
            isLiveDescendant(
              EXECUTION_STATES.RUNNING,
              rootPaused,
              lockLive,
              covered
            ),
            covered
          );
        }
      }
    }
  });

  async function writeChild(
    child: { segment: string; attempt: number }[],
    state: string
  ): Promise<void> {
    const dir = WorkflowPaths.childRunDir(
      workspace,
      workflowKey,
      runRef,
      child
    );
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
      JSON.stringify({ runtime: { executionState: state } })
    );
  }

  test("a legacy child's own RUNNING or PAUSED file is never active (design §8)", async () => {
    for (const [segment, state] of [
      ["legacy-running", EXECUTION_STATES.RUNNING],
      ["legacy-paused", EXECUTION_STATES.PAUSED],
    ] as const) {
      const child = [{ segment, attempt: 1 }];
      await writeTrustedRunFile(
        WorkflowPaths.childRunFilePath(workspace, workflowKey, runRef, child),
        { steps: [], _runtime: { executionState: state } }
      );
      await fs.writeFile(
        WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, child),
        JSON.stringify({ executionState: state })
      );
    }
    assert.strictEqual(await find(), undefined);
    assert.deepStrictEqual(
      await listActiveDescendants(
        WorkflowPaths.runDir(workspace, workflowKey, runRef)
      ),
      []
    );
  });

  test("an unreadable run.json fails closed on an active manifest; a missing one is legacy and never active", async () => {
    for (const [segment, state, stateFile] of [
      ["corrupt-running", EXECUTION_STATES.RUNNING, "{not json"],
      ["empty-paused", EXECUTION_STATES.PAUSED, "{}"],
    ] as const) {
      const child = [{ segment, attempt: 1 }];
      const dir = WorkflowPaths.childRunDir(
        workspace,
        workflowKey,
        runRef,
        child
      );
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
        stateFile
      );
      await fs.writeFile(
        WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, child),
        JSON.stringify({ executionState: state })
      );
      assert.deepStrictEqual((await find())?.path, child, segment);
      await fs.rm(dir, { recursive: true, force: true });
    }
    // No run.json at all: a legacy child, whatever its manifest says.
    const legacy = [{ segment: "legacy-running", attempt: 1 }];
    const dir = WorkflowPaths.childRunDir(
      workspace,
      workflowKey,
      runRef,
      legacy
    );
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, legacy),
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    assert.strictEqual(await find(), undefined);
  });

  test("a run without children, or with only settled ones, has no active descendant", async () => {
    assert.strictEqual(await find(), undefined);
    await writeChild(
      [{ segment: "a", attempt: 1 }],
      EXECUTION_STATES.COMPLETED
    );
    await writeChild([{ segment: "b", attempt: 1 }], EXECUTION_STATES.STOPPED);
    assert.strictEqual(await find(), undefined);
  });

  test("finds a paused grandchild and reports its path", async () => {
    await writeChild(
      [{ segment: "a", attempt: 1 }],
      EXECUTION_STATES.COMPLETED
    );
    const deep = [
      { segment: "a", attempt: 1 },
      { segment: "p0", attempt: 2 },
    ];
    await writeChild(deep, EXECUTION_STATES.PAUSED);
    const found = await find();
    assert.deepStrictEqual(found?.path, deep);
    assert.strictEqual(found?.executionState, EXECUTION_STATES.PAUSED);
  });

  test("treats a manifest-active child with an idle run file as active, and skips unreadable records", async () => {
    const child = [{ segment: "a", attempt: 1 }];
    await writeChild(child, EXECUTION_STATES.IDLE);
    await fs.writeFile(
      WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, child),
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    await fs.mkdir(
      WorkflowPaths.childRunDir(workspace, workflowKey, runRef, [
        { segment: "b", attempt: 1 },
      ]),
      { recursive: true }
    );
    assert.strictEqual(
      (await find())?.executionState,
      EXECUTION_STATES.RUNNING
    );
  });

  test("lists run-file states and lock entries without consulting manifests", async () => {
    const child = [{ segment: "a", attempt: 1 }];
    const nested = [...child, { segment: "p1", attempt: 1 }];
    const idle = [{ segment: "idle", attempt: 1 }];
    const missing = [{ segment: "missing", attempt: 1 }];
    await writeChild(child, EXECUTION_STATES.RUNNING);
    await writeChild(nested, EXECUTION_STATES.PAUSED);
    await writeChild(idle, EXECUTION_STATES.IDLE);
    await fs.writeFile(
      WorkflowPaths.childManifestPath(workspace, workflowKey, runRef, idle),
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    const runDir = WorkflowPaths.runDir(workspace, workflowKey, runRef);
    const withoutLock = await listActiveDescendants(runDir);
    assert.deepStrictEqual(
      withoutLock.map((entry) => entry.path),
      [child]
    );
    assert.deepStrictEqual(
      withoutLock[0].children?.map((entry) => entry.path),
      [nested]
    );
    const withLock = await listActiveDescendants(runDir, [idle, missing]);
    assert.strictEqual(
      withLock.find((entry) => entry.path[0].segment === "idle")
        ?.executionState,
      EXECUTION_STATES.RUNNING
    );
    assert.strictEqual(
      withLock.find((entry) => entry.path[0].segment === "missing")
        ?.executionState,
      EXECUTION_STATES.RUNNING
    );
  });

  test("lock entries never revive terminal children, including nested attempts", async () => {
    const terminal = [
      EXECUTION_STATES.COMPLETED,
      EXECUTION_STATES.ERROR,
      EXECUTION_STATES.STOPPED,
    ].map((state, index) => ({
      state,
      child: [{ segment: `terminal${index}`, attempt: 1 }],
    }));
    for (const { child, state } of terminal) await writeChild(child, state);
    const idle = [{ segment: "idle", attempt: 1 }];
    const missing = [{ segment: "missing", attempt: 1 }];
    const notInitialized = [{ segment: "not-initialized", attempt: 1 }];
    const nested = [...terminal[0].child, { segment: "nested", attempt: 1 }];
    await writeChild(idle, EXECUTION_STATES.IDLE);
    await fs.mkdir(
      WorkflowPaths.childRunDir(workspace, workflowKey, runRef, notInitialized),
      { recursive: true }
    );
    await fs.writeFile(
      path.join(
        WorkflowPaths.childRunDir(
          workspace,
          workflowKey,
          runRef,
          notInitialized
        ),
        WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
      ),
      JSON.stringify({})
    );
    await writeChild(nested, EXECUTION_STATES.RUNNING);
    const result = await listActiveDescendants(
      WorkflowPaths.runDir(workspace, workflowKey, runRef),
      [
        ...terminal.map(({ child }) => child),
        idle,
        missing,
        notInitialized,
        nested,
      ]
    );
    assert.deepStrictEqual(
      result
        .map((entry) => entry.path)
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      [idle, missing, notInitialized, nested].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      )
    );
  });

  test("first-hit protection does not descend into the first active child", async () => {
    const child = [{ segment: "a", attempt: 1 }];
    await writeChild(child, EXECUTION_STATES.RUNNING);
    const childDir = WorkflowPaths.childRunDir(
      workspace,
      workflowKey,
      runRef,
      child
    );
    await fs.writeFile(WorkflowPaths.childRunsDir(childDir), "not a directory");
    assert.deepStrictEqual((await find())?.path, child);
    await assert.rejects(
      listActiveDescendants(
        WorkflowPaths.runDir(workspace, workflowKey, runRef)
      )
    );
  });
});
