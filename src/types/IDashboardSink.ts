import type {
  CliEvent,
  FinalStepStatusDetails,
  HeadlessApprovalRequestMessage,
  HeadlessControlTargetMessage,
  UndoExecutionTarget,
} from "./WebviewMessageTypes";
import type { OutputAttemptRef } from "./OutputHistoryTypes";
import type {
  WorkflowStep,
  WorkflowViewAddress,
  WorktreeRunProjection,
  ParallelGroupDefinition,
  WorkflowValidationWarning,
  WorkflowStopReason,
  WorkflowPauseReason,
} from "./CtrlYokeTypes";
import type {
  FinalStepPhase,
  ExecutionPhase,
  ExecutionMode,
  StepStatus,
  StatusMessageSeverity,
} from "./DashboardConstants";
import type {
  OutputExecutionTarget,
  WorkspaceSnapshot,
} from "./OutputHistoryTypes";
import type { SubWorkflowOutput } from "./CtrlYokeTypes";
import type { CtrlYokeNotificationEvent } from "../core/notifications/NotificationEventFactory";
import type { HarnessUsageSnapshot } from "./UsageTypes";

/**
 * IDashboardSink
 *
 * Minimal interface for posting state updates to the webview dashboard.
 * WorkflowInstance depends on this interface (not the concrete dashboard provider)
 * so it stays free of VS Code API imports.
 *
 * The VS Code dashboard provider satisfies this interface structurally — no `implements`
 * declaration is required.
 */
export interface IDashboardSink {
  updateFileSelected(
    fileName: string,
    steps: any[],
    workflowName?: string,
    finalStep?: WorkflowStep | null,
    finalStepRuntime?: {
      status?: StepStatus;
      loopCount: number;
      phase: FinalStepPhase;
    },
    workflowId?: string,
    workflowProperties?: Record<string, unknown>,
    parallelGroups?: ParallelGroupDefinition[],
    activeStepIndices?: number[],
    schemaWarnings?: WorkflowValidationWarning[]
  ): Promise<void>;

  updateSessionRestored(
    fileName: string,
    steps: any[],
    results: any[],
    executionState: string,
    currentIndex: number,
    workflowName?: string,
    finalStep?: WorkflowStep | null,
    finalStepRuntime?: {
      status?: StepStatus;
      loopCount: number;
      phase: FinalStepPhase;
    },
    workflowId?: string,
    workflowProperties?: Record<string, unknown>,
    parallelGroups?: ParallelGroupDefinition[],
    activeStepIndices?: number[],
    definitionRevision?: number,
    schemaWarnings?: WorkflowValidationWarning[],
    stopReason?: WorkflowStopReason,
    pauseReason?: WorkflowPauseReason
  ): Promise<void>;

  updateExecutionStarted(
    workflowId: string,
    fileName: string,
    totalSteps: number,
    isContinuation?: boolean,
    preserveStepCount?: number,
    reusesRunningTerminal?: boolean,
    executionMode?: ExecutionMode
  ): void;

  updateProgress(current: number, total: number, workflowId?: string): void;

  updateExecutionState(
    state: string,
    workflowId?: string,
    activeStepIndices?: number[],
    stopReason?: WorkflowStopReason,
    pauseReason?: WorkflowPauseReason
  ): void;

  updateActiveStepIndices?(
    activeStepIndices: number[],
    workflowId?: string
  ): void;

  updateExecutionCompleted?(workflowId?: string): void;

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
  ): void;

  updateRetryAttempt(
    stepIndex: number,
    currentRetry: number,
    maxRetries: number,
    workflowId?: string
  ): void;

  /**
   * `prompt` is the attempt's prompt. Send it whenever it is known; an update
   * without it keeps the prompt the dashboard already holds for the attempt.
   */
  updateCliOutput(
    stepIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void;

  updateSubWorkflowSettled?(data: {
    target: OutputExecutionTarget;
    runIndex: number;
    attemptIndex: number;
    timestampMs: number;
    sequence: number;
    output: SubWorkflowOutput;
    workflowId?: string;
  }): void;

  updateCliStreamingChunk(
    stepIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void;

  updateCliStreamingEvents(
    stepIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void;

  updateHeadlessControlTarget?(target: HeadlessControlTargetMessage): void;
  updateHeadlessApprovalRequest?(
    request: HeadlessApprovalRequestMessage
  ): boolean;

  updateContextWindow(
    stepIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void;

  updateFinalStepContextWindow(
    loopIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void;

  updateStatusMessage(
    stepIndex: number,
    message: string,
    severity?: StatusMessageSeverity,
    workflowId?: string,
    /** Origination time on the extension-host clock. Must be threaded through to
     *  the webview rather than re-stamped on receipt — see PostMessageDashboardSink. */
    timestampMs?: number,
    /** The attempt the message is about; omitted for run-level messages. */
    attempt?: OutputAttemptRef
  ): void;

  updateStepsExtended(
    steps: any[],
    finalStep?: WorkflowStep | null,
    executionState?: string,
    definitionRevision?: number,
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    runtimePromotionUndoSuppressed?: boolean
  ): void;

  updateStepColor(
    indices: number[],
    color: string | null,
    definitionRevision?: number,
    workflowId?: string
  ): void;

  updatePromptDeleted(
    fileName: string,
    steps: any[],
    finalStep?: WorkflowStep | null,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number,
    workflowId?: string
  ): void;

  updateFinalStep(
    finalStep: WorkflowStep | null,
    workflowId?: string,
    definitionRevision?: number
  ): void;

  /**
   * `details` merges into the finalStep's `_runtime`, as `updateStepStatus`'s
   * does for a queue step (a workflow step announces its child run this way).
   */
  updateFinalStepStatus(
    status: StepStatus | null,
    loopCount: number,
    phase: FinalStepPhase | null,
    workflowId?: string,
    details?: FinalStepStatusDetails
  ): void;

  /** `prompt` follows the same rule as `updateCliOutput`'s. */
  updateFinalStepOutput(
    loopIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void;

  updateFinalStepStreamingChunk(
    loopIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void;

  updateFinalStepStreamingEvents(
    loopIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void;

  notifyPromptsReordered(
    steps: WorkflowStep[],
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number
  ): void;

  /** Called after webview undo/redo to acknowledge the sync (no-op response needed; kept for extensibility). */
  notifyUndoRedoSynced(): void;

  updateWorkflowName(
    name: string,
    workflowId?: string,
    definitionRevision?: number
  ): void;

  sendStepUndoDataUpdated(
    target: UndoExecutionTarget,
    workspaceSnapshot?: WorkspaceSnapshot,
    workflowId?: string
  ): void;

  /** Deliver a ctrlyoke notification event (completion or hook) to the sink. */
  notifyNotificationEvent?(event: CtrlYokeNotificationEvent): void;

  /** Broadcast normalized provider quota plus ctrlyoke-observed usage. */
  updateHarnessUsage(snapshots: HarnessUsageSnapshot[]): void;

  updateWorktreeMerge(
    address: Extract<WorkflowViewAddress, { kind: "run" }>,
    worktree: WorktreeRunProjection
  ): void;
}
