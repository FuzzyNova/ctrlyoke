import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { validateRecordedWorktree } from "../../core/orchestration/RecordedWorktreeValidator";
import type { WorkingFileWorktreeRuntime } from "../../types/CtrlYokeTypes";
import {
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";

suite("recorded worktree execution validation", () => {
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
