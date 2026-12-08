import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import {
  APPROVAL_DECISIONS,
  MESSAGE_TYPES,
  RUN_DEFINITION_DECISIONS,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_PAYLOAD_PROPERTY_KEYS,
  INLINE_PROJECTION_NOT_AVAILABLE,
  FINAL_STEP_PHASES,
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type WorkflowPayloadPropertyKey,
} from "../types/DashboardConstants";
import type {
  AppendAndContinueRunMessage,
  ContinueChildRunMessage,
  ContinueRunMessage,
  DiscardContinuationMessage,
  ResolveRunDefinitionChangeMessage,
  DeletePromptMessage,
  ExecuteDraftMessage,
  ExecutePromptMessage,
  InsertWorkflowStepMessage,
  SetWorkflowStepPresetMessage,
  RunExecutionControlMessage,
  StopChildRunMessage,
  ReorderPromptsMessage,
  SeedNewRunMessage,
  PrepareNewRunMessage,
  InterruptHeadlessTurnMessage,
  HeadlessApprovalResponseMessage,
  SendSteerMessage,
  SetStartPositionMessage,
  StartNewRunInsteadMessage,
  UpdatePromptMessage,
  UpdateStepColorMessage,
  UpdateStepsMessage,
} from "../types/WebviewMessageTypes";
import type { PresetsPatch } from "../types/PresetsPatch";
import { Log } from "../utils/Log";
import { parseInlineCopyProvenanceChange } from "../utils/InlineCopyProvenanceGuards";
import { logUserFeedback } from "../core/UserFeedbackSink";
import { getErrorMessage } from "../utils/ErrorUtils";
import { hasPresetsPatch, pickPresetsPatch } from "../utils/PresetsPatch";
import { restoreClearedWorkflowProperties } from "../utils/WorkflowPropertyPatch";
import { parseClientViewAddress } from "../utils/WorkflowViewAddress";
import type { DashboardClientContext } from "./DashboardClientContext";
import type { DashboardSettingsSync } from "./DashboardSettingsSync";
import type { WorkflowMutationCoordinator } from "./WorkflowMutationCoordinator";

/**
 * Step-definition mutations and stable-address run lifecycle actions delegated
 * by {@link DashboardMessageRouter}.
 */
export class WorkflowStepHandlers {
  constructor(
    private readonly getOrchestrator: () => WorkflowOrchestrator | undefined,
    private readonly settingsSync: DashboardSettingsSync,
    private readonly mutationCoordinator: WorkflowMutationCoordinator
  ) {}

