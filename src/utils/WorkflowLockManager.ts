import * as fs from "fs";
import * as path from "path";
import {
  WorkflowRunnerLock,
  type RunRef,
  type WorkflowKey,
  type WorkingFile,
} from "../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  IN_FLIGHT_EXECUTION_STATES,
  WORKFLOW_LOCK_LIVENESS,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import type { ExecutionState } from "../types/DashboardConstants";
import { settleInterruptedRun } from "./InterruptedRunSettlement";
import { Log } from "./Log";
import * as WorkflowPaths from "./WorkflowPaths";
import {
  readWorkflowLock,
  readWorkflowLockAtPath,
  readWorkflowLockInspection,
  executingChildPaths,
} from "./WorkflowLockInspector";
import { childPathKey, safeChildPathKey } from "./ChildRunSelector";
import type { ChildRunAddress, ChildRunPath } from "../types/SubWorkflowTypes";
import { withFileLock } from "./FileLockUtils";
import { ChildRunStore } from "../core/orchestration/ChildRunStore";
import {
  WORKFLOW_CRITICAL_RENAME_BUDGET_MS,
  writeFileAtomic,
} from "./AtomicFileUtils";
import { runStateWriteOptions } from "./RunStateWrites";
import {
  hasNewerSchema,
  isNewerRunFile,
  PERSISTED_STORES,
} from "./PersistedSchemaGuard";
import { generateOwnerToken, isOwnerStale } from "./LockSafetyPrimitives";
import { hasErrnoCode, getErrnoCode } from "./ErrorUtils";
import { pollUntil } from "./RetryUtils";
import { TIMELINE_STORAGE_FILES } from "../types/WorkflowTimelineTypes";

const ACQUIRE_TIMEOUT_MS = 5_000;
const ACQUIRE_RETRY_DELAY_MS = 50;

/** Reclaim only the stale owner inspected by the caller, under the lock mutex. */
async function reclaimIfStale(
  lockPath: string,
  expectedToken: string | undefined,
  beforeUnlink?: (stale: WorkflowRunnerLock | null) => Promise<void>
): Promise<boolean> {
  return withFileLock(lockPath, async () => {
    const current = await readWorkflowLockAtPath(lockPath);
    if ((current?.ownerToken ?? undefined) !== expectedToken) return false;
    if (
      current &&
      (hasNewerSchema(PERSISTED_STORES.RUNNER_LOCK, current) ||
        !isOwnerStale(current.pid, current.lastHeartbeat))
    ) {
      return false;
    }

    await beforeUnlink?.(current);
    await fs.promises.unlink(lockPath).catch((error) => {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
    });
    return true;
  });
}

/**
 * Settle one run file whose owner is gone: an active, non-PAUSED run becomes
 * STOPPED with its in-flight work settled. PAUSED keeps its state (see
 * `normalizeStaleLocks`). Returns whether the file was changed.
 */
async function stopInterruptedRunFile(runFilePath: string): Promise<boolean> {
  let runningFile: WorkingFile;
  try {
    runningFile = JSON.parse(await fs.promises.readFile(runFilePath, "utf8"));
  } catch {
    return false;
  }
  const executionState = runningFile._runtime?.executionState;
  if (
    isNewerRunFile(runningFile) ||
    !executionState ||
    !ACTIVE_EXECUTION_STATES.has(executionState as ExecutionState) ||
    executionState === EXECUTION_STATES.PAUSED
  )
    return false;

  runningFile._runtime!.executionState = EXECUTION_STATES.STOPPED;
  settleInterruptedRun(runningFile);
  await writeFileAtomic(
    runFilePath,
    JSON.stringify(runningFile, null, 2),
    runStateWriteOptions(runFilePath, "WorkflowLockManager.normalizeStaleLocks")
  );
  return true;
}

/**
 * Stop every interrupted child run in a dead owner's run tree, at any depth
 * (a PAUSED child keeps its state, see {@link stopInterruptedRunFile}). A
 * failed walk must not lose the caller's own recovery, so it is logged, not
 * thrown. Returns the child run files it stopped.
 */
