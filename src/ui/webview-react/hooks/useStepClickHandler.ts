import { useCallback } from "react";
import { useWorkflowStore } from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { isSubWorkflowStep } from "@root/types/CtrlYokeTypes";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import { FINAL_STEP_PHASES } from "../types/messages";
import { getActiveOutputNavigationController } from "@utils/outputNavigation";
import type { OutputMessageTarget } from "@utils/outputProjection";
import { getStepAttempts } from "./useLatestStepOutput";
import type { StepClickModifiers } from "../components/steps/WorkflowStepItem";

/**
 * Scrolls the output panel to `target`, or to one of its attempts, on the next
 * frame, when it has output there. Navigation is never gated on whether the
 * workflow can be edited.
 */
export function navigateOutputTo(
  target: OutputMessageTarget,
  attempt?: OutputAttemptRef
): void {
  requestAnimationFrame(() => {
    const navigationController = getActiveOutputNavigationController();
    const scrollFraction =
      navigationController?.getTargetScrollFraction(target) ?? null;

    if (navigationController == null || scrollFraction == null) {
      return;
    }

    const options = { behavior: "smooth", align: "start" } as const;
    if (attempt) {
      navigationController.scrollToAttempt(target, attempt, options);
    } else {
      navigationController.scrollToTarget(target, options);
    }
  });
}

/**
 * Where a queue step click lands: the start of its latest run once it was run
 * again, else undefined (the step's first output).
 */
function getLatestRunStart(
  target: OutputMessageTarget
): OutputAttemptRef | undefined {
  const runIndex = getStepAttempts(target)?.latestRunIndex ?? 0;
  return runIndex > 0 ? { runIndex, attemptIndex: 0 } : undefined;
}

/**
 * Returns a `handleStepClick(index, modifiers)` callback that selects the prompt for
 * editing and scrolls the output panel to its anchor, or to its latest run when the
 * step was run again.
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
      const navigate = () =>
        navigateOutputTo(
          target,
          // Workflow steps have no CLI attempts of their own.
          isSubWorkflowStep(prompt) ? undefined : getLatestRunStart(target)
        );
      if (!allowSelection) {
        if (!modifiers.range && !modifiers.toggle) navigate();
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
      if (remainsSelected) navigate();
    },
    [allowSelection]
  );
}
