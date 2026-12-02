import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  WORKFLOW_ACTION_FAILURE_REASONS,
  type WorkflowActionFailureReason,
} from "../../types/DashboardConstants";

/**
 * A run view was requested for a run that no longer exists: it was deleted
 * (moved to Recently deleted) or pruned while something still linked to it,
 * such as a sub-workflow step's "Open run →" or a child's "Started by" link.
 * This is an expected outcome, not a failure, and its message is the notice
 * the dashboard shows the user as it is.
 */
export class RunUnavailableError extends Error {
  constructor(
    readonly workflowKey: WorkflowKey,
    readonly runRef: RunRef,
    notice: string
  ) {
    super(notice);
    this.name = "RunUnavailableError";
  }
}

/** The typed reason a `WORKFLOW_ACTION_FAILED` carries for `error`, if any. */
export function workflowActionFailureReason(
  error: unknown
): WorkflowActionFailureReason | undefined {
  return error instanceof RunUnavailableError
    ? WORKFLOW_ACTION_FAILURE_REASONS.RUN_UNAVAILABLE
    : undefined;
}
