import * as fs from "fs";
import type {
  RunRef,
  WorkflowKey,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  isActiveLock,
  readWorkflowLockInspection,
} from "../../utils/WorkflowLockInspector";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/**
 * A parent step's launch found its child lineage (I5) still owned by an older
 * run: one executing, paused, or holding the runner lock for a retained
 * terminal. The launch fails under the step's `onFail`; nothing in the
 * lineage is changed.
 */
export class ChildLineageBusyError extends Error {
  constructor(
    readonly workflowKey: WorkflowKey,
    readonly runRef: RunRef | undefined,
    /** The older run's execution state, or undefined for a held lock. */
    readonly executionState: ExecutionState | undefined,
    /** Set when a continuation of this run, not a launch, was refused. */
    readonly continuedRunRef?: RunRef
  ) {
    super(
      childLineageBusyMessage(
        workflowKey,
        runRef,
        executionState,
        continuedRunRef
      )
    );
    this.name = "ChildLineageBusyError";
  }
}

/** The child lineage was moved to Recently deleted before its launch reserved it. */
export class ChildLineageDeletedError extends Error {
  constructor(
    readonly workflowKey: WorkflowKey,
    /** Set when a continuation of this run, not a launch, was refused. */
    readonly continuedRunRef?: RunRef
  ) {
    super(
      continuedRunRef
        ? `This step's child workflow ${workflowKey} was deleted while run ${continuedRunRef} was being continued.`
        : `This step's child workflow ${workflowKey} was deleted while the step was starting. Run the step again.`
    );
    this.name = "ChildLineageDeletedError";
  }
}

export function childLineageBusyMessage(
  workflowKey: WorkflowKey,
  runRef: RunRef | undefined,
  executionState: ExecutionState | undefined,
  continuedRunRef?: RunRef
): string {
  const run = runRef
    ? `run ${runRef}`
    : continuedRunRef
      ? "another owner"
      : "an earlier run";
  const why =
    executionState === undefined
      ? "still holds its runner lock"
      : `is still ${executionState}`;
  const refused = continuedRunRef
    ? `cannot continue run ${continuedRunRef}`
    : "cannot start a new run";
  return (
    `This step's child workflow ${workflowKey} ${refused}: ` +
    `${run} ${why}. Stop or finish that run first.`
  );
}

/**
 * A child run continued on its own (I7) runs where its parent ran (D4a), and
 * that checkout is gone, for instance a parent's managed worktree that has
 * since been removed. The continue is refused rather than run elsewhere.
 */
export function childRunExecutionRootMissingMessage(
  runRef: RunRef,
  executionRoot: string
): string {
  return (
    `Cannot continue child run ${runRef}: the checkout it runs in, ` +
    `${executionRoot}, no longer exists, and it does not run anywhere else.`
  );
}

/**
 * Take a child lineage's start reservation: its runner lock, under a RunRef
 * minted now for the run the launch will promote. Under that lock no other
 * run of the lineage can start, so the check that the latest run is settled
 * holds until the new run is published. Returns the reserved RunRef; on a
 * refusal nothing is left held.
 */
export async function reserveChildLineage(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  acquire: (runRef: RunRef) => Promise<void>,
  release: () => Promise<void>,
  repository: WorkflowLineageRepository = new WorkflowLineageRepository()
): Promise<RunRef> {
  // A live owner is refused at once rather than after the acquire's wait.
  const inspection = await readWorkflowLockInspection(
    workspaceRoot,
    workflowKey
  );
  if (isActiveLock(inspection)) {
    throw new ChildLineageBusyError(
      workflowKey,
      inspection.lock.runRef,
      undefined
    );
  }
  const runRef = WorkflowPaths.formatRunRef(Date.now());
  try {
    await acquire(runRef);
  } catch {
    const holder = await readWorkflowLockInspection(workspaceRoot, workflowKey);
    throw new ChildLineageBusyError(
      workflowKey,
      isActiveLock(holder) ? holder.lock.runRef : undefined,
      undefined
    );
  }
  try {
    // A lineage moved to Recently deleted since it was resolved has no
    // descriptor left. Taking its lock recreated the directory; fail the
    // launch and clean up rather than leave a half-trashed lineage behind.
    if (!(await repository.tryReadDescriptor(workspaceRoot, workflowKey))) {
      throw new ChildLineageDeletedError(workflowKey);
    }
    await assertLatestRunSettled(workspaceRoot, workflowKey, repository);
  } catch (error) {
    await release();
    if (error instanceof ChildLineageDeletedError) {
      await fs.promises
        .rmdir(WorkflowPaths.lineageDir(workspaceRoot, workflowKey))
        .catch(() => undefined);
    }
    throw error;
  }
  return runRef;
}

