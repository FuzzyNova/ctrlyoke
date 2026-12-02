import * as fs from "fs";
import * as path from "path";
import {
  ACTIVE_EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { TIMELINE_STORAGE_FILES } from "../../types/WorkflowTimelineTypes";
import { isRecord } from "../../utils/JsonTypeGuards";
import { listChildRunDirs, WORKING_FILE_NAME } from "../../utils/WorkflowPaths";

export interface ActiveDescendant {
  readonly path: ChildRunPath;
  readonly dir: string;
  readonly executionState: ExecutionState;
}

async function readState(
  filePath: string,
  pick: (parsed: Record<string, unknown>) => unknown
): Promise<ExecutionState | undefined> {
  try {
    const parsed: unknown = JSON.parse(
      await fs.promises.readFile(filePath, "utf8")
    );
    if (!isRecord(parsed)) return undefined;
    const state = pick(parsed);
    return typeof state === "string" ? (state as ExecutionState) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The first child run anywhere under `runDir` that is live or paused, or
 * `undefined` when the tree is settled (or has no `children/`). Like deletion
 * protection for top-level runs, it takes the union of the child's run file
 * and manifest states: "could an executor still own this" must stay
 * conservative, and a child seeded for execution but not yet started is
 * manifest-active while its run file is still idle. An unreadable record
 * proves nothing and is skipped.
 */
export async function findActiveDescendant(
  runDir: string
): Promise<ActiveDescendant | undefined> {
  for await (const child of listChildRunDirs(runDir)) {
    const runtime = (parsed: Record<string, unknown>) =>
      isRecord(parsed._runtime) ? parsed._runtime.executionState : undefined;
    const states = [
      await readState(path.join(child.dir, WORKING_FILE_NAME), runtime),
      await readState(
        path.join(child.dir, TIMELINE_STORAGE_FILES.MANIFEST),
        (parsed) => parsed.executionState
      ),
    ];
    const executionState = states.find(
      (state) => state !== undefined && ACTIVE_EXECUTION_STATES.has(state)
    );
    if (executionState) {
      return { path: child.path, dir: child.dir, executionState };
    }
  }
  return undefined;
}
