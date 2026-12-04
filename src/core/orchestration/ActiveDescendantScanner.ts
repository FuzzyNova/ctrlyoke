import * as fs from "fs";
import * as path from "path";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { TIMELINE_STORAGE_FILES } from "../../types/WorkflowTimelineTypes";
import {
  childPathKey,
  parseChildRunSegment,
  positiveInteger,
} from "../../utils/ChildRunSelector";
import { childRunRelativeDir } from "../../utils/ChildRunAddress";
import { isRecord } from "../../utils/JsonTypeGuards";
import {
  CHILD_RUN_STATE_FILE_NAME,
  listChildRunDirs,
  WORKING_FILE_NAME,
} from "../../utils/WorkflowPaths";

type StatusFile = Pick<WorkingFile, "steps" | "finalStep" | "_runtime">;

export interface ActiveDescendant {
  readonly path: ChildRunPath;
  readonly dir: string;
  readonly executionState: ExecutionState;
  readonly file?: StatusFile;
  /**
   * The status came from the child's `run.json` (a joined child, design
   * §5.2), so `file` carries its runtime only and no steps: a reader that
   * needs the step count or names joins the child through `ChildRunStore`.
   */
  readonly joined?: true;
  readonly parentFile?: StatusFile;
  readonly children?: ActiveDescendant[];
}

/** Whether a descendant's state is live under its reported root. */
export function isLiveDescendant(
  state: ExecutionState | undefined,
  rootPaused: boolean,
  lockLive: boolean,
  covered: boolean
): boolean {
  return state === EXECUTION_STATES.PAUSED ? rootPaused || lockLive : covered;
}

async function readRecord(
  filePath: string
): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(
      await fs.promises.readFile(filePath, "utf8")
    );
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A child's status record: its `run.json` when it has one (a joined child's
 * runtime lives there and its derived `workflow.ctrlyoke.json` is going away,
 * so the state is read first), its own run file otherwise (a file child).
 */
async function readStatus(
  dir: string
): Promise<{ file?: StatusFile; joined?: true }> {
  const state = await readRecord(path.join(dir, CHILD_RUN_STATE_FILE_NAME));
  if (state && isRecord(state.runtime)) {
    return {
      file: { _runtime: state.runtime as unknown as StatusFile["_runtime"] },
      joined: true,
    };
  }
  return {
    file: (await readRecord(path.join(dir, WORKING_FILE_NAME))) as
      StatusFile | undefined,
  };
}

/** One lazy directory walk; deletion protection additionally consults manifests. */
async function* scanDescendants(runDir: string, includeManifest: boolean) {
  for await (const child of listChildRunDirs(runDir)) {
    const { file, joined } = await readStatus(child.dir);
    const state = file?._runtime?.executionState;
    let executionState =
      state && ACTIVE_EXECUTION_STATES.has(state) ? state : undefined;
    if (!executionState && includeManifest) {
      const manifest = await readRecord(
        path.join(child.dir, TIMELINE_STORAGE_FILES.MANIFEST)
      );
      const manifestState = manifest?.executionState;
      if (
        typeof manifestState === "string" &&
        ACTIVE_EXECUTION_STATES.has(manifestState as ExecutionState)
      ) {
        executionState = manifestState as ExecutionState;
      }
    }
    yield { ...child, file, executionState, ...(joined ? { joined } : {}) };
  }
}

/**
 * List active run-file states and lock-registered children as a tree. The lock
 * can lead publication of the run file, so a registered idle or missing child
 * is provisionally running. No manifest is read for status.
 */
export async function listActiveDescendants(
  runDir: string,
  executingChildren: readonly ChildRunPath[] = []
): Promise<ActiveDescendant[]> {
  const locked = new Map<string, ChildRunPath>();
  for (const child of executingChildren) {
    if (
      !Array.isArray(child) ||
      !child.length ||
      !child.every(
        (entry: unknown) =>
          isRecord(entry) &&
          typeof entry.segment === "string" &&
          !!parseChildRunSegment(entry.segment) &&
          typeof entry.attempt === "number" &&
          positiveInteger(entry.attempt)
      )
    ) {
      continue;
    }
    locked.set(childPathKey(child), child);
  }
  const files = new Map<string, StatusFile>();
  const candidates = new Map<string, ActiveDescendant>();
  for await (const child of scanDescendants(runDir, false)) {
    const key = childPathKey(child.path);
    if (child.file) files.set(key, child.file);
    if (
      child.executionState ||
      (locked.has(key) &&
        (!child.file ||
          !child.file._runtime?.executionState ||
          child.file._runtime.executionState === EXECUTION_STATES.IDLE))
    ) {
      candidates.set(key, {
        ...child,
        executionState: child.executionState ?? EXECUTION_STATES.RUNNING,
      });
    }
  }
  for (const [key, child] of locked) {
    if (!candidates.has(key) && !files.has(key)) {
      candidates.set(key, {
        path: child,
        dir: path.join(runDir, childRunRelativeDir(child)),
        executionState: EXECUTION_STATES.RUNNING,
      });
    }
  }

  const result: ActiveDescendant[] = [];
  const nodes = new Map<string, ActiveDescendant>();
  for (const [key, candidate] of [...candidates].sort(
    (a, b) => a[1].path.length - b[1].path.length
  )) {
    const parentKey = childPathKey(candidate.path.slice(0, -1));
    const node: ActiveDescendant = {
      ...candidate,
      parentFile: files.get(parentKey),
      children: [],
    };
    let ancestor = candidate.path.slice(0, -1);
    while (ancestor.length && !nodes.has(childPathKey(ancestor))) {
      ancestor = ancestor.slice(0, -1);
    }
    const parent = nodes.get(childPathKey(ancestor));
    (parent?.children ?? result).push(node);
    nodes.set(key, node);
  }
  return result;
}

/**
 * Return the first active descendant, stopping immediately. Deletion guards
 * conservatively consider both run and manifest states, including an idle run
 * whose manifest is already active. Unreadable records prove nothing.
 */
export async function findActiveDescendant(
  runDir: string
): Promise<ActiveDescendant | undefined> {
  for await (const child of scanDescendants(runDir, true)) {
    if (child.executionState)
      return { ...child, executionState: child.executionState };
  }
  return undefined;
}
