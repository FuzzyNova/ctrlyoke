import {
  isSubWorkflowStep,
  type SubWorkflowRuntimeMetadata,
} from "@root/types/CtrlYokeTypes";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import type { OutputExecutionTarget } from "@root/types/OutputHistoryTypes";
import { useWorkflowStore } from "@store/workflowStore";

/**
 * What a live push tells the dashboard about a workflow step's child run.
 * `startedAt` and `completedAt` are fallbacks: a value the step already holds
 * (from a reloaded run view) is the host's own and wins.
 */
export interface SubWorkflowRuntimePatch extends Pick<
  SubWorkflowRuntimeMetadata,
  "childWorkflowKey" | "childRunRef"
> {
  startedAt?: number;
  completedAt?: number;
}

/**
 * Merge a workflow step's child identity and times into its `_runtime`, for a
 * queue step or the finalStep alike. These otherwise reach `_runtime` only
 * when a run view reloads from the working file, and the step editor's card
 * reads them to offer the child run instead of Edit. A runtime echo is not a
 * user edit, so it stays out of undo history.
 */
export function mergeSubWorkflowRuntime(
  target: OutputExecutionTarget,
  patch: SubWorkflowRuntimePatch
): void {
  const store = useWorkflowStore.getState();
  const step =
    target.kind === FINAL_STEP_PHASES.QUEUE
      ? store.steps[target.stepIndex]
      : store.finalStep;
  if (!step || !isSubWorkflowStep(step)) return;
  const runtime = step._runtime;
  const merged = {
    ...runtime,
    ...(patch.childWorkflowKey !== undefined
      ? { childWorkflowKey: patch.childWorkflowKey }
      : {}),
    ...(patch.childRunRef !== undefined
      ? { childRunRef: patch.childRunRef }
      : {}),
    ...(patch.startedAt !== undefined
      ? { startedAt: runtime?.startedAt ?? patch.startedAt }
      : {}),
    ...(patch.completedAt !== undefined
      ? { completedAt: runtime?.completedAt ?? patch.completedAt }
      : {}),
  };
  const temporal = useWorkflowStore.temporal.getState();
  temporal.pause();
  if (target.kind === FINAL_STEP_PHASES.QUEUE) {
    store.updatePrompt(target.stepIndex, { _runtime: merged });
  } else {
    store.setFinalStep({ ...step, _runtime: merged });
  }
  temporal.resume();
}