async function stopInterruptedChildRuns(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): Promise<string[]> {
  const stopped: string[] = [];
  const rootRunDir = WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef);
  try {
    for await (const child of WorkflowPaths.listChildRunDirs(rootRunDir)) {
      const childStatePath = path.join(
        child.dir,
        WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
      );
      try {
        // Child state lives in run.json; a missing state is never settled
        // through a definition copy.
        const hasState = await fs.promises.access(childStatePath).then(
          () => true,
          () => false
        );
        if (hasState) {
          if (
            await ChildRunStore.settleInterruptedState(
              workspaceRoot,
              WorkflowPaths.childAddressOf(
                { workflowKey, runRef },
                child.path
              ) as ChildRunAddress
            )
          ) {
            stopped.push(childStatePath);
          }
        }
      } catch (childErr) {
        Log.warn(
          `[WorkflowLockManager] failed to stop interrupted child ${childStatePath}:`,
          childErr
        );
      }
    }
  } catch (walkErr) {
    Log.warn(
      `[WorkflowLockManager] failed to walk child runs of ${rootRunDir}:`,
      walkErr
    );
  }
  return stopped;
}

/** The root run a lock names, or undefined when it cannot be read or settled here. */
async function readLockedRootRun(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  lock: WorkflowRunnerLock
): Promise<{ runFilePath: string; run: WorkingFile } | undefined> {
  try {
    WorkflowPaths.assertValidRunRef(lock.runRef);
  } catch {
    Log.warn(
      `[WorkflowLockManager] skipping ${workflowKey} with invalid runRef: ${String(lock.runRef)}`
    );
    return undefined;
  }
  const runFilePath = WorkflowPaths.runFilePath(
    workspaceRoot,
    workflowKey,
    lock.runRef
  );
  let run: WorkingFile;
  try {
    run = JSON.parse(await fs.promises.readFile(runFilePath, "utf8"));
  } catch {
    return undefined;
  }
  return isNewerRunFile(run) ? undefined : { runFilePath, run };
}

function isActiveRun(run: WorkingFile): boolean {
  const state = run._runtime?.executionState;
  return Boolean(state && ACTIVE_EXECUTION_STATES.has(state as ExecutionState));
}

/**
 * A direct continue (design §7.2) runs children under its root's lock while
 * the root run has no step in flight, so the lock lists `executingChildren`
 * over an idle (or paused) root. The root's own recovery never reaches such a
 * tree. Mirrors `classifyRunTreeLock`'s `CHILDREN` state.
 */
function isIdleRootTreeLock(lock: WorkflowRunnerLock, root: WorkingFile) {
  const state = root._runtime?.executionState;
  return (
    executingChildPaths(lock).length > 0 &&
    state !== undefined &&
    !IN_FLIGHT_EXECUTION_STATES.has(state as ExecutionState)
  );
}

/**
 * Settle the dead owner's whole tree before its lock disappears. Both startup
 * recovery and acquire must do this: once unlinked, normalization cannot find it.
 */
async function settleDeadRunTree(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  stale: WorkflowRunnerLock | null,
  acquiringRunRef?: RunRef
): Promise<string[]> {
  if (!stale) return [];
  const root = await readLockedRootRun(workspaceRoot, workflowKey, stale);
  if (!root) return [];
  // A resume commits RUNNING to its own run file before it takes the lock, so
  // an acquirer taking over the dead holder's run must not stop that run under
  // itself. Its children are still settled; D6 re-enters them.
  const recovered =
    stale.runRef === acquiringRunRef
      ? false
      : await stopInterruptedRunFile(root.runFilePath);
  const stopped = await stopInterruptedChildRuns(
    workspaceRoot,
    workflowKey,
    stale.runRef
  );
  // The run files are authoritative for execution, but the history manifest
  // is what deletion and retention inspect. Keep each recovered record in
  // sync before the stale lock is removed.
  for (const statePath of [
    ...stopped,
    ...(recovered ? [root.runFilePath] : []),
  ]) {
    const manifestPath = path.join(
      path.dirname(statePath),
      TIMELINE_STORAGE_FILES.MANIFEST
    );
    try {
      const manifest = JSON.parse(
        await fs.promises.readFile(manifestPath, "utf8")
      );
      if (
        manifest.executionState &&
        ACTIVE_EXECUTION_STATES.has(manifest.executionState)
      ) {
        manifest.executionState = EXECUTION_STATES.STOPPED;
        await writeFileAtomic(
          manifestPath,
          JSON.stringify(manifest, null, 2),
          runStateWriteOptions(
            manifestPath,
            "WorkflowLockManager.settleDeadRunTree"
          )
        );
      }
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        Log.warn(
          `[WorkflowLockManager] failed to settle recovered manifest ${manifestPath}:`,
          error
        );
      }
    }
  }
  return [...stopped, ...(recovered ? [root.runFilePath] : [])];
}

