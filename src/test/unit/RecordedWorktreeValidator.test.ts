import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  findRecordedWorktree,
  validateRecordedWorktree,
} from "../../core/orchestration/RecordedWorktreeValidator";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import type {
  RunRef,
  WorkflowKey,
  WorkingFileWorktreeRuntime,
} from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import {
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";

suite("recorded worktree execution validation", () => {
  test("finds the nearest recorded checkout and supports undo-specific errors", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "recorded-ancestor-"));
    const address = {
      workflowKey: "test" as WorkflowKey,
      runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
    };
    const wrapper = inlineWrapperStep("p1", [
      { stepId: "c1", prompt: "child" },
    ]);
    const recorded = {
      mode: WORKTREE_MODES.MANAGED,
      directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
    } as WorkingFileWorktreeRuntime;
    try {
      const fixture = await writeRootRunFixture({
        stateRoot: root,
        ...address,
        steps: [wrapper],
      });
      const rootFile = await ChildRunStore.readRunRuntime(root, address);
      await writeTrustedRunFile(fixture.runFilePath, {
        ...rootFile,
        _runtime: { ...rootFile._runtime!, worktree: recorded },
      });
      const child = WorkflowPaths.childAddressOf(address, [
        { segment: "p1", attempt: 1 },
      ]);
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...address,
        child: child.child,
        wrapper,
      });
      assert.deepStrictEqual(await findRecordedWorktree(root, child), recorded);
      const state = await ChildRunStore.readState(root, child);
      const own = { ...recorded, mode: WORKTREE_MODES.NAMED };
      await ChildRunStore.writeState(root, child, {
        ...state,
        runtime: { ...state.runtime, worktree: own },
      });
      assert.deepStrictEqual(await findRecordedWorktree(root, child), own);
      await assert.rejects(
        validateRecordedWorktree(recorded, root, {
          missing: () => new Error("undo missing"),
          inactive: () => new Error("undo inactive"),
          checkDirectory: false,
        }),
        { message: "undo missing" }
      );
      await assert.rejects(
        validateRecordedWorktree(
          {
            ...recorded,
            directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
            lifecycleState: WORKTREE_LIFECYCLE_STATES.BLOCKED,
          },
          root,
          {
            missing: () => new Error("undo missing"),
            inactive: () => new Error("undo inactive"),
            checkDirectory: false,
          }
        ),
        { message: "undo inactive" }
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  test("recorded removal wins over an existing directory; blocked and orphaned checkouts refuse", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "recorded-checkout-"));
    // Other worktree fields do not participate in directory/lifecycle validation.
    const recorded = {
      mode: WORKTREE_MODES.MANAGED,
      directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
    } as WorkingFileWorktreeRuntime;
    try {
      await validateRecordedWorktree(recorded, root);
      await assert.rejects(
        validateRecordedWorktree(
          { ...recorded, directoryState: WORKTREE_DIRECTORY_STATES.REMOVED },
          root
        ),
        /Managed worktree directory is missing/
      );
      for (const lifecycleState of [
        WORKTREE_LIFECYCLE_STATES.ORPHANED,
        WORKTREE_LIFECYCLE_STATES.BLOCKED,
      ]) {
        await assert.rejects(
          validateRecordedWorktree({ ...recorded, lifecycleState }, root),
          /no longer an active checkout/
        );
      }
      const missing = path.join(root, "missing");
      await assert.rejects(
        validateRecordedWorktree(recorded, missing),
        /Managed worktree directory is missing/
      );
      for (const unmanaged of [
        undefined,
        { ...recorded, mode: WORKTREE_MODES.NAMED },
      ]) {
        await assert.rejects(
          validateRecordedWorktree(unmanaged, missing),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.ok(error.message.includes(missing));
            assert.ok(!error.message.includes("Managed"));
            return true;
          }
        );
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
