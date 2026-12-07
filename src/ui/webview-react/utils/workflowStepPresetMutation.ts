import { sendMessage } from "@messaging/sendMessage";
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

function send(
  name: string,
  preset: StepPreset | null,
  options: WorkflowStepPresetWriteOptions
): void {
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
 * `useEffectiveStepPresets` updates once the write lands. Not optimistic: the
 * map is read-only in the store (it stays out of undo and reset).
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
 * Turn an edit of the workflow's own step preset map into one write per
 * changed entry. A new name is saved expecting it to be absent, a changed one
 * expecting it to exist, and a missing one is deleted. A rename is one atomic
 * write. Never writes the whole map.
 */
export function applyWorkflowStepPresetChanges(
  before: Readonly<Record<string, StepPreset>>,
  after: Readonly<Record<string, StepPreset>>,
  options: Pick<WorkflowStepPresetWriteOptions, "mutation"> = {}
): void {
  const has = (map: object, name: string) =>
    Object.prototype.hasOwnProperty.call(map, name);
  const removed = Object.keys(before).filter((name) => !has(after, name));
  const added = Object.keys(after).filter((name) => !has(before, name));
  const rename = removed.length === 1 && added.length === 1;
  for (const [name, preset] of Object.entries(after)) {
    if (!has(before, name)) {
      saveWorkflowStepPreset(name, preset, {
        ...options,
        expectExisting: false,
        ...(rename ? { renameFrom: removed[0] } : {}),
      });
    } else if (JSON.stringify(before[name]) !== JSON.stringify(preset)) {
      saveWorkflowStepPreset(name, preset, {
        ...options,
        expectExisting: true,
      });
    }
  }
  for (const name of Object.keys(before)) {
    if (!has(after, name) && !rename) {
      deleteWorkflowStepPreset(name, { ...options, expectExisting: true });
    }
  }
}