/**
 * Take a child lineage's runner lock to continue one of its runs (I7 direct
 * continue, or D6 reattach), before anything in the run changes. Under that
 * lock a newer parent's launch into the lineage is refused, and so is a
 * second continuation of the same run. The continuation is refused here,
 * leaving the run untouched, when another owner holds the lock or when a
 * different run of the lineage is its active latest run (a paused one holds
 * no lock). On a refusal nothing is left held.
 */
export async function claimChildRunForContinuation(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  acquire: () => Promise<void>,
  release: () => Promise<void>,
  repository: WorkflowLineageRepository = new WorkflowLineageRepository()
): Promise<void> {
  // A live owner is refused at once rather than after the acquire's wait.
  const inspection = await readWorkflowLockInspection(
    workspaceRoot,
    workflowKey
  );
  if (isActiveLock(inspection)) {
    throw new ChildLineageBusyError(
      workflowKey,
      inspection.lock.runRef,
      undefined,
      runRef
    );
  }
  try {
    await acquire();
  } catch {
    const holder = await readWorkflowLockInspection(workspaceRoot, workflowKey);
    throw new ChildLineageBusyError(
      workflowKey,
      isActiveLock(holder) ? holder.lock.runRef : undefined,
      undefined,
      runRef
    );
  }
  try {
    // As the start reservation does: taking the lock recreated the directory
    // of a lineage moved to Recently deleted since the run was resolved.
    if (!(await repository.tryReadDescriptor(workspaceRoot, workflowKey))) {
      throw new ChildLineageDeletedError(workflowKey, runRef);
    }
    await assertLatestRunSettled(
      workspaceRoot,
      workflowKey,
      repository,
      runRef
    );
  } catch (error) {
    await release();
    if (error instanceof ChildLineageDeletedError) {
      await fs.promises
        .rmdir(WorkflowPaths.lineageDir(workspaceRoot, workflowKey))
        .catch(() => undefined);
    }
    throw error;
  }
}

/**
 * The refusals {@link claimChildRunForContinuation} would make, checked
 * without taking anything, for a caller that must know before it changes the
 * run (an append before its continue). The claim itself stays authoritative.
 */
export async function assertChildRunContinuable(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  repository: WorkflowLineageRepository = new WorkflowLineageRepository()
): Promise<void> {
  const inspection = await readWorkflowLockInspection(
    workspaceRoot,
    workflowKey
  );
  if (isActiveLock(inspection)) {
    throw new ChildLineageBusyError(
      workflowKey,
      inspection.lock.runRef,
      undefined,
      runRef
    );
  }
  if (!(await repository.tryReadDescriptor(workspaceRoot, workflowKey))) {
    throw new ChildLineageDeletedError(workflowKey, runRef);
  }
  await assertLatestRunSettled(workspaceRoot, workflowKey, repository, runRef);
}

/**
 * A paused run holds no lock, and an interrupted one may have lost it, so
 * the lineage's latest run is read too: any active execution state there
 * still owns the lineage. A continuation passes the run it continues, which
 * may itself be that latest run.
 */
async function assertLatestRunSettled(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  repository: WorkflowLineageRepository,
  continuedRunRef?: RunRef
): Promise<void> {
  const latestRunRef = (
    await repository.tryReadDescriptor(workspaceRoot, workflowKey)
  )?.latestRunRef;
  if (!latestRunRef || latestRunRef === continuedRunRef) return;
  let runFile: WorkingFile;
  try {
    runFile = JSON.parse(
      await fs.promises.readFile(
        WorkflowPaths.runFilePath(workspaceRoot, workflowKey, latestRunRef),
        "utf8"
      )
    ) as WorkingFile;
  } catch {
    return;
  }
  const state = runFile._runtime?.executionState as ExecutionState | undefined;
  if (state !== undefined && ACTIVE_EXECUTION_STATES.has(state)) {
    throw new ChildLineageBusyError(
      workflowKey,
      latestRunRef,
      state,
      continuedRunRef
    );
  }
}