  async handleExecutePrompt(
    ctx: DashboardClientContext,
    message: ExecutePromptMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    const { text, properties, action, promptName } = message;
    const presetsPatch = pickPresetsPatch(message);
    const mutation =
      this.mutationCoordinator.asWorkflowDefinitionMutation(message);
    const inlineCopy = parseInlineCopyProvenanceChange(message.inlineCopy);

    try {
      const append = () =>
        orchestrator.executeEphemeralPrompt(
          text,
          properties,
          action,
          promptName,
          ctx.clientId,
          mutation,
          presetsPatch
        );
      // The new step has no key until the append assigns its `stepId`, so the
      // copy source is recorded after the write, only if it added a step.
      if (inlineCopy) {
        await orchestrator.recordInlineCopySourceOfNewStep(
          ctx.clientId,
          mutation?.address,
          inlineCopy,
          append
        );
      } else {
        await append();
      }
      await this.pushPropertiesAfterPresetsPatch(ctx, presetsPatch);
      // Queueing a step is a definition mutation with no other back-channel, so
      // without this the following property edit would carry a stale revision.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      const diagnostic = getErrorMessage(error);
      Log.error(
        "[WorkflowStepHandlers] Failed to execute ephemeral prompt:",
        error
      );
      ctx.emit({
        type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
        text,
      });
      ctx.emit({
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: `execute-prompt-error-${Date.now()}`,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: diagnostic,
      });
      // A rejection is usually a superseded revision; hand the authoritative
      // revisions back so the next submission isn't rejected identically.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    }
  }

  async handleSendSteerMessage(
    ctx: DashboardClientContext,
    message: SendSteerMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    try {
      await orchestrator.sendSteerMessage(
        message.workflowId,
        message.sessionId,
        message.text
      );
    } catch (error) {
      const diagnostic = getErrorMessage(error);
      Log.error("[WorkflowStepHandlers] Failed to send steer message:", error);
      ctx.emit({
        type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
        text: message.text,
        ...(message.origin ? { origin: message.origin } : {}),
      });
      ctx.emit({
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: `steer-message-error-${Date.now()}`,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: diagnostic,
      });
    }
  }

  async handleInterruptHeadlessTurn(
    ctx: DashboardClientContext,
    message: InterruptHeadlessTurnMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    try {
      await orchestrator.interruptHeadlessTurn(
        message.workflowId,
        message.sessionId
      );
    } catch (error) {
      const diagnostic = getErrorMessage(error);
      Log.error(
        "[WorkflowStepHandlers] Failed to interrupt headless turn:",
        error
      );
      ctx.emit({
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: `interrupt-turn-error-${Date.now()}`,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: diagnostic,
      });
    }
  }

  async handleHeadlessApprovalResponse(
    ctx: DashboardClientContext,
    message: HeadlessApprovalResponseMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    if (
      message.decision !== APPROVAL_DECISIONS.ALLOW_ONCE &&
      message.decision !== APPROVAL_DECISIONS.DENY
    ) {
      return;
    }

    const answered = orchestrator.respondToHeadlessApproval(
      message.workflowId,
      message.controlSessionId,
      message.approvalId,
      message.decision,
      message.message
    );
    if (!answered) {
      ctx.emit({
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: `headless-approval-error-${Date.now()}`,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: "That headless approval request is no longer pending.",
      });
    }
  }

  async handleUpdatePrompt(
    ctx: DashboardClientContext,
    message: UpdatePromptMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    const { index, text, properties, clearProperties, promptName } = message;
    const mutation =
      this.mutationCoordinator.asWorkflowDefinitionMutation(message);
    const presetsPatch = pickPresetsPatch(message);

    try {
      // A nonzero completed-step edit is one logical action: establish the
      // durable pre-edit rewind snapshot first, then write the changed suffix
      // against the revisions that rewind produced. Posting UPDATE_PROMPT and
      // SET_START_POSITION independently raced both operations with the same
      // stale definitionRevision.
      if (
        message.rewindCompletedStep === true &&
        index > 0 &&
        mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
      ) {
        await orchestrator.updateCompletedPromptInQueue(
          mutation,
          index,
          text,
          properties,
          promptName,
          clearProperties,
          ctx.clientId,
          presetsPatch
        );
      } else {
        // Step zero deliberately keeps full-rerun semantics: editing advances
        // the selected run head, while the header's Re-run action allocates a
        // fresh RunRef. Same-run pending continuations begin only after a
        // preserved prefix.
        await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
        await orchestrator.updatePromptInQueue(
          mutation,
          index,
          text,
          properties,
          promptName,
          clearProperties,
          ctx.clientId,
          presetsPatch
        );
      }
      await this.pushPropertiesAfterPresetsPatch(ctx, presetsPatch);
      // Only a save that committed gets here, so a refused one records nothing.
      await orchestrator.recordInlineCopySource(
        ctx.clientId,
        mutation?.address,
        { phase: FINAL_STEP_PHASES.QUEUE, index },
        parseInlineCopyProvenanceChange(message.inlineCopy)
      );
      // Identity-only, not a full RUN_VIEW_LOADED snapshot: the editing
      // client already holds the post-edit content from its own STEPS_EXTENDED
      // broadcast. A full snapshot here arrives with a bumped
      // definitionRevision the client hasn't recorded yet, so RUN_VIEW_LOADED's
      // isSameViewReplay check always reads it as a genuine new view and wipes
      // the entire zundo undo stack (see ui.instructions.md) — silently
      // erasing the undo entry STEPS_EXTENDED just recorded for this edit.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error("[WorkflowStepHandlers] Failed to update prompt:", error);
    }
  }

  async handleUpdateStepColor(
    ctx: DashboardClientContext,
    message: UpdateStepColorMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    try {
      await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
      await orchestrator.updateStepColorInQueue(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.indices,
        message.color,
        ctx.clientId
      );
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error("[WorkflowStepHandlers] Failed to update step color:", error);
    }
  }

  async handleUpdateSteps(
    ctx: DashboardClientContext,
    message: UpdateStepsMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }
    try {
      const presetsPatch = pickPresetsPatch(message);
      await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
      await orchestrator.updateStepsInQueue(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.indices,
        message.properties,
        message.clearProperties,
        ctx.clientId,
        presetsPatch
      );
      await this.pushPropertiesAfterPresetsPatch(ctx, presetsPatch);
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error("[WorkflowStepHandlers] Failed to update steps:", error);
    }
  }

