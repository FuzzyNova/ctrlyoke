import { create } from "zustand";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  INLINE_EXTRACT_PHASES,
  MESSAGE_TYPES,
  INLINE_WORKFLOW_CARD_TEXT,
  type InlineExtractPhase,
} from "@root/types/DashboardConstants";
import {
  isSubWorkflowStep,
  type WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
  WorkflowDefinitionMutation,
} from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  currentTargetKey,
  inlineRequestId,
  isCurrentInlineTarget,
  matchesInlineAddress,
  sameInlineTarget,
} from "./inlineRequestContext";
import { useEditorStore } from "./editorStore";
import { useUiStore } from "./uiStore";
import { useWorkflowStore } from "./workflowStore";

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
/**
 * A committed Extract whose step the editor must hold once the host's push
 * lands. Every write is followed by a snapshot that cancels the editor's edit
 * (`applyWorkflowChange`), leaving a blank new-step Prompt editor; the snapshot
 * can also arrive before the reply. Either order must end on the File form.
 */
interface Reselect {
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  reference: string;
}
interface State {
  context: Context | null;
  pending: Pending | null;
  outcome: InlineDefinitionExtractedMessage | null;
  previewMutation: WorkflowDefinitionMutation | undefined;
  error: string | null;
  reselect: Reselect | null;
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
  reselect: null,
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
    const commitOk =
      message.ok && message.phase === INLINE_EXTRACT_PHASES.COMMIT;
    const stillOnTarget = isCurrentInlineTarget(
      pending.address,
      pending.targetKey
    );
    // The commit's own snapshot may have cancelled the edit before this reply
    // (the editor is then on a new step); that reply is still the answer.
    const cancelledByPush =
      useEditorStore.getState().selectionTarget.kind ===
      EDITOR_TARGET_KINDS.NEW_PROMPT;
    if (
      !matchesInlineAddress(pending.address, message.address) ||
      !sameInlineTarget(message.target, pending.target) ||
      !(stillOnTarget || (commitOk && cancelledByPush))
    ) {
      set({ pending: null, context: null, outcome: null });
      return;
    }
    if (commitOk) {
      if (stillOnTarget)
        useEditorStore.setState({
          subWorkflowPath: message.report.workflowReference,
          subWorkflowInline: null,
          subWorkflowSetAsideInline: null,
          subWorkflowInlineCopy: null,
          isDirty: false,
        });
      set({
        pending: null,
        context: null,
        outcome: null,
        reselect: {
          address: pending.address,
          target: pending.target,
          reference: message.report.workflowReference,
        },
      });
      reselectCommittedStep();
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

/** The committed step as the workflow store now holds it, once it carries the new reference. */
function committedStep(reselect: Reselect) {
  const { steps, finalStep } = useWorkflowStore.getState();
  const step =
    reselect.target.phase === FINAL_STEP_PHASES.QUEUE
      ? steps[reselect.target.index]
      : finalStep;
  return step && isSubWorkflowStep(step) && step.workflow === reselect.reference
    ? step
    : undefined;
}

/**
 * Put the step editor back on the extracted step once the host's snapshot has
 * both cancelled the old edit and carried the new reference. Runs from the
 * reply and from every workflow or editor store change, so the order of the
 * reply and the snapshot does not matter; it ends the wait when the editor
 * moved to another step or workflow.
 */
function reselectCommittedStep(): void {
  const { reselect } = useInlineExtractStore.getState();
  if (!reselect) return;
  const done = () => useInlineExtractStore.setState({ reselect: null });
  const displayed = useUiStore.getState().displayedViewAddress;
  if (
    !displayed ||
    workflowViewAddressKey(displayed) !==
      workflowViewAddressKey(reselect.address)
  )
    return done();
  const step = committedStep(reselect);
  const editor = useEditorStore.getState();
  const { selectionTarget } = editor;
  if (selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT) {
    if (!step) return; // The snapshot has not carried the reference yet.
    editor.enterEditMode(
      reselect.target.phase === FINAL_STEP_PHASES.QUEUE
        ? reselect.target.index
        : -1,
      step
    );
    return done();
  }
  const onTarget =
    selectionTarget.kind === reselect.target.phase &&
    (selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE ||
      (reselect.target.phase === FINAL_STEP_PHASES.QUEUE &&
        selectionTarget.index === reselect.target.index));
  // The snapshot arrived without cancelling the edit, or the user moved on.
  if (!onTarget || step) done();
}

useWorkflowStore.subscribe(reselectCommittedStep);
useEditorStore.subscribe(reselectCommittedStep);
