import { useCallback } from "react";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { sendMessage } from "@messaging/sendMessage";
import { topInlineFrameMode } from "@utils/viewAddress";

type InlineViewAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

export interface EditInNewRun {
  /** Whether the innermost frame is a run-mode frame (the breadcrumb bar offers the button there). */
  runMode: boolean;
  /** Reopen the frame's inline path editable in a new parent run. */
  edit: () => void;
}

/**
 * "Edit in a new run" (design §2.6) for the innermost inline frame, or null
 * when there is nothing to reopen: no frame, an uncommitted one, a draft base
 * (already editable), or a definition-mode frame whose wrapper has not
 * started (not read-only). The host decides whether to reuse an unstarted run
 * or seed a new one, and refuses while the lineage executes.
 */
export function useEditInNewRun(): EditInNewRun | null {
  const address = useUiStore((s) => {
    const top = s.inlineFrames[s.inlineFrames.length - 1];
    const topAddress = top?.address;
    if (
      !top?.committed ||
      topAddress?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
      topAddress.base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN
    ) {
      return null;
    }
    const runMode = topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN;
    return runMode || s.inlineProjectionReadOnly !== null ? topAddress : null;
  });
  const runMode = useUiStore(
    (s) => topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN
  );
  const edit = useCallback(() => {
    if (address) {
      sendMessage(MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN, {
        address: address as InlineViewAddress,
      });
    }
  }, [address]);
  return address ? { runMode, edit } : null;
}
