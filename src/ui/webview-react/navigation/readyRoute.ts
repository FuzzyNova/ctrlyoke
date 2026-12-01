import { isStandalone } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { parseRoute, routeViewAddress } from "./route";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";

export function getReadyPreferredViewAddress():
  WorkflowViewAddress | undefined {
  if (isStandalone) {
    return routeViewAddress(parseRoute(window.location.search));
  }

  return useUiStore.getState().displayedViewAddress ?? undefined;
}
