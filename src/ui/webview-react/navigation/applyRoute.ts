/**
 * Applies a Route to the live stores — the inbound half of navigation.
 *
 * Used by the back/forward controls (and, in a later step, by browser popstate
 * handling) to move the app to a previously visited location. Workflow switches
 * round-trip through the extension/host via postMessage; workspace-viewer state
 * is driven through the existing store actions (the explorer consumes the
 * `pendingNavigation` it sets).
 *
 * While a route is being applied, `isApplyingRoute()` returns true so the
 * navigation recorder ignores the resulting store mutations — a back/forward
 * step must not push a brand-new history entry.
 */
import { MESSAGE_TYPES } from "@/types/messages";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import { inlinePathKey, parseInlinePathKey } from "@root/utils/InlinePath";
import { openLanguageReferences } from "@utils/languageReferences";
import {
  WORKFLOW_VIEW_ADDRESS_KIND,
  WORKSPACE_SEARCH_SCOPES,
  WORKSPACE_VIEWER_TABS,
} from "@root/types/DashboardConstants";
import type { Route } from "./route";

interface PostMessageApi {
  postMessage: (message: unknown) => void;
}

let applying = false;

/** True while {@link applyRoute} is mutating stores; gates the nav recorder. */
export function isApplyingRoute(): boolean {
  return applying;
}

export function applyRoute(route: Route, vscode: PostMessageApi): void {
  applying = true;
  try {
    applyWorkflow(route, vscode);
    applyViewer(route);
  } finally {
    applying = false;
  }
}

/**
 * How many inline frames to keep when `route` names an ancestor of the chain
 * the client has open, so history Back can pop frames (keeping their undo
 * stash) instead of reloading the base. Null when the route is not on the
 * open chain, or when it names the chain's own end.
 */
export function inlineCloseDepth(route: Route): number | null {
  const displayed = useUiStore.getState().displayedViewAddress;
  const target = route.workflow;
  if (
    !target ||
    displayed?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
    !areWorkflowAddressesEqual(target, displayed.base)
  ) {
    return null;
  }
  const wanted = route.inline ? parseInlinePathKey(route.inline) : [];
  if (
    wanted.length >= displayed.inlinePath.length ||
    wanted.some((segment, index) => segment !== displayed.inlinePath[index])
  ) {
    return null;
  }
  return wanted.length;
}

/**
 * True when applying `route` leaves the client exactly on it: its address, and
 * its chain. A history entry that names a chain the client does not have open
 * cannot be reached without reopening frames, which history does not do.
 */
export function routeInlineReachable(route: Route): boolean {
  if (!route.inline) return true;
  const displayed = useUiStore.getState().displayedViewAddress;
  return (
    displayed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
    areWorkflowAddressesEqual(route.workflow, displayed.base) &&
    inlinePathKey(displayed.inlinePath) === route.inline
  );
}

function applyWorkflow(route: Route, vscode: PostMessageApi): void {
  const target = route.workflow;
  if (!target) return;

  const ui = useUiStore.getState();
  const closeTo = inlineCloseDepth(route);
  if (closeTo !== null) {
    vscode.postMessage({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: closeTo,
    });
    return;
  }
  const displayed = ui.displayedViewAddress;
  // The base the client is already inside (or already on) needs no reload; a
  // chain it does not have open is not reopened, so the base shows.
  const onTarget =
    displayed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? route.inline && routeInlineReachable(route)
      : areWorkflowAddressesEqual(target, displayed);
  if (onTarget) return;

  // Optimistically record the address so a response for an older browser
  // history entry cannot overwrite this navigation while storage is loading.
  const requestId = ui.requestRunViewLoad(
    target,
    ui.runSummaries,
    ui.executionRunRef ?? undefined
  );
  vscode.postMessage({
    type: MESSAGE_TYPES.LOAD_RUN_VIEW,
    address: target,
    requestId,
  });
}

function applyViewer(route: Route): void {
  const wv = useWorkspaceViewerStore.getState();

  if (!route.viewer) {
    if (wv.isOpen) wv.close();
    return;
  }

  if (route.viewer === WORKSPACE_VIEWER_TABS.EXPLORER) {
    if (route.file) {
      wv.openToFile(route.file, route.lines?.[0], route.lines?.[1]);
    } else {
      wv.clearFile();
      wv.openToDirectory(route.dir ?? "");
    }
    applyReferences(route);
    return;
  }

  if (route.viewer === WORKSPACE_VIEWER_TABS.SEARCH) {
    if (!wv.isOpen) wv.open();
    wv.setSearchQuery(route.searchQuery ?? "");
    wv.setSearchScope(route.searchScope ?? WORKSPACE_SEARCH_SCOPES.BOTH);
    wv.setSearchIncludeGitIgnored(route.searchIncludeGitIgnored ?? false);
    wv.setSelectedRepoId(route.searchRepo ?? null);
    wv.setActiveTab(WORKSPACE_VIEWER_TABS.SEARCH);
    return;
  }

  // sourceControl
  if (route.ref) {
    // openToGitRef opens the viewer on the SCM tab and fetches the ref diff.
    void wv.openToGitRef(route.ref);
  } else if (route.file) {
    // openToDiff sets pendingDiff; the SCM pane reloads the diff content.
    wv.openToDiff(route.file);
  } else {
    if (!wv.isOpen) wv.open();
    wv.setActiveTab(WORKSPACE_VIEWER_TABS.SOURCE_CONTROL);
    wv.clearDiff();
  }
}

/**
 * A route's selected reference is its file plus the line range; without one
 * (`lines` absent, or a file the references view did not navigate to) the
 * references view is shown unselected, which on mobile opens its panel.
 */
function applyReferences(route: Route): void {
  if (!route.references) {
    useWorkspaceViewerStore.getState().clearLanguageReferences();
    return;
  }
  const selected =
    route.file && route.lines
      ? { path: route.file, line: route.lines[0] }
      : null;
  void openLanguageReferences(route.references, selected);
}
