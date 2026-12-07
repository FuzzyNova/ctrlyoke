import { useCallback } from "react";
import { sendMessage } from "@messaging/sendMessage";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "../types/messages";
import {
  INSERT_STEP_SOURCES,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import { buildEmptyStep, type NewStepKind } from "@utils/addStepMenu";
import { findInsertedStepIndex } from "@utils/insertedStepIndex";
import { focusStepEditorField } from "@utils/focusStepEditorField";

/** How long to wait for the host to echo the inserted step back. */
const INSERT_ECHO_TIMEOUT_MS = 5000;

/**
 * Inserts an empty step of `kind` and opens it for writing.
 *
 * The insert is a host round trip, so the step does not exist yet when the
 * tap handler runs. The keyboard cannot wait for it: on iOS a `focus()` that
 * is not in the tap's own task never opens the keyboard. So the handler
 * focuses the editor that is showing right now, synchronously, and the new
 * step is selected and the right field focused once the queue echoes it.
 * On mobile the steps overlay closes first, since the editor sits behind it.
 */
export function useAddStep(onRequestClose?: () => void) {
  return useCallback(
    (kind: NewStepKind, afterIndex: number) => {
      onRequestClose?.();
      focusStepEditorField();

      const before = useWorkflowStore.getState().steps;
      let settled = false;
      let unsubscribe = () => {};
      const finish = () => {
        settled = true;
        clearTimeout(timer);
        unsubscribe();
      };
      const timer = setTimeout(finish, INSERT_ECHO_TIMEOUT_MS);
      unsubscribe = useWorkflowStore.subscribe((state) => {
        if (settled) return;
        const index = findInsertedStepIndex(before, state.steps, afterIndex);
        if (index < 0) return;
        finish();
        const editor = useEditorStore.getState();
        editor.selectPrompt(
          { kind: FINAL_STEP_PHASES.QUEUE, index },
          state.steps[index]
        );
        if (kind === STEP_TYPES.PROMPT) editor.requestPromptEditorFocus();
        // The editor switches to the new step's kind on the next commit.
        requestAnimationFrame(() => focusStepEditorField());
      });

      sendMessage(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, {
        afterIndex,
        step: buildEmptyStep(kind),
        source: INSERT_STEP_SOURCES.NEW_STEP,
      });
    },
    [onRequestClose]
  );
}
