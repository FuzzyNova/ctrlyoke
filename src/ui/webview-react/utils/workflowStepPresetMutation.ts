import { sendMessage } from "@messaging/sendMessage";
import { useSettingsStore } from "../store/settingsStore";
import { useWorkflowStore } from "../store/workflowStore";
import { MESSAGE_TYPES } from "../types/messages";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import type { WorkflowDefinitionMutation } from "@root/types/WebviewMessageTypes";

export interface WorkflowStepPresetWriteOptions {
  /**
   * `true` requires the name to exist on the host (a confirmed replace),
   * `false` requires it to be absent (a save shown no conflict); omitted, the
   * write does not care. A mismatch is refused with an error toast.
   */
  expectExisting?: boolean;
  /** Existing name to rename in the same write. */
  renameFrom?: string;
  /**
   * The mutation context captured when the author chose the action; omit to
   * use the displayed view's at send time.
   */
  mutation?: WorkflowDefinitionMutation;
}

/**
 * Put the map the host is about to hold in the displayed properties and in the
 * undo snapshot, so the write is one undo entry: undoing it sends the old map
 * back, and the host re-expands the linked steps that had not started. The
 * host's properties push confirms (or corrects) the map afterwards.
 */
export function recordStepPresetsForUndo(
  next: Readonly<Record<string, StepPreset>>
): void {
  useSettingsStore
    .getState()
    .updateWorkflowProperty(
      "stepPresets",
      Object.keys(next).length > 0 ? { ...next } : undefined
    );
  useWorkflowStore
    .getState()
    .setUndoWorkflowProperties(useSettingsStore.getState().workflowProperties);
}

function send(
  name: string,
  preset: StepPreset | null,
  options: WorkflowStepPresetWriteOptions
): void {
  const current =
    useSettingsStore.getState().workflowProperties.stepPresets ?? {};
  let next: Record<string, StepPreset>;
  if (
    options.renameFrom !== undefined &&
    options.renameFrom !== name &&
    preset !== null &&
    Object.prototype.hasOwnProperty.call(current, options.renameFrom)
  ) {
    // Keep the renamed entry in its original slot.
    next = Object.fromEntries(
      Object.entries(current).map(([key, value]) =>
        key === options.renameFrom ? [name, preset] : [key, value]
      )
    );
  } else {
    next = { ...current };
    if (options.renameFrom !== undefined) delete next[options.renameFrom];
    if (preset === null) delete next[name];
    else next[name] = preset;
  }
  recordStepPresetsForUndo(next);
  sendMessage(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET, {
    name,
    preset,
    ...(options.expectExisting !== undefined
      ? { expectExisting: options.expectExisting }
      : {}),
    ...(options.renameFrom !== undefined
      ? { renameFrom: options.renameFrom }
      : {}),
    ...(options.mutation ? { mutation: options.mutation } : {}),
  });
}

/**
 * Save `preset` under `name` in the displayed workflow's own step
 * presets map. The host validates it and answers through the workflow properties push, so
 * `useEffectiveStepPresets` updates once the write lands. The map is
 * shown at once and the write is one undo entry.
 */
export function saveWorkflowStepPreset(
  name: string,
  preset: StepPreset,
  options: WorkflowStepPresetWriteOptions = {}
): void {
  send(name, preset, options);
}

/** Delete `name` from the displayed workflow's own step presets map. */
export function deleteWorkflowStepPreset(
  name: string,
  options: WorkflowStepPresetWriteOptions = {}
): void {
  send(name, null, options);
}

/**
 * Replace the displayed workflow's whole own step presets map in one write
 * (one undo entry). An empty map removes the key. Writes nothing when
 * `after` equals `before`.
 */
export function replaceWorkflowStepPresets(
  before: Readonly<Record<string, StepPreset>>,
  after: Readonly<Record<string, StepPreset>>,
  options: Pick<WorkflowStepPresetWriteOptions, "mutation"> = {}
): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  recordStepPresetsForUndo(after);
  sendMessage(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET, {
    presets: { ...after },
    ...(options.mutation ? { mutation: options.mutation } : {}),
  });
}
