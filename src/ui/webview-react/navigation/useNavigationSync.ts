/**
 * Mounts the navigation sync layer once near the App root.
 *
 * In the hosted browser it wires up URL ⇄ store History sync
 * ({@link setupBrowserNavigation}); in the VS Code webview it records
 * navigations into the in-memory stack so the in-app back/forward controls work
 * without an address bar. Applying routes is owned by {@link applyRoute};
 * mutations it causes are skipped via {@link isApplyingRoute}.
 */
import { useEffect } from "react";
import { isStandalone } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { useRouteHistoryStore } from "./routeHistoryStore";
import { deriveCurrentRoute } from "./navState";
import { isApplyingRoute, isAwaitingRoute } from "./applyRoute";
import { setupBrowserNavigation } from "./browserNavigation";
import { isSearchStateChange } from "./route";

function recordCurrentRoute(): void {
  if (isApplyingRoute()) return;
  const route = deriveCurrentRoute();
  // A Back/Forward step still reopening an inline chain: the views it passes
  // through are not navigations of their own.
  if (isAwaitingRoute(route)) return;
  const history = useRouteHistoryStore.getState();
  if (history.current && isSearchStateChange(history.current, route)) {
    history.replace(route);
  } else {
    history.record(route);
  }
}

function setupInMemoryRecorder(): () => void {
  recordCurrentRoute();
  const unsubscribers = [
    useUiStore.subscribe(recordCurrentRoute),
    useWorkspaceViewerStore.subscribe(recordCurrentRoute),
  ];
  return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}

export function useNavigationSync(): void {
  useEffect(() => {
    return isStandalone ? setupBrowserNavigation() : setupInMemoryRecorder();
  }, []);
}
