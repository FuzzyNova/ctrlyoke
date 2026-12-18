/**
 * Inline-projection message handlers (design §1 and §3).
 *
 * The host owns a client's projection stack and publishes it whole
 * (`INLINE_PROJECTION_VIEW`); this module renders what it publishes and never
 * derives an address itself. While frames are open the client stays bound to
 * the parent's instance, so the parent's own queue, draft and execution pushes
 * still arrive: {@link deliversWhileInlineProjectionOpen} is the one gate that
 * keeps them off the projection's `workflowStore` epoch.
 */
import {
  EXECUTION_STATES,
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_UI_TEXT,
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_VIEW_ADDRESS_KIND,
  meetsToastLevel,
} from "@root/types/DashboardConstants";
import type {
  PromptFile,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineProjectionActionRefusedMessage,
  InlineProjectionCommitFailedMessage,
  InlineProjectionFramesCommittedMessage,
  InlineProjectionViewMessage,
} from "@root/types/WebviewMessageTypes";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  normalizeWorkflowProperties,
  selectToastLevel,
  useSettingsStore,
  type WorkflowProperties,
} from "@store/settingsStore";
import { inlineFrameEpochKey, useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { WebviewLog } from "@utils/logger";
import { topInlineFrameMode, workflowViewAddressKey } from "@utils/viewAddress";
import { showWebviewToast } from "@utils/notifyUser";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import {
  advanceInlineStash,
  appendInlineAncestorEntries,
  captureInlineCarriedNewStep,
  currentPresent,
  dropInlineUndoStash,
  openInlineLevelEditor,
  parkInlineBaseReturn,
  recordInlineRepublishEdit,
  restoreInlineStashEntry,
  takeInlineBaseReturn,
  type InlineCarriedNewStepDraft,
} from "@utils/inlineUndoStash";
import { useAnnouncerStore } from "@store/announcerStore";
import type { MessageHandlerMap } from "./inboundMessageRouter";

/**
 * Parent pushes that would overwrite the projection's epoch: instance-bound
 * definition pushes (the client is still bound to the parent's instance) and
 * the parent's execution progress, whose step indices name the parent's steps.
 */
const PARENT_PUSHES_SHADOWED_BY_PROJECTION: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.FILE_SELECTED,
  MESSAGE_TYPES.SESSION_RESTORED,
  MESSAGE_TYPES.STEPS_EXTENDED,
  MESSAGE_TYPES.STEP_COLOR_UPDATED,
  MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED,
  MESSAGE_TYPES.PROMPT_DELETED,
  MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
  MESSAGE_TYPES.WORKFLOW_NAME_UPDATED,
  MESSAGE_TYPES.EXECUTION_STARTED,
  MESSAGE_TYPES.EXECUTION_STATE_CHANGED,
  MESSAGE_TYPES.EXECUTION_COMPLETED,
  MESSAGE_TYPES.STEP_STATUS_CHANGED,
  MESSAGE_TYPES.PROGRESS_UPDATE,
  MESSAGE_TYPES.ACTIVE_STEP_INDICES_CHANGED,
  MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED,
  MESSAGE_TYPES.RETRY_ATTEMPT_CHANGED,
]);

/**
 * Messages whose arrival means the host has already moved this client off its
 * projection: a view snapshot is only ever loaded after the host cleared the
 * client's frames (`WorkflowOrchestrator.loadRunViewForClient`), and INIT
 * restarts the whole client state.
 */
const MESSAGES_THAT_LEAVE_PROJECTION: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.RUN_VIEW_LOADED,
  MESSAGE_TYPES.INIT,
]);

/** The base view the client was on when it entered an unaddressed projection. */
interface BaseEpochStash {
  fileName: string;
  workflowName: string | null;
  steps: WorkflowStep[];
  parallelGroups: PromptFile["parallelGroups"];
  finalStep: WorkflowStep | null;
  workflowProperties: WorkflowProperties;
}

let baseEpochStash: BaseEpochStash | null = null;

/**
 * The run-mode INLINE address whose child-run snapshot is on screen. A later
 * snapshot for the same address is a replay of it (a run's definition revision
 * is the child's own, so it cannot be compared with the base's); anything else
 * is a view change that clears runtime state.
 */
let appliedRunModeKey: string | null = null;

/** Whether `address`'s child-run snapshot is already the one on screen. */
export function isRunModeSnapshotReplay(address: WorkflowViewAddress): boolean {
  return appliedRunModeKey === workflowViewAddressKey(address);
}

/** Record the child-run snapshot just applied under `address`. */
export function markRunModeSnapshotApplied(address: WorkflowViewAddress): void {
  appliedRunModeKey = workflowViewAddressKey(address);
}

