import * as fs from "fs";
import * as path from "path";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  NODE_ERROR_CODES,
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
import { hasErrnoCode } from "../../utils/ErrorUtils";
import { isRecord } from "../../utils/JsonTypeGuards";
import { Log } from "../../utils/Log";
import {
  isActiveLock,
  readWorkflowLockInspectionAtPath,
} from "../../utils/WorkflowLockInspector";
import {
  CHILD_RUN_STATE_FILE_NAME,
  RUNNER_LOCK_FILE_NAME,
  listChildRunDirs,
} from "../../utils/WorkflowPaths";

type StatusFile = Pick<WorkingFile, "steps" | "finalStep" | "_runtime">;

export interface ActiveDescendant {
  readonly path: ChildRunPath;
  readonly dir: string;
  readonly executionState: ExecutionState;
  /**
   * The child's runtime from its `run.json` (design §5.2), with no steps: a
   * reader that needs the step count or names joins the child through
   * `ChildRunStore`.
   */
  readonly file?: StatusFile;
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
 * A child's status record, from its `run.json`. A child with no `run.json` is
 * unreadable or not yet published, and is never active. A `run.json` that is
 * there but cannot be read or parsed has an unknown state: the caller falls
 * back to the manifest, and the root lock decides whether that counts.
 */
async function readStatus(
  dir: string
): Promise<{ present: boolean; file?: StatusFile }> {
  const statePath = path.join(dir, CHILD_RUN_STATE_FILE_NAME);
  let raw: string;
  try {
    raw = await fs.promises.readFile(statePath, "utf8");
  } catch (error) {
    return { present: !hasErrnoCode(error, NODE_ERROR_CODES.ENOENT) };
  }
  let state: unknown;
  try {
    state = JSON.parse(raw);
  } catch {
    return { present: true };
  }
  return {
    present: true,
    ...(isRecord(state) && isRecord(state.runtime)
      ? {
          file: {
            _runtime: state.runtime as unknown as StatusFile["_runtime"],
          },
        }
      : {}),
  };
}

/** One lazy directory walk; deletion protection additionally consults manifests. */
async function* scanDescendants(runDir: string, includeManifest: boolean) {
  for await (const child of listChildRunDirs(runDir)) {
    const { present, file } = await readStatus(child.dir);
    if (!present) continue;
    const state = file?._runtime?.executionState;
    let executionState =
      state && ACTIVE_EXECUTION_STATES.has(state) ? state : undefined;
    let manifestOnly = false;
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
        manifestOnly = true;
      }
    }
    // `manifestOnly`: only the manifest says active, because `run.json` is
    // unreadable or readable but neither running nor paused.
    yield { ...child, file, executionState, manifestOnly };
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
    const node: ActiveDescendant = { ...candidate, children: [] };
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

/** Whether the run's own runner lock is held live (PID alive, heartbeat fresh). */
async function rootLockLive(runDir: string): Promise<boolean> {
  const inspection = await readWorkflowLockInspectionAtPath(
    path.join(path.dirname(runDir), RUNNER_LOCK_FILE_NAME)
  );
  return (
    isActiveLock(inspection) && inspection.lock.runRef === path.basename(runDir)
  );
}

/**
 * Return the first active descendant, stopping immediately. Deletion guards
 * conservatively consider both run and manifest states. Unreadable records
 * prove nothing, except that a child whose manifest is active while its
 * `run.json` is unreadable, or readable but neither running nor paused (the
 * launcher writes `run.json` before the manifest, and a crash between the two
 * writes leaves them disagreeing), counts only while the root run's runner
 * lock is live: with no live lock a crash left it behind, so it is stale and
 * must not block deleting its parent. When the two agree, the lock is not
 * consulted.
 */
export async function findActiveDescendant(
  runDir: string
): Promise<ActiveDescendant | undefined> {
  let lockLive: boolean | undefined;
  for await (const { manifestOnly, ...child } of scanDescendants(
    runDir,
    true
  )) {
    if (!child.executionState) continue;
    if (manifestOnly) {
      lockLive ??= await rootLockLive(runDir);
      if (!lockLive) {
        Log.warn(
          `[ActiveDescendantScanner] Ignoring child run ${child.dir}: its manifest says ${child.executionState} but its run.json is ${child.file ? "not running or paused" : "unreadable"}, and the run has no live runner lock`
        );
        continue;
      }
    }
    return { ...child, executionState: child.executionState };
  }
  return undefined;
}
