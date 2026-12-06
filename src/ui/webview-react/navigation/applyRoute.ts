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
import { openInlineAddress } from "@utils/inlineAddressNavigation";
import type { InlinePath } from "@root/types/CtrlYokeTypes";
import { routeViewAddress, type Route } from "./route";
import { deriveCurrentRoute } from "./navState";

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
 * True when the client already shows `route`'s chain: its base, with exactly
 * that chain open. Any other chain is reopened through the host.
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

/**
 * A history step the host carries out over several replies (reopening an
 * inline chain: the base loads, then each frame opens), with the route the
 * client left. The recorder holds while the view passes through the states in
 * between, so they do not become entries of their own and clear Forward.
 */
interface AwaitedNavigation {
  target: Route;
  from: Route;
}

let awaited: AwaitedNavigation | null = null;

function inlineSegments(route: Route): InlinePath {
  return route.inline ? parseInlinePathKey(route.inline) : [];
}

function isInlinePrefix(path: InlinePath, of: InlinePath): boolean {
  return (
    path.length <= of.length &&
    path.every((segment, index) => segment === of[index])
  );
}

/** True when `current` is a state the awaited step passes through, from where it began toward its target. */
function isOnTheWay(current: Route, step: AwaitedNavigation): boolean {
  // A switch can drop the address before the base's view arrives.
  if (!current.workflow) return true;
  const path = inlineSegments(current);
  return [step.target, step.from].some(
    (end) =>
      areWorkflowAddressesEqual(current.workflow, end.workflow) &&
      isInlinePrefix(path, inlineSegments(end))
  );
}

/**
 * Whether the recorder should skip `current`: a history step is still being
 * carried out and `current` is a state on its way. Reaching the target, or
 * any other view (the user went elsewhere, or the step stopped short), ends
 * the wait.
 */
export function isAwaitingRoute(current: Route): boolean {
  const step = awaited;
  if (!step) return false;
  if (
    areWorkflowAddressesEqual(current.workflow, step.target.workflow) &&
    current.inline === step.target.inline
  ) {
    awaited = null;
    return false;
  }
  if (isOnTheWay(current, step)) return true;
  awaited = null;
  return false;
}

/** Test-only: forget a step still being carried out. */
export function resetAwaitedRouteForTests(): void {
  awaited = null;
}

function applyWorkflow(route: Route, vscode: PostMessageApi): void {
  awaited = null;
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
  if (route.inline) {
    if (routeInlineReachable(route)) return;
    // A chain the client does not have open (Forward into a child, or Back to
    // a child from another workflow): the host loads its base when needed and
    // reopens every level.
    const address = routeViewAddress(route);
    if (address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) return;
    awaited = { target: route, from: deriveCurrentRoute() };
    openInlineAddress(vscode, address);
    return;
  }
  // The base the client is already on needs no reload.
  if (
    displayed?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
    areWorkflowAddressesEqual(target, displayed)
  ) {
    return;
  }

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
