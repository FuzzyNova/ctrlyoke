import {
  getFinalStepPassCount,
  type WorkflowAttemptTarget,
  type WorkingFile,
} from "../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  STEP_KEY_FORMAT,
} from "../types/DashboardConstants";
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

/** What a Test run needs of its parent run to say what the wrapper could see. */
export interface ReferenceParentSnapshot {
  /** The parent run's working file as read from disk. */
  readonly definition: Pick<
    WorkingFile,
    "steps" | "parallelGroups" | "_runtime"
  >;
  /** Level-1 path segment: the wrapper's carried `stepId`, or `finalStep`. */
  readonly segment: string;
  /** The parent run's manifest `nextSequence` now. */
  readonly nextSequence: number;
  /** The parent run's definition revision now. */
  readonly definitionRevision: number;
}

/**
 * What the wrapper's step could see of its parent run, for a Test run (I9 on
 * I4): the same {@link computeParentLaunchScope} a real launch uses, over the
 * run as it stands at test launch. `undefined` when the run has no boundary
 * for the wrapper: the step is gone, or it is a `finalStep` wrapper and no
 * final-step pass is under way.
 */
export function computeReferenceParentScope(
  snapshot: ReferenceParentSnapshot
): ParentLaunchScope | undefined {
  const { definition, segment } = snapshot;
  const steps = definition.steps ?? [];
  const finalStepRuntime = definition._runtime?.finalStep;
  let target: WorkflowAttemptTarget;
  let groupStartBoundary: number;
  if (segment === STEP_KEY_FORMAT.FINAL_STEP) {
    if (finalStepRuntime?.phase !== FINAL_STEP_PHASES.FINAL_STEP) {
      return undefined;
    }
    target = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: finalStepRuntime.loopCount,
    };
    groupStartBoundary = steps.length;
  } else {
    const stepIndex = steps.findIndex(
      (step) => step._runtime?.stepId === segment
    );
    if (stepIndex < 0) return undefined;
    target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex };
    groupStartBoundary =
      definition.parallelGroups?.find(
        (group) => stepIndex >= group.startIndex && stepIndex <= group.endIndex
      )?.startIndex ?? stepIndex;
  }
  return computeParentLaunchScope({
    target,
    groupStartBoundary,
    queueLength: steps.length,
    completedFinalStepPasses: getFinalStepPassCount(finalStepRuntime),
    timelineCutoff: snapshot.nextSequence - 1,
    definitionRevision: snapshot.definitionRevision,
  });
}
