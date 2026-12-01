import { create } from "zustand";
import {
  INLINE_EXTRACT_PHASES,
  MESSAGE_TYPES,
  INLINE_WORKFLOW_CARD_TEXT,
  INLINE_EXTRACT_REFUSAL_CODES,
  type InlineExtractPhase,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type {
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
} from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import {
  currentTargetKey,
  inlineRequestId,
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
}
interface State {
  context: Context | null;
  pending: Pending | null;
  outcome: InlineDefinitionExtractedMessage | null;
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
      });
  },
  request: (targetPath) => {
    const context = get().context;
    if (!context || get().pending) return;
    const requestId = inlineRequestId("inline-extract");
    set({
      pending: { ...context, requestId, phase: INLINE_EXTRACT_PHASES.PREVIEW },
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
    if (
      !matchesInlineRequest(context.address, context.address, context.targetKey)
    ) {
      set({
        outcome: {
          type: MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED,
          requestId: "",
          address: context.address,
          target: context.target,
          phase: INLINE_EXTRACT_PHASES.COMMIT,
          ok: false,
          code: INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED,
          message: INLINE_WORKFLOW_CARD_TEXT.EXTRACT_MOVED,
        },
      });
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
      mutation: getWorkflowDefinitionMutation(),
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
    } else set({ pending: null, outcome: message });
  },
  dismiss: () => set({ context: null, pending: null, outcome: null }),
}));
