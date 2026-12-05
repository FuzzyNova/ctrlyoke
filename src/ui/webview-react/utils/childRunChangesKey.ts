import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { RunAddress } from "@root/types/SubWorkflowTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

/**
 * Stable key of a child attempt, for `uiStore.childChangeHistories`. Kept free
 * of store and projection imports so the store can prune by it.
 */
export function childRunChangesKey(run: RunAddress): string {
  return JSON.stringify([
    run.workflowKey,
    run.runRef,
    (run.child ?? []).map((entry) => [entry.segment, entry.attempt]),
  ]);
}

/** The top-level run a view address belongs to, or undefined for a draft. */
export function rootRunOfViewAddress(
  address: WorkflowViewAddress | null | undefined
): Pick<RunAddress, "workflowKey" | "runRef"> | undefined {
  const lineage =
    address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? address.base
      : address;
  return lineage?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
    ? { workflowKey: lineage.workflowKey, runRef: lineage.runRef }
    : undefined;
}

/** Whether a `childRunChangesKey` names a run of the tree rooted at `root`. */
export function isChildRunChangesKeyUnder(
  key: string,
  root: Pick<RunAddress, "workflowKey" | "runRef">
): boolean {
  try {
    const [workflowKey, runRef] = JSON.parse(key) as unknown[];
    return workflowKey === root.workflowKey && runRef === root.runRef;
  } catch {
    return false;
  }
}
