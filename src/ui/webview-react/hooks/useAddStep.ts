import { useCallback } from "react";
import { useEditorStore } from "@store/editorStore";
import { FINAL_STEP_PHASES } from "../types/messages";
import {
  INSERT_STEP_SOURCES,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import { buildEmptyStep, type NewStepKind } from "@utils/addStepMenu";
import { focusStepEditorField } from "@utils/focusStepEditorField";
import { useInsertStep } from "./useInsertStep";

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
  const insertStep = useInsertStep();
  return useCallback(
    (kind: NewStepKind, afterIndex: number) => {
      onRequestClose?.();
      focusStepEditorField();

      insertStep({
        afterIndex,
        step: buildEmptyStep(kind),
        source: INSERT_STEP_SOURCES.NEW_STEP,
        onInserted: (index, steps) => {
          const editor = useEditorStore.getState();
          editor.selectPrompt(
            { kind: FINAL_STEP_PHASES.QUEUE, index },
            steps[index]
          );
          if (kind === STEP_TYPES.PROMPT) editor.requestPromptEditorFocus();
          // The editor switches to the new step's kind on the next commit.
          requestAnimationFrame(() => focusStepEditorField());
        },
      });
    },
    [onRequestClose, insertStep]
  );
}
