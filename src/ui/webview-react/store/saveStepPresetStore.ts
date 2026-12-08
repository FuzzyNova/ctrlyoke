import { create } from "zustand";
import type { WorkflowStep } from "@root/types/CtrlYokeTypes";
import type { WorkflowStep as DisplayedWorkflowStep } from "./workflowStore";

interface SaveStepPresetState {
  /** The step the Save as preset dialog is saving; null while it is closed. */
  step: WorkflowStep | null;
  /**
   * The queue index of `step` when the dialog was opened from a queue step's
   * menu, which is what lets it offer "Link this step to the new preset".
   * Null for the editor header and the final step, whose step may differ from
   * the stored one.
   */
  queueIndex: number | null;
  /** Open the dialog for `step` (as written, unsaved editor edits included). */
  open: (step: DisplayedWorkflowStep, queueIndex?: number) => void;
  close: () => void;
}

/**
 * One dialog serves every **Save as preset** entry point (step menu, final
 * step menu, editor header), so they only name the step to save.
 */
export const useSaveStepPresetStore = create<SaveStepPresetState>((set) => ({
  step: null,
  queueIndex: null,
  // The displayed step differs from the authored one only in its runtime
  // fields (and a wider `harness` string); `captureStepPreset` strips those.
  open: (step, queueIndex) =>
    set({ step: step as WorkflowStep, queueIndex: queueIndex ?? null }),
  close: () => set({ step: null, queueIndex: null }),
}));
