import { useCallback } from "react";
import {
  QUICK_PICKER_STARTING_TARGETS,
  QUICK_PICKER_TARGETS,
  type QuickPickerTarget,
  type QuickPickerTargetKey,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useIsWorkflowPropertiesReadOnly } from "@hooks/useIsWorkflowPropertiesReadOnly";

export interface QuickPickerTargetState {
  /** The scope this picker's popup currently writes to. */
  target: QuickPickerTarget;
  /**
   * Whether the user can switch the target here. False in bulk edit and while
   * the workflow properties are read-only: the target is then `Prompt`.
   */
  canChooseTarget: boolean;
  setTarget: (target: QuickPickerTarget) => void;
}

/**
 * The remembered target of a two-target footer picker. It is the value the
 * user last chose (or the picker's starting target) and nothing but the user
 * changes it: not a send, not switching between composing and editing a step.
 */
export function useQuickPickerTarget(
  key: QuickPickerTargetKey
): QuickPickerTargetState {
  const stored = useUiStore((s) => s.quickPickerTargets[key]);
  const setQuickPickerTarget = useUiStore((s) => s.setQuickPickerTarget);
  const isBulkEdit = useEditorStore((s) => s.multiSelection !== null);
  const workflowReadOnly = useIsWorkflowPropertiesReadOnly();
  const canChooseTarget = !isBulkEdit && !workflowReadOnly;
  const setTarget = useCallback(
    (target: QuickPickerTarget) => setQuickPickerTarget(key, target),
    [key, setQuickPickerTarget]
  );
  return {
    target: canChooseTarget
      ? (stored ?? QUICK_PICKER_STARTING_TARGETS[key])
      : QUICK_PICKER_TARGETS.PROMPT,
    canChooseTarget,
    setTarget,
  };
}
