import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import {
  useInlineTestRunStore,
  type OpenedTestRun,
} from "@store/inlineTestRunStore";
import { useUiStore } from "@store/uiStore";

/**
 * The Test run the client opened as a frame, while its run is the view on
 * screen; null once the client moves anywhere else. The single source for
 * "inside an opened Test run": the breadcrumb takes the workflow switcher's
 * place on it.
 */
export function useOpenedTestRun(): OpenedTestRun | null {
  const opened = useInlineTestRunStore((s) => s.opened);
  const viewed = useUiStore((s) => s.displayedViewAddress);
  if (
    !opened ||
    viewed?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
    viewed.workflowKey !== opened.workflowKey ||
    viewed.runRef !== opened.runRef
  ) {
    return null;
  }
  return opened;
}
