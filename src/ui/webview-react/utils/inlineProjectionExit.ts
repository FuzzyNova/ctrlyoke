/**
 * Leaving an open inline projection before an action that belongs to the
 * root workflow or to another workflow (New, Load, Import, switching, a
 * workflow row's favorite/schedule/delete).
 *
 * The host refuses those messages while the client has frames open
 * (`INLINE_PROJECTION_POLICY.LEAVES`), and it routes messages through one
 * serialized queue, so closing the frames and sending the action back to back
 * would race: the client's reload of the root, sent when the frames close,
 * would land after the action and switch the view back. Instead the client
 * closes every frame, waits until the root view has loaded (or, for an
 * unaddressed root, been restored), and only then runs the action.
 */
import {
  MESSAGE_TYPES,
  leavesInlineProjectionFirst,
} from "@root/types/DashboardConstants";
import { isLineageViewAddress } from "@root/utils/WorkflowViewAddress";
import { getVsCodeApi, setOutboundMessageGuard } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import { WebviewLog } from "@utils/logger";

/** Give up on a leave the host never completes (the action is dropped). */
const LEAVE_TIMEOUT_MS = 15000;

interface PendingLeave {
  action: () => void;
  unsubscribe: () => void;
  timer: ReturnType<typeof setTimeout>;
}

let pending: PendingLeave | null = null;

/** The client is back at a loaded root view with no frames and no load in flight. */
function isSettledOutsideProjection(): boolean {
  const ui = useUiStore.getState();
  if (ui.inlineFrames.length > 0 || ui.pendingRunViewRequestId !== null) {
    return false;
  }
  const displayed = ui.displayedViewAddress;
  if (displayed === null) return true;
  return (
    isLineageViewAddress(displayed) &&
    areWorkflowAddressesEqual(ui.appliedViewAddress, displayed)
  );
}

function finish(run: boolean): void {
  const current = pending;
  if (!current) return;
  pending = null;
  current.unsubscribe();
  clearTimeout(current.timer);
  if (!run) return;
  // Deferred so the store update that settled the leave (and anything its
  // handler does after it, such as restoring an unaddressed root) completes
  // before the action starts.
  setTimeout(current.action, 0);
}

/**
 * Run `action` once the client is outside any inline projection: at once
 * when no frame is open, otherwise after returning to the root workflow. A
 * second request while one is waiting replaces its action.
 */
export function runAfterLeavingInlineProjection(action: () => void): void {
  if (useUiStore.getState().inlineFrames.length === 0 && !pending) {
    action();
    return;
  }
  if (pending) {
    pending.action = action;
    return;
  }
  const unsubscribe = useUiStore.subscribe(() => {
    if (isSettledOutsideProjection()) finish(true);
  });
  const timer = setTimeout(() => {
    WebviewLog.warn(
      "[inlineProjectionExit] the root workflow did not load; the action was dropped"
    );
    finish(false);
  }, LEAVE_TIMEOUT_MS);
  pending = { action, unsubscribe, timer };
  getVsCodeApi().postMessage({
    type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
    toDepth: 0,
  });
}

/**
 * Hold back every outbound message the host would refuse inside a projection
 * but accepts from the root (`leavesInlineProjectionFirst`) until the client
 * has left. Installed once at startup.
 */
export function installInlineProjectionExitGuard(): void {
  setOutboundMessageGuard((message, send) => {
    if (useUiStore.getState().inlineFrames.length === 0 && !pending) {
      return false;
    }
    if (!leavesInlineProjectionFirst(message)) return false;
    runAfterLeavingInlineProjection(() => send(message));
    return true;
  });
}

/** Test hook: drop any waiting leave. */
export function resetInlineProjectionExitForTests(): void {
  finish(false);
}