function stashBaseEpoch(): void {
  const workflow = useWorkflowStore.getState();
  baseEpochStash = {
    fileName: workflow.fileName ?? "",
    workflowName: workflow.workflowName ?? null,
    steps: workflow.steps,
    parallelGroups: workflow.parallelGroups,
    finalStep: workflow.finalStep ?? null,
    workflowProperties: useSettingsStore.getState().workflowProperties,
  };
}

/**
 * Drop the client's frames. A host-initiated exit (an empty view) returns to
 * the base: a lineage base is reloaded through the ordinary addressed load,
 * unless the client is already navigating somewhere else; an unaddressed base
 * never wrote anything, so its stashed view comes back as it was.
 */
function leaveInlineProjection(
  exit: { base: WorkflowViewAddress | null; notice?: string } | null
): void {
  const ui = useUiStore.getState();
  const wasInProjection = ui.inlineFrames.length > 0;
  appliedRunModeKey = null;
  ui.clearInlineProjection(exit?.notice ?? null);
  if (exit?.notice) announceInlineNotice(exit.notice);
  useSettingsStore.getState().setInheritedWorkflowProperties(null);
  const stash = baseEpochStash;
  baseEpochStash = null;
  if (!wasInProjection || !exit) {
    dropInlineUndoStash();
    return;
  }
  if (useUiStore.getState().pendingRunViewRequestId !== null) {
    dropInlineUndoStash();
    return;
  }
  if (exit.base) {
    // The base's history comes back when its run view loads
    // (`restoreInlineBaseReturn`, called by the RUN_VIEW_LOADED handler).
    parkInlineBaseReturn(exit.base);
    navigateToWorkflowAddress(getVsCodeApi(), exit.base);
    return;
  }
  const returned = parkInlineBaseReturn(null);
  useUiStore.setState({
    displayedViewAddress: null,
    appliedViewAddress: null,
    displayedDefinitionRevision: null,
    appliedDefinitionRevision: null,
    displayedDescriptorRevision: null,
  });
  if (!stash) return;
  useWorkflowStore.getState().loadWorkflow({
    fileName: stash.fileName,
    workflowName: stash.workflowName ?? undefined,
    steps: stash.steps,
    parallelGroups: stash.parallelGroups ?? [],
    finalStep: stash.finalStep,
  });
  useSettingsStore.getState().setWorkflowProperties(stash.workflowProperties);
  useWorkflowStore
    .getState()
    .syncIncomingWorkflowProperties(stash.workflowProperties);
  // An unaddressed base is restored in place, so its history comes back now.
  takeInlineBaseReturn();
  if (returned) restoreInlineStashEntry(returned);
}

/**
 * The host is switching this client to another workflow (New, Load from File,
 * a template, another loaded workflow), whose state follows on the same
 * channel. Drop the frames and the inline view's address without returning to
 * the base, so that state applies as it would from any other view.
 */
function leaveInlineProjectionForSwitch(): void {
  if (useUiStore.getState().inlineFrames.length === 0) return;
  leaveInlineProjection(null);
  useUiStore.setState({
    displayedViewAddress: null,
    appliedViewAddress: null,
    displayedDefinitionRevision: null,
    appliedDefinitionRevision: null,
    displayedDescriptorRevision: null,
  });
}

/**
 * The base's run view was just loaded after the client left its projection:
 * put the history the base had before the first frame opened back. Only the
 * view the client was sent to gets it; any other drops it.
 */
export function restoreInlineBaseReturn(loaded: WorkflowViewAddress): void {
  const entry = takeInlineBaseReturn(loaded);
  if (entry) restoreInlineStashEntry(entry);
}

/**
 * Whether `message` may reach its handler while this client has inline frames
 * open. The single gate for parent broadcasts: a pushed parent definition or
 * execution update is dropped, an identity for any address but a projection's
 * is dropped, and a message that means the host already left the projection
 * clears the frames locally before it is delivered.
 */
export function deliversWhileInlineProjectionOpen(message: {
  type: string;
  address?: WorkflowViewAddress | null;
}): boolean {
  const ui = useUiStore.getState();
  if (ui.inlineFrames.length === 0) return true;
  // A run-mode frame's own view: the snapshot is addressed to the INLINE
  // address, so it belongs to the open stack and does not leave it.
  if (
    message.type === MESSAGE_TYPES.RUN_VIEW_LOADED &&
    message.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
  ) {
    return true;
  }
  if (MESSAGES_THAT_LEAVE_PROJECTION.has(message.type)) {
    leaveInlineProjection(null);
    return true;
  }
  // The client is bound to the child run's instance while a run-mode frame
  // shows it: its pushes describe that run, not the parent.
  if (topInlineFrameMode(ui) === INLINE_FRAME_MODES.RUN) return true;
  if (PARENT_PUSHES_SHADOWED_BY_PROJECTION.has(message.type)) {
    WebviewLog.debug(
      `[inlineProjection] ignoring parent ${message.type} while frames are open`
    );
    return false;
  }
  if (message.type === MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY) {
    return message.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
  }
  return true;
}

