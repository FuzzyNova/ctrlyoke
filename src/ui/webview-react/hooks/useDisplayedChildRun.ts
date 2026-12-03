import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { ChildRunPath } from "@root/types/SubWorkflowTypes";
import { useUiStore } from "@store/uiStore";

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
