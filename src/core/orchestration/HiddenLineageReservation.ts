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
 * A Test run's launch (I4) found its hidden test lineage still owned by an
 * older run: one executing, paused, or holding the runner lock for a retained
 * terminal. The launch is refused; nothing in the lineage is changed.
 */
export class HiddenLineageBusyError extends Error {
  constructor(
    readonly workflowKey: WorkflowKey,
    readonly runRef: RunRef | undefined,
    /** The older run's execution state, or undefined for a held lock. */
    readonly executionState: ExecutionState | undefined
  ) {
    super(hiddenLineageBusyMessage(workflowKey, runRef, executionState));
    this.name = "HiddenLineageBusyError";
  }
}

/** The test lineage was moved to Recently deleted before its launch reserved it. */
export class HiddenLineageDeletedError extends Error {
  constructor(readonly workflowKey: WorkflowKey) {
    super(
      `This step's child workflow ${workflowKey} was deleted while the step was starting. Run the step again.`
    );
    this.name = "HiddenLineageDeletedError";
  }
}

export function hiddenLineageBusyMessage(
  workflowKey: WorkflowKey,
  runRef: RunRef | undefined,
  executionState: ExecutionState | undefined
): string {
  const run = runRef ? `run ${runRef}` : "an earlier run";
  const why =
    executionState === undefined
      ? "still holds its runner lock"
      : `is still ${executionState}`;
  return (
    `This step's child workflow ${workflowKey} cannot start a new run: ` +
    `${run} ${why}. Stop or finish that run first.`
  );
}

/**
 * Take a test lineage's start reservation: its runner lock, under a RunRef
 * minted now for the run the launch will promote. Under that lock no other
 * run of the lineage can start, so the check that the latest run is settled
 * holds until the new run is published. Returns the reserved RunRef; on a
 * refusal nothing is left held.
 */
export async function reserveTestLineage(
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
    throw new HiddenLineageBusyError(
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
    throw new HiddenLineageBusyError(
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
      throw new HiddenLineageDeletedError(workflowKey);
    }
    await assertLatestRunSettled(workspaceRoot, workflowKey, repository);
  } catch (error) {
    await release();
    if (error instanceof HiddenLineageDeletedError) {
      await fs.promises
        .rmdir(WorkflowPaths.lineageDir(workspaceRoot, workflowKey))
        .catch(() => undefined);
    }
    throw error;
  }
  return runRef;
}

/**
 * A paused run holds no lock, and an interrupted one may have lost it, so
 * the lineage's latest run is read too: any active execution state there
 * still owns the lineage.
 */
async function assertLatestRunSettled(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  repository: WorkflowLineageRepository
): Promise<void> {
  const latestRunRef = (
    await repository.tryReadDescriptor(workspaceRoot, workflowKey)
  )?.latestRunRef;
  if (!latestRunRef) return;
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
    throw new HiddenLineageBusyError(workflowKey, latestRunRef, state);
  }
}
