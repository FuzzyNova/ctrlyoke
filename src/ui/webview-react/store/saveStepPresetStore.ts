import { create } from "zustand";
import type { WorkflowStep } from "@root/types/CtrlYokeTypes";
import type { WorkflowStep as DisplayedWorkflowStep } from "./workflowStore";

interface SaveStepPresetState {
  /** The step the Save as preset dialog is saving; null while it is closed. */
  step: WorkflowStep | null;
  /** Open the dialog for `step` (as written, unsaved editor edits included). */
  open: (step: DisplayedWorkflowStep) => void;
  close: () => void;
}

/**
 * One dialog serves every **Save as preset** entry point (step menu, final
 * step menu, editor header), so they only name the step to save.
 */
export const useSaveStepPresetStore = create<SaveStepPresetState>((set) => ({
  step: null,
  // The displayed step differs from the authored one only in its runtime
  // fields (and a wider `harness` string); `captureStepPreset` strips those.
  open: (step) => set({ step: step as WorkflowStep }),
  close: () => set({ step: null }),
}));
