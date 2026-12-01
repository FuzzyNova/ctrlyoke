import { create } from "zustand";
import {
  INLINE_EXTRACT_PHASES,
  MESSAGE_TYPES,
  INLINE_WORKFLOW_CARD_TEXT,
  type InlineExtractPhase,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type {
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
  WorkflowDefinitionMutation,
} from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import {
  currentTargetKey,
  inlineRequestId,
  isCurrentInlineTarget,
  matchesInlineRequest,
  sameInlineTarget,
} from "./inlineRequestContext";
import { useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";

interface Context {
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  targetKey: string;
}
interface Pending extends Context {
  requestId: string;
  phase: InlineExtractPhase;
  mutation?: WorkflowDefinitionMutation;
}
interface State {
  context: Context | null;
  pending: Pending | null;
  outcome: InlineDefinitionExtractedMessage | null;
  previewMutation: WorkflowDefinitionMutation | undefined;
  error: string | null;
  open: (target: InlineWrapperTarget) => void;
  request: (path?: string) => void;
  confirm: () => void;
  resolve: (message: InlineDefinitionExtractedMessage) => void;
  dismiss: () => void;
}
export const useInlineExtractStore = create<State>((set, get) => ({
  context: null,
  pending: null,
  outcome: null,
  previewMutation: undefined,
  error: null,
  open: (target) => {
    const address = useUiStore.getState().displayedViewAddress;
    if (address)
      set({
        context: {
          address,
          target,
          targetKey: currentTargetKey(),
        },
        outcome: null,
        error: null,
      });
  },
  request: (targetPath) => {
    const context = get().context;
    if (!context || get().pending) return;
    const requestId = inlineRequestId("inline-extract");
    set({
      pending: {
        ...context,
        requestId,
        phase: INLINE_EXTRACT_PHASES.PREVIEW,
        mutation: getWorkflowDefinitionMutation(),
      },
      outcome: null,
    });
    sendMessage(MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION, {
      requestId,
      address: context.address,
      target: context.target,
      phase: INLINE_EXTRACT_PHASES.PREVIEW,
      ...(targetPath ? { targetPath } : {}),
    });
  },
  confirm: () => {
    const { context, outcome, pending } = get();
    if (!context || !outcome?.ok || pending) return;
    if (!isCurrentInlineTarget(context.address, context.targetKey)) {
      set({ error: INLINE_WORKFLOW_CARD_TEXT.EXTRACT_MOVED });
      return;
    }
    const requestId = inlineRequestId("inline-extract");
    set({
      pending: { ...context, requestId, phase: INLINE_EXTRACT_PHASES.COMMIT },
    });
    sendMessage(MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION, {
      requestId,
      address: context.address,
      target: context.target,
      phase: INLINE_EXTRACT_PHASES.COMMIT,
      targetPath: outcome.report.filePath,
      mutation: get().previewMutation,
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
    if (
      !matchesInlineRequest(
        pending.address,
        message.address,
        pending.targetKey
      ) ||
      !sameInlineTarget(message.target, pending.target)
    ) {
      set({ pending: null, context: null, outcome: null });
      return;
    }
    if (message.ok && message.phase === INLINE_EXTRACT_PHASES.COMMIT) {
      useEditorStore.setState({
        subWorkflowPath: message.report.workflowReference,
        subWorkflowInline: null,
        subWorkflowSetAsideInline: null,
        subWorkflowInlineCopy: null,
        isDirty: false,
      });
      set({ pending: null, context: null, outcome: null });
    } else
      set({
        pending: null,
        outcome: message,
        previewMutation: pending.mutation,
      });
  },
  dismiss: () =>
    set({
      context: null,
      pending: null,
      outcome: null,
      error: null,
      previewMutation: undefined,
    }),
}));
