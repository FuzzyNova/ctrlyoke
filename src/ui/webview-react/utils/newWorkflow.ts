import { useUiStore } from "../store/uiStore";
import { MESSAGE_TYPES } from "../types/messages";
import { runAfterLeavingInlineProjection } from "./inlineProjectionExit";

interface MessageTarget {
  postMessage: (message: unknown) => void;
}

/**
 * Start a blank workflow from a user gesture (the New button, Ctrl+N, the
 * workflow dropdown's New row).
 *
 * The naming request is made before the message is posted and synchronously
 * within the gesture, so `WorkflowSwitcher` focuses its name input while the
 * tap is still being handled. Focusing only once the backend's new-workflow
 * snapshot arrives works on desktop but not on iOS, which raises the
 * on-screen keyboard only for a focus() made inside a user gesture.
 *
 * Non-gesture callers (startup's auto-created blank workflow) post
 * CLEAR_WORKFLOW directly; `WorkflowSwitcher` still enters naming when the
 * blank workflow arrives.
 *
 * Inside an inline workflow the client returns to the root workflow first,
 * and only then asks for naming: naming started earlier would take the root's
 * reload for the new workflow and rename it. (The iOS keyboard then needs a
 * second tap there.)
 */
export function startNewBlankWorkflow(target: MessageTarget): void {
  runAfterLeavingInlineProjection(() => {
    useUiStore.getState().requestNewWorkflowNaming();
    target.postMessage({ type: MESSAGE_TYPES.CLEAR_WORKFLOW });
  });
}
