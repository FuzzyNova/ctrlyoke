import * as fs from "fs/promises";
import type { WorkingFileWorktreeRuntime } from "../../types/CtrlYokeTypes";
import {
  NODE_ERROR_CODES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  isChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import { ChildRunStore } from "./ChildRunStore";
import { MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE } from "./WorktreeManager";

/** Find the nearest checkout recorded on this run or one of its ancestors. */
export async function findRecordedWorktree(
  stateRoot: string,
  address: RunAddress
): Promise<WorkingFileWorktreeRuntime | undefined> {
  let candidate = address;
  for (;;) {
    const recorded = (await ChildRunStore.readRunRuntime(stateRoot, candidate))
      ._runtime?.worktree;
    if (recorded) return recorded;
    if (!isChildRunAddress(candidate)) return undefined;
    candidate = WorkflowPaths.parentAddressOf(candidate);
  }
}

/** Validate the recorded checkout's lifecycle and directory before execution. */
export async function validateRecordedWorktree(
  recorded: WorkingFileWorktreeRuntime | undefined,
  executionRoot: string,
  options?: {
    missing: (recorded: WorkingFileWorktreeRuntime | undefined) => Error;
    inactive: () => Error;
    checkDirectory: boolean;
  }
): Promise<void> {
  const missing = () =>
    options?.missing(recorded) ??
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
      throw (
        options?.inactive() ??
        new Error(
          `The recorded worktree is no longer an active checkout: ${executionRoot}`
        )
      );
    }
  }
  if (options && !options.checkDirectory) return;
  const directory = await fs.stat(executionRoot).catch((error: unknown) => {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
    throw error;
  });
  if (!directory?.isDirectory()) throw missing();
}