/** The projection's own root properties, as the stores hold workflow properties. */
function projectionProperties(definition: PromptFile): WorkflowProperties {
  return normalizeWorkflowProperties(definition as Partial<WorkflowProperties>);
}

/**
 * Settle the commit-failure state against a new view: the first view after a
 * refusal is the host's reload and keeps it; a later view whose base revision
 * moved past that reload follows a commit, and clears it.
 */
function reconcileCommitFailure(definitionRevision: number | undefined): void {
  const ui = useUiStore.getState();
  const failure = ui.inlineCommitFailure;
  if (!failure) return;
  if (failure.reloadedAtRevision === null) {
    ui.setInlineCommitFailure({
      ...failure,
      reloadedAtRevision: definitionRevision ?? 0,
    });
  } else if (
    definitionRevision !== undefined &&
    definitionRevision > failure.reloadedAtRevision
  ) {
    ui.setInlineCommitFailure(null);
  }
}

/** Say why the host closed frames on its own, through the toast (a live region) or, when toasts are off, the announcer. */
function announceInlineNotice(notice: string): void {
  if (!meetsToastLevel(USER_FEEDBACK_SEVERITY.WARNING, selectToastLevel())) {
    useAnnouncerStore.getState().announce(notice);
    return;
  }
  showWebviewToast(notice, USER_FEEDBACK_SEVERITY.WARNING, {
    dedupeKey: `inline-projection-notice:${notice}`,
  });
}

function applyInlineProjectionView(
  message: InlineProjectionViewMessage,
  applyWorkflowChange: (options?: { preserveViewAddress?: boolean }) => void
): void {
  const top = message.frames[message.frames.length - 1];
  if (!top && message.leftForSwitch) {
    leaveInlineProjectionForSwitch();
    return;
  }
  if (!top) {
    leaveInlineProjection({
      base: message.base,
      ...(message.notice ? { notice: message.notice } : {}),
    });
    return;
  }
  const ui = useUiStore.getState();
  const prevDepth = ui.inlineFrames.length;
  const entering = prevDepth === 0;
  const epochKey = inlineFrameEpochKey(top);
  // A re-publish of the frame already on screen (a commit, a re-resolution,
  // a parent change) keeps its undo history; any other frame is a new epoch.
  const sameEpoch = !entering && ui.inlineEpochKey === epochKey;
  if (entering) stashBaseEpoch();
  // Park the level being left (or pick up the one being returned to) before
  // the new epoch overwrites the stores.
  const returnedLevel = advanceInlineStash({
    prevDepth,
    nextDepth: message.frames.length,
    sameEpoch,
  });
  let carriedNewStep: InlineCarriedNewStepDraft = null;
  if (!sameEpoch) {
    // Step keys are local to a level. Never attach the parent's source
    // markers to a newly opened definition; run-mode snapshots supply theirs.
    useUiStore.setState({ resolvedWorkflowSources: {} });
    ui.setInlineCommitFailure(null);
    applyWorkflowChange({ preserveViewAddress: true });
    // Each level has its own step editor: the level left was parked above, and
    // a level entered for the first time starts from a default editor (a level
    // returned to gets its parked draft back below). Only the new-step draft
    // is carried across, so typed text survives opening or leaving a level.
    carriedNewStep = captureInlineCarriedNewStep();
    if (returnedLevel) useEditorStore.getState().resetEditor();
    else openInlineLevelEditor(prevDepth, carriedNewStep);
  } else {
    reconcileCommitFailure(message.definitionRevision);
  }
  const runMode =
    topInlineFrameMode({ inlineFrames: [top] }) === INLINE_FRAME_MODES.RUN;
  if (!sameEpoch) appliedRunModeKey = null;
  ui.setInlineProjectionView({
    frames: message.frames,
    base: message.base,
    baseLabel: message.baseLabel ?? null,
    readOnly: message.readOnly ?? null,
    notice: message.notice ?? null,
    epochKey,
  });

  // The frame on screen is being re-published: what it held before is the
  // undo entry if this re-publish changed its content.
  // The host's reload after a refused commit rolls the level back and is not an edit.
  const beforeRepublish =
    sameEpoch && ui.inlineCommitFailure?.reloadedAtRevision !== null
      ? currentPresent()
      : null;
  const definition = message.definition ?? { steps: [] };
  const settings = useSettingsStore.getState();
  if (!runMode) {
    const name = definition.name?.trim() || top.label;
    useWorkflowStore.getState().loadWorkflow({
      fileName: name,
      workflowName: name,
      steps: definition.steps ?? [],
      parallelGroups: definition.parallelGroups ?? [],
      finalStep: definition.finalStep ?? null,
      executionState: EXECUTION_STATES.IDLE,
      preserveLiveOutput: sameEpoch,
      preserveUndoHistory: sameEpoch,
    });
    const properties = projectionProperties(definition);
    settings.setWorkflowProperties(properties);
    useWorkflowStore.getState().syncIncomingWorkflowProperties(properties);
  }
  // A run-mode frame shows the child run's own file, which the run view that
  // follows this message loads (it carries the steps this definition lacks).
  // Non-null marks "inside a projection" for the resolvers even when the
  // host could not read the base and sent no layer.
  settings.setInheritedWorkflowProperties(
    message.inheritedLayer ?? {},
    message.containingWorktreePresets
  );
  settings.setInheritedSettingsDefaults(message.settingsDefaults ?? null);
  // An empty catalog, not undefined: inside a projection, "the containing
  // workflow had none" is something an undo restores.
  useWorkflowStore
    .getState()
    .syncIncomingContainingWorktreePresets(
      message.containingWorktreePresets ?? {}
    );
  if (beforeRepublish && !runMode) recordInlineRepublishEdit(beforeRepublish);
  // Going back: the level's own history replaces the fresh epoch's empty one.
  if (returnedLevel) restoreInlineStashEntry(returnedLevel, carriedNewStep);
  // A commit landed: every ancestor's parked history takes one more entry.
  if (message.ancestors) appendInlineAncestorEntries(message.ancestors);
  if (message.notice) announceInlineNotice(message.notice);

  // The host's address and the base's revisions: the next mutation names them.
  useUiStore.setState({
    displayedViewAddress: message.address,
    appliedViewAddress: message.address,
    displayedRunDirectory:
      runMode && sameEpoch ? ui.displayedRunDirectory : null,
    isViewingHistory: runMode,
    ...(typeof message.definitionRevision === "number"
      ? {
          displayedDefinitionRevision: message.definitionRevision,
          appliedDefinitionRevision: message.definitionRevision,
        }
      : {}),
    ...(typeof message.descriptorRevision === "number"
      ? { displayedDescriptorRevision: message.descriptorRevision }
      : {}),
  });
}