/** Options for {@link WorkflowLockManager.acquireLock}. */
export interface AcquireLockOptions {
  /**
   * Asked about a live holder the acquire would otherwise wait out: an error
   * it returns is thrown at once instead of retrying until the timeout.
   */
  readonly refuseLiveHolder?: (
    holder: WorkflowRunnerLock
  ) => Promise<Error | undefined>;
}

/**
 * WorkflowLockManager
 *
 * Exclusive, owner-token-safe runner-lock CRUD for workflow process coordination.
 * Lock files live in run storage at `<workflowKey>/runner.json` — one per lineage, naming
 * the exact `RunRef` currently executing (never merely the viewed run).
 *
 * Acquire is a true `fs.open(path, "wx")` exclusive create (mirroring `FileLockUtils`),
 * with a bounded retry against a stale owner. Heartbeat and release both read the lock
 * first and compare `ownerToken` before writing/deleting, so a stale process can never
 * refresh or unlink a successor's lock.
 */
export class WorkflowLockManager {
  static getLockPath(workspaceRoot: string, workflowKey: WorkflowKey): string {
    return WorkflowPaths.runnerLockPath(workspaceRoot, workflowKey);
  }

  /** Generates a fresh per-acquire ownership token. */
  static generateOwnerToken(): string {
    return generateOwnerToken();
  }

  /**
   * Exclusively acquires the lineage's runner lock. Retries for up to
   * `ACQUIRE_TIMEOUT_MS` if the existing lock is stale (dead PID or heartbeat older
   * than 30s); throws if a live owner holds it or the timeout elapses.
   *
   * **The `runner.json` file mutex is taken per attempt, never across the whole
   * wait.** `releaseLock`/`updateHeartbeat` take that same mutex, so holding it
   * for the full retry window makes this method block the very release it is
   * spinning for: the previous owner's release queues behind it and can only
   * land *after* the acquire has already given up, turning every legitimate
   * hand-off into a guaranteed 5s failure. That is what a re-run hits when the
   * previous run is still tearing down a retained PTY — the observed shape is
   * `Timed out waiting for runner lock: <key> (held by a live owner)` followed
   * within ~50ms by the previous owner's `releaseLock` for the same lineage.
   * Correctness does not need the wider hold: each attempt's `open(…, "wx")` is
   * itself the exclusive-create, and the mutex only serializes the
   * read-then-unlink of a stale owner's record against a concurrent writer.
   *
   * Reclaiming a dead owner's lock settles its interrupted tree
   * first (`settleDeadRunTree`). `options.refuseLiveHolder` lets a
   * caller fail at once on a live holder it knows will not hand over soon.
   */
  static async acquireLock(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    lock: WorkflowRunnerLock,
    options: AcquireLockOptions = {}
  ): Promise<void> {
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
    const content = JSON.stringify(lock, null, 2);
    const acquired = await pollUntil(
      async () => {
        const created = await withFileLock(lockPath, async () => {
          try {
            const handle = await fs.promises.open(lockPath, "wx");
            try {
              await handle.writeFile(content, "utf8");
            } finally {
              await handle.close();
            }
            Log.debug(
              `[WorkflowLockManager] acquireLock: ${workflowKey} ${lock.runRef}`
            );
            return true;
          } catch (error) {
            if (!hasErrnoCode(error, NODE_ERROR_CODES.EEXIST)) {
              throw error;
            }
            return false;
          }
        });

        if (created) return true;
        const existing = await readWorkflowLock(workspaceRoot, workflowKey);
        // Never remove a lock that changed after inspection; revalidate it under
        // the shared mutex before reclaiming.
        const reclaimed = await reclaimIfStale(
          lockPath,
          existing?.ownerToken,
          async (stale) => {
            await settleDeadRunTree(
              workspaceRoot,
              workflowKey,
              stale,
              lock.runRef
            );
          }
        );
        if (!reclaimed && options.refuseLiveHolder) {
          const current = await readWorkflowLock(workspaceRoot, workflowKey);
          if (current) {
            const refusal = await options.refuseLiveHolder(current);
            if (refusal) throw refusal;
          }
        }
        return false;
      },
      {
        timeoutMs: ACQUIRE_TIMEOUT_MS,
        intervalMs: ACQUIRE_RETRY_DELAY_MS,
      }
    );
    if (acquired) return;

    throw new Error(
      `Timed out waiting for runner lock: ${workflowKey} (held by a live owner)`
    );
  }

