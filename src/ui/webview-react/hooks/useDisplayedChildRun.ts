import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import { useUiStore } from "@store/uiStore";

/**
 * The run on screen when it is a sub-workflow's child run (it has a
 * `parentRun`), else null. The single source for "viewing a child run": the
 * breadcrumb bar shows its ancestors and the header's Run slot becomes Test
 * run on it.
 */
export function useDisplayedChildRun(): RunSummary | null {
  return useUiStore((s) => {
    const viewed = s.displayedViewAddress;
    if (viewed?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return null;
    const summary = s.runSummaries.find(
      (candidate) =>
        candidate.workflowKey === viewed.workflowKey &&
        candidate.runRef === viewed.runRef
    );
    return summary?.parentRun ? summary : null;
  });
}
