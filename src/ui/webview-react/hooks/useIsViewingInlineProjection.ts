import { INLINE_FRAME_MODES } from "@root/types/DashboardConstants";
import type { InlineProjectionReadOnlyState } from "@root/types/WebviewMessageTypes";
import { useUiStore } from "@store/uiStore";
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
 * on it; the banner shows its reason and the child-run link.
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
