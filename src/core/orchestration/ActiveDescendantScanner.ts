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
  readonly children?: ActiveDescendant[];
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
export async function listActiveDescendants(
  runDir: string
): Promise<ActiveDescendant[]> {
  const result: ActiveDescendant[] = [];
  const nodes = new Map<string, ActiveDescendant>();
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
      const node: ActiveDescendant = {
        path: child.path,
        dir: child.dir,
        executionState,
      };
      const key = JSON.stringify(child.path);
      const parent = nodes.get(JSON.stringify(child.path.slice(0, -1)));
      if (parent) {
        const children = parent.children ?? [];
        if (!parent.children) Object.assign(parent, { children });
        children.push(node);
      } else {
        result.push(node);
      }
      nodes.set(key, node);
    }
  }
  return result;
}

export async function findActiveDescendant(
  runDir: string
): Promise<ActiveDescendant | undefined> {
  return (await listActiveDescendants(runDir))[0];
}