  /**
   * Failures are thrown, not logged: the router's catch-all reports them to the
   * client and republishes its revisions.
   */
  async handleSetWorkflowStepPreset(
    ctx: DashboardClientContext,
    message: SetWorkflowStepPresetMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      throw new Error("WorkflowOrchestrator not initialized");
    }
    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
    const changed = await orchestrator.setWorkflowStepPreset(
      this.mutationCoordinator.asWorkflowDefinitionMutation(message),
      message.presets
        ? { presets: message.presets }
        : {
            name: message.name,
            preset: message.preset ?? null,
            expectExisting: message.expectExisting,
            renameFrom: message.renameFrom,
          },
      ctx.clientId
    );
    if (changed) {
      // The client learns the new map from the properties push, then the
      // bumped revisions. Linked steps the change re-expanded reach viewers
      // through the instance or run-view snapshot the write emits.
      await this.settingsSync.sendWorkflowPropertiesToSettings(
        ctx.postMessage,
        ctx.clientId
      );
    }
    await this.mutationCoordinator.publishViewIdentity(ctx);
  }

  async handleInsertWorkflowStep(
    ctx: DashboardClientContext,
    message: InsertWorkflowStepMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);

    try {
      const presetsPatch = pickPresetsPatch(message);
      const warning = await orchestrator.insertWorkflowStepAfterIndex(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.afterIndex,
        message.step,
        ctx.clientId,
        message.source,
        presetsPatch
      );
      this.emitShiftedReferenceWarning(ctx, "insert-step", warning);
      await this.pushPropertiesAfterPresetsPatch(ctx, presetsPatch);
      // Identity-only — see the comment in handleUpdatePrompt above; the
      // inserting client already holds the post-insert steps via its own
      // STEPS_EXTENDED broadcast.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error(
        "[WorkflowStepHandlers] Failed to insert workflow step:",
        error
      );
    }
  }

  async handleUpdateFinalStep(
    ctx: DashboardClientContext,
    message: any
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);

    try {
      const presetsPatch = pickPresetsPatch(message);
      await orchestrator.updateFinalStepInQueue(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.finalStep ?? null,
        message.clearProperties,
        ctx.clientId,
        presetsPatch
      );
      await this.pushPropertiesAfterPresetsPatch(
        ctx,
        message.finalStep ? presetsPatch : undefined
      );
      await orchestrator.recordInlineCopySource(
        ctx.clientId,
        this.mutationCoordinator.asWorkflowDefinitionMutation(message)?.address,
        { phase: FINAL_STEP_PHASES.FINAL_STEP },
        parseInlineCopyProvenanceChange(message.inlineCopy)
      );
      // Identity-only — see the comment in handleUpdatePrompt above.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error("[WorkflowStepHandlers] Failed to update finalStep:", error);
    }
  }

  /**
   * A step write that brought presets changed the workflow's properties, which
   * the step's own STEPS_EXTENDED does not carry. Pushed after the write, so
   * the properties-undo shadow updates without a second undo entry.
   */
  private async pushPropertiesAfterPresetsPatch(
    ctx: DashboardClientContext,
    presetsPatch: PresetsPatch | undefined
  ): Promise<void> {
    if (!hasPresetsPatch(presetsPatch)) return;
    await this.settingsSync.sendWorkflowPropertiesToSettings(
      ctx.postMessage,
      ctx.clientId
    );
  }

  /**
   * Toast the warning a step insert, reorder, or delete returned when it left
   * positional references pointing at a different step. The edit itself has
   * already been applied; references are never rewritten.
   */
  private emitShiftedReferenceWarning(
    ctx: DashboardClientContext,
    operation: string,
    warning: string | undefined
  ): void {
    if (!warning) return;
    // USER_FEEDBACK toasts are not logged by the dashboard.
    logUserFeedback({
      severity: USER_FEEDBACK_SEVERITY.WARNING,
      message: warning,
    });
    ctx.emit({
      type: MESSAGE_TYPES.USER_FEEDBACK,
      id: `${operation}-references-${Date.now()}`,
      severity: USER_FEEDBACK_SEVERITY.WARNING,
      message: warning,
    });
  }

  async handleDeletePrompt(
    ctx: DashboardClientContext,
    message: DeletePromptMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);

    try {
      const warning = await orchestrator.deletePromptFromQueue(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.indices,
        ctx.clientId
      );
      this.emitShiftedReferenceWarning(ctx, "delete-prompt", warning);
      // Identity-only — see the comment in handleUpdatePrompt above; the
      // deleting client already holds the post-delete steps via its own
      // PROMPT_DELETED broadcast.
      await this.mutationCoordinator.publishViewIdentity(ctx);
    } catch (error) {
      Log.error("[WorkflowStepHandlers] Failed to delete prompt:", error);
      await this.mutationCoordinator.reportActionFailure(
        ctx,
        "delete prompt",
        error
      );
    }
  }

  async handleReorderPrompts(
    ctx: DashboardClientContext,
    message: ReorderPromptsMessage
  ): Promise<void> {
    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    const warning = await orchestrator.reorderPendingPrompts(
      this.mutationCoordinator.asWorkflowDefinitionMutation(message),
      message.newPendingOrder,
      ctx.clientId,
      message.pendingGroups
    );
    this.emitShiftedReferenceWarning(ctx, "reorder-steps", warning);
    await this.mutationCoordinator.publishViewIdentity(ctx);
  }

  async handleUpdateWorkflowProperty(
    ctx: DashboardClientContext,
    message: any
  ): Promise<void> {
    await this.mutationCoordinator.prepareWorkflowPropertiesMutation(
      ctx,
      message
    );
    const createdWorkingFile =
      await this.settingsSync.handleUpdateWorkflowProperty(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        message.property,
        message.value,
        ctx.postMessage,
        ctx.clientId
      );
    await this.mutationCoordinator.finishWorkflowPropertiesMutation(
      ctx,
      message,
      createdWorkingFile
    );
  }

  async handleUpdateWorkflowProperties(
    ctx: DashboardClientContext,
    message: any
  ): Promise<void> {
    await this.mutationCoordinator.prepareWorkflowPropertiesMutation(
      ctx,
      message
    );
    const presetsPatch = pickPresetsPatch(message);
    const createdWorkingFile =
      await this.settingsSync.handleUpdateWorkflowProperties(
        this.mutationCoordinator.asWorkflowDefinitionMutation(message),
        restoreClearedWorkflowProperties(
          message.properties,
          message.clearedProperties
        ),
        ctx.postMessage,
        ctx.clientId,
        presetsPatch
      );
    await this.mutationCoordinator.finishWorkflowPropertiesMutation(
      ctx,
      message,
      createdWorkingFile
    );
  }

  async handleUndoRedoSync(
    ctx: DashboardClientContext,
    message: any
  ): Promise<void> {
    try {
      await this.syncUndoRedo(ctx, message);
    } catch (error) {
      // The client already applied this undo/redo optimistically to its own
      // zundo-backed state before the write was confirmed. A rejected write
      // (e.g. a stale expectedDefinitionRevision) leaves that optimistic
      // change resident locally with nothing persisted to back it — a silent
      // client/server desync that would only surface on reload or promotion.
      // A full resync overwrites the client's local guess with the actual
      // persisted definition; the caller's catch-all still reports the
      // failure toast via reportActionFailure.
      await this.mutationCoordinator.refreshDefinitionMutationView(
        ctx,
        message
      );
      throw error;
    }
  }

  private async syncUndoRedo(
    ctx: DashboardClientContext,
    message: any
  ): Promise<void> {
    await this.mutationCoordinator.prepareDefinitionMutation(ctx, message);
    const mutation =
      this.mutationCoordinator.asWorkflowDefinitionMutation(message);
    const orchestrator = this.getOrchestrator();
    let latest = await orchestrator?.syncStepsForUndoRedo(
      mutation,
      message.steps,
      message.finalStep ?? null,
      ctx.clientId,
      message.parallelGroups
    );
    // A run-mode frame's undo history holds step edits only: a run's name and
    // properties are read-only there (Q3), so the snapshot's copies of them
    // are the shown values and are not written back.
    if (
      orchestrator?.inlineProjectionTopFrameMode?.(ctx.clientId) ===
      INLINE_FRAME_MODES.RUN
    ) {
      await this.mutationCoordinator.publishViewIdentity(ctx);
      return;
    }
    if (typeof message.workflowName === "string") {
      // Undo/redo tracks workflowName as part of its zundo-covered state
      // (UndoRedoControl's describeChange shows "Renamed to X" and the
      // client already reverted its local display), but nothing previously
      // sent the restored name back to the server — undoing a rename was a
      // pure client-side illusion that a following resync (or simply this
      // handler's own steps write, for a run address) would silently
      // overwrite back to the never-reverted persisted name. Same stale-
      // revision reasoning as the workflowProperties chaining below: target
      // the steps write's fresh revision, not the one this message started with.
      const nameMutation =
        mutation && latest
          ? {
              ...mutation,
              expectedDefinitionRevision: latest.definitionRevision,
              expectedDescriptorRevision: latest.descriptorRevision,
            }
          : mutation;
      const nameLatest = await orchestrator?.updateWorkflowName(
        nameMutation,
        message.workflowName,
        ctx.clientId
      );
      if (nameLatest) {
        latest = nameLatest;
      }
    }
    if ("workflowProperties" in message) {
      const snapshot = (message.workflowProperties ?? {}) as Record<
        string,
        unknown
      >;
      // Project through WORKFLOW_PAYLOAD_PROPERTY_KEYS (the editable keys and
      // the workflow's `stepPresets`, whose restore re-expands the linked steps
      // that had not started) rather than a list maintained
      // here. This used to be a hand-written copy of fourteen keys, so every
      // property it had never heard of — `secrets`, `vars`, `errorBehavior`,
      // `worktree`, `trustedExternalRoots` — was undoable on screen and never
      // written back, and each property added since inherited the same silent
      // gap by default.
      const restored = Object.fromEntries(
        WORKFLOW_PAYLOAD_PROPERTY_KEYS.map((key) => [
          key,
          snapshot[key],
        ]).filter(([, value]) => value !== undefined)
      );
      // An undo snapshot is the complete normalized property set, so the keys
      // the client reports as cleared are the ones the restored state did not
      // have and must be deleted from the working file. Ignoring them (as this
      // handler did while it simply stripped every undefined) left undo unable
      // to take a property back off a workflow at all: every "set X, then undo"
      // reverted on screen while the file kept X.
      const workflowProperties = restoreClearedWorkflowProperties(
        restored,
        (message.clearedWorkflowProperties as string[] | undefined)?.filter(
          (key): key is WorkflowPayloadPropertyKey =>
            (WORKFLOW_PAYLOAD_PROPERTY_KEYS as readonly string[]).includes(key)
        )
      );
      // Inside an inline projection the undo entry may also hold the library
      // worktree preset the edit copied into the containing workflow; the
      // patch (removals as `null`) reverts that copy in the same write.
      const containingPresets = orchestrator?.viewsInlineProjection(
        ctx.clientId
      )
        ? pickPresetsPatch(message)
        : undefined;
      if (
        Object.keys(workflowProperties).length > 0 ||
        hasPresetsPatch(containingPresets)
      ) {
        // `syncStepsForUndoRedo`'s static-path write(s) above already advanced
        // the run's revision — target that fresh revision here instead of the
        // now-stale one this message started with. `latest` is only set for
        // that static path; the live-instance and non-run cases fall back to
        // the original mutation, whose one-shot revision guard is already
        // consumed by the first write and imposes no further check.
        const propertiesMutation =
          mutation && latest
            ? {
                ...mutation,
                expectedDefinitionRevision: latest.definitionRevision,
                expectedDescriptorRevision: latest.descriptorRevision,
              }
            : mutation;
        await this.settingsSync.handleUpdateWorkflowProperties(
          propertiesMutation,
          workflowProperties,
          ctx.postMessage,
          ctx.clientId,
          containingPresets
        );
      }
    }
    // Identity-only, like every other successful definition mutation
    // (finishWorkflowPropertiesMutation, updateWorkingFileProperties, ...).
    // The client already holds the post-undo/redo content it just sent —
    // it applied the zundo pop locally before syncing — so a full
    // RUN_VIEW_LOADED snapshot here would be redundant. Worse, that
    // snapshot's bumped definitionRevision never equals the client's prior
    // one (this write bumped it), so `RUN_VIEW_LOADED`'s isSameViewReplay
    // check would always read this as a genuine new view and clear the
    // entire zundo temporal stack (past *and* future) after every single
    // undo/redo — which is why more than one undo/redo in a row used to
    // stop working.
    await this.mutationCoordinator.publishViewIdentity(ctx);
  }

  async handleExecuteDraft(
    ctx: DashboardClientContext,
    message: ExecuteDraftMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "run draft")) return;
    try {
      await this.getOrchestrator()?.executeDraftAtAddress(
        message.address,
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        ctx.clientId
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(ctx, "run draft", error);
    }
  }

  async handleSeedNewRun(
    ctx: DashboardClientContext,
    message: SeedNewRunMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "re-run")) return;
    try {
      // The orchestrator's author ledger reconciles this client's stale
      // revisions; the deep check still rejects foreign writers.
      await this.getOrchestrator()?.seedAndExecuteAtRun(
        message.address,
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        ctx.clientId
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(ctx, "re-run", error);
    }
  }

  async handlePrepareNewRun(
    ctx: DashboardClientContext,
    message: PrepareNewRunMessage
  ): Promise<void> {
    try {
      await this.getOrchestrator()?.prepareNewRun(
        message.address,
        ctx.clientId
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "prepare a new run",
        error
      );
    }
  }

  async handleStartNewRunInstead(
    ctx: DashboardClientContext,
    message: StartNewRunInsteadMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "start new run")) return;
    try {
      const result = await this.getOrchestrator()?.startNewRunInsteadAtRun(
        message.address,
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        message.confirmEditedSuffix === true,
        ctx.clientId
      );
      if (result && "hasSuffixEdits" in result) {
        // Never a native VS Code dialog here — hosted browser clients never see
        // those. Ask the webview to render its own confirmation modal instead;
        // confirming resends this same message with confirmEditedSuffix: true.
        ctx.emit({
          type: MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED,
          action: "startNewRunInstead",
          address: message.address,
          expectedDefinitionRevision: message.expectedDefinitionRevision,
          expectedDescriptorRevision: message.expectedDescriptorRevision,
        });
      }
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "start new run",
        error
      );
    }
  }

  async handleContinueRun(
    ctx: DashboardClientContext,
    message: ContinueRunMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "continue run")) return;
    try {
      await this.getOrchestrator()?.continueAtRun(
        message.address,
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        ctx.clientId
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(ctx, "continue run", error);
    }
  }

  async handleAppendAndContinue(
    ctx: DashboardClientContext,
    message: AppendAndContinueRunMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "append and continue")) {
      return;
    }
    try {
      await this.getOrchestrator()?.appendAndContinueAtRun(
        message.address,
        message.tail,
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        ctx.clientId
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "append and continue",
        error
      );
    }
  }

  async handleRunExecutionControl(
    ctx: DashboardClientContext,
    message: RunExecutionControlMessage
  ): Promise<void> {
    if (
      message.type === MESSAGE_TYPES.RESUME_RUN &&
      !this.mutationCoordinator.canStartRun(ctx, "resume run")
    ) {
      return;
    }
    try {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        throw new Error("WorkflowOrchestrator not initialized");
      }
      if (message.type === MESSAGE_TYPES.PAUSE_RUN) {
        await orchestrator.pauseAtRun(message.address);
      } else if (message.type === MESSAGE_TYPES.CANCEL_PAUSE_RUN) {
        await orchestrator.cancelPauseAtRun(message.address);
      } else if (message.type === MESSAGE_TYPES.RESUME_RUN) {
        await orchestrator.resumeAtRun(message.address);
      } else {
        await orchestrator.stopAtRun(message.address);
      }
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "control execution",
        error
      );
    }
  }

  /** Stop the live child run the client's run-mode frame shows (not its parent). */
  async handleStopChildRun(
    ctx: DashboardClientContext,
    message: StopChildRunMessage
  ): Promise<void> {
    try {
      const address = parseClientViewAddress(message.address);
      if (address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
        throw new Error("Stop names no inline workflow");
      }
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        throw new Error("WorkflowOrchestrator not initialized");
      }
      await orchestrator.stopShownChildRun(ctx.clientId, address);
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "stop sub-workflow run",
        error
      );
    }
  }

  /** Continue the joined child run the client's run-mode frame shows, directly (design §7.2). */
  async handleContinueChildRun(
    ctx: DashboardClientContext,
    message: ContinueChildRunMessage
  ): Promise<void> {
    if (!this.mutationCoordinator.canStartRun(ctx, "continue sub-workflow run"))
      return;
    try {
      const address = parseClientViewAddress(message.address);
      if (address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
        throw new Error("Continue names no inline workflow");
      }
      if (typeof message.expectedDefinitionRevision !== "number") {
        throw new Error("Continue is missing its definition revision");
      }
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        throw new Error("WorkflowOrchestrator not initialized");
      }
      await orchestrator.continueShownChildRun(
        ctx.clientId,
        address,
        message.expectedDefinitionRevision
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "continue sub-workflow run",
        error
      );
    }
  }

  async handleSetStartPosition(
    ctx: DashboardClientContext,
    message: SetStartPositionMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      Log.error("[WorkflowStepHandlers] WorkflowOrchestrator not initialized");
      return;
    }

    try {
      if (message.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) {
        await orchestrator.setStartPositionAtDraft(
          message.address,
          message.toIndex,
          message.expectedDefinitionRevision,
          message.expectedDescriptorRevision,
          ctx.clientId
        );
      } else if (message.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
        throw new Error(INLINE_PROJECTION_NOT_AVAILABLE);
      } else {
        await orchestrator.setStartPositionAtRun(
          {
            workflowKey: message.address.workflowKey,
            runRef: message.address.runRef,
          },
          message.toIndex,
          message.expectedDefinitionRevision,
          message.expectedDescriptorRevision,
          ctx.clientId
        );
      }
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "set start position",
        error
      );
    }
  }

  async handleDiscardContinuation(
    ctx: DashboardClientContext,
    message: DiscardContinuationMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      throw new Error("WorkflowOrchestrator not initialized");
    }
    try {
      const result = await orchestrator.discardContinuationAtRun(
        {
          workflowKey: message.address.workflowKey,
          runRef: message.address.runRef,
        },
        message.expectedDefinitionRevision,
        message.expectedDescriptorRevision,
        message.confirmEditedSuffix,
        ctx.clientId
      );
      if (!result.discarded && result.hasSuffixEdits) {
        // Never a native VS Code dialog here — hosted browser clients never see
        // those. Ask the webview to render its own confirmation modal instead;
        // confirming resends this same message with confirmEditedSuffix: true.
        ctx.emit({
          type: MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED,
          action: "discardContinuation",
          address: message.address,
          expectedDefinitionRevision: message.expectedDefinitionRevision,
          expectedDescriptorRevision: message.expectedDescriptorRevision,
        });
      }
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        "discard continuation",
        error
      );
    }
  }

  async handleResolveRunDefinitionChange(
    ctx: DashboardClientContext,
    message: ResolveRunDefinitionChangeMessage
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      throw new Error("WorkflowOrchestrator not initialized");
    }
    try {
      await orchestrator.resolveDefinitionChangeAtAddress(
        message.address,
        message.decision
      );
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        message.decision === RUN_DEFINITION_DECISIONS.ACCEPT
          ? "accept definition change"
          : "restore definition",
        error
      );
    }
  }
}
