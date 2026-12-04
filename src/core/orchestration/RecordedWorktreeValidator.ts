import * as fs from "fs/promises";
import type { WorkingFileWorktreeRuntime } from "../../types/CtrlYokeTypes";
import {
  NODE_ERROR_CODES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import { MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE } from "./WorktreeManager";

/** Validate the recorded checkout's lifecycle and directory before execution. */
export async function validateRecordedWorktree(
  recorded: WorkingFileWorktreeRuntime | undefined,
  executionRoot: string
): Promise<void> {
  const missing = () =>
    new Error(
      recorded?.mode === WORKTREE_MODES.MANAGED
        ? MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE
        : `Recorded execution directory is missing: ${executionRoot}`
    );
  if (recorded) {
    if (recorded.directoryState !== WORKTREE_DIRECTORY_STATES.PRESENT)
      throw missing();
    if (
      recorded.lifecycleState === WORKTREE_LIFECYCLE_STATES.ORPHANED ||
      recorded.lifecycleState === WORKTREE_LIFECYCLE_STATES.BLOCKED
    ) {
      throw new Error(
        `The recorded worktree is no longer an active checkout: ${executionRoot}`
      );
    }
  }
  const directory = await fs.stat(executionRoot).catch((error: unknown) => {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
    throw error;
  });
  if (!directory?.isDirectory()) throw missing();
}
