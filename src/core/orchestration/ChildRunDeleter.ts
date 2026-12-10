import * as fs from "fs/promises";
import * as path from "path";
import {
  ACTIVE_EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import {
  TIMELINE_STORAGE_FILES,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";
import { removeChildRunDefinitionAnchors } from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { withFileLock } from "../../utils/FileLockUtils";
import {
  CHILD_RUN_STATE_FILE_NAME,
  parentAddressOf,
} from "../../utils/WorkflowPaths";
import { describeRunAddress } from "../../utils/ChildRunIdentity";

/** Why a child attempt could not be deleted; the dashboard shows the message. */
export class ChildRunDeleteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChildRunDeleteRefusedError";
  }
}

export interface ChildRunDeleteDeps {
  stateRoot: string;
  /** Whether the root run's tree executes (its lock covers it, or an instance in this process runs it). */
  isTreeExecuting(root: RunAddress): Promise<boolean>;
}

async function isActive(dir: string): Promise<boolean> {
  let runState: unknown;
  let hasRunState = false;
  try {
    const run = JSON.parse(
      await fs.readFile(path.join(dir, CHILD_RUN_STATE_FILE_NAME), "utf8")
    ) as { runtime?: { executionState?: string } };
    runState = run.runtime?.executionState;
    hasRunState = true;
  } catch {
    // A missing or unreadable run record can still be protected by history.
  }
  if (
    typeof runState === "string" &&
    ACTIVE_EXECUTION_STATES.has(runState as ExecutionState)
  ) {
    return true;
  }
  // A readable run.json is the execution source of truth. A stale manifest
  // must not keep a stopped attempt from being deleted.
  if (hasRunState) return false;
  try {
    const manifest = JSON.parse(
      await fs.readFile(path.join(dir, TIMELINE_STORAGE_FILES.MANIFEST), "utf8")
    ) as WorkflowRunManifest;
    return ACTIVE_EXECUTION_STATES.has(manifest.executionState);
  } catch {
    return false;
  }
}

/**
 * Permanently delete one child attempt: its directory (run file, timeline,
 * its own `children/`) and its definition-anchor subtree. The parent's step
 * definition and `_runtime` record are untouched, and sibling attempts stay.
 * A step whose record names the deleted attempt is handled where it is read
 * (the resolver's `ATTEMPT_MISSING` / `RUN_DELETED` fallbacks).
 *
 * Refused while the root's tree executes, and while the attempt or anything
 * beneath it is paused (a paused descendant is resumable, so removing its
 * directory would break the resume). Resolves false when the attempt is
 * already gone.
 */
export async function deleteChildRunAttempt(
  deps: ChildRunDeleteDeps,
  run: ChildRunAddress
): Promise<boolean> {
  const { stateRoot } = deps;
  // Containment is asserted by the path builders (a bad key, ref or segment throws).
  const dir = WorkflowPaths.runAddressDir(stateRoot, run);
  const parent = parentAddressOf(run);
  const segment = run.child[run.child.length - 1].segment;
  const segmentDir = WorkflowPaths.childSegmentDir(stateRoot, {
    parent,
    segment,
  });
  try {
    const parentDir = WorkflowPaths.runAddressDir(stateRoot, parent);
    const parentStat = await fs.lstat(parentDir);
    if (!parentStat.isDirectory()) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await removeChildRunDefinitionAnchors(stateRoot, run);
    return false;
  }
  try {
    await fs.mkdir(path.dirname(segmentDir));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      await removeChildRunDefinitionAnchors(stateRoot, run);
      return false;
    }
    if (code !== "EEXIST") throw error;
  }
  return withFileLock(segmentDir, async () => {
    let stat;
    try {
      stat = await fs.lstat(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await removeChildRunDefinitionAnchors(stateRoot, run);
      return false;
    }
    if (!stat.isDirectory()) {
      throw new ChildRunDeleteRefusedError(
        `${describeRunAddress(run)} is not a run directory`
      );
    }
    const root = { workflowKey: run.workflowKey, runRef: run.runRef };
    if (await deps.isTreeExecuting(root)) {
      throw new ChildRunDeleteRefusedError(
        "Cannot delete a child run while its workflow is executing"
      );
    }
    const subtree = [dir];
    for await (const child of WorkflowPaths.listChildRunDirs(dir)) {
      subtree.push(child.dir);
    }
    for (const entry of subtree) {
      if (await isActive(entry)) {
        throw new ChildRunDeleteRefusedError(
          "Cannot delete a child run that is paused or still running; stop it first"
        );
      }
    }
    await fs.rm(dir, { recursive: true, force: true });
    await removeChildRunDefinitionAnchors(stateRoot, run);
    return true;
  });
}
