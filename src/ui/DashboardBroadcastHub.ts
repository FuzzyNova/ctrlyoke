import type {
  WorkflowStep,
  ParallelGroupDefinition,
  WorkflowSummary,
  WorkflowViewAddress,
  WorktreeRunProjection,
  CoordinationScopeSnapshot,
} from "../types/CtrlYokeTypes";
import type { OutputAttemptRef } from "../types/OutputHistoryTypes";
import type {
  FinalStepPhase,
  ExecutionPhase,
  HarnessId,
  ExecutionMode,
  StatusMessageSeverity,
  StepStatus,
} from "../types/DashboardConstants";
import type {
  CliEvent,
  FinalStepStatusDetails,
  CliOutput,
  HeadlessControlTargetMessage,
  HeadlessApprovalRequestMessage,
  UndoExecutionTarget,
} from "../types/WebviewMessageTypes";
import type { WorkspaceSnapshot } from "../types/OutputHistoryTypes";
import type { IDashboardSink } from "../types/IDashboardSink";
import type { IDashboardRegistryEvents } from "../types/IDashboardRegistryEvents";
import { MESSAGE_TYPES } from "../types/DashboardConstants";
import type { CtrlYokeNotificationEvent } from "../core/notifications/NotificationEventFactory";
import type {
  HarnessUsageSnapshot,
  WorkspaceStatsSnapshot,
} from "../types/UsageTypes";
import type { HarnessAvailabilityReport } from "../types/WebviewMessageTypes";

export type DashboardClient = IDashboardRegistryEvents &
  Partial<IDashboardSink>;

/**
 * Broadcasts dashboard updates to every registered dashboard client.
 *
 * All clients (the VS Code panel and browser WebSocket connections)
 * receive ACTIVE_WORKFLOW_CHANGED exclusively through per-client paths such
 * as replayWorkflowStateTo() — never via the hub. The hub's role is limited
 * to broadcasting workflow-registry events and generic messages.
 */
