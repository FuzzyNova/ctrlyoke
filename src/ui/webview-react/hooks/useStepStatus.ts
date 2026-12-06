import { useShallow } from "zustand/react/shallow";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  STEP_STATUS,
  EXECUTION_STATES,
  type StepStatus,
} from "../types/messages";
import {
  FINAL_STEP_PHASES,
  isTerminalStepStatus,
} from "@root/types/DashboardConstants";
import { isWorkflowRunning } from "../utils/status";
import { getProtectedTerminalFailure } from "@root/utils/StepStatusDerivation";

/**
 * Returns a `getStepStatus(prompt, index)` helper that derives the display
 * status for a prompt chip/row from live workflow state.
 *
 * Single source of truth shared by WorkflowStepsPanel and StepChipRail.
 */
export function useStepStatus() {
  const { currentStep, executionState, steps, activeStepIndices } =
    useWorkflowStore(
      useShallow((state) => ({
        currentStep: state.currentStep,
        executionState: state.executionState,
        steps: state.steps,
        activeStepIndices: state.activeStepIndices,
      }))
    );
  const parallelGroups = useWorkflowStore((state) => state.parallelGroups);
  const finalStepPhase = useWorkflowStore((state) => state.finalStepPhase);
  // While the final step runs, `currentStep` points one past the last queue
  // step, so a step appended by the final step lands on it. That step must stay
  // PENDING until the queue actually picks it up (see `isStepExecuting`).
  const isRunning =
    isWorkflowRunning(executionState) &&
    finalStepPhase !== FINAL_STEP_PHASES.FINAL_STEP;
  const protectedFailure = getProtectedTerminalFailure({
    executionState,
    currentIndex: currentStep,
    steps,
    parallelGroups,
  });

  return function getStepStatus(
    prompt: WorkflowStep | { status?: StepStatus },
    index: number
  ): StepStatus {
    // When running, position wins for current and past steps.
    // This prevents stale RUNNING icons when currentStep advances without
    // an explicit STEP_STATUS_CHANGED being sent (e.g., CLI watch mode).
    if (isRunning) {
      if (activeStepIndices.length > 0 && activeStepIndices.includes(index)) {
        return STEP_STATUS.RUNNING;
      }
      const currentGroup = parallelGroups.find(
        (group) =>
          currentStep >= group.startIndex &&
          currentStep <= group.endIndex &&
          index >= group.startIndex &&
          index <= group.endIndex
      );
      if (currentGroup) {
        const recordedStatus = (prompt as { status?: StepStatus }).status;
        // SENT is the backend's "dispatched, in flight" status for the step at
        // currentIndex. Outside a group that step resolves to RUNNING below, so
        // surfacing SENT raw here would give a group's anchor a different icon
        // from the identical sequential step — which is exactly what an ad-hoc
        // promotion did to the step the user was watching.
        if (recordedStatus === STEP_STATUS.SENT) return STEP_STATUS.RUNNING;
        if (recordedStatus !== undefined) return recordedStatus;
      }
      if (index === currentStep) return STEP_STATUS.RUNNING;
      if (index < currentStep) {
        // Preserve a recorded terminal status (failed/cancelled/skipped) for
        // past steps. Only fall back to COMPLETED when no terminal status has
        // been recorded yet — e.g. currentStep advanced before the
        // STEP_STATUS_CHANGED message arrived (CLI watch mode).
        const status = (prompt as { status?: StepStatus }).status;
        return isTerminalStepStatus(status) ? status : STEP_STATUS.COMPLETED;
      }
    }
    // Eagerly reflect terminal states for the current step before the
    // per-step STEP_STATUS_CHANGED message arrives. executionState flips
    // synchronously, but the step-level status update is a separate postMessage
    // that lands in a later render cycle.
    if (
      executionState === EXECUTION_STATES.CANCELLING &&
      index === currentStep
    ) {
      return STEP_STATUS.CANCELLED;
    }
    if (
      executionState === EXECUTION_STATES.ERROR &&
      index === currentStep &&
      protectedFailure.indices.length === 0
    ) {
      // An in-flight failure advances currentStep past the step that actually
      // failed (see WorkflowStepRow's workflowContinuedAfterFailure), and that
      // step's own FAILED status is sent before executionState flips to ERROR.
      // So if the previous step already failed, currentStep now points at the
      // next, not-yet-run step — leave it alone instead of painting a second
      // error icon. Only fall back to eagerly marking currentStep FAILED for
      // failures with no per-step status of their own (e.g. a pre-flight
      // harness failure before any step started).
      const previousStep = currentStep > 0 ? steps[currentStep - 1] : undefined;
      if (previousStep?.status !== STEP_STATUS.FAILED) {
        return STEP_STATUS.FAILED;
      }
    }
    const recordedStatus = (prompt as { status?: StepStatus }).status;
    if (recordedStatus) return recordedStatus;
    if (index < currentStep) return STEP_STATUS.COMPLETED;
    return STEP_STATUS.PENDING;
  };
}
