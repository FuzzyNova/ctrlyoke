import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { findActiveDescendant } from "../../core/orchestration/ActiveDescendantScanner";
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

  async function writeChild(
    child: { segment: string; attempt: number }[],
    state: string
  ): Promise<void> {
    await writeTrustedRunFile(
      WorkflowPaths.childRunFilePath(workspace, workflowKey, runRef, child),
      { steps: [], _runtime: { executionState: state } }
    );
  }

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
});
