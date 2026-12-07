import { create } from "zustand";
import {
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_TARGETS,
  INSERT_STEP_SOURCES,
  MESSAGE_TYPES,
  QUEUE_POSITION,
  STEP_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
  type InlineCopyTarget,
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
  WorkflowDefinitionMutation,
} from "@root/types/WebviewMessageTypes";
import type { QueuePosition } from "@root/types/DashboardConstants";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import { sendMessage } from "@messaging/sendMessage";
import {
  currentTargetKey,
  inlineRequestId,
  matchesInlineRequest,
  matchesInlineAddress,
} from "./inlineRequestContext";
import {
  insertStepAndWait,
  selectInsertedStep,
} from "@utils/insertStepAndWait";
import { useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";

/** The request in flight: what it was asked for, to tell a stale answer from the awaited one. */
interface PendingInlineCopy {
  requestId: string;
  address: WorkflowViewAddress;
  /** The step editor target the copy was asked for (`editorTargetKey`). */
  targetKey: string;
  queue?: {
    position: QueuePosition;
    /**
     * Set when the copy is inserted after a queue index (the Add step menu's
     * favorite workflows) instead of appended at `position`.
     */
    insert?: { afterIndex: number; stepName?: string };
    owner?: string;
    address: WorkflowViewAddress;
    mutation: WorkflowDefinitionMutation | undefined;
  };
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
      address: WorkflowViewAddress;
      queue?: PendingInlineCopy["queue"];
    }
  | { ok: false; message: string; queue?: PendingInlineCopy["queue"] };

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

interface InlineCopyState {
  /** Waiting for the host's answer. */
  pending: PendingInlineCopy | null;
  /** The answer to confirm or read; null while none is showing. */
  outcome: InlineCopyOutcome | null;

  /** Ask the host for a copy; false when no workflow is open to copy into. */
  request: (source: InlineCopyRequestSource, refresh?: boolean) => boolean;
  requestQueue: (
    source: InlineCopyRequestSource,
    address: WorkflowViewAddress,
    position: QueuePosition,
    mutation: WorkflowDefinitionMutation | undefined,
    owner?: string,
    insert?: { afterIndex: number; stepName?: string }
  ) => void;
  /**
   * Copy a lineage and, once confirmed, insert it as one inline sub-workflow
   * step after `afterIndex` through `INSERT_WORKFLOW_STEP`. The same request,
   * answer and confirmation as `requestQueue`; only the final write differs.
   */
  requestInsert: (
    source: InlineCopyRequestSource,
    address: WorkflowViewAddress,
    insert: { afterIndex: number; stepName?: string },
    owner?: string
  ) => void;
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
  dismiss: (target?: InlineCopyTarget) => void;
}

export const useInlineCopyStore = create<InlineCopyState>((set, get) => ({
  pending: null,
  outcome: null,
  sourceInfo: undefined,
  sourceRequestId: null,
  loadSource: (address, target) => {
    const requestId = inlineRequestId("inline-source");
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
    if (!address || get().pending?.queue || get().outcome?.queue) return false;
    const requestId = inlineRequestId("inline-copy");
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

  requestQueue: (source, address, position, mutation, owner, insert) => {
    if (
      (get().pending && !get().pending?.queue) ||
      (get().outcome && !get().outcome?.queue)
    )
      return;
    const requestId = inlineRequestId("inline-copy");
    set({
      pending: {
        requestId,
        address,
        targetKey: "",
        source,
        refresh: false,
        queue: { position, mutation, owner, address, insert },
      },
      outcome: null,
    });
    sendMessage(MESSAGE_TYPES.COPY_INLINE_DEFINITION, {
      requestId,
      address,
      source,
    });
  },

  requestInsert: (source, address, insert, owner) =>
    get().requestQueue(
      source,
      address,
      QUEUE_POSITION.END,
      undefined,
      owner,
      insert
    ),

  resolve: (message) => {
    const { pending } = get();
    if (!pending || message.requestId !== pending.requestId) return;
    if (
      pending.queue
        ? !matchesInlineAddress(pending.address, message.address)
        : !matchesInlineRequest(
            pending.address,
            message.address,
            pending.targetKey
          )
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
            address: pending.address,
            queue: pending.queue,
          }
        : { ok: false, message: message.message, queue: pending.queue },
    });
  },

  confirm: () => {
    const { outcome } = get();
    if (!outcome?.ok || blockingReferences(outcome.report).length > 0) return;
    if (outcome.queue) {
      if (
        areWorkflowAddressesEqual(
          outcome.address,
          useUiStore.getState().displayedViewAddress
        )
      ) {
        const { insert } = outcome.queue;
        if (insert) {
          insertStepAndWait({
            afterIndex: insert.afterIndex,
            step: {
              type: STEP_TYPES.WORKFLOW,
              ...(insert.stepName ? { name: insert.stepName } : {}),
              workflow: outcome.definition,
            },
            source: INSERT_STEP_SOURCES.FAVORITE,
            onInserted: selectInsertedStep,
          });
          set({ outcome: null });
          return;
        }
        sendMessage(MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW, {
          definition: outcome.definition,
          position: outcome.queue.position,
          mutation: outcome.queue.mutation,
          inlineCopy: {
            action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
            source: outcome.source,
          },
        });
      }
      set({ outcome: null });
      return;
    }
    useEditorStore
      .getState()
      .setSubWorkflowInlineDefinition(outcome.definition, {
        action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
        source: outcome.source,
      });
    set({ outcome: null });
  },

  dismiss: (target) =>
    set((state) => {
      const queueTarget = target === INLINE_COPY_TARGETS.QUEUE;
      return {
        pending:
          !target || !!state.pending?.queue === queueTarget
            ? null
            : state.pending,
        outcome:
          !target || !!state.outcome?.queue === queueTarget
            ? null
            : state.outcome,
      };
    }),
}));
