import { create } from "zustand";
import {
  INLINE_EXTRACT_PHASES,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type {
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
} from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { editorTargetKey, useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";
import { useWorkflowStore } from "./workflowStore";

let sequence = 0;
function currentTargetKey(): string {
  return editorTargetKey(
    useEditorStore.getState().selectionTarget,
    useWorkflowStore.getState().steps,
    useUiStore.getState().appliedViewAddress
  );
}
interface Context {
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  targetKey: string;
  mutation: ReturnType<typeof getWorkflowDefinitionMutation>;
}
interface Pending extends Context {
  requestId: string;
  phase: (typeof INLINE_EXTRACT_PHASES)[keyof typeof INLINE_EXTRACT_PHASES];
}
interface State {
  context: Context | null;
  pending: Pending | null;
  outcome: InlineDefinitionExtractedMessage | null;
  open: (target: InlineWrapperTarget) => void;
  request: (path: string) => void;
  confirm: () => void;
  resolve: (message: InlineDefinitionExtractedMessage) => void;
  dismiss: () => void;
}
export const useInlineExtractStore = create<State>((set, get) => ({
  context: null,
  pending: null,
  outcome: null,
  open: (target) => {
    const address = useUiStore.getState().displayedViewAddress;
    if (address)
      set({
        context: {
          address,
          target,
          targetKey: currentTargetKey(),
          mutation: getWorkflowDefinitionMutation(),
        },
        outcome: null,
      });
  },
  request: (targetPath) => {
    const context = get().context;
    if (!context || get().pending) return;
    const requestId = `inline-extract-${Date.now()}-${++sequence}`;
    set({
      pending: { ...context, requestId, phase: INLINE_EXTRACT_PHASES.PREVIEW },
      outcome: null,
    });
    sendMessage(MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION, {
      requestId,
      address: context.address,
      target: context.target,
      phase: INLINE_EXTRACT_PHASES.PREVIEW,
      targetPath,
    });
  },
  confirm: () => {
    const { context, outcome, pending } = get();
    if (
      !context ||
      !outcome?.ok ||
      pending ||
      currentTargetKey() !== context.targetKey ||
      !useUiStore.getState().displayedViewAddress ||
      workflowViewAddressKey(useUiStore.getState().displayedViewAddress!) !==
        workflowViewAddressKey(context.address)
    )
      return;
    const requestId = `inline-extract-${Date.now()}-${++sequence}`;
    set({
      pending: { ...context, requestId, phase: INLINE_EXTRACT_PHASES.COMMIT },
    });
    sendMessage(MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION, {
      requestId,
      address: context.address,
      target: context.target,
      phase: INLINE_EXTRACT_PHASES.COMMIT,
      targetPath: outcome.report.filePath,
      mutation: context.mutation,
    });
  },
  resolve: (message) => {
    const { pending } = get();
    if (
      !pending ||
      message.requestId !== pending.requestId ||
      message.phase !== pending.phase
    )
      return;
    const displayed = useUiStore.getState().displayedViewAddress;
    if (
      !displayed ||
      workflowViewAddressKey(displayed) !==
        workflowViewAddressKey(pending.address) ||
      workflowViewAddressKey(message.address) !==
        workflowViewAddressKey(pending.address) ||
      currentTargetKey() !== pending.targetKey ||
      JSON.stringify(message.target) !== JSON.stringify(pending.target)
    ) {
      set({ pending: null, context: null, outcome: null });
      return;
    }
    if (message.ok && message.phase === INLINE_EXTRACT_PHASES.COMMIT)
      set({ pending: null, context: null, outcome: null });
    else set({ pending: null, outcome: message });
  },
  dismiss: () => set({ context: null, pending: null, outcome: null }),
}));