  /**
   * Release a lock, but only if `ownerToken` matches the current holder — a stale
   * process can never unlink a successor's lock. Swallows ENOENT (already gone).
   */
  static async releaseLock(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    ownerToken: string
  ): Promise<void> {
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    try {
      await withFileLock(lockPath, async () => {
        const existing = await readWorkflowLock(workspaceRoot, workflowKey);
        if (!existing) return;
        if (existing.ownerToken !== ownerToken) {
          Log.warn(
            `[WorkflowLockManager] releaseLock: ownerToken mismatch for ${workflowKey} — refusing to release a successor's lock`
          );
          return;
        }
        await fs.promises.unlink(lockPath);
        Log.debug(`[WorkflowLockManager] releaseLock: ${workflowKey}`);
      });
    } catch (err) {
      const code = getErrnoCode(err);
      if (code !== NODE_ERROR_CODES.ENOENT) {
        Log.warn(
          `[WorkflowLockManager] releaseLock: failed to delete ${workflowKey}:`,
          err
        );
      }
    }
  }

  /**
   * Update the heartbeat timestamp, but only if `ownerToken` matches the current
   * holder. No-ops silently if the lock file is gone (ENOENT) or owned by someone else.
   */
  static async updateHeartbeat(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    ownerToken: string
  ): Promise<void> {
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    try {
      await withFileLock(lockPath, async () => {
        const existing = await readWorkflowLock(workspaceRoot, workflowKey);
        if (!existing) return;
        if (existing.ownerToken !== ownerToken) {
          Log.warn(
            `[WorkflowLockManager] updateHeartbeat: ownerToken mismatch for ${workflowKey} — refusing to touch a successor's lock`
          );
          return;
        }
        const updated: WorkflowRunnerLock = {
          ...existing,
          lastHeartbeat: Date.now(),
        };
        // Keep retries shorter than the 5s heartbeat interval; a workflow-critical
        // five-minute retry would hold the runner-lock mutex past the 30s stale limit.
        await writeFileAtomic(lockPath, JSON.stringify(updated, null, 2), {
          ...runStateWriteOptions(
            lockPath,
            "WorkflowLockManager.updateHeartbeat"
          ),
          budgetMs: Math.min(WORKFLOW_CRITICAL_RENAME_BUDGET_MS, 1_000),
        });
      });
    } catch (err) {
      const code = getErrnoCode(err);
      if (code !== NODE_ERROR_CODES.ENOENT) {
        Log.warn(
          `[WorkflowLockManager] updateHeartbeat: failed for ${workflowKey}:`,
          err
        );
      }
    }
  }

  /**
   * Record a child run as executing under the lock's run. Refuses (returns
   * false) when the lock is gone or `ownerToken` is not the holder's, so a
   * stale process can never edit a successor's lock. Idempotent per path.
   */
  static async registerExecutingChild(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    ownerToken: string,
    childPath: ChildRunPath
  ): Promise<boolean> {
    const wanted = childPathKey(childPath);
    return WorkflowLockManager.editExecutingChildren(
      workspaceRoot,
      workflowKey,
      ownerToken,
      (current) =>
        current.some((entry) => safeChildPathKey(entry) === wanted)
          ? current
          : [...current, childPath]
    );
  }

  /** Remove a child run from the lock's executing list; same refusals as register. */
  static async unregisterExecutingChild(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    ownerToken: string,
    childPath: ChildRunPath
  ): Promise<boolean> {
    const wanted = childPathKey(childPath);
    return WorkflowLockManager.editExecutingChildren(
      workspaceRoot,
      workflowKey,
      ownerToken,
      (current) => current.filter((entry) => safeChildPathKey(entry) !== wanted)
    );
  }

