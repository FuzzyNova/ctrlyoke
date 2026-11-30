import type { WorkflowAttemptTarget } from "../types/CtrlYokeTypes";
import { FINAL_STEP_PHASES } from "../types/DashboardConstants";
import type { ParentLaunchScope } from "../types/SubWorkflowTypes";

/** The parent state a launch is judged against, read at dispatch. */
export interface ParentLaunchSnapshot {
  readonly target: WorkflowAttemptTarget;
  /**
   * The step's group start boundary: its own index for a sequential step,
   * the group's `startIndex` for a parallel member. The runtime's admission
   * boundary, so an ad-hoc promoted group is handled like any other.
   */
  readonly groupStartBoundary: number;
  /** Steps in the parent's queue at dispatch. */
  readonly queueLength: number;
  /** Final-step passes the parent had completed at dispatch (queue launches). */
  readonly completedFinalStepPasses: number;
  readonly timelineCutoff: number;
  readonly definitionRevision: number;
}

/**
 * What the parent's launching step could see (I9), from the dispatch-time
 * snapshot. Pure so the boundary rules are testable without a run.
 */
export function computeParentLaunchScope(
  snapshot: ParentLaunchSnapshot
): ParentLaunchScope {
  const { target } = snapshot;
  const visibility =
    target.kind === FINAL_STEP_PHASES.QUEUE
      ? {
          queueBoundary: snapshot.groupStartBoundary,
          finalStepPassesVisible: snapshot.completedFinalStepPasses,
        }
      : {
          // The queue phase has finished; only passes before this one count.
          queueBoundary: snapshot.queueLength,
          finalStepPassesVisible: target.loopIndex,
        };
  return {
    ...visibility,
    timelineCutoff: snapshot.timelineCutoff,
    definitionRevision: snapshot.definitionRevision,
  };
}
