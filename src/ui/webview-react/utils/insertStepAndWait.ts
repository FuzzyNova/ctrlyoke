import { sendMessage } from "@messaging/sendMessage";
import {
  useWorkflowStore,
  type WorkflowStep as StoreWorkflowStep,
} from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "../types/messages";
import type { InsertStepSource } from "@root/types/DashboardConstants";
import type { ConditionPreset, WorkflowStep } from "@root/types/CtrlYokeTypes";
import type { PresetsPatch } from "@root/types/PresetsPatch";
import { findInsertedStepIndex } from "./insertedStepIndex";

/** How long to wait for the host to echo the inserted step back. */
const INSERT_ECHO_TIMEOUT_MS = 5000;

export interface InsertStepRequest {
  afterIndex: number;
  step: WorkflowStep;
  source: InsertStepSource;
  /** Condition presets the step refers to, applied in the same mutation. */
  conditions?: Record<string, ConditionPreset>;
  /** Step presets the step links to, applied in the same mutation. */
  stepPresets?: PresetsPatch["stepPresets"];
  /** Runs once the host echoes the step back, with where it landed. */
  onInserted: (index: number, steps: readonly StoreWorkflowStep[]) => void;
}

/**
 * Sends `INSERT_WORKFLOW_STEP` and calls `onInserted` when the queue echoes the
 * new step. The insert is a host round trip, so the step does not exist when
 * the caller returns. A refused insert never echoes: the host reports it
 * through the dashboard's error path and the wait simply times out.
 *
 * The one place the Add step menu's insert-and-wait logic lives, shared by the
 * blank-step rows, the preset rows and the favorite-workflow rows. A plain
 * function so a store (the inline copy confirmation) can call it too.
 */
export function insertStepAndWait({
  afterIndex,
  step,
  source,
  conditions,
  stepPresets,
  onInserted,
}: InsertStepRequest): void {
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
    onInserted(index, state.steps);
  });

  sendMessage(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, {
    afterIndex,
    step,
    source,
    ...(conditions && Object.keys(conditions).length > 0 ? { conditions } : {}),
    ...(stepPresets && Object.keys(stepPresets).length > 0
      ? { stepPresets }
      : {}),
  });
}

/** Selects an inserted queue step without focusing it (`onInserted` for presets and favorites). */
export function selectInsertedStep(
  index: number,
  steps: readonly StoreWorkflowStep[]
): void {
  useEditorStore
    .getState()
    .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index }, steps[index]);
}
