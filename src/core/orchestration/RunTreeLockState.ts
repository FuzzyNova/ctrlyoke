import * as fs from "fs";
import type {
  WorkflowKey,
  WorkflowRunAddress,
  WorkflowRunnerLock,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  WORKFLOW_LOCK_LIVENESS,
  IN_FLIGHT_EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { ChildRunState, RunAddress } from "../../types/SubWorkflowTypes";
import {
  readWorkflowLockInspection,
  executingChildPaths,
} from "../../utils/WorkflowLockInspector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { SUB_WORKFLOW_RUNNING_MESSAGE } from "./ChildRunDirectAction";
import { readJsonIfPresent } from "./ChildRunStateFile";

/** The top-level run whose tree lock a host holds. */
export type RunTreeRoot = Pick<WorkflowRunAddress, "workflowKey" | "runRef">;

/** What a live runner lock on a run tree says is executing (design §7.3). */
export const RUN_TREE_LOCK_STATES = {
  /** No live lock on the lineage. */
  IDLE: "idle",
  /** The lock names another run of the lineage. */
  OTHER_RUN: "otherRun",
  /** The root run itself executes, or holds the lock over an idle run file. */
  ROOT: "root",
  /** Only children execute, under an idle root (a direct continue). */
  CHILDREN: "children",
} as const;
export type RunTreeLockState =
  (typeof RUN_TREE_LOCK_STATES)[keyof typeof RUN_TREE_LOCK_STATES];

async function readRunExecutionState(
  stateRoot: string,
  address: RunAddress
): Promise<{ readable: boolean; state?: ExecutionState }> {
  try {
    // A joined child's state is its `run.json`, not a run file (design §5.2).
    if (address.child) {
      const state = (await readJsonIfPresent(
        WorkflowPaths.childRunStatePath(stateRoot, address)
      ).catch(() => undefined)) as ChildRunState | undefined;
      if (state?.runtime)
        return { readable: true, state: state.runtime.executionState };
      return { readable: false };
    }
    const file = JSON.parse(
      await fs.promises.readFile(
        WorkflowPaths.runStatePath(stateRoot, address),
        "utf8"
      )
    ) as WorkingFile;
    return { readable: true, state: file._runtime?.executionState };
  } catch {
    return { readable: false };
  }
}

/**
 * Whether the run file at `address` shows a step in flight. An owner that has
 * not written a state yet is starting the run, and an unreadable file is
 * mid-write by its owner, so both count.
 */
export async function runFileInFlight(
  stateRoot: string,
  address: RunAddress
): Promise<boolean> {
  const { readable, state } = await readRunExecutionState(stateRoot, address);
  return (
    !readable || state === undefined || IN_FLIGHT_EXECUTION_STATES.has(state)
  );
}

/** Classify a live lock (or none) against the root run it may name. */
export async function classifyRunTreeLock(
  stateRoot: string,
  root: RunTreeRoot,
  lock: WorkflowRunnerLock | undefined
): Promise<RunTreeLockState> {
  if (!lock || lock.workflowKey !== root.workflowKey) {
    return RUN_TREE_LOCK_STATES.IDLE;
  }
  if (lock.runRef !== root.runRef) return RUN_TREE_LOCK_STATES.OTHER_RUN;
  // Callers may pass a child address structurally; classify the root file,
  // never the executing child's own state.
  if (
    await runFileInFlight(stateRoot, {
      workflowKey: root.workflowKey,
      runRef: root.runRef,
    })
  )
    return RUN_TREE_LOCK_STATES.ROOT;
  return executingChildPaths(lock).length
    ? RUN_TREE_LOCK_STATES.CHILDREN
    : RUN_TREE_LOCK_STATES.ROOT;
}

/**
 * Q7 for every new run of a lineage (design §7.2): a live lock held for
 * children continued directly under its idle root is not handed over when
 * they finish a step, so a start that would wait for it is refused with
 * {@link SUB_WORKFLOW_RUNNING_MESSAGE} instead of timing out. Any other
 * holder returns undefined: it may be releasing, so the caller keeps waiting.
 */
export async function subWorkflowHoldsLineageError(
  stateRoot: string,
  holder: WorkflowRunnerLock
): Promise<Error | undefined> {
  const state = await classifyRunTreeLock(
    stateRoot,
    { workflowKey: holder.workflowKey, runRef: holder.runRef },
    holder
  );
  return state === RUN_TREE_LOCK_STATES.CHILDREN
    ? new Error(SUB_WORKFLOW_RUNNING_MESSAGE)
    : undefined;
}

/** Refuse Q7 for a live direct-child holder; CLI may also refuse any live holder. */
export async function assertLineageAvailable(
  stateRoot: string,
  workflowKey: WorkflowKey,
  refuseOtherExecution = false
): Promise<void> {
  const inspection = await readWorkflowLockInspection(stateRoot, workflowKey);
  if (inspection.liveness !== WORKFLOW_LOCK_LIVENESS.ACTIVE) return;
  const refusal = await subWorkflowHoldsLineageError(
    stateRoot,
    inspection.lock
  );
  if (refusal) throw refusal;
  if (refuseOtherExecution)
    throw new Error("Another run in this workflow lineage is executing");
}
