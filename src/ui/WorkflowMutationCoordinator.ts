import { getErrorMessage } from "../utils/ErrorUtils";
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../types/DashboardConstants";
import { Log } from "../utils/Log";
import { RunDidNotPrepareError } from "../core/orchestration/RunLifecycleService";
import { workflowActionFailureReason } from "../core/orchestration/RunUnavailableError";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import type { WorkflowDefinitionMutation } from "../types/WebviewMessageTypes";
import type { DashboardClientContext } from "./DashboardClientContext";

/**
 * The addressed-mutation / revision-republish protocol shared by every
 * definition-writing message handler delegated by `DashboardMessageRouter`.
 *
 * Every definition write must leave the originating client holding the
 * revisions its *next* mutation needs (`publishViewIdentity`), and every
 * rejected write must both report the failure and re-publish those revisions
 * (`reportActionFailure`) — otherwise a single conflict wedges every later
 * edit on that address, because the client keeps retrying with a superseded
 * `definitionRevision`. `DashboardMessageRouter.routeSingleMessage`'s catch-all
 * also calls `reportActionFailure`, which is why this must be a shared
 * collaborator taking `DashboardClientContext` per call rather than living
 * inside a single handler file.
 */
export class WorkflowMutationCoordinator {
  constructor(
    private readonly getOrchestrator: () => WorkflowOrchestrator | undefined
  ) {}

  /**
   * A property-only write leaves steps and output untouched, so it must not
   * trigger the full `RUN_VIEW_LOADED` snapshot replay — the webview treats
   * that snapshot as a workflow load and rebuilds its entire output model,
   * visibly redrawing already-rendered output rows. `WORKFLOW_PROPERTIES_UPDATE`
   * (sent by the settings sync / run-view invalidation) carries the values, and
   * `publishViewIdentity()` republishes the bumped revisions every definition
   * write requires. Only a first edit that just seeded the client's ephemeral
   * working file still needs the full snapshot, so the client learns its new
   * lineage view (address, run summaries, workflow name).
   */
  async finishWorkflowPropertiesMutation(
    ctx: DashboardClientContext,
    message: { mutation?: unknown },
    createdWorkingFile: boolean
  ): Promise<void> {
    if (createdWorkingFile) {
      await this.refreshDefinitionMutationView(ctx, message);
    } else {
      await this.publishViewIdentity(ctx);
    }
  }

  /** Validate a promoted-run edit in place, or step this client onto its draft. */
  async prepareDefinitionMutation(
    ctx: DashboardClientContext,
    message: {
      mutation?: unknown;
    }
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      throw new Error("WorkflowOrchestrator not initialized");
    }
    await orchestrator.prepareDefinitionMutation(
      this.asWorkflowDefinitionMutation(message),
      ctx.clientId
    );
  }

  /** Keep workflow settings on an executing run's own definition head. */
  async prepareWorkflowPropertiesMutation(
    ctx: DashboardClientContext,
    message: {
      mutation?: unknown;
    }
  ): Promise<void> {
    const orchestrator = this.getOrchestrator();
    if (!orchestrator) {
      throw new Error("WorkflowOrchestrator not initialized");
    }
    // The orchestrator's author ledger reconciles revisions written by this
    // client before the deep on-disk precondition check.
    await orchestrator.prepareWorkflowPropertiesMutation(
      this.asWorkflowDefinitionMutation(message),
      ctx.clientId
    );
  }

  asWorkflowDefinitionMutation(message: {
    mutation?: unknown;
  }): WorkflowDefinitionMutation | undefined {
    return message.mutation as WorkflowDefinitionMutation | undefined;
  }

  /**
   * A run-addressed mutation refreshes every viewer of that run (including
   * this client) via `invalidateRunViews` inside the orchestrator call
   * itself, so a follow-up single-client refresh here would be redundant.
   * Draft/ephemeral edits have no such broadcast and still need it.
   */
  async refreshDefinitionMutationView(
    ctx: DashboardClientContext,
    message?: {
      mutation?: unknown;
    }
  ): Promise<void> {
    if (
      this.asWorkflowDefinitionMutation(message ?? {})?.address.kind !==
      WORKFLOW_VIEW_ADDRESS_KIND.RUN
    ) {
      const orchestrator = this.getOrchestrator();
      const address = orchestrator?.getViewAddress(ctx.clientId);
      // An inline projection has no run-view snapshot; a refused projection
      // commit reloads the projection itself and tells its client.
      if (
        orchestrator &&
        address &&
        address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ) {
        await orchestrator.loadRunViewForClient(
          address,
          ctx.postMessage,
          ctx.clientId
        );
      }
    }
    await this.publishViewIdentity(ctx);
  }

  /**
   * Hands the client the revisions its next mutation must carry. Required after
   * every definition write, including the ones that broadcast nothing else
   * (queueing a step, renaming, creating a lineage's first draft) — a client
   * left holding a superseded `definitionRevision` has its next edit rejected
   * as a conflict.
   */
  async publishViewIdentity(ctx: DashboardClientContext): Promise<void> {
    const identity = await this.getOrchestrator()?.publishViewIdentityToViewers(
      ctx.clientId
    );
    if (identity) {
      ctx.postMessage(identity);
    }
  }

  /**
   * Reports a rejected addressed action to the client *and* re-publishes the
   * authoritative revisions.
   *
   * A conflict is nearly always the client holding a superseded
   * `definitionRevision`, and until this ran the rejection was terminal: the
   * stale revision stayed in the store, so every following edit and every Run
   * press was rejected the same way and the header looked like a dead button.
   * Re-publishing turns a wedge into a single failed attempt.
   */
  async reportActionFailure(
    ctx: DashboardClientContext,
    action: string,
    error: unknown,
    requestId?: string
  ): Promise<void> {
    const reason = workflowActionFailureReason(error);
    ctx.emit({
      type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
      action,
      error: getErrorMessage(error),
      ...(requestId ? { requestId } : {}),
      ...(reason ? { reason } : {}),
    });
    await this.publishViewIdentity(ctx);
  }

  /**
   * Gate for every command that *starts* execution. ctrlyoke has no path that
   * auto-starts a workflow, so a run-starting command that arrives before the
   * orchestrator finished initializing was never a live user click — the known
   * source is a hosted client flushing a command queued before an extension-host
   * restart, which launched a whole run seconds after VS Code came back. Pause /
   * cancel-pause / stop stay ungated: they only ever reduce activity.
   */
  canStartRun(ctx: DashboardClientContext, action: string): boolean {
    if (this.getOrchestrator()?.isInitialized()) {
      return true;
    }
    Log.warn(
      `[WorkflowMutationCoordinator] Refused to ${action}: ctrlyoke is still starting up. Run-starting commands are ignored until initialization completes.`
    );
    this.showRunActionFailure(
      ctx,
      action,
      new Error("ctrlyoke is still starting up — try again in a moment")
    );
    return false;
  }

  showRunActionFailure(
    ctx: DashboardClientContext,
    action: string,
    error: unknown
  ): void {
    // The startup pipeline already reported this failure to the user.
    if (error instanceof RunDidNotPrepareError) return;
    Log.error(`[WorkflowMutationCoordinator] Failed to ${action}:`, error);
    // A hosted browser client never sees the VS Code notification, so without
    // this the rejected run action is indistinguishable from a dead button.
    void this.reportActionFailure(ctx, action, error);
  }
}
