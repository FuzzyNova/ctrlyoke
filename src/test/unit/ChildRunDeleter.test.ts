import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import {
  ChildRunDeleteRefusedError,
  deleteChildRunAttempt,
} from "../../core/orchestration/ChildRunDeleter";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { withFileLock } from "../../utils/FileLockUtils";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  writeChildRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

type Path = ChildRunAddress["child"];

suite("ChildRunDeleter", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-delete-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  async function tree() {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const first: Path = [{ segment, attempt: 1 }];
    const second: Path = [{ segment, attempt: 2 }];
    await writeChildRunFixture({ ...fixture, child: first });
    await writeChildRunFixture({ ...fixture, child: second });
    await writeChildRunFixture({
      ...fixture,
      child: [...first, { segment: "p1", attempt: 1 }],
    });
    const address = (child: Path): ChildRunAddress => ({
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child,
    });
    return { parent, first, second, address, fixture };
  }

  const idle = {
    isTreeExecuting: async () => false,
  };

  test("removes the attempt, its subtree and anchors; keeps siblings, the definition and the runtime record", async () => {
    const { parent, first, second, address } = await tree();
    const before = await readWorkingFile(parent.runPath);
    const anchor = (child: Path) =>
      WorkflowPaths.definitionAnchorPath(
        runAddressFilePath(root, address(child))
      )!;
    const nested: Path = [...first, { segment: "p1", attempt: 1 }];
    assert.ok(fs.existsSync(anchor(first)));
    assert.ok(fs.existsSync(anchor(nested)));

    assert.strictEqual(
      await deleteChildRunAttempt({ stateRoot: root, ...idle }, address(first)),
      true
    );

    assert.ok(
      !fs.existsSync(WorkflowPaths.runAddressDir(root, address(first)))
    );
    assert.ok(!fs.existsSync(anchor(first)), "the attempt's anchor goes");
    assert.ok(!fs.existsSync(anchor(nested)), "its descendants' anchors go");
    assert.ok(
      fs.existsSync(WorkflowPaths.runAddressDir(root, address(second))),
      "a sibling attempt stays"
    );
    assert.ok(fs.existsSync(anchor(second)), "and keeps its anchor");
    assert.deepStrictEqual(
      await readWorkingFile(parent.runPath),
      before,
      "the parent's definition and _runtime are untouched"
    );
  });

  test("is idempotent for an attempt that is already gone", async () => {
    const { first, address } = await tree();
    const deps = { stateRoot: root, ...idle };
    await deleteChildRunAttempt(deps, address(first));
    assert.strictEqual(
      await deleteChildRunAttempt(deps, address(first)),
      false
    );
  });

  test("is refused while the root's tree executes", async () => {
    const { first, address } = await tree();
    await assert.rejects(
      deleteChildRunAttempt(
        { stateRoot: root, isTreeExecuting: async () => true },
        address(first)
      ),
      ChildRunDeleteRefusedError
    );
    assert.ok(fs.existsSync(WorkflowPaths.runAddressDir(root, address(first))));
  });

  test("is refused while the attempt or a descendant is paused", async () => {
    const { parent, first, address } = await tree();
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [...first, { segment: "p2", attempt: 1 }],
      state: EXECUTION_STATES.PAUSED,
    });
    await assert.rejects(
      deleteChildRunAttempt({ stateRoot: root, ...idle }, address(first)),
      /paused or still running/
    );
    assert.ok(fs.existsSync(WorkflowPaths.runAddressDir(root, address(first))));
  });

  test("uses a settled run.json ahead of a stale running manifest", async () => {
    const { parent, first, address } = await tree();
    const child = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: first,
      state: EXECUTION_STATES.STOPPED,
      stateOnly: true,
    });
    await fs.promises.writeFile(
      child.manifestPath!,
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    assert.strictEqual(
      await deleteChildRunAttempt({ stateRoot: root, ...idle }, address(first)),
      true
    );
  });

  test("refuses a path that is not a contained run directory", async () => {
    const { parent } = await tree();
    const escaping = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment: "..", attempt: 1 }],
    } as ChildRunAddress;
    await assert.rejects(
      deleteChildRunAttempt({ stateRoot: root, ...idle }, escaping)
    );
    assert.ok(fs.existsSync(parent.runPath));
    assert.ok(fs.existsSync(path.dirname(parent.runPath)));
  });
  test("cleans orphaned anchors when the attempt is already missing", async () => {
    const { first, address } = await tree();
    const run = address(first);
    const anchor = WorkflowPaths.definitionAnchorPath(
      runAddressFilePath(root, run)
    )!;
    await fs.promises.rm(WorkflowPaths.runAddressDir(root, run), {
      recursive: true,
    });
    assert.strictEqual(
      await deleteChildRunAttempt({ stateRoot: root, ...idle }, run),
      false
    );
    assert.ok(!fs.existsSync(anchor));
  });

  test("does not recreate children when the parent run is gone", async () => {
    const { parent, first, address } = await tree();
    const parentRunDir = WorkflowPaths.runDir(
      root,
      parent.workflowKey,
      parent.runRef
    );
    await fs.promises.rm(parentRunDir, { recursive: true, force: true });
    assert.strictEqual(
      await deleteChildRunAttempt({ stateRoot: root, ...idle }, address(first)),
      false
    );
    assert.ok(!fs.existsSync(parentRunDir));
  });

  test("refuses a symlink at the attempt and preserves its target", async () => {
    const { first, address } = await tree();
    const dir = WorkflowPaths.runAddressDir(root, address(first));
    const target = path.join(root, "link-target");
    await fs.promises.mkdir(target);
    await fs.promises.writeFile(path.join(target, "keep"), "safe");
    await fs.promises.rm(dir, { recursive: true });
    await fs.promises.symlink(target, dir, "junction");
    await assert.rejects(
      deleteChildRunAttempt({ stateRoot: root, ...idle }, address(first)),
      ChildRunDeleteRefusedError
    );
    assert.strictEqual(
      await fs.promises.readFile(path.join(target, "keep"), "utf8"),
      "safe"
    );
  });

  test("waits for the launcher's segment lock before checking execution", async () => {
    const { first, address } = await tree();
    const run = address(first);
    const segmentDir = WorkflowPaths.childSegmentDir(root, {
      parent: WorkflowPaths.parentAddressOf(run),
      segment: first[0].segment,
    });
    let checked = false;
    let deletion: Promise<boolean> | undefined;
    await withFileLock(segmentDir, async () => {
      deletion = deleteChildRunAttempt(
        {
          stateRoot: root,
          isTreeExecuting: async () => {
            checked = true;
            return false;
          },
        },
        run
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.strictEqual(checked, false);
    });
    assert.strictEqual(await deletion, true);
    assert.strictEqual(checked, true);
  });
});
