import { create } from "zustand";
import {
  INLINE_COPY_PROVENANCE_ACTIONS,
  MESSAGE_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
} from "@root/types/DashboardConstants";
import type {
  AuthoredInlineWorkflowDefinition,
  InlineCopyReport,
  UnresolvableReference,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineCopyRequestSource,
  InlineDefinitionCopiedMessage,
  InlineCopySourceLoadedMessage,
  InlineWrapperTarget,
} from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { editorTargetKey, useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";
import { useWorkflowStore } from "./workflowStore";

let requestSequence = 0;

/** The request in flight: what it was asked for, to tell a stale answer from the awaited one. */
interface PendingInlineCopy {
  requestId: string;
  address: WorkflowViewAddress;
  /** The step editor target the copy was asked for (`editorTargetKey`). */
  targetKey: string;
  /** What was asked to be copied; recorded as the step's copy source on Confirm. */
  source: InlineCopyRequestSource;
  refresh: boolean;
}

/** What the host answered, held until the user confirms or closes it. */
export type InlineCopyOutcome =
  | {
      ok: true;
      definition: AuthoredInlineWorkflowDefinition;
      report: InlineCopyReport;
      source: InlineCopyRequestSource;
      refresh: boolean;
    }
  | { ok: false; message: string };

/** References with no valid spelling in the target: the copy cannot proceed. */
export function blockingReferences(
  report: InlineCopyReport
): readonly UnresolvableReference[] {
  return report.unresolvableReferences.filter(
    (reference) => reference.reason !== UNRESOLVABLE_REFERENCE_REASONS.NOT_FOUND
  );
}

/** References that already pointed at nothing in the source: listed, not blocking. */
export function warningReferences(
  report: InlineCopyReport
): readonly UnresolvableReference[] {
  return report.unresolvableReferences.filter(
    (reference) => reference.reason === UNRESOLVABLE_REFERENCE_REASONS.NOT_FOUND
  );
}

/** The editor target (and view) a copy applies to, as the editor names it now. */
function currentTargetKey(): string {
  return editorTargetKey(
    useEditorStore.getState().selectionTarget,
    useWorkflowStore.getState().steps,
    useUiStore.getState().appliedViewAddress
  );
}

interface InlineCopyState {
  /** Waiting for the host's answer. */
  pending: PendingInlineCopy | null;
  /** The answer to confirm or read; null while none is showing. */
  outcome: InlineCopyOutcome | null;

  /** Ask the host for a copy; false when no workflow is open to copy into. */
  request: (source: InlineCopyRequestSource, refresh?: boolean) => boolean;
  sourceInfo: InlineCopySourceLoadedMessage["source"];
  sourceRequestId: string | null;
  loadSource: (
    address: WorkflowViewAddress,
    target: InlineWrapperTarget
  ) => void;
  resolveSource: (message: InlineCopySourceLoadedMessage) => void;
  clearSource: () => void;
  /** Take the host's answer unless it is not the awaited one or the editor moved on. */
  resolve: (message: InlineDefinitionCopiedMessage) => void;
  /** Put the confirmed definition into the step draft. */
  confirm: () => void;
  /** Drop the pending request and any answer (Cancel, Close, editor closed). */
  dismiss: () => void;
}

export const useInlineCopyStore = create<InlineCopyState>((set, get) => ({
  pending: null,
  outcome: null,
  sourceInfo: undefined,
  sourceRequestId: null,
  loadSource: (address, target) => {
    const requestId = `inline-source-${++requestSequence}`;
    set({ sourceInfo: undefined, sourceRequestId: requestId });
    sendMessage(MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE, {
      requestId,
      address,
      target,
    });
  },
  resolveSource: (message) => {
    if (get().sourceRequestId === message.requestId) {
      set({ sourceInfo: message.source, sourceRequestId: null });
    }
  },
  clearSource: () => set({ sourceInfo: undefined, sourceRequestId: null }),

  request: (source, refresh = false) => {
    const address = useUiStore.getState().displayedViewAddress;
    if (!address) return false;
    requestSequence += 1;
    const requestId = `inline-copy-${Date.now()}-${requestSequence}`;
    set({
      pending: {
        requestId,
        address,
        targetKey: currentTargetKey(),
        source,
        refresh,
      },
      outcome: null,
    });
    sendMessage(MESSAGE_TYPES.COPY_INLINE_DEFINITION, {
      requestId,
      address,
      source,
    });
    return true;
  },

  resolve: (message) => {
    const { pending } = get();
    if (!pending || message.requestId !== pending.requestId) return;
    const displayed = useUiStore.getState().displayedViewAddress;
    if (
      !displayed ||
      workflowViewAddressKey(displayed) !==
        workflowViewAddressKey(pending.address) ||
      workflowViewAddressKey(message.address) !==
        workflowViewAddressKey(pending.address) ||
      currentTargetKey() !== pending.targetKey
    ) {
      set({ pending: null });
      return;
    }
    set({
      pending: null,
      outcome: message.ok
        ? {
            ok: true,
            definition: message.definition,
            report: message.report,
            source: pending.source,
            refresh: pending.refresh,
          }
        : { ok: false, message: message.message },
    });
  },

  confirm: () => {
    const { outcome } = get();
    if (!outcome?.ok || blockingReferences(outcome.report).length > 0) return;
    useEditorStore
      .getState()
      .setSubWorkflowInlineDefinition(outcome.definition, {
        action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
        source: outcome.source,
      });
    set({ outcome: null });
  },

  dismiss: () => set({ pending: null, outcome: null }),
}));
