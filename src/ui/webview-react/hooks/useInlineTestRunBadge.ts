import { useCallback } from "react";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { InlineTestRunBadgeRun } from "@root/types/WebviewMessageTypes";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { useUiStore } from "@store/uiStore";

/** What a wrapper row needs to show and act on its Test run badge. */
export interface InlineTestRunBadgeView {
  /** The run the badge opens: the shallowest live or paused test at or below the row. */
  run: InlineTestRunBadgeRun;
  open: () => void;
}

/**
 * The Test run badge of the wrapper row `segment` (a `stepId`, positional key
 * or `finalStep` of the definition on screen), or null when no test is live or
 * paused at or below it. The host pushes the badges to every client viewing
 * the parent; this only reads the ones computed for the view on screen.
 *
 * `rowLabel` is the row's breadcrumb text, used to label the frame the test
 * opens under; levels the client has no label for show as an ellipsis.
 */
export function useInlineTestRunBadge(
  segment: string | undefined,
  rowLabel: string
): InlineTestRunBadgeView | null {
  const viewed = useUiStore((state) => state.displayedViewAddress);
  const run = useInlineTestRunStore((state) => {
    if (!segment) return null;
    if (!viewed || !areWorkflowAddressesEqual(state.badgesAddress, viewed)) {
      return null;
    }
    return (
      state.badges.find((badge) => badge.segment === segment)?.testRuns[0] ??
      null
    );
  });

  const open = useCallback(() => {
    if (!run) return;
    const ui = useUiStore.getState();
    const current = ui.displayedViewAddress;
    if (!current) return;
    // Viewing a projection: its base is the parent and its frames name the way down.
    const inProjection = current.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
    openTestRunAsFrame({
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      base: inProjection ? current.base : current,
      inlinePath: run.inlinePath,
      frameLabels: [
        ...(inProjection ? ui.inlineFrames.map((frame) => frame.label) : []),
        rowLabel,
      ],
      crumbLabel: run.crumbLabel,
    });
  }, [run, rowLabel]);

  return run ? { run, open } : null;
}