  private static async editExecutingChildren(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    ownerToken: string,
    edit: (current: ChildRunPath[]) => ChildRunPath[]
  ): Promise<boolean> {
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(lockPath, async () => {
      const existing = await readWorkflowLock(workspaceRoot, workflowKey);
      if (!existing || existing.ownerToken !== ownerToken) {
        Log.warn(
          `[WorkflowLockManager] executingChildren edit refused for ${workflowKey}: lock missing or not owned`
        );
        return false;
      }
      const executingChildren = edit(executingChildPaths(existing));
      const { executingChildren: _previous, ...rest } = existing;
      const updated: WorkflowRunnerLock = {
        ...rest,
        ...(executingChildren.length ? { executingChildren } : {}),
      };
      await writeFileAtomic(lockPath, JSON.stringify(updated, null, 2), {
        ...runStateWriteOptions(
          lockPath,
          "WorkflowLockManager.editExecutingChildren"
        ),
        budgetMs: Math.min(WORKFLOW_CRITICAL_RENAME_BUDGET_MS, 1_000),
      });
      return true;
    });
  }

  /**
   * Normalize stale locks on extension startup.
   *
   * Scans every lineage directory under run storage. For each lineage whose
   * locked `RunRef`'s `_runtime.executionState` is active (running/pausing/paused/cancelling):
   *   - "none" or "stale" lock  → removes the stale lock file and, unless the run is
   *     PAUSED, writes "stopped" to that run's `_runtime.executionState`
   *   - active lock             → preserves the live run and lock
   *
   * PAUSED keeps its state: a pause is only confirmed at a step boundary, so a dead
   * owner left nothing in flight to settle, and PAUSED is how the dashboard tells a
   * run the user deliberately paused apart from one that was stopped or interrupted.
   * Resume re-acquires the lock (and any worktree) on whichever host continues it.
   *
   * A stale lock that lists `executingChildren` over an idle root (a dead direct
   * continue, design §7.2) is reclaimed too, and its interrupted children are
   * stopped; the idle root is left as it is and is not reported.
   *
   * Returns the exact run file paths recovered/still-active, keyed by lineage.
   * A paused run is in neither list: it was not interrupted and is not executing.
   */
  static async normalizeStaleLocks(
    workspaceRoot: string,
    workflowKeys: WorkflowKey[]
  ): Promise<{
    activeRunFiles: string[];
    recoveredRunFiles: string[];
  }> {
    const activeRunFiles: string[] = [];
    const recoveredRunFiles: string[] = [];

    for (const workflowKey of workflowKeys) {
      const lockInspection = await readWorkflowLockInspection(
        workspaceRoot,
        workflowKey
      );

      // Older lock records can lack enough fields for the structured inspector
      // to classify them. Keep their existing recovery behavior, while the
      // reclamation helper still verifies the same token and liveness fields.
      const lock =
        lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ABSENT
          ? await readWorkflowLock(workspaceRoot, workflowKey)
          : lockInspection.lock;
      if (!lock) continue;
      const root = await readLockedRootRun(workspaceRoot, workflowKey, lock);
      if (!root) continue;
      const runFilePath = root.runFilePath;
      const rootActive = isActiveRun(root.run);
      // A dead direct continue leaves its children running under an idle
      // root; only a lock listing them is worth recovering then.
      if (!rootActive && !isIdleRootTreeLock(lock, root.run)) continue;

      if (lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
        if (rootActive) {
          Log.info(
            `[WorkflowLockManager] normalizeStaleLocks: ${workflowKey} has an active lock — preserving live run`
          );
          activeRunFiles.push(runFilePath);
        }
        continue;
      }

      try {
        let recoveredFiles: string[] = [];
        const reclaimed = await reclaimIfStale(
          WorkflowLockManager.getLockPath(workspaceRoot, workflowKey),
          lock.ownerToken,
          async (stale) => {
            recoveredFiles = await settleDeadRunTree(
              workspaceRoot,
              workflowKey,
              stale
            );
          }
        );
        if (reclaimed) {
          recoveredRunFiles.push(...recoveredFiles);
          Log.info(
            `[WorkflowLockManager] normalizeStaleLocks: recovered ${workflowKey} from ${lock.runRef}`
          );
        } else {
          const latest = await readWorkflowLockInspection(
            workspaceRoot,
            workflowKey
          );
          if (latest.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
            activeRunFiles.push(
              WorkflowPaths.runFilePath(
                workspaceRoot,
                workflowKey,
                latest.lock.runRef
              )
            );
          }
        }
      } catch (writeErr) {
        Log.warn(
          `[WorkflowLockManager] normalizeStaleLocks: failed to normalize ${workflowKey}:`,
          writeErr
        );
      }
    }

    return { activeRunFiles, recoveredRunFiles };
  }
}
