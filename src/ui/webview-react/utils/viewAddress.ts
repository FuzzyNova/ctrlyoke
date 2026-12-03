import { childRunLevelsKey } from "@root/utils/ChildRunSelector";
import { inlinePathKey } from "@root/utils/InlinePath";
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
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import { childPathKey, sameViewAddress } from "@root/utils/WorkflowViewAddress";

export function areWorkflowAddressesEqual(
  left: WorkflowViewAddress | null | undefined,
  right: WorkflowViewAddress | null | undefined
): boolean {
  return sameViewAddress(left, right);
}

/**
 * What Save writes for the view on screen: the view itself, or, inside an
 * inline workflow, the workflow it belongs to (every inline edit is already
 * committed there; an inline workflow has no file of its own).
 */
export function saveTargetAddress(
  displayed: WorkflowViewAddress | null
): WorkflowViewAddress | null {
  return displayed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ? displayed.base
    : displayed;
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
      return address.child?.length
        ? `${address.workflowKey}:run:${address.runRef}:child:${childPathKey(address.child)}`
        : `${address.workflowKey}:run:${address.runRef}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.INLINE:
      return `${workflowViewAddressKey(address.base)}:inline:${inlinePathKey(address.inlinePath)}${childRunLevelsKey(address.levels) ? `:levels:${childRunLevelsKey(address.levels)}` : ""}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.DRAFT:
      return `${address.workflowKey}:draft`;
  }
}
