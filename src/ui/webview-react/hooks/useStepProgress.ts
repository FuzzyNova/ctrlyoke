import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { STEP_STATUS, type StepStatus } from "../types/messages";
import { isWorkflowActive } from "../utils/status";
import { workflowViewAddressKey } from "../utils/viewAddress";
import { useStepStatus } from "./useStepStatus";

export interface StepProgress {
  /** How many queue steps the workflow has (the final step is not counted). */
  total: number;
  completed: number;
  failed: number;
  /** Running, pausing or paused: show `completed/total` rather than `total`. */
  isActive: boolean;
  /** Every display status's count, for tooltips that break the total down. */
  statusCounts: Record<StepStatus, number>;
}

const emptyStatusCounts = (): Record<StepStatus, number> => ({
  [STEP_STATUS.COMPLETED]: 0,
  [STEP_STATUS.FAILED]: 0,
  [STEP_STATUS.SKIPPED]: 0,
  [STEP_STATUS.NO_TURN_STARTED]: 0,
  [STEP_STATUS.CANCELLED]: 0,
  [STEP_STATUS.RUNNING]: 0,
  [STEP_STATUS.SENT]: 0,
  [STEP_STATUS.PENDING]: 0,
});

/**
 * The workflow's step progress, counted by display status (`useStepStatus`).
 *
 * The single source for every step counter: the Steps panel header
 * (`StepCounter`), the collapsed rail's header and the narrow layout's Steps
 * pull tab (both through `StepProgressCount`), so they always agree.
 */
export function useStepProgress(): StepProgress {
  const { steps, totalSteps, executionState } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      totalSteps: state.totalSteps,
      executionState: state.executionState,
    }))
  );
  const getStepStatus = useStepStatus();
  const statusCounts = emptyStatusCounts();
  steps.forEach((step, index) => {
    statusCounts[getStepStatus(step, index)] += 1;
  });
  return {
    total: totalSteps,
    completed: statusCounts[STEP_STATUS.COMPLETED],
    failed: statusCounts[STEP_STATUS.FAILED],
    isActive: isWorkflowActive(executionState),
    statusCounts,
  };
}

/**
 * Counts each time `total` goes up within one displayed workflow view, so a
 * counter can replay its "a step was added" animation (key it on the result).
 * Starts at 0, and a move to another workflow, draft or run only resets the
 * baseline: loading a longer workflow is not a step being added.
 */
export function useStepTotalIncreaseCount(total: number): number {
  const viewKey = useUiStore((state) =>
    state.displayedViewAddress
      ? workflowViewAddressKey(state.displayedViewAddress)
      : null
  );
  const [tracked, setTracked] = useState({ viewKey, total, increaseCount: 0 });
  if (tracked.viewKey !== viewKey || tracked.total !== total) {
    const increased = tracked.viewKey === viewKey && total > tracked.total;
    // Adjusting state during render (React's "storing information from
    // previous renders" pattern): React re-renders before committing, so the
    // animation starts in the same paint as the new number.
    setTracked({
      viewKey,
      total,
      increaseCount: tracked.increaseCount + (increased ? 1 : 0),
    });
  }
  return tracked.increaseCount;
}
