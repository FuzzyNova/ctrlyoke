import { useMemo } from "react";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import {
  useInlineTestRunStore,
  type OpenedTestRun,
} from "@store/inlineTestRunStore";
import { useUiStore } from "@store/uiStore";

/**
 * The Test run the client opened as a frame, while a run of its lineage is the
 * view on screen; null once the client moves anywhere else. The single source
 * for "inside an opened Test run": the breadcrumb takes the workflow
 * switcher's place on it.
 *
 * A Test run lineage belongs to exactly one inline path (`testRunLineages`),
 * so any run of it is a Test run of the same tested workflow: re-running, or
 * picking another run from the run list, keeps the trail. The result names the
 * run on screen; `crumbLabel` is kept only while that is still the run opened.
 */
export function useOpenedTestRun(): OpenedTestRun | null {
  const opened = useInlineTestRunStore((s) => s.opened);
  const viewed = useUiStore((s) => s.displayedViewAddress);
  const viewedRunRef =
    opened &&
    viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
    viewed.workflowKey === opened.workflowKey
      ? viewed.runRef
      : null;
  return useMemo(() => {
    if (!opened || viewedRunRef === null) return null;
    if (viewedRunRef === opened.runRef) return opened;
    const { crumbLabel: _openedRunLabel, ...trail } = opened;
    return { ...trail, runRef: viewedRunRef };
  }, [opened, viewedRunRef]);
}
