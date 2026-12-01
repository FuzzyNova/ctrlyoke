import {
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type FinalStepPhase,
  type StepStatus,
} from "../types/DashboardConstants";
import type {
  SubWorkflowRuntimeMetadata,
  WorkflowAttemptTarget,
} from "../types/CtrlYokeTypes";
import type { IDashboardSink } from "../types/IDashboardSink";

/** The sink methods that carry a step's runtime facts to the dashboard. */
type ChildLaunchSink = Pick<
  IDashboardSink,
  "updateStepStatus" | "updateFinalStepStatus"
>;

/** What the dashboard needs of a finalStep's runtime to repeat its status. */
interface FinalStepRuntimeSnapshot {
  status?: StepStatus;
  loopCount: number;
  phase: FinalStepPhase;
}

/**
 * Tell the dashboard which child run a workflow step has just launched, so
 * the step's card can offer the running child before it settles. The host
 * records the identity in the step's `_runtime`; a live dashboard otherwise
 * only learns it from the settled event. A queue step carries it on a status
 * push (the dashboard merges `details` into `_runtime`); a finalStep repeats
 * its current status with the same details.
 */
export function announceSubWorkflowChildLaunch(
  sink: ChildLaunchSink | undefined,
  target: WorkflowAttemptTarget,
  identity: Required<
    Pick<SubWorkflowRuntimeMetadata, "childWorkflowKey" | "childRunRef">
  >,
  finalStepRuntime: FinalStepRuntimeSnapshot | undefined
): void {
  if (!sink) return;
  if (target.kind === FINAL_STEP_PHASES.QUEUE) {
    sink.updateStepStatus(
      target.stepIndex,
      { state: STEP_STATUS.RUNNING },
      {
        ...identity,
      }
    );
    return;
  }
  sink.updateFinalStepStatus(
    finalStepRuntime?.status ?? STEP_STATUS.RUNNING,
    finalStepRuntime?.loopCount ?? 0,
    finalStepRuntime?.phase ?? FINAL_STEP_PHASES.FINAL_STEP,
    undefined,
    { ...identity }
  );
}
