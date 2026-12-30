import { useCallback } from "react";
import { useWorkflowStore } from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { FINAL_STEP_PHASES } from "../types/messages";
import { getActiveOutputNavigationController } from "@utils/outputNavigation";
import type { OutputMessageTarget } from "@utils/outputProjection";
import type { StepClickModifiers } from "../components/steps/WorkflowStepItem";

/**
 * Scrolls the output panel to `target` on the next frame, when it has output
 * there. Navigation is never gated on whether the workflow can be edited.
 */
export function navigateOutputTo(target: OutputMessageTarget): void {
  requestAnimationFrame(() => {
    const navigationController = getActiveOutputNavigationController();
    const scrollFraction =
      navigationController?.getTargetScrollFraction(target) ?? null;

    if (navigationController == null || scrollFraction == null) {
      return;
    }

    navigationController.scrollToTarget(target, {
      behavior: "smooth",
      align: "start",
    });
  });
}

/**
 * Returns a `handleStepClick(index, modifiers)` callback that selects the prompt for
 * editing and scrolls the output panel to its anchor.
 *
 * Single source of truth shared by WorkflowStepsPanel and StepChipRail.
 *
 * @param allowSelection From `useStepListContextMenus`. When false, a plain
 * click only scrolls the output and a modifier click does nothing.
 */
export function useStepClickHandler(allowSelection = true) {
  return useCallback(
    (
      index: number,
      modifiers: StepClickModifiers = { range: false, toggle: false }
    ) => {
      // Read the current step at event time so status/runtime updates do not
      // invalidate this callback and every memoized workflow row.
      const prompt = useWorkflowStore.getState().steps[index];
      if (!prompt) return;
      const target = { kind: FINAL_STEP_PHASES.QUEUE, index } as const;
      if (!allowSelection) {
        if (!modifiers.range && !modifiers.toggle) navigateOutputTo(target);
        return;
      }
      const editor = useEditorStore.getState();
      if (modifiers.range && modifiers.toggle) {
        editor.addMultiSelectionRange(index);
      } else if (modifiers.range) {
        editor.extendMultiSelectionByRange(index);
      } else if (modifiers.toggle) {
        editor.toggleMultiSelection(index);
      } else {
        editor.selectPrompt(target, prompt);
      }
      const selected = useEditorStore.getState();
      const remainsSelected =
        (selected.multiSelection?.indices.includes(index) ?? false) ||
        (selected.selectionTarget.kind === FINAL_STEP_PHASES.QUEUE &&
          selected.selectionTarget.index === index);
      if (remainsSelected) navigateOutputTo(target);
    },
    [allowSelection]
  );
}