export class DashboardBroadcastHub
  implements IDashboardRegistryEvents, IDashboardSink
{
  private readonly clients: DashboardClient[] = [];
  private readonly summaryListeners: Array<(summary: WorkflowSummary) => void> =
    [];

  addClient(client: DashboardClient): void {
    if (!this.clients.includes(client)) {
      this.clients.push(client);
    }
  }

  removeClient(client: DashboardClient): void {
    const index = this.clients.indexOf(client);
    if (index !== -1) {
      this.clients.splice(index, 1);
    }
  }

  notifyWorkflowAdded(summary: WorkflowSummary): void {
    for (const client of this.clients) {
      client.notifyWorkflowAdded(summary);
    }
  }

  notifyWorkflowDismissed(workflowId: string): void {
    for (const client of this.clients) {
      client.notifyWorkflowDismissed(workflowId);
    }
  }

  notifyWorkflowSummaryUpdated(summary: WorkflowSummary): void {
    for (const client of this.clients) {
      client.notifyWorkflowSummaryUpdated(summary);
    }
    for (const listener of this.summaryListeners) {
      listener(summary);
    }
  }

  /**
   * Host-side observer of every summary this hub broadcasts — instance and
   * external-run alike, since both reach clients only through here.
   */
  onWorkflowSummaryUpdated(listener: (summary: WorkflowSummary) => void): void {
    this.summaryListeners.push(listener);
  }

  /** No-op: ACTIVE_WORKFLOW_CHANGED is sent per-client via replayWorkflowStateTo, never broadcast. */
  notifyActiveWorkflowChanged(_workflowId: string): void {}

  notifyCoordinationScopeUpdated(scope: CoordinationScopeSnapshot): void {
    for (const client of this.clients) {
      client.notifyCoordinationScopeUpdated?.(scope);
    }
  }

  updateWorktreeMerge(
    address: Extract<WorkflowViewAddress, { kind: "run" }>,
    worktree: WorktreeRunProjection
  ): void {
    for (const client of this.clients) {
      client.updateWorktreeMerge?.(address, worktree);
    }
  }

  notifyCliWatchOutput(
    workflowId: string,
    stepIndex: number,
    output: CliOutput,
    prompt?: string
  ): void {
    for (const client of this.clients) {
      client.notifyCliWatchOutput(workflowId, stepIndex, output, prompt);
    }
  }

  notifyCliPromptsExtended(
    workflowId: string,
    steps: any[],
    definitionRevision?: number,
    parallelGroups?: ParallelGroupDefinition[]
  ): void {
    for (const client of this.clients) {
      client.notifyCliPromptsExtended(
        workflowId,
        steps,
        definitionRevision,
        parallelGroups
      );
    }
  }

  notifyHarnessAvailability(
    harnessId: HarnessId,
    report: HarnessAvailabilityReport
  ): void {
    for (const client of this.clients) {
      client.notifyHarnessAvailability(harnessId, report);
    }
  }

  postMessage(message: unknown): void {
    for (const client of this.clients) {
      client.postMessage(message);
    }
  }

  updateHarnessUsage(snapshots: HarnessUsageSnapshot[]): void {
    for (const client of this.clients) {
      client.updateHarnessUsage?.(snapshots);
    }
  }

  updateWorkspaceStats(snapshot: WorkspaceStatsSnapshot): void {
    this.postMessage({
      type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED,
      snapshot,
    });
  }

  /** Broadcast STARTUP_COMPLETE to all currently-registered clients. */
  notifyStartupComplete(): void {
    for (const client of this.clients) {
      client.postMessage({ type: MESSAGE_TYPES.STARTUP_COMPLETE });
    }
  }

  /** No-op: full state is delivered per-client via replayWorkflowStateTo, never broadcast. */
  async updateFileSelected(): Promise<void> {}

  /** Required by IDashboardSink; full state is replayed directly per client. */
  async updateSessionRestored(): Promise<void> {}

  updateExecutionStarted(
    workflowId: string,
    fileName: string,
    totalSteps: number,
    isContinuation?: boolean,
    preserveStepCount?: number,
    reusesRunningTerminal?: boolean,
    executionMode?: ExecutionMode
  ): void {
    for (const client of this.clients) {
      if (executionMode !== undefined) {
        client.updateExecutionStarted?.(
          workflowId,
          fileName,
          totalSteps,
          isContinuation,
          preserveStepCount,
          reusesRunningTerminal,
          executionMode
        );
      } else if (reusesRunningTerminal !== undefined) {
        client.updateExecutionStarted?.(
          workflowId,
          fileName,
          totalSteps,
          isContinuation,
          preserveStepCount,
          reusesRunningTerminal
        );
      } else {
        client.updateExecutionStarted?.(
          workflowId,
          fileName,
          totalSteps,
          isContinuation,
          preserveStepCount
        );
      }
    }
  }

  updateProgress(current: number, total: number, workflowId?: string): void {
    for (const client of this.clients) {
      client.updateProgress?.(current, total, workflowId);
    }
  }

  updateExecutionState(
    state: string,
    workflowId?: string,
    activeStepIndices?: number[],
    stopReason?: import("../types/CtrlYokeTypes").WorkflowStopReason,
    pauseReason?: import("../types/CtrlYokeTypes").WorkflowPauseReason
  ): void {
    for (const client of this.clients) {
      client.updateExecutionState?.(
        state,
        workflowId,
        activeStepIndices,
        stopReason,
        pauseReason
      );
    }
  }

  updateActiveStepIndices(
    activeStepIndices: number[],
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateActiveStepIndices?.(activeStepIndices, workflowId);
    }
  }

  updateExecutionCompleted(workflowId?: string): void {
    for (const client of this.clients) {
      client.updateExecutionCompleted?.(workflowId);
    }
  }

  updateStepStatus(
    stepIndex: number,
    status: {
      state: string;
      duration?: number;
      message?: string;
      endConditionResult?: unknown;
    },
    details?: Record<string, unknown>,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateStepStatus?.(stepIndex, status, details, workflowId);
    }
  }

  updateRetryAttempt(
    stepIndex: number,
    currentRetry: number,
    maxRetries: number,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateRetryAttempt?.(
        stepIndex,
        currentRetry,
        maxRetries,
        workflowId
      );
    }
  }

  updateCliOutput(
    stepIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void {
    for (const client of this.clients) {
      client.updateCliOutput?.(stepIndex, output, workflowId, prompt);
    }
  }

  updateCliStreamingChunk(
    stepIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void {
    for (const client of this.clients) {
      client.updateCliStreamingChunk?.(
        stepIndex,
        chunk,
        phase,
        workflowId,
        timestampMs,
        sequence,
        attemptIndex,
        runIndex
      );
    }
  }

  updateCliStreamingEvents(
    stepIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void {
    for (const client of this.clients) {
      client.updateCliStreamingEvents?.(
        stepIndex,
        events,
        attemptIndex,
        runIndex,
        workflowId,
        phase,
        timestampMs,
        sequence
      );
    }
  }

  updateHeadlessControlTarget(target: HeadlessControlTargetMessage): void {
    for (const client of this.clients) {
      client.updateHeadlessControlTarget?.(target);
    }
  }

  updateHeadlessApprovalRequest(
    request: HeadlessApprovalRequestMessage
  ): boolean {
    let delivered = false;
    for (const client of this.clients) {
      if (!client.updateHeadlessApprovalRequest) continue;
      client.updateHeadlessApprovalRequest(request);
      delivered = true;
    }
    return delivered;
  }

  updateContextWindow(
    stepIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateContextWindow?.(stepIndex, used, size, workflowId);
    }
  }

  updateFinalStepContextWindow(
    loopIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateFinalStepContextWindow?.(loopIndex, used, size, workflowId);
    }
  }

  updateStatusMessage(
    stepIndex: number,
    message: string,
    severity?: StatusMessageSeverity,
    workflowId?: string,
    timestampMs?: number,
    attempt?: OutputAttemptRef
  ): void {
    for (const client of this.clients) {
      client.updateStatusMessage?.(
        stepIndex,
        message,
        severity,
        workflowId,
        timestampMs,
        attempt
      );
    }
  }

  updateStepsExtended(
    steps: any[],
    finalStep?: WorkflowStep | null,
    executionState?: string,
    definitionRevision?: number,
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    runtimePromotionUndoSuppressed?: boolean
  ): void {
    for (const client of this.clients) {
      client.updateStepsExtended?.(
        steps,
        finalStep,
        executionState,
        definitionRevision,
        workflowId,
        parallelGroups,
        runtimePromotionUndoSuppressed
      );
    }
  }

  updateStepColor(
    indices: number[],
    color: string | null,
    definitionRevision?: number,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updateStepColor?.(indices, color, definitionRevision, workflowId);
    }
  }

  updatePromptDeleted(
    fileName: string,
    steps: any[],
    finalStep?: WorkflowStep | null,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.updatePromptDeleted?.(
        fileName,
        steps,
        finalStep,
        parallelGroups,
        definitionRevision,
        workflowId
      );
    }
  }

  updateFinalStep(
    finalStep: WorkflowStep | null,
    workflowId?: string,
    definitionRevision?: number
  ): void {
    for (const client of this.clients) {
      client.updateFinalStep?.(finalStep, workflowId, definitionRevision);
    }
  }

  updateFinalStepStatus(
    status: StepStatus | null,
    loopCount: number,
    phase: FinalStepPhase | null,
    workflowId?: string,
    details?: FinalStepStatusDetails
  ): void {
    for (const client of this.clients) {
      client.updateFinalStepStatus?.(
        status,
        loopCount,
        phase,
        workflowId,
        details
      );
    }
  }

  updateFinalStepOutput(
    loopIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void {
    for (const client of this.clients) {
      client.updateFinalStepOutput?.(loopIndex, output, workflowId, prompt);
    }
  }

  updateFinalStepStreamingChunk(
    loopIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void {
    for (const client of this.clients) {
      client.updateFinalStepStreamingChunk?.(
        loopIndex,
        chunk,
        phase,
        workflowId,
        timestampMs,
        sequence,
        attemptIndex,
        runIndex
      );
    }
  }

  updateFinalStepStreamingEvents(
    loopIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void {
    for (const client of this.clients) {
      client.updateFinalStepStreamingEvents?.(
        loopIndex,
        events,
        attemptIndex,
        runIndex,
        workflowId,
        phase,
        timestampMs,
        sequence
      );
    }
  }

  notifyPromptsReordered(
    steps: WorkflowStep[],
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number
  ): void {
    for (const client of this.clients) {
      client.notifyPromptsReordered?.(
        steps,
        workflowId,
        parallelGroups,
        definitionRevision
      );
    }
  }

  notifyUndoRedoSynced(): void {
    for (const client of this.clients) {
      client.notifyUndoRedoSynced?.();
    }
  }

  updateWorkflowName(
    name: string,
    workflowId?: string,
    definitionRevision?: number
  ): void {
    for (const client of this.clients) {
      client.updateWorkflowName?.(name, workflowId, definitionRevision);
    }
  }

  sendStepUndoDataUpdated(
    target: UndoExecutionTarget,
    workspaceSnapshot?: WorkspaceSnapshot,
    workflowId?: string
  ): void {
    for (const client of this.clients) {
      client.sendStepUndoDataUpdated?.(target, workspaceSnapshot, workflowId);
    }
  }

  notifyNotificationEvent(event: CtrlYokeNotificationEvent): void {
    for (const client of this.clients) {
      client.notifyNotificationEvent?.(event);
    }
  }
}
