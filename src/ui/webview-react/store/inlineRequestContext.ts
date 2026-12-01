import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { InlineWrapperTarget } from "@root/types/WebviewMessageTypes";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { editorTargetKey, useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";
import { useWorkflowStore } from "./workflowStore";
let sequence = 0;
export const inlineRequestId = (prefix: string): string =>
  `${prefix}-${Date.now()}-${++sequence}`;
export function currentTargetKey(): string {
  return editorTargetKey(
    useEditorStore.getState().selectionTarget,
    useWorkflowStore.getState().steps,
    useUiStore.getState().appliedViewAddress
  );
}
export function matchesInlineAddress(
  address: WorkflowViewAddress,
  replyAddress: WorkflowViewAddress
): boolean {
  const displayed = useUiStore.getState().displayedViewAddress;
  return (
    !!displayed &&
    workflowViewAddressKey(displayed) === workflowViewAddressKey(address) &&
    workflowViewAddressKey(replyAddress) === workflowViewAddressKey(address)
  );
}
export function isCurrentInlineTarget(
  address: WorkflowViewAddress,
  targetKey: string
): boolean {
  const displayed = useUiStore.getState().displayedViewAddress;
  return (
    !!displayed &&
    workflowViewAddressKey(displayed) === workflowViewAddressKey(address) &&
    currentTargetKey() === targetKey
  );
}
export function matchesInlineRequest(
  address: WorkflowViewAddress,
  replyAddress: WorkflowViewAddress,
  targetKey: string
): boolean {
  return (
    matchesInlineAddress(address, replyAddress) &&
    isCurrentInlineTarget(address, targetKey)
  );
}
export function sameInlineTarget(
  a: InlineWrapperTarget,
  b: InlineWrapperTarget
): boolean {
  return (
    a.phase === b.phase &&
    (a.phase !== FINAL_STEP_PHASES.QUEUE ||
      (b.phase === FINAL_STEP_PHASES.QUEUE && a.index === b.index))
  );
}
