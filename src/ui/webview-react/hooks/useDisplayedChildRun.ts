import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { ChildRunPath } from "@root/types/SubWorkflowTypes";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import { useUiStore } from "@store/uiStore";

/**
 * The run on screen when it is a sub-workflow's child run (it has a
 * `parentRun`), else null. The single source for "viewing a legacy child
 * lineage run": the breadcrumb bar shows its ancestors and the header's Run
 * slot becomes Test run on it.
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

/** A RUN view address that names a relocated child run under its root run. */
export type ChildRunViewAddress = Extract<
  WorkflowViewAddress,
  { kind: "run" }
> & { child: ChildRunPath };

/**
 * The interim read-only child-run address on screen, else null. Phase 3
 * replaces this view with the merged inline one.
 */
export function useDisplayedChildRunAddress(): ChildRunViewAddress | null {
  return useUiStore((s) => {
    const viewed = s.displayedViewAddress;
    return viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
      viewed.child?.length
      ? (viewed as ChildRunViewAddress)
      : null;
  });
}

/**
 * Whether the client is on the interim child-run view. Every control whose
 * message the host refuses there (Run, Re-run, Resume, definition edits)
 * hides or disables on it; the host enforces the same rule.
 */
export function useIsViewingChildRun(): boolean {
  return useUiStore(
    (s) =>
      s.displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
      !!s.displayedViewAddress.child?.length
  );
}
