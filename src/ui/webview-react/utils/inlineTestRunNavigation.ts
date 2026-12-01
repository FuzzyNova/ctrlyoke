/**
 * Opening a Test run as a frame, and getting back from it.
 *
 * A Test run is an ordinary run of its own lineage, so opening one is a normal
 * `LOAD_RUN_VIEW`, which the host answers by clearing the client's inline
 * frames. The breadcrumb the user sees (`Parent › Step 3 › Test run #2`) is the
 * client's own trail ({@link OpenedTestRun}). Going back is the reverse: load
 * the parent, then reopen the tested inline workflow one frame at a time, each
 * step waiting for the host to publish the frame before asking for the next.
 */
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlinePath,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import {
  testRunViewAddress,
  useInlineTestRunStore,
  type OpenedTestRun,
} from "@store/inlineTestRunStore";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";

/** The frames still to reopen after the parent loads. */
interface PendingReopen {
  base: WorkflowLineageViewAddress;
  segments: InlinePath;
  /** The depth a reopen request was last sent for, so one view does not send twice. */
  requestedAtDepth: number | null;
}

let pendingReopen: PendingReopen | null = null;
let unsubscribe: (() => void) | null = null;

function reopenNextFrame(): void {
  const pending = pendingReopen;
  if (!pending) return;
  const ui = useUiStore.getState();
  if (ui.pendingRunViewRequestId !== null) return;
  const depth = ui.inlineFrames.length;
  if (depth >= pending.segments.length) {
    pendingReopen = null;
    return;
  }
  // Navigation shows its target at once; `appliedViewAddress` follows only when
  // the view has loaded, which is when a frame can open from it.
  const current: WorkflowViewAddress | null = ui.appliedViewAddress;
  // The parent must be loaded before the first frame can open from it.
  if (depth === 0 && !areWorkflowAddressesEqual(current, pending.base)) return;
  if (pending.requestedAtDepth === depth) return;
  pending.requestedAtDepth = depth;
  getVsCodeApi().postMessage({
    type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
    from: current,
    segment: pending.segments[depth],
  });
}

function ensureSubscribed(): void {
  if (unsubscribe) return;
  unsubscribe = useUiStore.subscribe((ui) => {
    if (!pendingReopen) return;
    const displayed = ui.displayedViewAddress;
    const base =
      displayed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ? displayed.base
        : displayed;
    if (!areWorkflowAddressesEqual(base, pendingReopen.base)) {
      pendingReopen = null;
      return;
    }
    reopenNextFrame();
  });
}

/** Open `run` (a Test run) as a frame with `trail` as its breadcrumb. */
export function openTestRunAsFrame(opened: OpenedTestRun): void {
  pendingReopen = null;
  useInlineTestRunStore.getState().setOpened(opened);
  navigateToWorkflowAddress(getVsCodeApi(), testRunViewAddress(opened));
}

/**
 * Leave the opened Test run for the tested workflow's `toDepth`-th level:
 * 0 is the parent, `n` reopens the first `n` frames of its path.
 */
export function returnFromTestRun(
  opened: OpenedTestRun,
  toDepth: number
): void {
  const segments = opened.inlinePath.slice(0, toDepth);
  useInlineTestRunStore.getState().setOpened(null);
  pendingReopen =
    segments.length > 0
      ? { base: opened.base, segments, requestedAtDepth: null }
      : null;
  ensureSubscribed();
  navigateToWorkflowAddress(getVsCodeApi(), opened.base);
  // Already on the parent (nothing to load): start reopening now.
  reopenNextFrame();
}

/** Test-only: forget a half-finished return. */
export function resetInlineTestRunNavigationForTests(): void {
  pendingReopen = null;
  unsubscribe?.();
  unsubscribe = null;
}
