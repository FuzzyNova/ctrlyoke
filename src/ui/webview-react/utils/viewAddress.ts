/**
 * Stable client view-address comparison.
 *
 * A `WorkflowViewAddress` is the client's editing/viewing target, and several
 * unrelated layers need to ask "is this message about the address I am looking
 * at?" — the recent-workflows list, route application, and the message handler
 * that decides whether an in-flight run-view switch owns the address. Keeping
 * one implementation here prevents those copies from drifting apart.
 */
import type {
  WorkflowSummary,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  STEP_KEY_FORMAT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { sameViewAddress } from "@root/utils/WorkflowViewAddress";

export function areWorkflowAddressesEqual(
  left: WorkflowViewAddress | null | undefined,
  right: WorkflowViewAddress | null | undefined
): boolean {
  return sameViewAddress(left, right);
}

export type RunViewAddress = Extract<WorkflowViewAddress, { kind: "run" }>;

/**
 * The run address of a live workflow summary, or null while the summary has
 * no run identity yet. Runtime actions target this, never an instance UUID.
 */
export function workflowRunAddress(
  workflow: Pick<WorkflowSummary, "workflowKey" | "runRef">
): RunViewAddress | null {
  return workflow.workflowKey && workflow.runRef
    ? {
        workflowKey: workflow.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: workflow.runRef,
      }
    : null;
}

/** Return the stable record key for a client's addressed workflow view. */
export function workflowViewAddressKey(address: WorkflowViewAddress): string {
  switch (address.kind) {
    case WORKFLOW_VIEW_ADDRESS_KIND.RUN:
      return `${address.workflowKey}:run:${address.runRef}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.INLINE:
      return `${workflowViewAddressKey(address.base)}:inline:${address.inlinePath.join(
        STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR
      )}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.DRAFT:
      return `${address.workflowKey}:draft`;
  }
}