function applyFramesCommitted(
  message: InlineProjectionFramesCommittedMessage
): void {
  const ui = useUiStore.getState();
  if (ui.inlineFrames.length === 0) return;
  ui.markInlineFramesCommitted(message.frames);
  const frames = useUiStore.getState().inlineFrames;
  const top = frames[frames.length - 1];
  if (!top?.address) return;
  // The innermost frame now has a real address: the next edit must name it.
  useUiStore.setState({
    displayedViewAddress: top.address,
    appliedViewAddress: top.address,
    displayedDefinitionRevision: message.definitionRevision,
    appliedDefinitionRevision: message.definitionRevision,
  });
}

function applyCommitFailed(message: InlineProjectionCommitFailedMessage): void {
  if (useUiStore.getState().inlineFrames.length === 0) return;
  useUiStore.getState().setInlineCommitFailure({
    reason: message.reason,
    error: message.error,
    address: message.address,
    reloadedAtRevision: null,
  });
}

/**
 * The host refused a message because this client has a projection open. The
 * controls that send such messages are hidden, so a refusal means one slipped
 * through: say so rather than leave the sender waiting in silence.
 */
function applyActionRefused(
  message: InlineProjectionActionRefusedMessage
): void {
  WebviewLog.warn(`[InlineProjection] host refused ${message.action}`);
  showWebviewToast(
    INLINE_PROJECTION_UI_TEXT.ACTION_REFUSED,
    USER_FEEDBACK_SEVERITY.WARNING,
    { detail: message.action }
  );
}

export function registerInlineProjectionHandlers(
  handlers: MessageHandlerMap,
  dependencies: {
    applyWorkflowChange: (options?: { preserveViewAddress?: boolean }) => void;
  }
): void {
  handlers[MESSAGE_TYPES.INLINE_PROJECTION_VIEW] = (
    message: InlineProjectionViewMessage
  ) => applyInlineProjectionView(message, dependencies.applyWorkflowChange);
  handlers[MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED] = (
    message: InlineProjectionFramesCommittedMessage
  ) => applyFramesCommitted(message);
  handlers[MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED] = (
    message: InlineProjectionActionRefusedMessage
  ) => applyActionRefused(message);
  handlers[MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED] = (
    message: InlineProjectionCommitFailedMessage
  ) => applyCommitFailed(message);
}

/** Test-only: forget the stashed base view between cases. */
export function resetInlineProjectionHandlersForTests(): void {
  baseEpochStash = null;
  dropInlineUndoStash();
}
