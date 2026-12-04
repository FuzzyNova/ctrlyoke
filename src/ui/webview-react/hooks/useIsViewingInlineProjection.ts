import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { InlineProjectionReadOnlyState } from "@root/types/WebviewMessageTypes";
import { useUiStore } from "@store/uiStore";
import { isWorkflowRunning } from "@utils/status";
import { topInlineFrameMode } from "@utils/viewAddress";

/**
 * True while this client has an inline-projection frame open (design §4). The
 * single source for "inside a projection": every control whose message the
 * host's `INLINE_PROJECTION_MESSAGE_POLICY` refuses (Run, Save, Schedule,
 * New, history actions…) hides on it. The host enforces the same rule; this
 * only keeps the dashboard from offering what would be refused.
 */
export function useIsViewingInlineProjection(): boolean {
  return useUiStore((s) => s.inlineFrames.length > 0);
}

/**
 * Why the open projection cannot be edited (its wrapper step has started), or
 * null when it can — or when no projection is open. Editing controls disable
 * on it; the banner shows its reason.
 */
export function useInlineProjectionReadOnly(): InlineProjectionReadOnlyState | null {
  return useUiStore((s) =>
    s.inlineFrames.length > 0 ? s.inlineProjectionReadOnly : null
  );
}

/** Whether the open projection is read-only, as a flag for controls that only need to disable. */
export function useIsInlineProjectionReadOnly(): boolean {
  return useInlineProjectionReadOnly() !== null;
}

/**
 * True while the innermost inline frame shows a child run (run mode, design
 * §2.1). Everything that edits, runs or continues stays behind the projection
 * gate; run mode additionally hides the definition editing surface and
 * disables the follow-up composer (§2.4).
 */
export function useIsViewingRunModeFrame(): boolean {
  return useUiStore((s) => topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN);
}

/**
 * True while the innermost frame shows a joined child run the host lets this
 * client edit (phase 4 design §8.3): a run-mode frame the host did not mark
 * read-only. Its executed steps stay locked (`getStepCapabilities`), its
 * pending steps edit, drag and delete as in a finished top-level run, and the
 * follow-up composer works. The host's per-frame read-only state is the whole
 * answer; a file child's frame carries it and so stays read-only.
 */
export function useIsEditableRunModeFrame(): boolean {
  return useUiStore(
    (s) =>
      topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN &&
      s.inlineProjectionReadOnly === null
  );
}

/** True while the innermost frame shows a child run the host keeps read-only (a file child, or below one). */
export function useIsReadOnlyRunModeFrame(): boolean {
  return useUiStore(
    (s) =>
      topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN &&
      s.inlineProjectionReadOnly !== null
  );
}

/**
 * Whether the root run the open frames hang from is executing, in this or
 * another process (`RUNNING`/`PAUSING`, or an external owner). The host
 * refuses to continue a joined child then (design §7.2), so the composer's
 * Run and the header's Continue disable; queueing stays open. Read from
 * `loadedWorkflows`, the live mirror, never from the frozen run summaries.
 */
export function useIsRootRunExecuting(): boolean {
  return useUiStore((s) => {
    const base = s.inlineProjectionBase;
    if (!base || base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return false;
    return s.loadedWorkflows.some(
      (workflow) =>
        workflow.workflowKey === base.workflowKey &&
        workflow.runRef === base.runRef &&
        (workflow.externalOwner !== undefined ||
          isWorkflowRunning(workflow.executionState))
    );
  });
}
