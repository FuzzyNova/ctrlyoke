import {
  adoptLinkedSteps,
  linkScopeAfterPatch,
} from "../types/StepPresetLinks";
import {
  findRecordedWorktree,
  validateRecordedWorktree,
} from "./orchestration/RecordedWorktreeValidator";
import type { HookArtifact } from "./notifications/NotificationEventFactory";
import {
  DERIVED_NOTIFICATION_EVENTS,
  RUN_CONTINUATION_ACTIONS,
  HOOK_EVENT_NAMES,
} from "../types/DashboardConstants";
import * as fs from "fs";
import * as path from "path";
import {
  getWorkflowStepText,
  hasExecutableSteps,
} from "../types/CtrlYokeTypes";
import * as os from "os";
import { PromptFileParser } from "./PromptFileParser";
import type { PromptFileResolutionInput } from "./PromptFileResolutionOptions";
import { rebaseWorkflowStepPaths } from "./WorkflowStepPathRebaser";
import { PromptQueue, type ParallelGroupMemberInsertion } from "./PromptQueue";
import { withPositionalStepIds } from "./StepIdentity";
import { reserveTestLineage } from "./orchestration/HiddenLineageReservation";
import { AwaitingInputRecorder } from "./orchestration/AwaitingInputRecorder";
import {
  outputTargetKey,
  type OutputTargetKey,
} from "../utils/OutputTargetKeys";
import { isActiveQueueWorkRunning } from "./ParallelGroupRuntime";
import {
  WorkingFileManager,
  type RunDefinitionRejection,
  type WorkingFilePropertiesResult,
} from "./WorkingFileManager";
import { describeRunDefinitionChanges } from "../utils/RunDefinitionAnchor";
import { formatStepTargetLabel } from "../utils/FinalStepLabels";
import {
  selectTerminalFailure,
  TERMINAL_FAILURE_KINDS,
} from "../utils/TerminalFailure";
import { assertDefinitionRevision } from "./orchestration/RevisionPrecondition";
import { buildChildDefinitionSnapshot } from "./ChildDefinitionBuilder";
import {
  buildDefinitionSnapshot,
  buildEphemeralWorkflowStep,
  buildMergedFinalStepEdit,
  buildMergedStepEdit,
  sanitizeClipboardWorkflowStep,
  stripViewOnlyWorkflowStepFields,
} from "./WorkflowStepSanitizer";
import { HarnessIntegration, HarnessStatus } from "./HarnessIntegration";
import {
  EndConditionEvaluator,
  type EvaluationResult,
} from "./EndConditionEvaluator";
import { EndConditionHandler } from "./EndConditionHandler";
import {
  WorkflowExecutor,
  WorkflowExecutionContext,
  type TargetStreamingChunkData,
  type TargetStreamingEventsData,
} from "./WorkflowExecutor";
import { HeadlessApprovalPolicyService } from "./HeadlessApprovalPolicyService";
import {
  PromptFile,
  PromptStep,
  WorkflowStep,
  SubWorkflowStep,
  isPromptStep,
  QueueState,
  HarnessId,
  EXECUTION_STATES,
  WorkingFile,
  WorkflowAttemptTarget,
  WorkflowAttemptTransition,
  WorkflowPauseReason,
  WorkflowRuntimeState,
  WorkflowRuntimeTransition,
  WorkflowSummary,
  type WorkflowLineageDescriptor,
  type WorktreeRunProjection,
  type WorktreeConfig,
  type WorktreeCompletionResult,
  DynamicQueueConfig,
  deriveWorkflowFinalStepSummary,
  type RunRef,
  type ParsedPromptFile,
  type WorkflowKey,
  type WorkflowLineageCreationOptions,
  type RunnerHostIdentity,
  type ParallelGroupDefinition,
  type SubWorkflowRuntimeMetadata,
  unfinishedStepsRefusal,
} from "../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  FileSubWorkflowSource,
  RunAddress,
  SubWorkflowControl,
  SubWorkflowHost,
  SubWorkflowInstance,
  ChildRunLaunchContext,
  ChildDefinitionSeed,
  SubWorkflowLoadOptions,
  SubWorkflowParentLink,
  InlineParentDefinition,
  ChildRunPath,
  RunnerTreeLease,
} from "../types/SubWorkflowTypes";
import {
  isChildRunAddress,
  isFileSubWorkflowSource,
  SUB_WORKFLOW_SOURCE_KINDS,
} from "../types/SubWorkflowTypes";
import { wrapperBodyOf } from "./InlineProjection";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import type {
  CoordinationParticipant,
  DescendantAttention,
} from "../types/CtrlYokeTypes";
import {
  formatChildRunSegment,
  formatChildRunSelector,
} from "../utils/ChildRunSelector";
import {
  ChildRunDirectActionError,
  assertChildRunContinuable,
} from "./orchestration/ChildRunDirectAction";
import {
  ChildRunStore,
  hostVarsOf,
  rebuildChildChain,
  resolveChildLaunch,
} from "./orchestration/ChildRunStore";
import { mergeSettingsDefaults } from "./SettingsDefaults";
import { inheritedParentRootOf } from "../utils/InlineSubWorkflowMaterializer";
import type { RunTreeLockHosts } from "./orchestration/RunTreeLockHost";
import { WorkflowLineageRepository } from "./orchestration/WorkflowLineageRepository";
import {
  isRestoredTestIsolation,
  readRunLaunch,
} from "./orchestration/RunLaunchContextReader";
import { resolveReportedScriptProperties } from "../utils/ScriptComparison";
import { assertNewWorkAllowed } from "../utils/ProcessReplacementGate";
import { pathsEqual } from "../utils/PathCasing";
import { VarSubstitutor } from "../utils/VarSubstitutor";
import { generateWorkflowNameFromPrompt } from "../utils/workflowNaming";
import {
  USER_FEEDBACK_SEVERITY,
  ACTION_TYPES,
  ACTIVE_EXECUTION_STATES,
  COMPARE_SOURCES,
  PAUSE_REASON_CODES,
  CONDITION_ACTIONS,
  DEFAULT_WORKFLOW_NAME,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  PARALLEL_GROUP_ADMISSION,
  getEffectiveParallelGroupWidth,
  QUEUE_POSITION,
  queuePositionForAction,
  RUNNER_IDS,
  SESSION_KINDS,
  TERMINAL_END_REASONS,
  TERMINAL_SESSION_STATUS,
  STATUS_MESSAGE_SEVERITY,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  PROMPT_DIAGNOSTIC_CODES,
  PROMPT_INPUT_CAPABILITY_KEYS,
  EXECUTION_PHASES,
  FAILURE_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  STEP_STATUS,
  STEP_KEY_FORMAT,
  WORKFLOW_ATTEMPT_COMMANDS,
  WORKFLOW_RUNTIME_COMMANDS,
  WORKFLOW_TELEMETRY_OUTCOMES,
  WORKTREE_MODES,
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
  type ActionType,
  type ExecutionMode,
  type QueuePosition,
  type TerminalEndReason,
  type WorkflowTelemetryOutcome,
  type ApprovalDecision,
  INSERT_STEP_SOURCES,
  INSERT_STEP_SOURCE_LABELS,
  type RunCancelCause,
  type InsertStepSource,
} from "../types/DashboardConstants";
import type { IDashboardSink } from "../types/IDashboardSink";
import { WorkflowTaggedSink } from "./WorkflowTaggedSink";
import type {
  CliEvent,
  CliOutput,
  HeadlessApprovalRequestMessage,
  HeadlessControlTargetMessage,
} from "../types/WebviewMessageTypes";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
} from "../types/PresetsPatch";
import { hasPresetsPatch, mergePresetsPatch } from "../utils/PresetsPatch";
import { Log } from "../utils/Log";
import { getWorkspaceModelReasoningEfforts } from "../utils/WorkspaceModelReasoningEfforts";
import {
  reportWorkflowStarted,
  reportWorkflowCompleted,
} from "../utils/TelemetryEvents";
import { getErrorMessage } from "../utils/ErrorUtils";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { exceedsLimit } from "../utils/LimitUtils";
import {
  getEffectiveMaxStepsSource,
  resolveWorkflowMaxSteps,
  resolveEffectiveMaxSteps,
} from "../utils/QueueLimitUtils";
import { buildQueueSizeLimitStopReason } from "../utils/GuardrailStopMessages";
import { resolveWorkflowTrustSourcePath } from "../utils/WorkflowTrustIdentity";
import {
  runDefinitionSourceOf,
  type RunDefinitionSource,
} from "./orchestration/RunTrustSource";
import {
  SettingsPropertyResolver,
  type ResolvedExecutionTarget,
} from "../utils/SettingsPropertyResolver";
import { RunStartView } from "../utils/RunStartView";
import {
  inheritsParentExecutionRoot,
  resolveWorktreeForStart,
  type WorkspaceWorktreeResolution,
} from "../utils/WorktreeResolution";
import { isCli } from "../utils/RuntimeMode";
import { isolateDescendantWorktree } from "../utils/TestRunPlacement";
import {
  createNoWorktreeExecutionWorkspace,
  getCurrentApprovedExternalRoots,
  PlatformAdapter,
} from "../platform/PlatformAdapter";
import {
  getExecutionWorkspaceIdentity,
  type ExecutionWorkspace,
  type HeadlessApprovalRequestContext,
  type HeadlessApprovalResolution,
  type McpToolSkillRunContext,
} from "../types/WorkflowContextTypes";
import { TypedEmitter } from "../utils/TypedEmitter";
import { forwardSubWorkflowControl } from "./orchestration/SubWorkflowControlRelay";
import type { HarnessUsageSnapshot } from "../types/UsageTypes";
import {
  ExecutionRootLeaseManager,
  ExecutionLeaseConflictError,
  type ExecutionLeaseHandle,
} from "./orchestration/ExecutionRootLeaseManager";
import { CoordinationParticipantRegistry } from "./orchestration/ExecutionRootCoordination";
import {
  WorktreeManager,
  prepareParentCheckoutForWorktreeChild,
  type CompleteManagedRunOptions,
  type WorktreeInfo,
  type WorktreeSetupRunner,
} from "./orchestration/WorktreeManager";
import {
  ScriptExecutionReporter,
  type ScriptExecutionReporterContext,
} from "./orchestration/ScriptExecutionReporter";
import {
  ScriptProcessRunner,
  buildScriptProcessEnv,
  resolveScriptInvocation,
  type ScriptProcessResult,
} from "./orchestration/ScriptProcessRunner";

// Import orchestration classes
import {
  PromptFileLoader,
  type WorkingFileLoadOptions,
} from "./orchestration/PromptFileLoader";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "./orchestration/SettingsDefaultsSources";
import { tryEnsureRunSettingsSnapshot } from "./orchestration/RunSettingsSnapshotMigrator";
import { PromptFileWatcher } from "./orchestration/PromptFileWatcher";
import { createPriorContextResolver } from "./orchestration/AddressedPriorContextResolver";
import {
  OutputHistoryManager,
  type DefinitionRevisionContext,
} from "./orchestration/OutputHistoryManager";
import {
  getSignedStepIndex,
  StatusMessageReporter,
} from "./orchestration/StatusMessageReporter";
import { SessionActivityRecorder } from "./orchestration/SessionActivityRecorder";
import {
  isExternalOwnedLock,
  readWorkflowLockOwnershipInspection,
} from "../utils/WorkflowLockInspector";
import { RunnerLockCoordinator } from "./orchestration/RunnerLockCoordinator";
import {
  WorkflowStartupPipeline,
  type ManagedWorktreeCleanup,
  type WorkflowStartupContextPort,
  type WorkflowStartupLifecyclePort,
  type WorkflowStartupPipelinePort,
} from "./orchestration/WorkflowStartupPipeline";
import type { PendingParallelGroupRange } from "./ParallelGroupTopology";
import { IntegrationFactory } from "./IntegrationFactory";
import { HarnessCapabilityRegistry } from "./HarnessCapabilityRegistry";
import { notifyUserFeedback, type UserFeedbackSink } from "./UserFeedbackSink";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../utils/SecretRedactionService";
import {
  analyzeCompatibility,
  enumerateCompatibilityTargets,
} from "../types/CompatibilityAnalyzer";
import type { CompatibilityDiagnostic } from "../types/CompatibilityTypes";
import type { ResolvedProperties } from "../types/ExecutionPropertyTypes";
import { spawnIdentityHash } from "../types/ExecutionSpawnIdentity";
import { WorkspaceSnapshotService } from "../utils/WorkspaceSnapshotService";
import type {
  OutputExecutionTarget,
  UndoExecutionTarget,
} from "../types/OutputHistoryTypes";
import {
  OutputCaptureBuffer,
  type OutputCaptureCallbacks,
  type PromptStartData,
  type PromptCompleteData,
  type TargetAttemptCompleteData,
  type TargetAttemptStartData,
} from "./OutputCaptureBuffer";
import { WorkflowStateMachine } from "./WorkflowStateMachine";
import type { ExternalRunWatchInstance } from "./orchestration/ExternalRunWatchCoordinator";
import type { RunLifecycleInstancePort } from "./orchestration/RunLifecycleService";
import type { DashboardHostActions, FileWatcherFactory } from "./HostPorts";
import type { RunViewPublisherInstance } from "./orchestration/RunViewPublisher";
import {
  buildTerminalStartedMessage,
  buildTerminalEndedMessage,
  buildTerminalRemovedMessage,
  getPtyProcessManager,
  ptyPostMessage,
  resolveShellInvocation,
  toPtySpawnArgs,
} from "./harness/PtyProcessManager";
import { getShellInvocationError } from "../utils/ShellCatalog";
import { getTargetStreamingStepName } from "../utils/TargetStreamingStepName";

export type {
  PromptAttemptStats,
  PromptStartData,
  PromptCompleteData,
  TargetAttemptCompleteData,
  TargetAttemptStartData,
} from "./OutputCaptureBuffer";

/**
 * WorkflowInstance
 *
 * RESPONSIBILITY: Single Workflow Execution Lifecycle
 *
 * Encapsulates all per-workflow state that was previously scattered across
 * the original monolithic manager:
 *   - PromptQueue (state machine)
 *   - WorkflowExecutor (execution loop)
 *   - EndConditionHandler / EndConditionEvaluator
 *   - PromptFileLoader / PromptFileWatcher
 *   - OutputHistoryManager
 *   - active target resources, currentPromptFile, startPending, lastKnownStepCount
 *
 * Dependencies that span multiple workflows (integrations, status bar, template
 * importing) remain in WorkflowOrchestrator and are injected as callbacks:
 *   - integrationFactory                → creates per-run execution integrations
 *   - getDetectorIntegration(harness?)  → returns detector singleton for pre-flight checks
 *   - onWorkflowNameChange(name)        → propagate name to CLI tabs
 *   - onStatusBarUpdate()               → trigger orchestrator status bar refresh
 *
 * Phase 1: WorkflowOrchestrator holds exactly one instance.
 * Phase 2: Multiple instances run in parallel (one per open workflow).
 */

/** What a launching parent hands a continued child run (D6). */
interface ContinuationSubWorkflowOptions {
  parentRun: SubWorkflowParentLink;
  treeLease?: RunnerTreeLease;
  parentExecution: { executionRoot: string; executionCheckoutRoot: string };
  delegationChain: readonly string[];
  parentDefinition?: InlineParentDefinition;
}

interface ActiveTargetResources {
  target: WorkflowAttemptTarget;
  attemptIndex?: number;
  integration?: HarnessIntegration;
  processRunner?: ScriptProcessRunner;
  ptySessionId?: string;
  subWorkflow?: SubWorkflowControl;
}

/**
 * Shown when a Continue arrives while a Stop of the paused run is still
 * ending it: the Stop was pressed first, so the Continue is ignored.
 */
export const PAUSED_STOP_IGNORES_CONTINUE_MESSAGE =
  "Continue ignored: the paused workflow is being stopped.";

/** What a run's end keeps of its worktree reservation, and what it settles. */
interface RunEndReservation {
  /** Kept: worktree, lease and runner lock stay held. */
  readonly preserveWorktreeReservation: boolean;
  /** The run's worktree is settled. */
  readonly terminalWorktreeRun: boolean;
  /** ...and it is a managed one (commit, land, merge per config). */
  readonly managedTerminalRun: boolean;
}

/**
 * The strict artifact cleanup of the integrations a run's end settled: it
 * decides whether a managed worktree may land.
 */
interface StrictArtifactCleanup {
  readonly strictArtifactCleanupSucceeded: boolean;
  readonly strictArtifactCleanupMessage: string | undefined;
}

/** The file a file-child seed was read from (its snapshot's `sourcePath`). */
function fileSeedSourcePath(seed: ChildDefinitionSeed): string | undefined {
  const body = wrapperBodyOf(seed.wrapper);
  return seed.source === SUB_WORKFLOW_SOURCE_KINDS.FILE &&
    body?.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE
    ? body.snapshot.sourcePath
    : undefined;
}

/** `cleanup` with one more failure, which blocks the worktree's landing. */
function withStrictCleanupFailure(
  cleanup: StrictArtifactCleanup,
  message: string | undefined
): StrictArtifactCleanup {
  return {
    strictArtifactCleanupSucceeded: false,
    strictArtifactCleanupMessage: [
      cleanup.strictArtifactCleanupMessage,
      message,
    ]
      .filter(Boolean)
      .join("; "),
  };
}

/** A managed worktree's `merge` and `keep`, as its settlement applies them. */
interface ManagedWorktreeSettlement {
  readonly merge: boolean;
  readonly keep: boolean;
}

/** The settlement a worktree config asks for; non-managed configs ask none. */
function managedWorktreeSettlement(
  config: WorkspaceWorktreeResolution["config"]
): ManagedWorktreeSettlement {
  const managed = config?.mode === WORKTREE_MODES.MANAGED ? config : undefined;
  return { merge: managed?.merge === true, keep: managed?.keep === true };
}

export interface WorkflowInstanceExecutionOptions {
  /**
   * Host-level changes to a workflow file after it parses and before its
   * working file is written (the CLI's `--var` overrides, D11). Runs only for
   * a file load, never for an inline definition. A throw fails the load.
   */
  prepareParsedWorkflow?: (workflow: PromptFile) => void;
  subWorkflowHost?: SubWorkflowHost;
  ancestorPaths?: readonly string[];
  /**
   * The usage guard's quota reader for hosts with no live usage service (the
   * CLI reads the stored snapshots). Without it the instance answers from
   * `getHarnessUsageSnapshots`' cache.
   */
  readHarnessQuota?: WorkflowExecutionContext["readHarnessQuota"];
  /**
   * The process's run tree locks, under which a joined child is continued
   * directly (design §7.2). Without it a direct continue is refused.
   */
  runTreeLockHosts?: RunTreeLockHosts;
}

/**
 * A direct continue of a joined child (design §7.2): it runs under its
 * root's tree lock, held by a {@link RunTreeLockHost}, with no parent step
 * to settle into.
 */
export interface ChildContinuationOptions {
  readonly treeLease: RunnerTreeLease;
}

/** `setTimeout` fires immediately for delays above this (2^31 - 1 ms). */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Whether two pause reasons describe the same usage-guard pause. */
function isSameUsageGuardPause(
  a: WorkflowPauseReason,
  b: WorkflowPauseReason
): boolean {
  return (
    a.code === b.code &&
    a.harnessId === b.harnessId &&
    a.resumeAt === b.resumeAt
  );
}

export class WorkflowInstance
  implements
    RunLifecycleInstancePort,
    RunViewPublisherInstance,
    ExternalRunWatchInstance,
    SubWorkflowInstance
{
  private readonly lineageRepository = new WorkflowLineageRepository();
  /** Unique identifier — stable for this instance's lifetime */
  readonly id: string;
  /** Editable display name (kept in sync with queue's workflowName) */
  workflowName: string = "";
  /** Path to the source prompt/workflow file (or generated name for ephemerals) */
  filePath: string = "";
  /** Authored source used as the semantic base for standalone prompt-file refs. */
  private sourceDefinitionPath?: string;
  /**
   * An inline child's trust identity, inherited from its parent (D13); only
   * {@link getWorkflowTrustSourcePath} reads it, never reference resolution.
   */
  private inheritedTrustIdentityPath?: string;
  /** Creation timestamp (ms since epoch) */
  readonly createdAt: number;
  /** Timestamp when execution last started (ms since epoch), 0 if never started */
  startedAt: number = 0;

  // ─────────────────────────────────────────────────────────────────────────
  // Per-workflow execution state
  // ─────────────────────────────────────────────────────────────────────────
  readonly promptFileParser: PromptFileParser;
  readonly promptQueue: PromptQueue;
  workflowExecutor: WorkflowExecutor;
  private readonly workflowRuntime: WorkflowStateMachine;
  /** Immutable state/execution roots captured when this instance is created. */
  private executionWorkspace: ExecutionWorkspace;
  private readonly defaultExecutionWorkspace: ExecutionWorkspace;
  private executionWorkspaceIdentity: string;
  /** Worktree selection resolved for the current run, including its origin. */
  private worktreeResolution: WorkspaceWorktreeResolution = {
    origin: "default",
  };

  private canReuseExecutionIntegration(
    integration: HarnessIntegration
  ): boolean {
    const identity = integration.getExecutionWorkspaceIdentity();
    return (
      identity === undefined || identity === this.executionWorkspaceIdentity
    );
  }
  private endConditionEvaluator: EndConditionEvaluator;
  private endConditionHandler: EndConditionHandler;
  private readonly worktreeManager: WorktreeManager;
  private activeWorktree: WorktreeInfo | undefined;
  /**
   * Merge/keep intent captured alongside `activeWorktree` at the moment it
   * was resolved. `worktreeResolution` gets overwritten by the next resolve
   * (e.g. resuming after the workflow's worktree config changed), so by the
   * time a stale `activeWorktree` needs settling, `worktreeResolution.config`
   * no longer describes it — this does.
   */
  private activeWorktreeSettlement: ManagedWorktreeSettlement | undefined;

  /** Reference to the loaded source prompt file */
  private currentPromptFile?: { filePath: string; promptFile: PromptFile };
  private loadedParentRun?: SubWorkflowParentLink;
  /** Recorded on a fresh child run's first manifest write; never on a continuation. */
  private loadedLaunchContext?: ChildRunLaunchContext;
  /**
   * The launch context the run restored from disk recorded for itself. A
   * continued child (D6) resolves its checkouts and references from this,
   * never from what its parent hands it now.
   */
  private restoredLaunchContext?: ChildRunLaunchContext;
  /** `testIsolation` of the launch context a continued run recorded (I11), even with no parent link. */
  private restoredTestIsolation = false;
  /**
   * The workflow this run is a Test run of (I4): from the launch, or from its
   * lineage's descriptor when the run is reopened. Shown on its summary.
   */
  private testRunOf?: NonNullable<WorkflowLineageDescriptor["testRunOf"]>;
  /**
   * The RunRef a child launch reserved its lineage's runner lock under (I5).
   * Set between the load that reserved it and the promotion that consumes
   * it; while set, this instance holds a lock for a run that does not exist.
   */
  private reservedChildRunRef?: RunRef;
  private descendantAttention: DescendantAttention | undefined;
  private inheritedParentExecution?: {
    executionRoot: string;
    executionCheckoutRoot: string;
  };
  /** Who this instance's runner locks name as their holder. */
  private readonly runnerHostIdentity: RunnerHostIdentity;
  /**
   * This run is a child continued directly under its root's tree lock
   * (design §7.2): it has no launching parent, so its recorded launch
   * context alone says where it executes.
   */
  private directChildContinuation = false;
  /**
   * The owner tokens of every blocked ancestor, root first. The launch
   * request is its only source (via the load options or the continuation
   * options); the lease, the worktree ensure and the executor context read it.
   */
  private loadedDelegationChain: readonly string[] = [];
  /** The parent definition an inline child was authored in, if this is one. */
  private inheritedParentDefinition?: InlineParentDefinition;
  /** Race-condition guard: prevents duplicate workflow starts */
  startPending: boolean = false;
  /**
   * A `resume()` of a PAUSED run has made it RUNNING but has not begun its
   * setup yet (it may be waiting for the paused execution to unwind, or
   * have only just marked its `preDispatchStartup`): nothing is in flight
   * and nothing is in setup, so `stop()` treats it as the pause it still is.
   */
  private resumeEnteringSetup = false;
  /**
   * The `stop()` ending a paused run (`stopIdlePausedRun`), while it runs. A
   * second stop joins it instead of driving the run through the
   * cancellation path, and `resume()` leaves the run alone meanwhile.
   */
  private pausedRunStop: Promise<void> | undefined;
  /**
   * Set while a start or resume is preflighting / running worktree setup and
   * has not dispatched a step yet (cleared by `beginExecution`). A stop in
   * this window must not cancel or skip the current step, which never ran,
   * and the next start waits on `settled` so it cannot interleave with the
   * stopped startup's reservation release. `stopRequestBaseline` is the
   * `stopRequestCount` the startup began with (see
   * `isStopRequestedDuringStartup`).
   */
  private preDispatchStartup:
    | {
        readonly settled: Promise<void>;
        readonly settle: () => void;
        readonly stopRequestBaseline: number;
      }
    | undefined;
  /**
   * The worktree `setup` command's process runner while it runs. It is not a
   * target resource (no step has been dispatched), so `stop()` cancels it
   * explicitly: Stop kills setup the same way it kills a pre-condition or a
   * script step.
   */
  private activeWorktreeSetupRunner: ScriptProcessRunner | undefined;
  /**
   * Armed only while a managed worktree settles (`settleManagedWorktree`).
   * Stop aborts it so a lane queued behind a sibling's settlement or merge
   * ends that wait at once instead of after `WORKTREE_MERGE_LEASE_WAIT_MS`.
   * A stop that arrived before settlement began and has returned leaves the
   * settlement alone: a stopped managed run still lands its work, queued
   * behind its siblings. One still waiting for this execution to settle
   * does not (`stopAwaitingExecutionSettlement`). Either way a free lock is
   * still taken, so an aborted wait changes only a contended settlement.
   */
  private activeWorktreeSettlementAbort: AbortController | undefined;
  /**
   * A stop of a paused run is waiting for its execution to unwind and settle
   * (`waitForPausedExecutionToSettle`). A managed worktree settlement that
   * starts meanwhile (a Continue made the run RUNNING, so the stop's request
   * ends it as terminal) starts with its wait already aborted: that stop
   * would otherwise wait out a sibling's settlement or merge, and checked
   * `activeWorktreeSettlementAbort` only on entry.
   */
  private stopAwaitingExecutionSettlement = false;
  /** Deduplicates overlapping eager working-file creation requests */
  private ensureWorkingFilePromise: Promise<void> | undefined;
  /** Tracks prompt count to detect MCP-triggered merges */
  private lastKnownStepCount: number = 0;
  /** Tracks workflow name to detect changes and push them to the dashboard */
  private lastKnownWorkflowName: string = "";
  /** One-shot marker for the automatic topology echo caused by promotion. */
  private runtimePromotionUndoSuppressed = false;
  /**
   * When a prompt is sent with Run intent while the workflow is still cancelling,
   * we can't execute immediately. This stores the harness override so that once
   * confirmStopped fires (cancelling → stopped) we auto-continue rather than
   * leaving the user with a pending step they have to manually resume.
   * null = no deferred run pending.
   */
  private pendingRunAfterCancel: { harness: HarnessId | undefined } | null =
    null;
  /**
   * The usage guard's automatic resume: one timer per paused instance, keyed
   * by the pause reason it was armed for.
   */
  private usageGuardResumeTimer:
    { reason: WorkflowPauseReason; cancel: () => void } | undefined;
  /**
   * Harnesses the user resumed past a full quota window, with the epoch ms
   * the override lasts until (undefined: until this instance is disposed).
   * Memory only; never persisted.
   */
  private readonly usageGuardOverrides = new Map<string, number | undefined>();
  /** `--wait-for-quota` for this instance's executions. Memory only; never a setting. */
  private waitForQuotaOnExhaustion = false;
  private readonly runnerLockCoordinator: RunnerLockCoordinator;
  /** Shared lease for the execution root used by this run. */
  private executionLease: ExecutionLeaseHandle | undefined;
  /** The RunRef this instance is currently executing, if any. Distinct from any client's viewed run. */
  private executionRunRef: RunRef | undefined;
  /**
   * The run-start view startup or continue resolved for the execution about
   * to start; handed to the executor and cleared when that execution settles.
   */
  private runStartView: RunStartView | undefined;
  private executionSettledPromise: Promise<void> = Promise.resolve();
  private resolveExecutionSettled: (() => void) | undefined;
  /**
   * How long `shutdown()` lets an already-cancelled run settle after durable
   * state is flushed. Deliberately short: VS Code's exit path should not stall
   * on a harness that is slow to acknowledge cancellation, and startup recovery
   * already repairs a run that never settled.
   */
  private static readonly SHUTDOWN_SETTLE_TIMEOUT_MS = 1_500;

  /**
   * How long `stop()` waits for an execution that has already confirmed
   * PAUSED to finish unwinding. It ends in milliseconds; the bound only keeps
   * a stop from hanging if it never does (the stop then takes the
   * cancellation path, as it did before).
   */
  private static readonly PAUSED_UNWIND_TIMEOUT_MS = 5_000;

  /** Per-workflow dashboard sink (wrapped with WorkflowTaggedSink to inject workflowId) */
  private readonly dashboardSink: IDashboardSink | undefined;
  private readonly headlessApprovalPolicyService: HeadlessApprovalPolicyService;
  private readonly attentionChangedEmitter = new TypedEmitter<void>();
  public readonly onAttentionChanged = this.attentionChangedEmitter.event;
  private static readonly UNADDRESSED_AWAITING_KEY = "";
  private readonly hookAwaitingTargets = new Map<
    string,
    WorkflowAttemptTarget | undefined
  >();
  private readonly lastHookAwaitingTimestampByTarget = new Map<
    string,
    number
  >();

  get isAwaitingInput(): boolean {
    return (
      this.hookAwaitingTargets.size > 0 ||
      this.headlessApprovalPolicyService.getPendingRequests().length > 0
    );
  }
  /**
   * Fold a hook artifact into the awaiting-input state for its attempt target:
   * an awaiting-input event sets it, a busy event (the AI is working again)
   * clears that target only, and another workflow's artifact is ignored.
   */
  protected handleHookArtifact(artifact: HookArtifact): void {
    if (artifact.workflowId !== this.id) return;
    const waiting =
      artifact.hookEvent === DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT;
    const busy =
      artifact.hookEvent === HOOK_EVENT_NAMES.USER_PROMPT_SUBMIT ||
      artifact.hookEvent === HOOK_EVENT_NAMES.PRE_TOOL_USE ||
      artifact.hookEvent === HOOK_EVENT_NAMES.POST_TOOL_USE;
    if (!waiting && !busy) return;
    const target =
      this.attemptTargetForPromptIndex(artifact.promptIndex) ??
      this.getCurrentCancellationTarget();
    const key = target
      ? outputTargetKey(target)
      : WorkflowInstance.UNADDRESSED_AWAITING_KEY;
    if (waiting) {
      const previousTimestamp =
        this.lastHookAwaitingTimestampByTarget.get(key) ?? -Infinity;
      this.lastHookAwaitingTimestampByTarget.set(
        key,
        Math.max(previousTimestamp, artifact.timestamp)
      );
      const alreadyWaiting = this.hookAwaitingTargets.has(key);
      this.hookAwaitingTargets.set(key, target);
      if (!alreadyWaiting) {
        this.fireAttentionChanged();
      } else {
        this.syncAwaitingInputRecorder();
      }
    } else if (
      artifact.timestamp >=
      (this.lastHookAwaitingTimestampByTarget.get(key) ?? -Infinity)
    ) {
      if (this.hookAwaitingTargets.delete(key)) {
        this.fireAttentionChanged();
      }
    }
  }

  /** Ask the user to approve a headless tool call (also a pending-attention source). */
  protected requestHeadlessApproval(
    request: HeadlessApprovalRequestContext,
    signal: AbortSignal
  ): Promise<HeadlessApprovalResolution> {
    return this.headlessApprovalPolicyService.requestApproval(
      request.policy,
      request,
      signal
    );
  }

  private clearHookAwaitingInput(): void {
    this.lastHookAwaitingTimestampByTarget.clear();
    if (this.hookAwaitingTargets.size === 0) return;
    this.hookAwaitingTargets.clear();
    this.fireAttentionChanged();
  }

  private getAwaitingInputTargets(): OutputExecutionTarget[] {
    const targets = new Map<OutputTargetKey, OutputExecutionTarget>();
    for (const target of this.hookAwaitingTargets.values()) {
      if (target) {
        targets.set(outputTargetKey(target), target);
      }
    }
    for (const pending of this.headlessApprovalPolicyService.getPendingRequests()) {
      const target =
        this.attemptTargetForPromptIndex(pending.stepIndex) ??
        this.getCurrentCancellationTarget();
      if (target) {
        targets.set(outputTargetKey(target), target);
      }
    }
    return [...targets.values()];
  }

  private readonly awaitingInputRecorder = new AwaitingInputRecorder({
    resolveHistoryFilePath: () => this.resolveHistoryFilePath(),
    append: (historyFilePath, target, awaiting) =>
      this.outputHistoryManager.appendAwaitingInputChange(
        historyFilePath,
        target,
        awaiting
      ),
  });

  private syncAwaitingInputRecorder(): void {
    this.awaitingInputRecorder.sync(this.getAwaitingInputTargets());
  }

  private fireAttentionChanged(): void {
    this.attentionChangedEmitter.fire();
    this.syncAwaitingInputRecorder();
  }
  private readonly sessionActivityRecorder: SessionActivityRecorder;
  private readonly statusMessageReporter: StatusMessageReporter;

  /** Manages all output capture Maps and replay logic for background workflows. */
  private readonly outputCaptureBuffer: OutputCaptureBuffer;

  // ─────────────────────────────────────────────────────────────────────────
  // Orchestration helpers
  // ─────────────────────────────────────────────────────────────────────────
  private readonly promptFileLoader: PromptFileLoader;
  private readonly promptFileWatcher: PromptFileWatcher;
  readonly outputHistoryManager: OutputHistoryManager;
  private activeHistoryFilePath: string = "";
  /** Optional per-run override used by commit-message skill capture. */
  private mcpToolSkillContext?: Partial<McpToolSkillRunContext>;
  /** Set by ctrlyoke feature runs whose narrow tool permissions are deliberate. */
  private suppressHeadlessPermissionWarning = false;
  private activeRunRedactor?: RunSecretRedactor;
  private releaseActiveRunRedactor?: () => void;
  private pendingRuntimeTransitionHistoryWrite: Promise<void> =
    Promise.resolve();

  /**
   * Execution integrations created for the current/most-recent run — disposed in finally block.
   * Keyed by harness ID and spawn identity so compatible prompts reuse the same integration
   * instance rather than allocating a new one per prompt (important for long-running /
   * infinite-queue workflows).
   */
  private readonly executionIntegrations = new Map<
    string,
    HarnessIntegration
  >();
  /**
   * Provisional execution integrations created before the executor resolved a
   * prompt, so no spawn-identity key points at them. Their terminals stay open
   * for the rest of the run, but no prompt can select them, so they are never
   * parked for reuse.
   */
  private readonly unkeyedExecutionIntegrations = new Set<HarnessIntegration>();
  /**
   * Separates a spawn-identity key from the sequence number that keeps a
   * superseded conversation addressable (`claimSpawnIdentityKey`).
   */
  private static readonly SUPERSEDED_KEY_SEPARATOR = "::superseded:";
  private supersededKeySequence = 0;
  /** Target-keyed integrations used by a future parallel group fan-out. */
  private readonly targetExecutionIntegrations = new Map<
    string,
    HarnessIntegration
  >();
  /** All resources currently owned by active target attempts. */
  private readonly activeTargetResources = new Map<
    string,
    ActiveTargetResources
  >();
  /** One headless process transport per active target. */
  private readonly targetScriptProcessRunners = new Map<
    string,
    ScriptProcessRunner
  >();

  /**
   * Integrations from the previous run whose terminals were intentionally left open
   * (closeTerminalWhenPromptCompletes = false). Closed at the start of the next run
   * so old terminals don't accumulate when a workflow is restarted or extended.
   */
  private lastRunIntegrations: HarnessIntegration[] = [];

  /**
   * Live integrations retained between `startWorkflowExecution` passes when
   * terminal reuse is active, keyed by the same harness/spawn-identity key used in
   * executionIntegrations. Each entry represents a compatible process that
   * completed a prompt with an active PTY session.
   *
   * **This retention never crosses a RunRef.** "Pass" here means another
   * `startWorkflowExecution` call on the *same* run — appending a prompt to a
   * completed workflow and continuing it, which is what keeps the TUI alive so
   * the appended prompt is sent to it instead of restarting. A new RunRef (Re-run,
   * restart-from-beginning) disposes every entry first via
   * `closeRetainedTerminalsForFreshRun`, so a fresh run never inherits a
   * terminal or a conversation from the previous one.
   *
   * Instead of disposing these integrations at the end of a pass (which would
   * sever the PTY connection), WorkflowInstance holds them here. On the next
   * pass they are re-inserted into executionIntegrations so
   * createIntegrationForMode returns the correct live instance — the PTY and
   * lastInteractiveContext are fully intact. Each entry is removed and disposed
   * when its PTY process exits.
   */
  private readonly liveReusableIntegrations = new Map<
    string,
    HarnessIntegration
  >();

  /**
   * Cleanup context for retained integrations whose provider explicitly needs
   * workflow artifacts to survive between executions. Most providers clean up
   * at execution completion even when their PTY/session watcher remains live.
   */
  private readonly retainedIntegrationArtifactContexts = new Map<
    HarnessIntegration,
    {
      workingFilePath: string | undefined;
      workspaceRoot: string;
    }
  >();

  // ─────────────────────────────────────────────────────────────────────────
  // Streaming event forwarding — aggregates events from all execution integrations
  // so callers (e.g. the standalone CLI) can subscribe once on the instance.
  // ─────────────────────────────────────────────────────────────────────────
  private readonly disposeEmitter = new TypedEmitter<void>();
  private disposed = false;
  /**
   * The top-level execution context's `abortSignal`. Aborted only by a stop
   * of a disposed instance: `dispose()` drops every integration listener, so
   * an in-flight response wait would otherwise never wake.
   */
  private readonly disposedExecutionAbort = new AbortController();
  /** Fires once from `dispose()` (`SubWorkflowInstance`). */
  public readonly onDidDispose = this.disposeEmitter.event;
  private readonly executionCycleStartedEmitter = new TypedEmitter<void>();
  /** See `SubWorkflowInstance.onDidStartExecutionCycle`. */
  public readonly onDidStartExecutionCycle =
    this.executionCycleStartedEmitter.event;

  /** Announce that a fresh execution cycle began (the single firing point). */
  protected notifyExecutionCycleStarted(): void {
    this.executionCycleStartedEmitter.fire();
  }

  private readonly _streamingEventsEmitter = new TypedEmitter<CliEvent[]>();
  /** Fires structured CLI events (Claude/Codex) from the active execution integration. */
  public readonly onStreamingEvents = this._streamingEventsEmitter.event;

  private readonly _streamingChunkEmitter = new TypedEmitter<string>();
  /** Fires plain-text chunks (Copilot) from the active execution integration. */
  public readonly onStreamingChunk = this._streamingChunkEmitter.event;

  /** Each target's last streamed execution mode, for its resumed activity. */
  private readonly targetStreamingExecutionModes = new Map<
    ReturnType<SessionActivityRecorder["getExecutionTargetRunKey"]>,
    ExecutionMode | undefined
  >();
  private readonly _targetedStreamingEventsEmitter =
    new TypedEmitter<TargetStreamingEventsData>();
  /** Fires structured output with the execution target that produced it. */
  public readonly onTargetStreamingEvents =
    this._targetedStreamingEventsEmitter.event;

  private readonly _targetedStreamingChunkEmitter =
    new TypedEmitter<TargetStreamingChunkData>();
  /** Fires plain-text output with the execution target that produced it. */
  public readonly onTargetStreamingChunk =
    this._targetedStreamingChunkEmitter.event;

  private readonly _targetedScriptOutputEmitter = new TypedEmitter<{
    target: OutputExecutionTarget;
    output: CliOutput;
  }>();
  /** Fires script command/output updates with the execution target that produced them. */
  public readonly onTargetScriptOutput =
    this._targetedScriptOutputEmitter.event;

  private readonly _responseCompleteEmitter = new TypedEmitter<undefined>();
  /** Signals completion of the active execution integration's response. */
  public readonly onResponseComplete = this._responseCompleteEmitter.event;

  private readonly _promptCompleteEmitter =
    new TypedEmitter<PromptCompleteData>();
  /**
   * Fires after each prompt fully completes (after session ID extraction),
   * carrying token stats, session ID, harness, and elapsed time.
   * Designed for the standalone CLI to display per-prompt statistics.
   */
  public readonly onPromptComplete = this._promptCompleteEmitter.event;

  private readonly _promptStartEmitter = new TypedEmitter<PromptStartData>();
  /**
   * Fires when a prompt step begins (or retries).
   * Fires once immediately with the prompt text (cliCommand undefined), then again
   * when the harness CLI command is known (cliCommand populated).
   * Designed for the standalone CLI to display step headers and CLI commands.
   */
  public readonly onPromptStart = this._promptStartEmitter.event;

  private readonly _targetAttemptStartEmitter =
    new TypedEmitter<TargetAttemptStartData>();
  /**
   * Fires once when any prompt attempt begins, queue step or finalStep pass,
   * ahead of that attempt's output. Unlike `onPromptStart`, it covers
   * finalStep passes, so a pass retry is observable.
   */
  public readonly onTargetAttemptStart = this._targetAttemptStartEmitter.event;

  private readonly _targetAttemptCompleteEmitter =
    new TypedEmitter<TargetAttemptCompleteData>();
  /**
   * Fires when any prompt attempt's completed output is captured, after
   * `onPromptComplete` for a queue step, with the attempt's statistics.
   */
  public readonly onTargetAttemptComplete =
    this._targetAttemptCompleteEmitter.event;

  private readonly _workflowStatusMessageEmitter = new TypedEmitter<{
    stepIndex: number;
    message: string;
    severity: string;
  }>();
  /**
   * Fires for each status message produced during workflow execution
   * (end condition results, retry notifications, etc.).
   * Designed for the standalone CLI to display status updates.
   */
  public readonly onWorkflowStatusMessage =
    this._workflowStatusMessageEmitter.event;

  constructor(
    private readonly platform: PlatformAdapter,
    dashboardSink: IDashboardSink | undefined,
    /**
     * Factory for creating per-run execution integrations.
     * Each call to createIntegrationForMode() produces a fresh, isolated integration.
     */
    private readonly integrationFactory: IntegrationFactory,
    /**
     * Resolve a DETECTOR integration (singleton) by optional harness override.
     * Used only for pre-flight status checks (Initializing / Waiting / Unavailable).
     * Never used for execution — execution always goes through integrationFactory.createForExecution().
     */
    private readonly getDetectorIntegration: (
      harnessOverride?: HarnessId
    ) => HarnessIntegration,
    /**
     * Callback to propagate workflow name to CLI detector singleton terminal tabs.
     * Called whenever workflowName changes or is cleared.
     */
    private readonly onWorkflowNameChange: (name: string | undefined) => void,
    /** Callback so status bar in orchestrator stays in sync with queue state */
    private readonly onStatusBarUpdate: () => void,
    private readonly workspaceFolderPath: string | undefined,
    private readonly hostCanProvidePty: boolean = true,
    private readonly supportsConcurrentInteractiveSessions: boolean = true,
    private readonly compatibilityRegistry?: HarnessCapabilityRegistry,
    /** Destination for future operational feedback migrations. */
    private readonly userFeedbackSink?: UserFeedbackSink,
    /** Synchronous cache reader; must never refresh providers during launch. */
    private readonly getHarnessUsageSnapshots?: () => readonly HarnessUsageSnapshot[],
    /** Fire-and-forget provider refresh after a terminal Copilot attempt. */
    private readonly refreshHarnessUsage?: (
      harnessId: HarnessId
    ) => Promise<unknown> | void,
    private readonly approveSecretGrants?: (
      workflow: PromptFile,
      workspaceRoot: string
    ) => Promise<void>,
    runnerHostIdentity?: RunnerHostIdentity,
    /** Host file watcher for the working file; headless hosts poll instead. */
    fileWatcherFactory?: FileWatcherFactory,
    private readonly workflowSessionIdFromOverride: boolean = false,
    private readonly dashboardHostActions?: DashboardHostActions,
    private readonly executionOptions: WorkflowInstanceExecutionOptions = {}
  ) {
    const resolvedRunnerHostIdentity = runnerHostIdentity ?? {
      runner: isCli() ? RUNNER_IDS.CLI : RUNNER_IDS.VSCODE,
      hostInstanceId: crypto.randomUUID(),
      pid: process.pid,
    };
    this.runnerHostIdentity = resolvedRunnerHostIdentity;
    this.id = crypto.randomUUID();
    this.createdAt = Date.now();
    this.dashboardSink = dashboardSink
      ? new WorkflowTaggedSink(dashboardSink, this.id)
      : undefined;
    this.headlessApprovalPolicyService = new HeadlessApprovalPolicyService(
      (message) =>
        this.dashboardSink?.updateHeadlessApprovalRequest?.(message) ?? false,
      () => this.fireAttentionChanged()
    );

    // Per-workflow dependencies
    this.promptFileParser = new PromptFileParser(
      this.platform,
      this.userFeedbackSink
    );
    this.workflowRuntime = new WorkflowStateMachine();
    this.promptQueue = new PromptQueue(this.workflowRuntime);
    this.runnerLockCoordinator = new RunnerLockCoordinator({
      id: this.id,
      runnerHostIdentity: resolvedRunnerHostIdentity,
      getQueueState: () => this.promptQueue.getState(),
      getWorkspaceRoot: () => this.getStateRoot(),
      stop: () => this.stop(),
      getExecutionLease: () => this.executionLease,
      stopChild: (childPath) => this.stopChild(childPath),
    });
    this.worktreeManager = new WorktreeManager({
      updateWorktreeRuntime: (patch) =>
        this.promptQueue.updateWorktreeRuntime(patch),
    });

    // With no workspace this instance can never run (every run and
    // working-file path checks getStateRoot()); the execution workspace then
    // carries an inert placeholder root rather than the process cwd.
    const executionWorkspace: ExecutionWorkspace =
      createNoWorktreeExecutionWorkspace(this.platform, this.getStateRoot());
    this.executionWorkspace = executionWorkspace;
    this.defaultExecutionWorkspace = executionWorkspace;
    this.executionWorkspaceIdentity =
      getExecutionWorkspaceIdentity(executionWorkspace);
    this.outputHistoryManager = new OutputHistoryManager(
      executionWorkspace.stateRoot
    );
    this.sessionActivityRecorder = new SessionActivityRecorder({
      id: this.id,
      dashboardSink: this.dashboardSink,
      promptQueue: this.promptQueue,
      outputHistoryManager: this.outputHistoryManager,
      resolveHistoryFilePath: () => this.resolveHistoryFilePath(),
      getDefinitionRevisionContext: () => this.getDefinitionRevisionContext(),
      isRunLockedByAnotherHost: async () => {
        const state = this.promptQueue.getState();
        const stateRoot = this.getStateRoot();
        if (!stateRoot || !state.workflowKey) return false;
        const inspection = await readWorkflowLockOwnershipInspection(
          stateRoot,
          state.workflowKey,
          this.runnerHostIdentity
        );
        return (
          isExternalOwnedLock(inspection) &&
          inspection.lock.runRef === state.runRef
        );
      },
      onResumedActivityEvents: (target, events) => {
        const stepName = getTargetStreamingStepName(
          target,
          target.kind === FINAL_STEP_PHASES.QUEUE
            ? this.promptQueue.getState().steps[target.stepIndex]?.name
            : this.promptQueue.getWorkflowFile().finalStep?.name
        );
        this._targetedStreamingEventsEmitter.fire({
          target,
          stepName,
          events,
          // An interactive attempt's follow-up is already in its harness TUI.
          executionMode: this.targetStreamingExecutionModes.get(
            this.getExecutionTargetRunKey(target)
          ),
        });
      },
    });
    this.outputHistoryManager.setOutputActivityHandler((entry) =>
      this.publishOutputActivity(entry)
    );
    this.statusMessageReporter = new StatusMessageReporter(
      () => this.dashboardSink,
      () => {
        const filePath = this.resolveHistoryFilePath();
        return filePath
          ? { filePath, manager: this.outputHistoryManager }
          : undefined;
      },
      (target, message, severity, attempt) => {
        if (target.kind === FINAL_STEP_PHASES.QUEUE) {
          if (target.stepIndex === undefined) {
            throw new Error("Queue status message target requires stepIndex");
          }
          this._workflowStatusMessageEmitter.fire({
            stepIndex: target.stepIndex,
            message,
            severity,
          });
        } else {
          if (target.loopIndex === undefined) {
            throw new Error(
              "Final-step status message target requires loopIndex"
            );
          }
          this.outputCaptureBuffer.onFinalStepStatusMessage(
            target.loopIndex,
            message,
            severity,
            attempt
          );
        }
      },
      () => this.id
    );
    this.outputHistoryManager.setTokenTotalsChangedHandler(
      async (_historyFilePath, tokenTotals) => {
        this.promptQueue.setTokenTotals(tokenTotals);
        await this.promptQueue.updateWorkingFile(true);
      }
    );
    if (this.refreshHarnessUsage) {
      this.outputHistoryManager.setHarnessUsageRefreshHandler(
        this.refreshHarnessUsage
      );
    }

    this.endConditionEvaluator = new EndConditionEvaluator(
      this.platform,
      executionWorkspace
    );
    this.endConditionHandler = new EndConditionHandler(
      this.endConditionEvaluator,
      this.promptQueue,
      this.statusMessageReporter,
      this.userFeedbackSink
    );
    this.workflowExecutor = new WorkflowExecutor(
      this.promptQueue,
      this.endConditionHandler,
      this.endConditionEvaluator,
      this.platform,
      this.userFeedbackSink,
      undefined,
      this.dashboardHostActions
    );
    this.promptFileLoader = new PromptFileLoader(
      this.promptFileParser,
      this.promptQueue,
      () => this.dashboardSink,
      (workflow) => this.analyzeWorkflowCompatibility(workflow),
      (diagnostics) => this.reportCompatibilityDiagnostics(diagnostics),
      this.userFeedbackSink,
      this.statusMessageReporter
    );
    this.promptFileWatcher = new PromptFileWatcher(
      this.promptQueue,
      () => this.dashboardSink,
      fileWatcherFactory,
      () => this.platform.getNamedWorkspaceRoots().map((root) => root.fsPath)
    );

    const bufferCallbacks: OutputCaptureCallbacks = {
      onPromptStart: (data) => this._promptStartEmitter.fire(data),
      onTargetAttemptStart: (data) =>
        this._targetAttemptStartEmitter.fire(data),
      onTargetAttemptComplete: (data) =>
        this._targetAttemptCompleteEmitter.fire({
          ...data,
          stats: {
            ...data.stats,
            showCostEstimates: ConfigurationUtils.shouldShowCostEstimates(),
          },
        }),
      onPromptComplete: (data) =>
        this._promptCompleteEmitter.fire({
          ...data,
          showCostEstimates: ConfigurationUtils.shouldShowCostEstimates(),
        }),
      onStatusMessage: (stepIndex, message, severity) =>
        this._workflowStatusMessageEmitter.fire({
          stepIndex,
          message,
          severity,
        }),
      getWorkflowStep: (stepIndex) =>
        this.promptQueue.getState().steps[stepIndex],
      getParallelGroupId: (stepIndex) =>
        this.promptQueue
          .getState()
          .parallelGroups.find(
            (group) =>
              stepIndex >= group.startIndex && stepIndex <= group.endIndex
          )?.id,
      getTotalSteps: () => this.promptQueue.getProgress().total,
    };
    this.outputCaptureBuffer = new OutputCaptureBuffer(
      `[inst:${this.id.slice(0, 8)}]`,
      bufferCallbacks
    );

    // Subscribe to queue state changes
    this.promptQueue.onDidChangeState(this.onQueueStateChanged.bind(this));
    this.promptQueue.onDidRejectDiskDefinition(
      this.reportRejectedDiskDefinition.bind(this)
    );
    this.workflowRuntime.onDidTransition(this.onRuntimeTransition.bind(this));
    this.workflowRuntime.onDidAttemptTransition(
      this.onAttemptTransition.bind(this)
    );
  }

  /**
   * A definition change made outside ctrlyoke reached the live queue and was
   * rejected. Report it on the current step: the status message is both the
   * dashboard warning and the run's timeline record.
   */
  private reportRejectedDiskDefinition(
    rejection: RunDefinitionRejection
  ): void {
    const { currentIndex, steps } = this.promptQueue.getState();
    this.statusMessageReporter.report(
      {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: Math.max(0, Math.min(currentIndex, steps.length - 1)),
      },
      `Ignored a change to this run's definition made outside ctrlyoke ` +
        `(${describeRunDefinitionChanges(rejection.changes)}). ` +
        `The run continues with the definition ctrlyoke last wrote.`,
      STATUS_MESSAGE_SEVERITY.WARNING
    );
  }

  private async analyzeWorkflowCompatibility(
    workflow: PromptFile
  ): Promise<CompatibilityDiagnostic[]> {
    if (!this.compatibilityRegistry) {
      return [];
    }

    const workflowForAnalysis: PromptFile = {
      ...workflow,
      steps: workflow.steps ?? [],
    };
    const targets = enumerateCompatibilityTargets(
      workflowForAnalysis,
      (prompt, resolvedWorkflow) =>
        this.substituteCompatibilityTarget(
          SettingsPropertyResolver.resolveTarget(prompt, resolvedWorkflow, {
            hostCanProvidePty: this.hostCanProvidePty,
          }),
          workflow.vars ?? {}
        )
    );
    return analyzeCompatibility({
      workflow: workflowForAnalysis,
      executionTargets: targets,
      capabilities: await this.compatibilityRegistry.getSnapshot(),
      modelReasoningEfforts: targets.some(
        (target) => target.resolved.properties.reasoningEffort
      )
        ? await getWorkspaceModelReasoningEfforts(this.getStateRoot())
        : undefined,
      workspace: {
        workspaceRoot: this.workspaceFolderPath,
      },
    });
  }

  /**
   * Analyze the values a step will run with: the dispatch policy walk of its
   * resolved properties, as the executor does. A value that fails its policy
   * is left as authored here; dispatch reports the failure.
   */
  private substituteCompatibilityTarget(
    target: ResolvedExecutionTarget,
    vars: Readonly<Record<string, string>>
  ): ResolvedExecutionTarget {
    try {
      return {
        ...target,
        properties: VarSubstitutor.applyToResolvedProperties(
          target.properties,
          vars
        ),
      };
    } catch {
      return target;
    }
  }

  private async analyzePromptCompatibility(
    promptIndex: number,
    prompt: PromptStep,
    resolvedProperties: ResolvedProperties,
    imageFileRefs: readonly string[]
  ): Promise<readonly CompatibilityDiagnostic[]> {
    if (!this.compatibilityRegistry || imageFileRefs.length === 0) {
      return [];
    }

    const workflow = {
      ...this.promptQueue.getWorkflowFile(),
      steps: this.promptQueue.getWorkflowFile().steps ?? [],
    };
    const resolvedTarget = SettingsPropertyResolver.resolveTarget(
      prompt,
      workflow,
      {
        hostCanProvidePty: this.hostCanProvidePty,
      }
    );
    const diagnostics = analyzeCompatibility({
      workflow,
      executionTargets: [
        {
          consumer:
            promptIndex < workflow.steps.length
              ? { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: promptIndex }
              : { kind: FINAL_STEP_PHASES.FINAL_STEP },
          resolved: { ...resolvedTarget, properties: resolvedProperties },
          imageFileRefs,
        },
      ],
      capabilities: await this.compatibilityRegistry.getSnapshot(),
      workspace: { workspaceRoot: this.workspaceFolderPath },
    });
    return diagnostics.filter(
      (diagnostic) =>
        diagnostic.capability === PROMPT_INPUT_CAPABILITY_KEYS.IMAGES
    );
  }

  private reportCompatibilityDiagnostics(
    diagnostics: readonly CompatibilityDiagnostic[],
    timestampMs?: number
  ): void {
    for (const diagnostic of diagnostics) {
      const key = JSON.stringify([
        diagnostic.code,
        diagnostic.harnessId,
        diagnostic.capability,
        diagnostic.message,
      ]);
      const stepIndex =
        diagnostic.consumer?.kind === FINAL_STEP_PHASES.QUEUE
          ? diagnostic.consumer.stepIndex
          : 0;
      const diagnosticTimestampMs = timestampMs ?? Date.now();
      this.statusMessageReporter.report(
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
        diagnostic.message,
        diagnostic.severity,
        {
          timestampMs: diagnosticTimestampMs,
          liveDedupeKey: key,
          persistDedupeKey: key,
        }
      );
    }
  }

  private async releaseTargetResources(
    target: WorkflowAttemptTarget
  ): Promise<void> {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey);
    const processRunner =
      resource?.processRunner ?? this.targetScriptProcessRunners.get(targetKey);
    processRunner?.dispose();
    await forwardSubWorkflowControl(
      resource?.subWorkflow,
      "stop",
      "WorkflowInstance"
    );
    if (resource?.ptySessionId) {
      getPtyProcessManager()?.killSession(
        resource.ptySessionId,
        TERMINAL_END_REASONS.STEP_COMPLETE
      );
    }
    const integration = this.targetExecutionIntegrations.get(targetKey);
    if (integration) {
      integration.closeTerminalGracefully(TERMINAL_END_REASONS.STEP_COMPLETE);
      integration.dispose();
      this.targetExecutionIntegrations.delete(targetKey);
    }
    this.targetScriptProcessRunners.delete(targetKey);
    this.activeTargetResources.delete(targetKey);
  }

  private getCoordinationAddress(
    target: WorkflowAttemptTarget,
    parallelGroupId?: string
  ): NonNullable<CoordinationParticipant["address"]> | undefined {
    const state = this.promptQueue.getState();
    // A launcher-owned child has no queue key/ref of its own: its identity is
    // the root run plus its child selector (`getRunAddress`).
    const runAddress = this.getRunAddress();
    if (!runAddress) return undefined;
    const targetGroupId =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? state.parallelGroups.find(
            (candidate) =>
              target.stepIndex >= candidate.startIndex &&
              target.stepIndex <= candidate.endIndex
          )?.id
        : undefined;
    const resolvedParallelGroupId = parallelGroupId ?? targetGroupId;
    return {
      workflowKey: runAddress.workflowKey,
      runRef: runAddress.runRef,
      ...(runAddress.child
        ? { child: formatChildRunSelector(runAddress.child) }
        : {}),
      ...(target.kind === FINAL_STEP_PHASES.QUEUE
        ? { stepIndex: target.stepIndex }
        : {}),
      ...(resolvedParallelGroupId
        ? { parallelGroupId: resolvedParallelGroupId }
        : {}),
    };
  }

  private async closeCoordinationParticipant(
    target: WorkflowAttemptTarget
  ): Promise<void> {
    const address = this.getCoordinationAddress(target);
    if (!address) return;
    await new CoordinationParticipantRegistry(
      this.executionWorkspace.executionRoot
    ).closeRunParticipants(address);
  }

  private async releaseCoordinationGroupClaims(
    group: ParallelGroupDefinition
  ): Promise<void> {
    const address = this.getCoordinationAddress(
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: group.startIndex },
      group.id
    );
    if (!address) return;
    const registry = new CoordinationParticipantRegistry(
      this.executionWorkspace.executionRoot
    );
    await registry.releaseClaimsForGroup(address);
    // A sanitising MCP client may omit the member step index. At the join all
    // members are settled, so closing the whole group is then unambiguous.
    await registry.closeGroupParticipants(address);
  }

  private async cancelTarget(target: WorkflowAttemptTarget): Promise<void> {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey);
    const processRunner =
      resource?.processRunner ?? this.targetScriptProcessRunners.get(targetKey);
    await processRunner?.cancel();
    await forwardSubWorkflowControl(
      resource?.subWorkflow,
      "stop",
      "WorkflowInstance"
    );
    if (resource?.ptySessionId) {
      getPtyProcessManager()?.killSession(
        resource.ptySessionId,
        TERMINAL_END_REASONS.STOPPED
      );
    }
    const integration =
      resource?.integration ?? this.targetExecutionIntegrations.get(targetKey);
    if (integration) {
      await integration.cancel();
    }
  }

  private reportMissingAssetWarning(
    missingDirectories: readonly string[]
  ): void {
    if (missingDirectories.length === 0) {
      return;
    }

    const message = `Workflow references missing exported assets: ${missingDirectories.join(
      ", "
    )}. Restore the sibling *.assets/ directory or use Save As to create a portable copy.`;
    const dedupeKey = this.getMissingAssetDedupeKey(missingDirectories);
    this.statusMessageReporter.report(
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message,
      STATUS_MESSAGE_SEVERITY.WARNING,
      {
        liveDedupeKey: dedupeKey,
        persistDedupeKey: dedupeKey,
      }
    );
  }

  private getMissingAssetDedupeKey(
    missingDirectories: readonly string[]
  ): string {
    return JSON.stringify(missingDirectories);
  }

  private reportUnresolvedWorktreeVariables(
    placeholders: readonly string[],
    harnessId: HarnessId
  ): void {
    if (placeholders.length === 0) {
      return;
    }
    this.reportCompatibilityDiagnostics([
      {
        code: PROMPT_DIAGNOSTIC_CODES.VARIABLE_SUBSTITUTION_IGNORED,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId,
        capability: "variableSubstitution",
        state: {
          fidelity: CAPABILITY_FIDELITIES.PARTIAL,
          mechanism: CAPABILITY_MECHANISMS.NONE,
          verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
        },
        message:
          `Unresolved variable placeholders were left literal in worktree setup: ${placeholders.join(
            ", "
          )}. ` +
          "Define the variable in vars or remove the placeholder if it was intended as text.",
        remediation:
          "Define the variable in the workflow vars section or remove the placeholder if it was intended as text.",
      },
    ]);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Lifecycle
  // ─────────────────────────────────────────────────────────────────────────

  private getWorkflowPropertiesForDashboard(): Record<string, unknown> {
    const { prompt, steps, finalStep, ...workflowProperties } =
      this.promptQueue.getWorkflowFile();
    void prompt;
    void steps;
    void finalStep;
    return workflowProperties;
  }

  /**
   * Replay the full current state of this workflow to an explicit sink.
   * This bypasses the broadcast hub so only the provided sink receives the
   * messages — used for per-client
   * workflow switches in the hosted server.
   *
   * `asReplacement` marks a replay that *replaces* the client's displayed
   * workflow rather than re-sending the one it already shows. The webview
   * classifies an untagged SESSION_RESTORED by whether it carries a
   * `definitionRevision` (see core.instructions.md), so a replacement must
   * send none: it has no preceding address publish, and a revision there
   * would keep the outgoing workflow's view address alive on the client and
   * compare two unrelated lineages' revisions.
   */
  replayFullStateTo(
    sink: IDashboardSink,
    options?: { asReplacement?: boolean }
  ): void {
    const state = this.promptQueue.getState();
    const executionState = this.getAuthoritativeExecutionState();
    const fileName = this.currentPromptFile
      ? path.basename(this.currentPromptFile.filePath)
      : state.workflowName || DEFAULT_WORKFLOW_NAME;
    sink.updateSessionRestored(
      fileName,
      state.steps,
      state.results,
      executionState,
      state.currentIndex,
      state.workflowName || undefined,
      this.promptQueue.getWorkflowFile().finalStep ?? null,
      this.promptQueue.getFinalStepRuntime(),
      undefined,
      this.getWorkflowPropertiesForDashboard(),
      state.parallelGroups,
      this.getActiveStepIndices(),
      options?.asReplacement ? undefined : state.definitionRevision,
      this.promptFileLoader.getLastSchemaWarnings(),
      state.stopReason,
      state.pauseReason
    );
    this.outputCaptureBuffer.replayTo(
      sink,
      { status: executionState, currentIndex: state.currentIndex },
      this.promptQueue.getFinalStepRuntime(),
      `[inst:${this.id.slice(0, 8)}]`,
      this.getActiveTargetKeys()
    );
  }

  /**
   * Replay only in-memory output that may be newer than the persisted timeline.
   * Addressed run switches already carry definition, runtime, and history in one
   * RUN_VIEW_LOADED snapshot, so emitting SESSION_RESTORED here would reset that
   * snapshot before the client could display it.
   */
  replayBufferedOutputTo(sink: IDashboardSink): void {
    const state = this.promptQueue.getState();
    this.outputCaptureBuffer.replayTo(
      sink,
      {
        status: this.getAuthoritativeExecutionState(),
        currentIndex: state.currentIndex,
      },
      this.promptQueue.getFinalStepRuntime(),
      `[inst:${this.id.slice(0, 8)}]`,
      this.getActiveTargetKeys()
    );
  }

  /** Release file-system watchers and child processes owned by this instance */
  async disposeAsync(): Promise<void> {
    const integrations = new Set<HarnessIntegration>([
      ...this.executionIntegrations.values(),
      ...this.unkeyedExecutionIntegrations,
      ...this.targetExecutionIntegrations.values(),
      ...this.liveReusableIntegrations.values(),
      ...this.lastRunIntegrations,
      ...[...this.activeTargetResources.values()]
        .map((resource) => resource.integration)
        .filter(
          (integration): integration is HarnessIntegration => !!integration
        ),
    ]);
    const processRunners = new Set(this.targetScriptProcessRunners.values());
    this.dispose();
    await Promise.all([
      ...[...integrations].map((integration) =>
        integration.waitForProcessShutdown()
      ),
      ...[...processRunners].map((runner) => runner.waitForProcessShutdown()),
    ]);
  }

  /** True once `dispose()` has run. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearUsageGuardResumeTimer();
    this.usageGuardOverrides.clear();
    // Clear heartbeat interval (the finally block in startWorkflowExecution handles
    // releaseLock for normal termination; crash path is covered by staleness detection).
    this.runnerLockCoordinator.stopHeartbeat();
    this.stopStopRequestPolling();
    // A child that is disposed (retired while paused, or abandoned) is no
    // longer executing: take it off the root's list now, since nothing else
    // will. A root's lock is left to stale detection, as above.
    void this.runnerLockCoordinator
      .unregisterMembership()
      .catch((error) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to unregister child run from the tree lock on dispose:`,
          error
        )
      );
    this.promptFileWatcher.dispose();
    this.endConditionEvaluator.dispose();
    this.headlessApprovalPolicyService.dispose();
    // Close any lingering terminals from the last run and release references.
    for (const prev of this.lastRunIntegrations) {
      prev.closeTerminal(TERMINAL_END_REASONS.CLOSED);
    }
    this.lastRunIntegrations = [];
    // Dispose all live reusable integrations held across runs (PTY still alive).
    for (const integration of this.liveReusableIntegrations.values()) {
      void this.cleanupRetainedIntegrationArtifacts(integration);
      integration.dispose();
    }
    this.liveReusableIntegrations.clear();
    for (const integration of this.unkeyedExecutionIntegrations) {
      integration.closeTerminal(TERMINAL_END_REASONS.CLOSED);
      integration.dispose();
    }
    this.unkeyedExecutionIntegrations.clear();
    for (const integration of this.targetExecutionIntegrations.values()) {
      integration.closeTerminal(TERMINAL_END_REASONS.CLOSED);
      integration.dispose();
    }
    this.targetExecutionIntegrations.clear();
    for (const runner of this.targetScriptProcessRunners.values()) {
      runner.dispose();
    }
    this.targetScriptProcessRunners.clear();
    this.activeTargetResources.clear();
    // The AI terminals closed above would otherwise stay open as ended tabs
    // for a workflow instance no client can reach again.
    getPtyProcessManager()?.forgetWorkflowTabs(this.id, SESSION_KINDS.AI_CLI);
    if (this.activeWorktree) {
      this.worktreeManager.releaseRuntimeTrust(this.activeWorktree);
      this.activeWorktree = undefined;
    }
    // `executionCycleStartedEmitter` stays live: a launcher whose child is
    // disposed before its cycle starts stops that cycle when it does start.
    // Last: a launcher waiting on this child settles its parent step.
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.attentionChangedEmitter.dispose();
  }

  /**
   * End every terminal/integration retained from the previous run before a
   * different RunRef starts. Same-run append/continue deliberately does not
   * call this because its resumable session is part of that run's state.
   *
   * The retained-reservation release is awaited here rather than left to the
   * `onPtySessionEnded` callback. That callback is the *asynchronous* trigger —
   * it fires only once the graceful kill actually reaps the PTY, several
   * hundred ms later — while the caller (`seedAndExecuteAtRun`) goes straight
   * on to acquire this lineage's runner lock for the new run. Releasing here
   * makes the hand-off ordered instead of a race the incoming run can only win
   * by out-waiting the previous owner.
   */
  async closeRetainedTerminalsForFreshRun(): Promise<void> {
    await this.closeRetainedTerminals(TERMINAL_END_REASONS.SUPERSEDED);
  }

  /** Stop stale follow-up watchers and terminals when another host takes this run. */
  async stopFollowUpCaptureForExternalRun(): Promise<void> {
    this.sessionActivityRecorder.stopFollowUpCapture();
    await this.closeRetainedTerminalsForFreshRun();
  }

  /**
   * User-requested exit of the harness terminals a finished run kept open for
   * follow-ups. Releases a named worktree that only those terminals were
   * holding. Returns false and does nothing while execution owns the run:
   * stopping a step is Stop's job, and a paused run keeps its terminal for
   * resume.
   */
  async exitRetainedTerminals(): Promise<boolean> {
    if (this.executionOwnsReservation()) return false;
    await this.closeRetainedTerminals(TERMINAL_END_REASONS.CLOSED);
    return true;
  }

  /**
   * True when this instance's only claim on its named worktree is a terminal
   * kept open after the run ended (`execution.reuseRunningTerminal`), so
   * exiting that terminal releases the worktree.
   */
  isHoldingWorktreeForRetainedTerminal(): boolean {
    return (
      !this.executionOwnsReservation() &&
      this.activeWorktree?.mode === WORKTREE_MODES.NAMED &&
      Array.from(this.liveReusableIntegrations.values()).some((integration) =>
        integration.canReuseRunningTerminal()
      )
    );
  }

  private executionOwnsReservation(): boolean {
    return ACTIVE_EXECUTION_STATES.has(this.workflowRuntime.status);
  }

  private async closeRetainedTerminals(
    reason: TerminalEndReason
  ): Promise<void> {
    for (const previous of this.lastRunIntegrations) {
      previous.closeTerminal(reason);
    }
    this.lastRunIntegrations = [];

    for (const liveIntegration of this.liveReusableIntegrations.values()) {
      await this.cleanupRetainedIntegrationArtifacts(liveIntegration);
      liveIntegration.closeTerminalGracefully(reason);
      liveIntegration.dispose();
    }
    this.liveReusableIntegrations.clear();
    await this.releaseNamedWorktreeRetentionAfterPtyExit();
  }

  /**
   * Stop an active run and get its durable state onto disk.
   *
   * Ordering matters on the VS Code exit path: cancel the harness, flush
   * immediately, and only then allow a brief settle window. Flushing first is
   * what makes exit fast — the streamed output and working-file metadata are
   * the parts that must survive, and they are already written by the time we
   * wait on anything.
   *
   * The settle window is a small bonus, not a guarantee: if the run finishes
   * cancelling in time we persist its final aggregate and terminal status here.
   * Anything that misses it is repaired on the next startup by
   * `WorkflowLockManager.normalizeStaleLocks` plus
   * `OutputHistoryManager.recoverInterruptedRunAt`.
   *
   * A PAUSED run is never stopped here: nothing is in flight, and the user's
   * deliberate pause must survive the restart. Its runner lock is left for
   * startup normalization, which removes it without touching the paused state.
   *
   * Ordinary view disposal remains synchronous.
   *
   * `cause` is recorded on a run this cancels (`_runtime.cancelCause`) so its
   * history can say why it stopped. Only a host going away passes one; the
   * CLI's own Ctrl+C does not, so that run keeps deriving `interrupted`.
   */
  async shutdown(cause?: RunCancelCause): Promise<void> {
    const status = this.workflowRuntime.status;
    const preservePausingWorktree =
      Boolean(this.executionWorkspace.worktree) &&
      status === EXECUTION_STATES.PAUSING;
    const cancelsRun =
      (status === EXECUTION_STATES.RUNNING ||
        status === EXECUTION_STATES.PAUSING ||
        this.preDispatchStartup !== undefined) &&
      !preservePausingWorktree;
    // The address is read before stop(): the queue may release it once cancelled.
    const cancelledRun = cancelsRun ? this.getRunAddress() : undefined;
    if (cancelsRun) {
      await this.stop().catch((error) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to request stop during shutdown:`,
          error
        )
      );
    }

    await this.flushDurableState();

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([
        this.executionSettledPromise,
        this.preDispatchStartup?.settled ?? Promise.resolve(),
      ]).then(() => undefined),
      new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(
          resolve,
          WorkflowInstance.SHUTDOWN_SETTLE_TIMEOUT_MS
        );
      }),
    ]);
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    // Persist whatever the settle window produced (final aggregate, terminal status).
    await this.flushDurableState();

    // Last, so the cancel's own runtime writes cannot drop it. It is how a run
    // history can tell a host shutdown from a user stop (`hostShutdown`).
    const stateRoot = this.getStateRoot();
    if (cause && cancelledRun && stateRoot && !cancelledRun.child) {
      await WorkingFileManager.markCancelCauseAtRun(
        stateRoot,
        cancelledRun.workflowKey,
        cancelledRun.runRef,
        cause
      ).catch((error) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to record the shutdown cause:`,
          error
        )
      );
    }
  }

  /**
   * The manifest this instance's history/timeline writes belong to.
   *
   * `activeHistoryFilePath` is only assigned by `startWorkflowExecution`, so it
   * is empty on an instance that was restored from a working file rather than
   * started here — exactly the shape a host restart leaves behind for a run that
   * was paused when the previous host died. Every history writer early-returns on
   * an empty path, so without this fallback a resumed run executes to completion
   * while `manifest.json` stays frozen at whatever the dead process last wrote,
   * and the run panel (which lists from manifests) disagrees with the header
   * (which reads the run's `workflow.ctrlyoke.json`) forever after.
   *
   * The queue's own `workflowKey`/`runRef` are restored with the working file and
   * identify the run's manifest exactly, so derive from them. A draft has no
   * `runRef` yet and correctly resolves to "" — it has no manifest to write to.
   */
  private resolveHistoryFilePath(): string {
    if (this.activeHistoryFilePath) {
      return this.activeHistoryFilePath;
    }
    const address = this.getRunAddress();
    return address ? this.outputHistoryManager.getHistoryFilePath(address) : "";
  }

  getRunAddress(): RunAddress | undefined {
    return WorkflowPaths.queueRunAddress(this.promptQueue.getState());
  }

  /** Write pending history/working-file state for this instance. */
  private async flushDurableState(): Promise<void> {
    await this.pendingRuntimeTransitionHistoryWrite;
    await this.outputHistoryManager.flushPendingWrites(
      this.resolveHistoryFilePath() || undefined
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Status / summary
  // ─────────────────────────────────────────────────────────────────────────

  getQueueState(): QueueState {
    return this.promptQueue.getState();
  }

  /** Runtime-only state that can be newer than the addressed working file. */
  getRunViewLiveState() {
    const state = this.promptQueue.getState();
    return {
      executionState: this.getAuthoritativeExecutionState(),
      stopReason: state.stopReason,
      pauseReason: state.pauseReason,
      currentIndex: state.currentIndex,
      steps: state.steps,
      results: state.results,
      parallelGroups: state.parallelGroups,
      finalStep: this.promptQueue.getWorkflowFile().finalStep ?? null,
      finalStepRuntime: this.promptQueue.getFinalStepRuntime(),
      workflowProperties: this.getWorkflowPropertiesForDashboard(),
      schemaWarnings: this.promptFileLoader.getLastSchemaWarnings(),
    };
  }

  /**
   * The directory that holds this instance's `.ctrlyoke` state, or `undefined`
   * when the host has no workspace (a VS Code window with no folder open).
   * Callers that would write must treat `undefined` as "refuse", never fall
   * back to the process cwd.
   */
  getStateRoot(): string | undefined {
    return this.workspaceFolderPath ?? this.platform.getWorkspaceRoot();
  }

  /** Filesystem root whose coordination board belongs to this instance. */
  getExecutionRoot(): string {
    return this.executionWorkspace.executionRoot;
  }

  /**
   * What this instance's next launch resolves references from: the execution
   * workspace it holds now (a running worktree run's checkout; the default
   * workspace once that has settled) and its authored definition, exactly as
   * the execution context carries them (`createWorkflowStartupContextPort`).
   */
  getPromptFileResolutionInput(): PromptFileResolutionInput {
    return {
      executionWorkspace: this.executionWorkspace,
      workspaceFolderPath: this.workspaceFolderPath,
      namedWorkspaceRoots: this.executionWorkspace.namedWorkspaceRoots,
      sourceDefinitionPath: this.sourceDefinitionPath,
    };
  }

  getSummary(): WorkflowSummary {
    const state = this.promptQueue.getState();
    const finalRuntime = this.promptQueue.getFinalStepRuntime();
    const terminalFailure = selectTerminalFailure(state, finalRuntime);
    const failureMessage =
      terminalFailure?.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? terminalFailure.runtime.failureMessage
        : terminalFailure?.result.error;
    const failureKind =
      (terminalFailure?.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? terminalFailure.runtime.failureKind
        : terminalFailure?.result.failureKind) ??
      (failureMessage ? FAILURE_KINDS.UNKNOWN : undefined);
    const executionTimeUpdatedAt = Date.now();
    const finalStepSummary = deriveWorkflowFinalStepSummary(
      this.promptQueue.getWorkflowFile().finalStep,
      this.promptQueue.getFinalStepRuntime()
    );
    const workflowHarness =
      this.currentPromptFile?.promptFile?.harness ??
      this.promptQueue.getWorkflowFile().harness;
    const harness = SettingsPropertyResolver.resolveHarnessValue(
      undefined,
      workflowHarness
    );
    return {
      id: this.id,
      workflowKey: state.workflowKey,
      runRef: state.runRef,
      workflowName: this.workflowName || state.workflowName || "",
      filePath: this.filePath,
      workingFilePath: state.workingFilePath || undefined,
      executionState: this.getAuthoritativeExecutionState(),
      stopReason: state.stopReason,
      ...(this.getAuthoritativeExecutionState() === EXECUTION_STATES.ERROR &&
      (failureMessage || (!terminalFailure && state.stopReason?.message))
        ? {
            failure: {
              stepLabel: formatStepTargetLabel(
                terminalFailure?.kind === FINAL_STEP_PHASES.FINAL_STEP,
                terminalFailure?.kind === FINAL_STEP_PHASES.FINAL_STEP
                  ? terminalFailure.runtime.loopCount
                  : terminalFailure?.kind === TERMINAL_FAILURE_KINDS.QUEUE
                    ? terminalFailure.index
                    : state.currentIndex
              ),
              kind: failureKind ?? FAILURE_KINDS.UNKNOWN,
              message: failureMessage ?? state.stopReason?.message ?? "",
            },
          }
        : {}),
      currentStep: state.currentIndex,
      totalSteps: state.steps.length,
      startedAt: this.startedAt || undefined,
      executionTimeMs: this.workflowRuntime.getActiveExecutionTime(),
      executionTimeUpdatedAt,
      harness,
      ...finalStepSummary,
      worktree: this.activeWorktree
        ? ({
            branchName: this.activeWorktree.branchName,
            worktreePath: this.activeWorktree.worktreePath,
          } satisfies Pick<
            WorktreeRunProjection,
            "branchName" | "worktreePath"
          >)
        : undefined,
      tokenTotals: state.tokenTotals,
      ...(this.descendantAttention
        ? { descendantAttention: this.descendantAttention }
        : {}),
      ...this.rootRunSummary(state),
      ...(this.testRunOf ? { testRunOf: this.testRunOf } : {}),
    };
  }

  /**
   * The top-level run a child belongs to: its own address once published,
   * else the parent that launched it (a staged child has no address yet).
   */
  private rootRunSummary(
    state: Pick<QueueState, "childRun">
  ): Pick<WorkflowSummary, "rootRun"> {
    const root = state.childRun ?? this.loadedParentRun;
    return root
      ? { rootRun: { workflowKey: root.workflowKey, runRef: root.runRef } }
      : {};
  }

  /** Set by the registry as this run's children change; shown on this run's summary. */
  setDescendantAttention(attention: DescendantAttention | undefined): void {
    this.descendantAttention = attention;
  }

  getCurrentPromptFile(): { fileName: string; steps: unknown[] } | null {
    if (!this.currentPromptFile?.promptFile.steps) {
      return null;
    }
    return {
      fileName: path.basename(this.currentPromptFile.filePath),
      steps: this.currentPromptFile.promptFile.steps.map((p) => ({
        prompt: getWorkflowStepText(p),
      })),
    };
  }

  /** Internal accessor used by WorkflowOrchestrator for openCurrentPromptFile */
  getCurrentPromptFilePath(): string | undefined {
    return this.currentPromptFile?.filePath;
  }

  /**
   * Whether this run is inside a Test run's tree (I11): its launch context
   * said so, or the one it recorded did. Its child launches inherit it.
   */
  private isTestIsolated(): boolean {
    return (
      this.loadedLaunchContext?.testIsolation === true ||
      this.restoredTestIsolation
    );
  }

  /**
   * A child launched inside a Test run's tree never gets a real checkout
   * (I11): see `isolateDescendantWorktree`. The test root itself has no
   * parent execution and is placed by its launcher, so it is left alone.
   */
  private isolateTestDescendant<T extends { worktree?: WorktreeConfig }>(
    definition: T,
    options: SubWorkflowLoadOptions | undefined
  ): T {
    return options?.launchContext?.testIsolation &&
      options.parentRun &&
      options.parentExecution
      ? isolateDescendantWorktree(definition)
      : definition;
  }

  /** Record what a launching parent handed this child instance. */
  private adoptSubWorkflowLoadOptions(
    options: SubWorkflowLoadOptions | undefined
  ): void {
    this.loadedParentRun = options?.parentRun;
    this.loadedLaunchContext = options?.launchContext;
    this.restoredLaunchContext = undefined;
    this.restoredTestIsolation = false;
    this.testRunOf = options?.testRun
      ? {
          workflowKey: options.testRun.rootWorkflowKey,
          inlinePath: options.testRun.inlinePathKey,
        }
      : undefined;
    this.inheritedParentExecution = options?.parentExecution;
    this.directChildContinuation = false;
    this.loadedDelegationChain = options?.delegationChain ?? [];
    this.inheritedParentDefinition = options?.parentDefinition;
    // A launched child executes under its root run's lock (member mode).
    this.runnerLockCoordinator.joinTree(options?.treeLease);
  }

  /**
   * D4a: a child whose definition has no `worktree` key runs in its parent's
   * execution root. Every way a child is loaded (a file, an inline definition,
   * a continued child run) applies this one rule. An inline child's paths are
   * mapped from its parent's source checkout, the checkout its definition
   * (the parent's file) lives in; a file child's definition was resolved in
   * the parent's execution checkout, so that is its source checkout.
   */
  private inheritParentExecutionRoot(definition: PromptFile): void {
    const parentExecution = this.inheritedParentExecution;
    if (!parentExecution || !inheritsParentExecutionRoot(definition, true)) {
      return;
    }
    const recorded = this.restoredLaunchContext;
    const executionRoot =
      recorded?.executionRoot ?? parentExecution.executionRoot;
    const checkoutRoot = parentExecution.executionCheckoutRoot;
    const workspace = this.executionWorkspace;
    this.executionWorkspace = {
      ...workspace,
      executionRoot,
      sourceCheckoutRoot:
        recorded?.sourceCheckoutRoot ??
        (this.inheritedParentDefinition
          ? (this.inheritedParentDefinition.sourceCheckoutRoot ?? checkoutRoot)
          : checkoutRoot),
      executionCheckoutRoot: checkoutRoot,
      workspaceRoots: workspace.workspaceRoots.map((root) =>
        root === workspace.stateRoot ? executionRoot : root
      ),
    };
  }

  /**
   * The path workflow-scoped trust approvals are keyed by: the authored file,
   * or the lineage folder of a workflow that has none.
   */
  getWorkflowTrustSourcePath(): string | undefined {
    return resolveWorkflowTrustSourcePath({
      workflowTrustSourcePath: this.inheritedTrustIdentityPath,
      sourceDefinitionPath: this.sourceDefinitionPath,
      // The working file, since the loaded file of a new workflow can be
      // only a display name.
      filePath:
        this.promptQueue.getState().workingFilePath ??
        this.currentPromptFile?.filePath,
    });
  }

  /**
   * The authored definition workflow-relative references resolve against.
   * For an inline child this is the parent's authored file (or none), never
   * its trust identity.
   */
  getSourceDefinitionPath(): string | undefined {
    return this.sourceDefinitionPath;
  }

  /**
   * Set the authored definition this instance resolves workflow-relative
   * references against. Any definition this instance loads for itself has its
   * own trust identity, so an inherited one is dropped.
   */
  private setSourceDefinition(
    sourceDefinitionPath: string | undefined,
    trustIdentityPath?: string
  ): void {
    this.sourceDefinitionPath = sourceDefinitionPath;
    // A recorded launch context names the trust identity its run launched
    // with; otherwise the definition is its own identity.
    this.inheritedTrustIdentityPath =
      trustIdentityPath !== sourceDefinitionPath
        ? trustIdentityPath
        : undefined;
  }

  /**
   * An inline child has no file of its own (D13). It resolves references
   * against the parent's authored file, and nothing else: a parent with no
   * file gives the child none, so `./x` fails exactly as it would in the
   * parent. Trust is keyed by the parent's trust identity, which can be a
   * path no reference may resolve against (a template's display name, a run
   * working copy), so it is held apart and read only by
   * {@link getWorkflowTrustSourcePath}.
   */
  private adoptInheritedParentDefinition(
    parentDefinition: InlineParentDefinition | undefined
  ): void {
    this.sourceDefinitionPath = parentDefinition?.sourceDefinitionPath;
    this.inheritedTrustIdentityPath = parentDefinition?.trustIdentityPath;
  }

  /**
   * Keep the in-memory prompt file aligned with the queue after dashboard/appends.
   * This avoids relying on the working-file watcher for local writes, which is
   * intentionally muted in idle/completed states to preserve the dashboard view.
   */
  private syncCurrentPromptFileFromQueue(filePathOverride?: string): void {
    const nextFilePath =
      filePathOverride ??
      this.currentPromptFile?.filePath ??
      this.promptQueue.getState().workingFilePath;

    if (!nextFilePath) {
      return;
    }

    const workflowFile = this.promptQueue.getWorkflowFile();
    this.currentPromptFile = {
      filePath: nextFilePath,
      promptFile: {
        ...workflowFile,
        steps: this.promptQueue.getState().steps.map((prompt) => ({
          ...prompt,
        })),
      },
    };
  }

  async readWorkingFile(workingFilePath: string): Promise<WorkingFile> {
    this.promptQueue.setWorkingFileWorkspaceRoot(this.getStateRoot());
    return this.promptQueue.readWorkingFile(workingFilePath);
  }

  getOutputHistoryManager(): OutputHistoryManager {
    return this.outputHistoryManager;
  }

  /** The RunRef this instance is currently executing, if any (undefined while idle). */
  getExecutionRunRef(): RunRef | undefined {
    return this.executionRunRef;
  }

  /** Whether this resident instance still owns its lineage runner lock. */
  ownsRunnerLock(): boolean {
    return this.runnerLockCoordinator.ownsLock();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // File loading
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Load a prompt file into the dashboard without executing.
   */
  async loadPromptFile(
    filePath: string,
    parsedPromptFile?: ParsedPromptFile | null,
    options?: SubWorkflowLoadOptions
  ): Promise<boolean> {
    this.adoptSubWorkflowLoadOptions(options);
    // Clear queue to reset cached workflow name — ensures fresh name from filename
    this.promptQueue.clearQueue();
    // Track the source file path for summaries and state sync
    this.filePath = filePath;
    this.setSourceDefinition(filePath);

    // Parse once when a host hook must change the file before it is written.
    const prepare = this.executionOptions.prepareParsedWorkflow;
    // A parent's launch also needs the parse, to give the child's steps IDs.
    if ((prepare || options?.parentRun) && parsedPromptFile === undefined) {
      parsedPromptFile = await this.promptFileParser.parsePromptFile(filePath, {
        refuseEmptyInlineWorkflows: true,
      });
    }
    if (prepare && parsedPromptFile) prepare(parsedPromptFile);
    if (options?.parentRun && parsedPromptFile) {
      parsedPromptFile = this.isolateTestDescendant(
        withPositionalStepIds(parsedPromptFile),
        options
      );
    }

    const workingFilePath = await this.withLaunchReservation(() =>
      this.promptFileLoader.loadPromptFile(
        filePath,
        this.workspaceFolderPath,
        parsedPromptFile,
        this.childLineageOptions(options)
      )
    );

    if (!workingFilePath) {
      this.propagateWorkflowNameToIntegrations();
      return false;
    }

    const promptFile =
      parsedPromptFile === undefined
        ? await this.promptFileParser.parsePromptFile(filePath, {
            refuseEmptyInlineWorkflows: true,
          })
        : parsedPromptFile;
    if (!promptFile) {
      this.propagateWorkflowNameToIntegrations();
      return false;
    }

    this.inheritParentExecutionRoot(promptFile);

    this.currentPromptFile = { filePath, promptFile };
    this.setupPromptFileWatcher(workingFilePath);
    this.propagateWorkflowNameToIntegrations();
    return true;
  }

  /**
   * A parent's launch stages its child under the parent run, to be published
   * as the step's next attempt when it starts; a Test run loads into its
   * hidden test lineage (I4). Only a fresh launch comes through here; a
   * continued child run is addressed exactly by `executeContinuationAtAddress`.
   */
  private childLineageOptions(
    options: SubWorkflowLoadOptions | undefined
  ): WorkflowLineageCreationOptions | undefined {
    const testRun = options?.testRun;
    if (!testRun) return undefined;
    return {
      testLineage: {
        rootWorkflowKey: testRun.rootWorkflowKey,
        inlinePathKey: testRun.inlinePathKey,
        ...(testRun.seedsCatalogs !== undefined
          ? { seedsCatalogs: testRun.seedsCatalogs }
          : {}),
        reserve: async (workspaceRoot, workflowKey) => {
          this.reservedChildRunRef = await reserveTestLineage(
            workspaceRoot,
            workflowKey,
            (runRef) =>
              this.runnerLockCoordinator.reserveLineage(
                workspaceRoot,
                workflowKey,
                runRef
              ),
            () => this.runnerLockCoordinator.releaseRunnerLock()
          );
        },
      },
    };
  }

  /**
   * Run a load that may take a child launch's reservation, and give the
   * reservation back if the load does not leave a working file behind.
   */
  private async withLaunchReservation<T>(
    load: () => Promise<T | undefined>
  ): Promise<T | undefined> {
    await this.releaseLaunchReservation();
    let loaded: T | undefined;
    try {
      loaded = await load();
    } finally {
      if (!loaded) await this.releaseLaunchReservation();
    }
    return loaded;
  }

  /**
   * Give back a child launch's lineage reservation that no run consumed: the
   * launch failed after the load, or before it. A promoted run's lock is the
   * run's own and is released by its execution.
   */
  async releaseLaunchReservation(): Promise<void> {
    await this.discardUnpublishedChildRun();
    if (this.reservedChildRunRef === undefined) return;
    this.reservedChildRunRef = undefined;
    this.stopRunnerLockHeartbeat();
    await this.releaseRunnerLock().catch((error) =>
      Log.warn(
        `[inst:${this.id.slice(0, 8)}] Failed to release a child launch's lineage reservation:`,
        error
      )
    );
  }

  /**
   * Remove a child launch's staged draft that never started, so a failed
   * launch leaves nothing under its parent run. A published child has moved
   * out of its staging directory, so this is a no-op once it starts.
   */
  private async discardUnpublishedChildRun(): Promise<void> {
    if (!this.promptQueue.getPendingChildRunLaunch()) return;
    const stagedFile = this.promptQueue.getState().workingFilePath;
    if (!stagedFile) return;
    const stagingDir = path.dirname(stagedFile);
    if (!WorkflowPaths.isChildStagingRunDir(stagingDir)) return;
    await fs.promises
      .rm(stagingDir, { recursive: true, force: true })
      .catch((error) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to remove an unstarted child run's staging directory:`,
          error
        )
      );
  }

  /**
   * Load an already-substituted template workflow into the dashboard without
   * executing. There is no source file on disk — the working file created
   * here is the only artifact, with `originalFile` left undefined so Save As
   * is the only way to export a durable copy.
   */
  async loadFromTemplate(
    promptFile: PromptFile,
    displayName: string
  ): Promise<void> {
    this.promptQueue.clearQueue();
    this.filePath = displayName;
    this.setSourceDefinition(undefined);

    const workingFilePath = await this.promptFileLoader.loadFromMemory(
      promptFile,
      displayName,
      this.workspaceFolderPath
    );

    if (workingFilePath) {
      this.currentPromptFile = { filePath: displayName, promptFile };
      this.setupPromptFileWatcher(workingFilePath);
    }

    this.propagateWorkflowNameToIntegrations();
  }

  /**
   * Load an in-memory definition as a new lineage, throwing on failure. An
   * inline sub-workflow child loads this way: `displayName` is its exact
   * lineage name, and `options.parentDefinition` makes the parent's file its
   * semantic base for references and trust (it has no file of its own).
   */
  async loadFromMemoryOrThrow(
    source: PromptFile | FileSubWorkflowSource,
    displayName: string,
    options?: SubWorkflowLoadOptions
  ): Promise<string | undefined> {
    this.adoptSubWorkflowLoadOptions(options);
    this.promptQueue.clearQueue();
    this.filePath = displayName;
    this.adoptInheritedParentDefinition(this.inheritedParentDefinition);
    if (options?.definitionSeed && options.launchContext && options.parentRun) {
      // A file child is its own source: its path is the loader's reference
      // base and the file the run reports (`adoptInheritedParentDefinition`
      // above already gave it the file's own trust identity).
      const sourcePath = fileSeedSourcePath(options.definitionSeed);
      if (sourcePath) this.filePath = sourcePath;
      return this.loadJoinedChildLaunch(
        displayName,
        options.definitionSeed,
        options.launchContext,
        options.parentRun
      );
    }
    if (options?.parentRun || isFileSubWorkflowSource(source)) {
      throw new Error(
        "Cannot load child: a definition seed and launch context are required"
      );
    }
    let promptFile = source;
    // The host re-applies its overrides (the CLI's `--var`) after the
    // materializer merged the inline `vars` over the parent's, so an inline
    // default never beats them, exactly as for a file child. The definition
    // is the materializer's own copy, so changing it in place is safe.
    this.executionOptions.prepareParsedWorkflow?.(promptFile);
    // A Test run's steps carry the positional IDs a real child launch gives.
    if (options?.parentRun || options?.testRun) {
      promptFile = this.isolateTestDescendant(
        withPositionalStepIds(promptFile),
        options
      );
    }
    const workingFilePath = await this.withLaunchReservation(() =>
      this.promptFileLoader.loadFromMemoryOrThrow(
        promptFile,
        displayName,
        this.workspaceFolderPath,
        displayName,
        this.inheritedParentDefinition?.sourceDefinitionPath,
        this.childLineageOptions(options),
        // The definition is a child's: a nested inline body in it keeps the
        // stable ids the launching run file stores.
        true
      )
    );
    if (workingFilePath) {
      this.inheritParentExecutionRoot(promptFile);
      this.currentPromptFile = { filePath: displayName, promptFile };
      this.setupPromptFileWatcher(workingFilePath);
    }
    this.propagateWorkflowNameToIntegrations();
    return workingFilePath;
  }

  /**
   * Launch a joined child (design §4.3): complete its launch record (§3.3)
   * from the parent's seed, resolve its definition exactly as every later
   * read of it will (`resolveChildLaunch`: the root run's settings snapshot,
   * its host vars, the parent as the on-disk chain resolves it), and load
   * that straight into the queue. No draft is written; the publish writes the
   * run from the queue and records the launch context with its hash. A tree a
   * v0.13.0 ctrlyoke started gets its settings snapshot written first, so the
   * defaults this launch records are the ones later reads compute.
   */
  private async loadJoinedChildLaunch(
    displayName: string,
    seed: ChildDefinitionSeed,
    launchContext: ChildRunLaunchContext,
    parentRun: SubWorkflowParentLink
  ): Promise<string | undefined> {
    const workspaceFolderPath = this.workspaceFolderPath;
    if (!workspaceFolderPath) {
      throw new Error("A child run launch needs a workspace folder");
    }
    const launchOptions = {
      testIsolation: launchContext.testIsolation === true,
    };
    const root = await this.readLaunchRoot(workspaceFolderPath, parentRun);
    const { inputs, definition } = root
      ? resolveChildLaunch(
          seed.source === SUB_WORKFLOW_SOURCE_KINDS.FILE
            ? seed
            : {
                ...seed,
                inherited: await this.launchParentRootOf(
                  workspaceFolderPath,
                  root,
                  parentRun,
                  seed
                ),
              },
          hostVarsOf(root),
          new SnapshotSettingsSource(root._runtime!.settingsSnapshot!),
          launchOptions
        )
      : // No root run file to read (a host without run files): the parent's
        // own seed and the current settings are all there is.
        resolveChildLaunch(
          seed,
          this.hostVarOverrides(),
          LIVE_SETTINGS_SOURCE,
          launchOptions
        );
    this.loadedLaunchContext = { ...launchContext, definitionInputs: inputs };
    const workingFilePath = await this.withLaunchReservation(() =>
      this.promptFileLoader.loadJoinedChildLaunchOrThrow(
        definition,
        displayName,
        workspaceFolderPath,
        WorkflowPaths.childLaunchTargetOf(parentRun),
        this.inheritedParentDefinition?.sourceDefinitionPath
      )
    );
    if (workingFilePath) {
      const promptFile = this.promptQueue.getWorkflowFile();
      this.inheritParentExecutionRoot(promptFile);
      this.currentPromptFile = {
        filePath: fileSeedSourcePath(seed) ?? displayName,
        promptFile,
      };
      this.setupPromptFileWatcher(workingFilePath);
    }
    this.propagateWorkflowNameToIntegrations();
    return workingFilePath;
  }

  /**
   * The root run file of the tree a child launches into, migrated first when
   * a v0.13.0 ctrlyoke started it (so it holds a settings snapshot), or
   * `undefined` when it cannot be read here (a host with no run files).
   */
  private async readLaunchRoot(
    stateRoot: string,
    parentRun: SubWorkflowParentLink
  ): Promise<WorkingFile | undefined> {
    const rootAddress = {
      workflowKey: parentRun.workflowKey,
      runRef: parentRun.runRef,
    };
    try {
      await tryEnsureRunSettingsSnapshot(stateRoot, rootAddress);
      return (await ChildRunStore.readRoot(stateRoot, rootAddress)).workingFile;
    } catch (error) {
      Log.debug(
        `[WorkflowInstance] Child launch could not read its root run file: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * The authored root an inline child launched under `parentRun` inherits:
   * the parent as every later read resolves it from the root run file (the
   * root itself, or a joined parent's chain), with its settings-defaulted
   * keys stripped (Q11). The parent queue's in-memory root is not used: a
   * root queue does not say which of its keys settings backfilled. Only when
   * a joined parent's chain cannot be read here does the seed's copy of the
   * parent queue's root stand in.
   */
  private async launchParentRootOf(
    stateRoot: string,
    root: WorkingFile,
    parentRun: SubWorkflowParentLink,
    seed: ChildDefinitionSeed
  ): Promise<PromptFile | undefined> {
    if (!parentRun.child?.length) return inheritedParentRootOf(root);
    const parentAddress: ChildRunAddress = WorkflowPaths.childAddressOf(
      parentRun,
      parentRun.child
    );
    try {
      const chain = await ChildRunStore.readLaunchChain(
        stateRoot,
        parentAddress
      );
      const launches = chain.levels.map((level) => {
        if (level.rejection || !level.launch)
          throw new Error(level.rejection ?? "its launch record is missing");
        return level.launch;
      });
      const parent = rebuildChildChain(root, parentAddress, launches)?.at(-1);
      if (parent) return inheritedParentRootOf(parent.definition);
      throw new Error("its wrapper is missing from the root run");
    } catch (error) {
      Log.debug(
        `[WorkflowInstance] Child launch inherits its parent queue's root: the parent chain does not resolve (${getErrorMessage(error)})`
      );
      return seed.inherited;
    }
  }

  /**
   * The host's variable overrides (the CLI's `--var`), as its
   * `prepareParsedWorkflow` would merge them into a definition.
   */
  private hostVarOverrides(): Record<string, string> {
    const probe: PromptFile = {};
    this.executionOptions.prepareParsedWorkflow?.(probe);
    return hostVarsOf(probe);
  }

  /**
   * Load an inline prompt string into the queue without a file.
   * Behaves like loading a single-prompt .prompt.md file.
   */
  loadPromptString(
    promptText: string,
    workflowOverrides?: Partial<PromptFile>
  ): void {
    this.promptQueue.clearQueue();
    this.filePath = "";
    this.setSourceDefinition(undefined);
    const promptFile: PromptFile = {
      steps: [{ prompt: promptText }],
      ...workflowOverrides,
    };
    this.currentPromptFile = { filePath: "<inline>", promptFile };
    this.promptQueue.loadPrompts(promptFile);
    this.propagateWorkflowNameToIntegrations();
  }

  /**
   * Load an inline prompt into a persisted, single-step workflow run.
   * An existing lineage key may be supplied when the caller owns a durable
   * pointer to the lineage; otherwise the normal creation path mints one.
   * Workflow overrides are intentionally in-memory only; the working file
   * stores the prompt step and lineage/runtime metadata.
   */
  async loadPromptStringAsRun(
    promptText: string,
    nameHint: string,
    workflowOverrides?: Partial<PromptFile>,
    lineageOptions?: WorkflowLineageCreationOptions
  ): Promise<void> {
    this.promptQueue.clearQueue();
    this.filePath = "";
    this.setSourceDefinition(undefined);
    const promptFile: PromptFile = {
      steps: [{ prompt: promptText }],
      ...workflowOverrides,
    };

    const workspaceFolderPath = this.getStateRoot();
    const workingFilePath = workspaceFolderPath
      ? await this.promptQueue.createWorkingFile(
          nameHint,
          promptFile.steps ?? [],
          workspaceFolderPath,
          undefined,
          lineageOptions,
          promptFile.parallelGroups
        )
      : undefined;

    this.currentPromptFile = { filePath: "<inline>", promptFile };
    this.promptQueue.loadPrompts(promptFile, workingFilePath);
    this.propagateWorkflowNameToIntegrations();
  }

  /** Set ephemeral addresses used while expanding a built-in MCP skill. */
  setMcpToolSkillContext(context?: Partial<McpToolSkillRunContext>): void {
    this.mcpToolSkillContext = context;
  }

  /** Skip the headless limited-permissions warning for this instance's runs. */
  setSuppressHeadlessPermissionWarning(suppress: boolean): void {
    this.suppressHeadlessPermissionWarning = suppress;
  }

  /**
   * Restore a workflow from a working file.
   * Shared helper used by resumeWorkflow and loadWorkingFile.
   */
  async restoreWorkflowFromWorkingFile(
    workingFilePath: string,
    loadOptions: WorkingFileLoadOptions = {}
  ): Promise<void> {
    // Read working file FIRST so this.filePath is correct when queue state fires
    // (onDidChangeState → getSummary() → filePath must already be set)
    const workingFile = await this.readWorkingFile(workingFilePath);
    const source = await this.readRunSourceDefinition(
      workingFilePath,
      workingFile
    );
    if (workingFile?.steps) {
      const filePath = source.sourceDefinitionPath || workingFilePath;
      this.filePath = filePath;
      this.setSourceDefinition(
        source.sourceDefinitionPath,
        source.trustIdentityPath
      );
      this.currentPromptFile = {
        filePath,
        promptFile: {
          steps: workingFile.steps,
          parallelGroups: workingFile.parallelGroups,
        },
      };
    }

    await this.promptFileLoader.reloadFromWorkingFile(
      workingFilePath,
      "replace",
      true,
      this.getStateRoot(),
      loadOptions
    );
    const restoredAddress = this.getRunAddress();
    if (restoredAddress) {
      await this.outputHistoryManager.hydrateTokenTotals(
        this.outputHistoryManager.getHistoryFilePath(restoredAddress)
      );
    }
    this.setupPromptFileWatcher(workingFilePath);
    this.propagateWorkflowNameToIntegrations();
    this.syncUsageGuardResumeTimer();
  }

  /**
   * Load a working file by path (used by WorkflowOrchestrator.loadWorkingFile).
   */
  async loadWorkingFile(
    filePath: string,
    loadOptions: WorkingFileLoadOptions = {}
  ): Promise<void> {
    try {
      await this.restoreWorkflowFromWorkingFile(filePath, loadOptions);
      Log.info(`[WorkflowInstance] Loaded workflow: ${filePath}`);
    } catch (loadError) {
      Log.debug(`[WorkflowInstance] Failed to load workflow: ${filePath}`);
      notifyUserFeedback(
        this.userFeedbackSink,
        "error",
        `Failed to load workflow: ${getErrorMessage(loadError)}`,
        undefined,
        loadError
      );
      throw loadError;
    }
  }

  /**
   * Auto-load from working file without triggering auto-start
   * (called by triggerAutoLoad in orchestrator).
   */
  async autoLoadFromWorkingFile(workingFilePath: string): Promise<void> {
    // Read working file FIRST so this.filePath is correct when queue state fires
    const workingFile = await this.readWorkingFile(workingFilePath);
    const source = await this.readRunSourceDefinition(
      workingFilePath,
      workingFile
    );
    if (workingFile?.steps) {
      const filePath = source.sourceDefinitionPath || workingFilePath;
      this.filePath = filePath;
      this.setSourceDefinition(
        source.sourceDefinitionPath,
        source.trustIdentityPath
      );
      this.currentPromptFile = {
        filePath,
        promptFile: {
          steps: workingFile.steps,
          parallelGroups: workingFile.parallelGroups,
        },
      };
    }

    await this.promptFileLoader.reloadFromWorkingFile(
      workingFilePath,
      "replace",
      true,
      this.getStateRoot()
    );
    const autoLoadedAddress = this.getRunAddress();
    if (autoLoadedAddress) {
      await this.outputHistoryManager.hydrateTokenTotals(
        this.outputHistoryManager.getHistoryFilePath(autoLoadedAddress)
      );
    }
    this.setupPromptFileWatcher(workingFilePath);
    this.propagateWorkflowNameToIntegrations();
    this.syncUsageGuardResumeTimer();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Execution
  // ─────────────────────────────────────────────────────────────────────────

  private createWorkflowStartupPipelinePort(): WorkflowStartupPipelinePort {
    return {
      id: this.id,
      platform: this.platform,
      workspaceFolderPath: this.workspaceFolderPath,
      dashboardSink: this.dashboardSink,
      userFeedbackSink: this.userFeedbackSink,
      queue: this.promptQueue,
      history: this.outputHistoryManager,
      status: this.statusMessageReporter,
      failRuntime: () => {
        this.workflowRuntime.fail();
      },
      getDetectorIntegration: (harnessOverride) =>
        this.getDetectorIntegration(harnessOverride),
      analyzeWorkflowCompatibility: (workflow) =>
        this.analyzeWorkflowCompatibility(workflow),
      approveSecretGrants: this.approveSecretGrants,
      getHarnessUsageSnapshots: this.getHarnessUsageSnapshots,
      hostCanProvidePty: this.hostCanProvidePty,
      execution: {
        currentPromptFile: () => this.currentPromptFile,
        getAuthoritativeExecutionState: () =>
          this.getAuthoritativeExecutionState(),
        getStopRequestCount: () => this.workflowRuntime.stopRequestCount,
        closeRetainedTerminalsForFreshRun: () =>
          this.closeRetainedTerminalsForFreshRun(),
        syncCurrentPromptFileFromQueue: (filePath) =>
          this.syncCurrentPromptFileFromQueue(filePath),
        setExecutionRunRef: (runRef) => {
          this.executionRunRef = runRef;
        },
        setRunStartView: (view) => {
          this.runStartView = view;
        },
        clearOutputBuffers: () => this.clearOutputBuffers(),
        prepareExecutionWorktree: (historyFilePath) =>
          this.prepareExecutionWorktree(historyFilePath),
        onExecutionCycleStarted: () => this.notifyExecutionCycleStarted(),
        createIntegrationForMode: (modeOverride) =>
          this.createIntegrationForMode(modeOverride),
        startWorkflowExecution: (
          integration,
          historyFilePath,
          workingFilePath,
          targetRunIndices
        ) =>
          this.startWorkflowExecution(
            integration,
            historyFilePath,
            workingFilePath,
            targetRunIndices
          ),
        reportMissingAssetWarning: (missingDirectories) =>
          this.reportMissingAssetWarning(missingDirectories),
        getMissingAssetDirectories: () =>
          this.promptFileLoader.getLastMissingAssetDirectories(),
        getMissingAssetDedupeKey: (missingDirectories) =>
          this.getMissingAssetDedupeKey(missingDirectories),
        getDefinitionRevisionContext: () => this.getDefinitionRevisionContext(),
        getLaunchContext: () => this.loadedLaunchContext,
        takeReservedRunRef: () => {
          const runRef = this.reservedChildRunRef;
          this.reservedChildRunRef = undefined;
          return runRef;
        },
        getInheritedParentExecution: () =>
          Boolean(this.inheritedParentExecution),
        getResolvedHistoryFilePath: () => this.resolveHistoryFilePath(),
        getActiveHistoryFilePath: () => this.activeHistoryFilePath,
        setActiveHistoryFilePath: (filePath) => {
          this.activeHistoryFilePath = filePath;
        },
        startPending: () => this.startPending,
        reportCompatibilityDiagnostics: (diagnostics) =>
          this.reportCompatibilityDiagnostics(diagnostics),
        cacheHistoricalStepOutput: (stepIndex, outputs, retry) =>
          this.outputCaptureBuffer.cacheHistoricalStepOutput(
            stepIndex,
            [...outputs],
            retry
          ),
        getStepBufferSize: () => this.outputCaptureBuffer.stepBufferSize,
        computeTargetRunIndices: (historyFilePath, isContinuation) =>
          this.computeTargetRunIndices(historyFilePath, isContinuation),
        warnBeforeWorkflowStart: (
          queueState,
          workflow,
          modeOverride,
          restartFromBeginning
        ) =>
          this.warnBeforeWorkflowStart(
            queueState,
            workflow,
            modeOverride,
            restartFromBeginning
          ),
        describeExecutionFailure: (error) =>
          this.describeExecutionFailure(error),
        context: this.createWorkflowStartupContextPort(),
        lifecycle: this.createWorkflowStartupLifecyclePort(),
      },
      worktree: {
        getResolution: () => this.worktreeResolution,
        setResolution: (resolution) => {
          this.worktreeResolution = resolution;
        },
        getActiveWorktree: () => this.activeWorktree,
        clearActiveWorktree: () => {
          this.activeWorktree = undefined;
        },
        getExecutionLease: () => this.executionLease,
        clearExecutionLease: () => {
          this.executionLease = undefined;
        },
        manager: this.worktreeManager,
        settleManagedWorktree: (worktree, cleanup, settlement) =>
          this.settleManagedWorktree(worktree, cleanup, {
            ...managedWorktreeSettlement(this.worktreeResolution.config),
            ...settlement,
          }),
        ensureRunnerLock: (workingFilePath) =>
          this.ensureRunnerLock(workingFilePath),
        releaseRunnerLock: () => this.releaseRunnerLock(),
      },
    };
  }

  private createWorkflowStartupOutputContext(): Pick<
    WorkflowStartupContextPort,
    | "captureOutputInit"
    | "captureChunk"
    | "captureEvents"
    | "captureContextWindow"
    | "captureFinalStepContextWindow"
    | "getBufferedOutput"
    | "captureCompletedOutput"
    | "captureFinalStepOutputInit"
    | "beginSessionActivityTargetCapture"
    | "captureFinalStepChunk"
    | "captureFinalStepEvents"
    | "getFinalStepBufferedOutput"
    | "captureFinalStepCompletedOutput"
    | "onFinalStepStatusMessage"
    | "onStatusMessage"
    | "onTargetStreamingEvents"
    | "onTargetStreamingChunk"
    | "onScriptOutput"
    | "onScriptCompletedOutput"
    | "snapshotService"
    | "onSnapshotCaptured"
  > {
    return {
      captureOutputInit: (
        stepIndex,
        prompt,
        cliCommand,
        cliCommandSentToRunningTerminal,
        workingDirectory,
        timestampMs,
        attemptIndex,
        rawTextOutput,
        runIndex
      ) => {
        this.outputCaptureBuffer.captureOutputInit(
          stepIndex,
          prompt,
          cliCommand,
          cliCommandSentToRunningTerminal,
          workingDirectory,
          timestampMs,
          attemptIndex,
          rawTextOutput,
          runIndex
        );
      },
      captureChunk: (stepIndex, chunk) => {
        this.outputCaptureBuffer.captureChunk(stepIndex, chunk);
      },
      captureEvents: (stepIndex, events) => {
        this.outputCaptureBuffer.captureEvents(stepIndex, events);
      },
      captureContextWindow: (stepIndex, used, size) => {
        this.outputCaptureBuffer.captureContextWindow(stepIndex, used, size);
      },
      captureFinalStepContextWindow: (loopIndex, used, size) => {
        this.outputCaptureBuffer.captureFinalStepContextWindow(
          loopIndex,
          used,
          size
        );
      },
      getBufferedOutput: (stepIndex) => {
        return this.outputCaptureBuffer.getBufferedOutput(stepIndex);
      },
      captureCompletedOutput: (stepIndex, output, integration) => {
        this.outputCaptureBuffer.captureCompletedOutput(stepIndex, output);
        if (integration) {
          this.recordCompletedActivityTarget(
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
            output.runIndex ?? 0,
            output.attemptIndex ?? 0,
            integration
          );
        }
      },
      captureFinalStepOutputInit: (
        loopIndex,
        prompt,
        cliCommand,
        cliCommandSentToRunningTerminal,
        workingDirectory,
        timestampMs,
        attemptIndex,
        rawTextOutput,
        runIndex
      ) => {
        this.outputCaptureBuffer.captureFinalStepOutputInit(
          loopIndex,
          prompt,
          cliCommand,
          cliCommandSentToRunningTerminal,
          workingDirectory,
          timestampMs,
          attemptIndex,
          rawTextOutput,
          runIndex
        );
      },
      beginSessionActivityTargetCapture: (integration, target) =>
        this.beginActivityTargetCapture(integration, target),
      captureFinalStepChunk: (loopIndex, chunk) => {
        this.outputCaptureBuffer.captureFinalStepChunk(loopIndex, chunk);
      },
      captureFinalStepEvents: (loopIndex, events) => {
        this.outputCaptureBuffer.captureFinalStepEvents(loopIndex, events);
      },
      getFinalStepBufferedOutput: (loopIndex) => {
        return this.outputCaptureBuffer.getFinalStepBufferedOutput(loopIndex);
      },
      captureFinalStepCompletedOutput: (loopIndex, output, integration) => {
        this.outputCaptureBuffer.captureFinalStepCompletedOutput(
          loopIndex,
          output
        );
        if (integration) {
          this.recordCompletedActivityTarget(
            { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
            output.runIndex ?? 0,
            output.attemptIndex ?? 0,
            integration
          );
        }
      },
      onFinalStepStatusMessage: (loopIndex, message, severity) => {
        this.outputCaptureBuffer.onFinalStepStatusMessage(
          loopIndex,
          message,
          severity
        );
      },
      onStatusMessage: (stepIndex, message, severity) => {
        this._workflowStatusMessageEmitter.fire({
          stepIndex,
          message,
          severity,
        });
      },
      onTargetStreamingEvents: (data) => {
        this.targetStreamingExecutionModes.set(
          this.getExecutionTargetRunKey(data.target),
          data.executionMode
        );
        this._targetedStreamingEventsEmitter.fire(data);
      },
      onTargetStreamingChunk: (data) =>
        this._targetedStreamingChunkEmitter.fire(data),
      onScriptOutput: (target, output) =>
        this._targetedScriptOutputEmitter.fire({ target, output }),
      onScriptCompletedOutput: (target, output) =>
        this._targetedScriptOutputEmitter.fire({ target, output }),
      snapshotService: new WorkspaceSnapshotService(),
      onSnapshotCaptured: (target, snapshot) => {
        this.dashboardSink?.sendStepUndoDataUpdated(
          target as UndoExecutionTarget,
          snapshot
        );
      },
    };
  }

  /**
   * The usage guard's quota reader: the host's own reader when it supplied
   * one, else a lookup in the cached snapshots, which never refreshes.
   */
  private createHarnessQuotaReader(): WorkflowExecutionContext["readHarnessQuota"] {
    if (this.executionOptions.readHarnessQuota) {
      return this.executionOptions.readHarnessQuota;
    }
    const getSnapshots = this.getHarnessUsageSnapshots;
    if (!getSnapshots) return undefined;
    return async (harnessId) =>
      getSnapshots().find((snapshot) => snapshot.harnessId === harnessId)
        ?.quota;
  }

  private createWorkflowStartupContextPort(): WorkflowStartupContextPort {
    const instance = this;
    return {
      get executionWorkspace() {
        return instance.executionWorkspace;
      },
      workspaceFolderPath: this.workspaceFolderPath,
      hostCanProvidePty: this.hostCanProvidePty,
      supportsConcurrentInteractiveSessions:
        this.supportsConcurrentInteractiveSessions,
      workflowSessionIdFromOverride: this.workflowSessionIdFromOverride,
      get namedWorkspaceRoots() {
        return instance.executionWorkspace.namedWorkspaceRoots;
      },
      get currentPromptFilePath() {
        return instance.currentPromptFile?.filePath;
      },
      get sourceDefinitionPath() {
        return instance.sourceDefinitionPath;
      },
      get workflowTrustSourcePath() {
        return instance.getWorkflowTrustSourcePath();
      },
      subWorkflowHost: this.executionOptions.subWorkflowHost,
      prepareSubWorkflowWorktreeChild: async () => {
        const worktree = this.activeWorktree;
        const checkoutRoot =
          this.executionWorkspace.executionCheckoutRoot ??
          this.executionWorkspace.executionRoot;
        // Classifies the checkout this instance shares, not its own config: a
        // D4a child inside its parent's managed worktree has no worktree of
        // its own. Lookup failures are logged there and resolve "not managed".
        const managedOwner =
          await this.worktreeManager.findManagedWorktreeRecordForCheckout(
            checkoutRoot,
            checkoutRoot
          );
        const ownerLabel = managedOwner
          ? await this.lineageRepository.readWorkflowDisplayName(
              managedOwner.stateRoot,
              managedOwner.workflowKey
            )
          : undefined;
        await prepareParentCheckoutForWorktreeChild({
          checkoutRoot,
          managed: Boolean(managedOwner),
          managedLabel:
            ownerLabel || worktree?.workflowName || worktree?.branchName,
        });
      },
      get testIsolation() {
        return instance.isTestIsolated();
      },
      get ancestorPaths() {
        if (instance.executionOptions.ancestorPaths) {
          return instance.executionOptions.ancestorPaths;
        }
        // A child run continued on its own keeps the chain it launched with
        // (D10), so its own children still refuse its ancestors.
        if (instance.restoredLaunchContext) {
          return instance.restoredLaunchContext.ancestorPaths;
        }
        const rootPath =
          instance.sourceDefinitionPath ?? instance.currentPromptFile?.filePath;
        return rootPath ? [path.resolve(rootPath)] : [];
      },
      get delegationChain() {
        return instance.loadedDelegationChain;
      },
      getRunTreeLease: () => this.runnerLockCoordinator.getTreeLease(),
      getExecutionLeaseOwnerToken: () => this.executionLease?.ownerToken,
      abortSignal: this.disposedExecutionAbort.signal,
      statusReporter: this.statusMessageReporter,
      reportCompatibilityDiagnostics: (diagnostics, timestampMs) =>
        this.reportCompatibilityDiagnostics(diagnostics, timestampMs),
      requestHeadlessApproval: (
        request: HeadlessApprovalRequestContext,
        signal: AbortSignal
      ): Promise<HeadlessApprovalResolution> =>
        this.requestHeadlessApproval(request, signal),
      analyzeCompatibilityForPrompt: (
        promptIndex,
        prompt,
        resolvedProperties,
        imageFileRefs
      ) =>
        this.analyzePromptCompatibility(
          promptIndex,
          prompt,
          resolvedProperties,
          imageFileRefs
        ),
      get shouldShowCliCommand() {
        return instance.shouldShowCliCommand();
      },
      get suppressHeadlessPermissionWarning() {
        return instance.suppressHeadlessPermissionWarning;
      },
      get dynamicQueueConfig() {
        return instance.getDynamicQueueConfig();
      },
      getScriptProcessRunner: (target) => this.getScriptProcessRunner(target),
      ensureHarnessReady: (harnessId) =>
        this.getHarnessReadinessError(harnessId),
      readHarnessQuota: this.createHarnessQuotaReader(),
      isUsageGuardOverridden: (harnessId, now) =>
        this.isUsageGuardOverridden(harnessId, now),
      waitForQuota: this.waitForQuotaOnExhaustion,
      registerActiveTarget: (target, attemptIndex, subWorkflow) =>
        this.registerActiveTarget(target, attemptIndex, subWorkflow),
      registerTargetPtySession: (target, sessionId) =>
        this.registerTargetPtySession(target, sessionId),
      clearTargetPtySession: (target) => this.clearTargetPtySession(target),
      clearTargetIntegration: (target) => this.clearTargetIntegration(target),
      unregisterActiveTarget: (target) => this.unregisterActiveTarget(target),
      markTargetIntegrationNotReusable: (target) => {
        const integration = this.activeTargetResources.get(
          this.getExecutionTargetRunKey(target)
        )?.integration;
        integration?.markInteractiveContextNotReusable();
      },
      cancelTarget: (target) => this.cancelTarget(target),
      releaseTargetResources: (target) => this.releaseTargetResources(target),
      closeCoordinationParticipant: (target) =>
        this.closeCoordinationParticipant(target),
      releaseCoordinationGroupClaims: (group) =>
        this.releaseCoordinationGroupClaims(group),
      releaseConflictingAiSession: (aiSessionId, requester) =>
        this.releaseConflictingAiSession(aiSessionId, requester),
      outputHistoryManager: this.outputHistoryManager,
      get runStartView() {
        return instance.runStartView;
      },
      ...this.createWorkflowStartupOutputContext(),
      getDefinitionRevisionContext: () => this.getDefinitionRevisionContext(),
      getSecretRedactor: () => this.activeRunRedactor,
      getMcpToolSkillContext: () => this.mcpToolSkillContext,
      createPriorContextResolver: (historyFilePath) =>
        createPriorContextResolver({
          workspaceRoot: this.getStateRoot(),
          projectionOptions: {
            workspaceRoots: this.platform.getWorkspaceRoots(),
            approvedExternalRoots: this.platform.getApprovedExternalFileRoots?.(
              this.getStateRoot()
            ),
          },
          historyFilePath,
          outputResolver: this.outputHistoryManager.getRunOutputResolver(),
        }),
      getDashboardProvider: () => this.dashboardSink,
      createIntegrationForMode: (
        harnessOverride,
        target,
        properties,
        resumeAiSessionId
      ) =>
        this.createIntegrationForMode(
          harnessOverride,
          target,
          properties,
          resumeAiSessionId
        ),
      getSequentialIntegrationKey: (properties) =>
        this.getSequentialIntegrationKey(properties),
      registerTargetIntegration: (target, integration) =>
        this.registerTargetIntegration(target, integration),
      isTargetInParallelGroup: (target) =>
        target.kind === FINAL_STEP_PHASES.QUEUE &&
        this.promptQueue
          .getState()
          .parallelGroups.some(
            (group) =>
              target.stepIndex >= group.startIndex &&
              target.stepIndex <= group.endIndex
          ),
      getHarnessReadinessError: (harnessId) =>
        this.getHarnessReadinessError(harnessId),
      platform: this.platform,
      isCli: isCli(),
      instanceTag: `[inst:${this.id.slice(0, 8)}]`,
      instanceId: this.id,
      spawnScriptPty: isCli()
        ? undefined
        : (options) => this.spawnScriptPty(options),
    };
  }
  private createWorkflowStartupLifecyclePort(): WorkflowStartupLifecyclePort {
    return {
      isStartPending: () => this.startPending,
      beginExecution: (historyFilePath) => {
        this.endPreDispatchStartup();
        this.startPending = true;
        this.workflowExecutor.beginExecution();
        // An executing run cannot have a pending continuation.
        this.promptQueue.clearPendingRewind();
        this.executionSettledPromise = new Promise<void>((resolve) => {
          this.resolveExecutionSettled = resolve;
        });
        this.startedAt = Date.now();
        this.activeHistoryFilePath = historyFilePath;
        this.activeRunRedactor = new RunSecretRedactor();
        this.releaseActiveRunRedactor?.();
        this.releaseActiveRunRedactor = secretRedactionService.register(
          this.activeRunRedactor
        );
        for (const previous of this.lastRunIntegrations) {
          previous.closeTerminal(TERMINAL_END_REASONS.SUPERSEDED);
        }
        this.lastRunIntegrations = [];
      },
      getRunIdentity: () => {
        const state = this.promptQueue.getState();
        this.executionRunRef = state.runRef;
        // A child run has no lineage (Q1): its lease and heartbeat use its
        // execution identity, while its lock is the root's (it owns none).
        const address = this.getRunAddress();
        const identity = address?.child
          ? WorkflowPaths.runExecutionIdentity(address)
          : undefined;
        return {
          workflowKey: identity?.workflowKey ?? state.workflowKey,
          runRef: identity?.runRef ?? state.runRef,
          lockWorkspaceRoot: this.getStateRoot(),
        };
      },
      acquireExecutionLease: async (
        workflowKey,
        runRef,
        _lockWorkspaceRoot,
        workingFilePath
      ) => {
        if (workingFilePath && !this.executionLease) {
          this.executionLease = await ExecutionRootLeaseManager.acquireLease({
            mode: "shared-native",
            pid: process.pid,
            runner: isCli() ? RUNNER_IDS.CLI : RUNNER_IDS.VSCODE,
            instanceId: this.id,
            stateRoot: this.executionWorkspace.stateRoot,
            executionRoot: this.executionWorkspace.executionRoot,
            workflowKey,
            runRef,
            delegationChain: [...this.loadedDelegationChain],
          });
        }
      },
      ownsExecutionReservation: () =>
        this.runnerLockCoordinator.ownsLock() ||
        this.executionLease !== undefined,
      startRunnerLockHeartbeat: (workspaceRoot, workflowKey) =>
        this.startRunnerLockHeartbeat(workspaceRoot, workflowKey),
      restoreRetainedIntegrations: () =>
        this.restoreRetainedExecutionIntegrations(),
      executeWorkflow: (integration, context) =>
        this.workflowExecutor.execute(integration, context),
      settleExecution: (options) => this.settleWorkflowExecution(options),
    };
  }

  /**
   * Executes a run already allocated and written by `WorkingFileManager.seedNewRun`
   * (Re-run / CLI `rerun`) — a brand-new `RunRef` whose definition was seeded from an
   * older run that is not necessarily the one this instance currently has loaded.
   *
   * This is deliberately NOT `loadWorkingFile(...)` followed by a plain
   * `executeLoadedPromptFile(harnessOverride)` call: that method's fresh-execution-start
   * branch has no way to tell "this run was already promoted" from "this is a draft/older
   * run that still needs promoting" — it would call `promptQueue.promoteToNewRun()` again
   * (minting a second, unwanted run) and would skip initializing the seeded run's
   * manifest/events (violating the invariant that every promoted run has all three run
   * artifacts). Instead: load the seeded file, initialize ITS timeline directly, then
   * execute with `continueFromCurrent=true` so `executeLoadedPromptFile` treats it purely
   * as "run exactly what's loaded" — no restart, no re-promotion.
   * `onPrepared` runs after binding the seeded run but before timeline
   * initialization, so caller-applied overrides are included in its first
   * immutable definition snapshot.
   */
  async executeSeededRun(
    seeded: {
      workingFilePath: string;
      sourceRunRef: RunRef;
      runRef: RunRef;
      runId: number;
      runDir: string;
      stagingRunDir: string;
      stagingWorkingFilePath: string;
      allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun;
      startedAt: number;
    },
    workflowKey: WorkflowKey,
    harnessOverride?: HarnessId,
    onPrepared?: () => Promise<void>
  ): Promise<void> {
    assertNewWorkAllowed();
    // A seeded re-run is a new top-level execution, even when its source was a child.
    this.loadedParentRun = undefined;
    this.loadedLaunchContext = undefined;
    this.restoredLaunchContext = undefined;
    this.directChildContinuation = false;
    await this.closeRetainedTerminalsForFreshRun();
    await this.loadWorkingFile(seeded.workingFilePath, {
      refuseEmptyInlineWorkflows: true,
    });
    await onPrepared?.();
    const historyInit = await this.outputHistoryManager.initializeRunAt(
      workflowKey,
      seeded.runRef,
      seeded.runDir,
      seeded.runId,
      seeded.startedAt,
      [seeded.sourceRunRef],
      this.getDefinitionRevisionContext().definition
    );
    if (!historyInit.filePath) {
      throw new Error(
        `Failed to initialize timeline for seeded run ${workflowKey}/${seeded.runRef}`
      );
    }
    await this.executeLoadedPromptFile(
      harnessOverride,
      false,
      historyInit.filePath,
      true
    );
  }

  /**
   * Bind and execute one already-promoted run as an explicit continuation.
   * Callers must have already validated that this is the lineage's permitted
   * execution target; this method never discovers a "latest" run.
   */
  async executeContinuationAtRun(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision: number,
    onPrepared?: () => Promise<void>,
    subWorkflowOptions?: ContinuationSubWorkflowOptions
  ): Promise<void> {
    await this.executeContinuationAtAddress(
      { workflowKey, runRef },
      expectedDefinitionRevision,
      onPrepared,
      subWorkflowOptions
    );
  }

  /**
   * Continue a joined child run directly, with no parent step re-entering it
   * (design §7.2): enter its root's tree lock through this process's
   * {@link RunTreeLockHosts} (refused while the root executes, Q6), run it
   * under that lease and leave once its execution settles, whether it
   * completed, failed or was stopped. Records nothing in the parent run.
   */
  async continueChildRunDirectly(
    address: ChildRunAddress,
    expectedDefinitionRevision: number,
    onPrepared?: () => Promise<void>
  ): Promise<void> {
    const { hosts, stateRoot } = this.requireRunTreeLockHosts();
    await this.runUnderTreeLock(hosts, stateRoot, address, (lease) =>
      this.executeContinuationAtAddress(
        address,
        expectedDefinitionRevision,
        onPrepared,
        undefined,
        { treeLease: lease }
      )
    );
  }

  private requireRunTreeLockHosts(): {
    hosts: RunTreeLockHosts;
    stateRoot: string;
  } {
    const hosts = this.executionOptions.runTreeLockHosts;
    const stateRoot = this.getStateRoot();
    if (!hosts || !stateRoot) {
      throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.CONTINUE);
    }
    return { hosts, stateRoot };
  }

  /**
   * Enter `address`'s root tree lock, run `execute` under its lease and leave
   * once this run's execution settles, whether it completed, failed, stopped
   * or paused. The lease dies with the host's release, so the coordinator
   * forgets it; a paused run re-enters on resume
   * ({@link resumeDirectChildContinuation}).
   */
  private async runUnderTreeLock(
    hosts: RunTreeLockHosts,
    stateRoot: string,
    address: ChildRunAddress,
    execute: (lease: RunnerTreeLease) => Promise<void>
  ): Promise<void> {
    const membership = await hosts.enter(stateRoot, address, {
      runnerHostIdentity: this.runnerHostIdentity,
      stop: () => this.stop(),
      stopChild: (path) => this.stopChild(path),
    });
    try {
      await this.assertDirectlyContinuable(stateRoot, address);
      await execute(membership.lease);
      await this.whenExecutionSettled();
    } finally {
      this.runnerLockCoordinator.leaveTree();
      await membership.leave();
    }
  }

  /**
   * Whether a resume must first take the tree lock again: this run was
   * continued directly and paused, and its host released the lock when that
   * execution cycle ended.
   */
  private needsTreeReentryToResume(): boolean {
    return (
      this.directChildContinuation &&
      this.workflowRuntime.status === EXECUTION_STATES.PAUSED &&
      !this.runnerLockCoordinator.isTreeMember()
    );
  }

  /**
   * Resume a paused direct-continued child in place: re-enter its root's
   * tree lock through the host, as the continue did (Q6 and Q7 apply
   * again), then resume under the fresh lease.
   */
  private async resumeDirectChildContinuation(
    resume: () => Promise<void>
  ): Promise<void> {
    const address = this.getRunAddress();
    if (!address || !isChildRunAddress(address)) {
      throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.CONTINUE);
    }
    const { hosts, stateRoot } = this.requireRunTreeLockHosts();
    await this.runUnderTreeLock(hosts, stateRoot, address, async (lease) => {
      this.runnerLockCoordinator.joinTree(lease);
      await resume();
    });
  }

  /**
   * Only a trusted joined child is continued directly. An unreadable,
   * untrusted or orphaned child cannot be continued.
   */
  private async assertDirectlyContinuable(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<void> {
    const joined = await ChildRunStore.readJoined(stateRoot, address);
    assertChildRunContinuable(joined);
    const ownWorktree = joined.workingFile._runtime?.worktree;
    const recordedRoot =
      ownWorktree?.executionRoot ?? joined.launch?.executionRoot;
    // A direct continuation inherits the launch checkout, which may have been
    // removed after its managed parent settled. Refuse before binding or running.
    if (
      recordedRoot &&
      (ownWorktree || inheritsParentExecutionRoot(joined.workingFile, true))
    ) {
      const recordedWorktree = await findRecordedWorktree(stateRoot, address);
      await validateRecordedWorktree(recordedWorktree, recordedRoot);
    }
  }

  /**
   * {@link executeContinuationAtRun} for any run address. A child run is
   * continued by its parent's step (D6, with `subWorkflowOptions`) or
   * directly under its root's tree lock (`childContinuation`, through
   * {@link continueChildRunDirectly}); anything else is refused.
   */
  async executeContinuationAtAddress(
    address: RunAddress,
    expectedDefinitionRevision: number,
    onPrepared?: () => Promise<void>,
    subWorkflowOptions?: ContinuationSubWorkflowOptions,
    childContinuation?: ChildContinuationOptions
  ): Promise<void> {
    assertNewWorkAllowed();
    if (
      address.child
        ? !subWorkflowOptions === !childContinuation
        : childContinuation
    ) {
      throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.CONTINUE);
    }
    // A continuation without a launching parent carries no parent hand-off:
    // a resident instance a parent once launched must not keep that
    // launch's delegation chain or parent execution for a direct continue.
    // A direct child continue hands over only the tree lease it runs under.
    this.adoptSubWorkflowLoadOptions(
      childContinuation
        ? { treeLease: childContinuation.treeLease }
        : subWorkflowOptions
    );
    this.directChildContinuation = Boolean(childContinuation);
    const workspaceRoot = this.getStateRoot();
    if (!workspaceRoot) {
      throw new Error("No workspace folder is open");
    }
    // A child's queue is addressed by its `run.json`; loading it refuses a
    // child with missing or unreadable state.
    const workingFilePath = isChildRunAddress(address)
      ? WorkflowPaths.childRunStatePath(workspaceRoot, address)
      : WorkflowPaths.runFilePath(
          workspaceRoot,
          address.workflowKey,
          address.runRef
        );

    // Binding is intentionally done only here, as part of an explicit action.
    // This load is for running the file, so an inline workflow with no steps
    // is refused here rather than carried into the run.
    await this.loadWorkingFile(workingFilePath, {
      refuseEmptyInlineWorkflows: true,
    });
    if (subWorkflowOptions) {
      // An inline child's lineage records no source file, so restoring it
      // cleared the parent definition it resolves against.
      // A run that recorded its own launch context keeps it: the restore
      // above applied it, and the parent's current definition may differ.
      if (this.inheritedParentDefinition && !this.restoredLaunchContext) {
        this.adoptInheritedParentDefinition(this.inheritedParentDefinition);
      }
      this.inheritParentExecutionRoot(this.promptQueue.getWorkflowFile());
    } else if (childContinuation) {
      // D4a with no parent to hand it over: the run's own launch record says
      // which checkout its parent executed in.
      const recorded = this.restoredLaunchContext;
      if (!recorded?.definitionInputs) {
        throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.CONTINUE);
      }
      if (recorded.executionRoot) {
        this.inheritedParentExecution = {
          executionRoot: recorded.executionRoot,
          executionCheckoutRoot:
            recorded.executionCheckoutRoot ?? recorded.executionRoot,
        };
        this.inheritParentExecutionRoot(this.promptQueue.getWorkflowFile());
      }
    }
    const state = this.promptQueue.getState();
    const bound = this.getRunAddress();
    if (!bound || !WorkflowPaths.isSameRunAddress(bound, address)) {
      throw new Error("Continuation target did not bind to the requested run");
    }
    assertDefinitionRevision(
      expectedDefinitionRevision,
      state.definitionRevision
    );

    // A relocated child takes no lock of its own: it registers on its root
    // run's lock (member mode) when its execution starts.
    const claimsChildRun = Boolean(subWorkflowOptions || childContinuation);
    // Register startup before publishing the live child, so Stop is recorded
    // throughout the asynchronous continuation setup, until dispatch takes over.
    const startup = childContinuation
      ? await this.beginPreDispatchStartup()
      : undefined;
    try {
      await onPrepared?.();
      if (startup && this.isStopRequestedDuringStartup()) return;

      await this.promptQueue.rewindTerminalFailureForContinuation();
      if (startup && this.isStopRequestedDuringStartup()) return;
      // A child re-runs the step its stop interrupted (D6, I7).
      await this.promptQueue.rewindCancelledStepForContinuation({
        anyStepKind: claimsChildRun,
      });
      if (startup && this.isStopRequestedDuringStartup()) return;

      const historyFilePath =
        this.outputHistoryManager.getHistoryFilePath(address);
      await this.prepareFinalStepContinuation(historyFilePath);
      if (startup && this.isStopRequestedDuringStartup()) return;
      // Record the immutable definition before writing continuation output.
      await this.outputHistoryManager.commitDefinitionRevision(
        historyFilePath,
        this.getDefinitionRevisionContext()
      );
      if (startup && this.isStopRequestedDuringStartup()) return;
      await this.outputHistoryManager.reopenRun(
        historyFilePath,
        EXECUTION_STATES.RUNNING,
        this.promptQueue.getTimelineRevision(),
        state.steps.length
      );
      if (startup && this.isStopRequestedDuringStartup()) return;

      if (this.getAuthoritativeExecutionState() === EXECUTION_STATES.PAUSED) {
        const targetRunIndices = await this.computeTargetRunIndices(
          historyFilePath,
          true
        );
        if (startup && this.isStopRequestedDuringStartup()) return;
        if (startup) this.endPreDispatchStartup(startup);
        await this.resume(historyFilePath, targetRunIndices);
        return;
      }

      await this.executeLoadedPromptFile(
        undefined,
        true,
        historyFilePath,
        false,
        undefined,
        startup
      );
    } finally {
      if (startup) this.endPreDispatchStartup(startup);
    }
  }

  /**
   * Execute the currently loaded prompt file.
   *
   * `onPrepared`, when given, fires once the run's identity is settled — a
   * fresh start has promoted its draft (or a continuation has bound its
   * existing run) and `getQueueState().runRef` names the run this call is
   * about to execute — but before the step loop and worktree/lock
   * acquisition begin. Mirrors `executeSeededRun`'s `onPrepared`: callers that
   * promote a draft while a client is still addressed at it (e.g.
   * `executeDraftAtAddress`) use this to move that client onto the new run's
   * address without waiting for the whole run to finish.
   */
  async executeLoadedPromptFile(
    modeOverride?: HarnessId,
    continueFromCurrent: boolean = false,
    preinitializedHistoryFilePath: string = "",
    prePromotedFreshStart: boolean = false,
    onPrepared?: () => Promise<void>,
    existingStartup?: NonNullable<WorkflowInstance["preDispatchStartup"]>
  ): Promise<void> {
    assertNewWorkAllowed();
    const startup = existingStartup ?? (await this.beginPreDispatchStartup());
    try {
      const pipeline = new WorkflowStartupPipeline({
        ...this.createWorkflowStartupPipelinePort(),
        onPrepared,
      });
      await pipeline.execute(
        modeOverride,
        continueFromCurrent,
        preinitializedHistoryFilePath,
        prePromotedFreshStart
      );
    } finally {
      this.endPreDispatchStartup(startup);
    }
  }

  /**
   * Waits out any startup still in its pre-dispatch phase (e.g. one the user
   * stopped mid-setup, which is still releasing its lock and worktree), then
   * marks a new one as begun. Returns its token for `endPreDispatchStartup`.
   * Protected so a test subclass can land a stop just after the mark.
   */
  protected async beginPreDispatchStartup(
    stopRequestBaseline?: number
  ): Promise<NonNullable<WorkflowInstance["preDispatchStartup"]>> {
    while (this.preDispatchStartup) {
      await this.preDispatchStartup.settled;
    }
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const startup = {
      settled,
      settle,
      stopRequestBaseline:
        stopRequestBaseline ?? this.workflowRuntime.stopRequestCount,
    };
    this.preDispatchStartup = startup;
    return startup;
  }

  /** A stop was requested since the current pre-dispatch startup began. */
  private isStopRequestedDuringStartup(): boolean {
    const startup = this.preDispatchStartup;
    return (
      startup !== undefined &&
      this.workflowRuntime.stopRequestCount !== startup.stopRequestBaseline
    );
  }

  /**
   * Ends the pre-dispatch phase. With a token, only that startup's phase is
   * ended: a run's own `finally` executes long after its dispatch, by which
   * time a later startup may hold the phase. Without one (dispatch itself,
   * `beginExecution`) it ends whichever startup is current.
   */
  private endPreDispatchStartup(
    token?: NonNullable<WorkflowInstance["preDispatchStartup"]>
  ): void {
    const startup = this.preDispatchStartup;
    if (!startup || (token && startup !== token)) {
      return;
    }
    this.preDispatchStartup = undefined;
    startup.settle();
  }
  // ─────────────────────────────────────────────────────────────────────────
  // Usage guard: automatic resume at reset, and the manual-resume override
  // ─────────────────────────────────────────────────────────────────────────

  /** The clock the usage guard's resume timer and overrides read. */
  protected usageGuardNow(): number {
    return Date.now();
  }

  /**
   * Schedule `callback` after `delayMs` (never above `MAX_TIMER_DELAY_MS`) and
   * return a canceller. Tests override this with a fake clock.
   */
  protected scheduleUsageGuardTimer(
    callback: () => void,
    delayMs: number
  ): () => void {
    const handle = setTimeout(callback, delayMs);
    handle.unref?.();
    return () => clearTimeout(handle);
  }

  /**
   * Keep the resume timer in step with the run state: armed exactly while the
   * run is PAUSED with a usage-guard reason carrying `resumeAt`, cleared
   * otherwise. Called on every runtime transition and after a working file is
   * restored, which is how a paused run rehydrated by a new host re-arms (a
   * past `resumeAt` fires at once). Ownership of the run is settled when the
   * timer fires: `resume()` takes the runner lock and refuses if another host
   * holds it.
   */
  private syncUsageGuardResumeTimer(
    state: WorkflowRuntimeState = this.workflowRuntime.getSnapshot()
  ): void {
    const reason = state.pauseReason;
    if (
      this.disposed ||
      isCli() ||
      state.status !== EXECUTION_STATES.PAUSED ||
      reason?.code !== PAUSE_REASON_CODES.USAGE_GUARD ||
      reason.resumeAt === undefined
    ) {
      this.clearUsageGuardResumeTimer();
      return;
    }
    if (
      this.usageGuardResumeTimer &&
      isSameUsageGuardPause(this.usageGuardResumeTimer.reason, reason)
    ) {
      return;
    }
    this.clearUsageGuardResumeTimer();
    this.armUsageGuardResumeTimer(reason, reason.resumeAt);
  }

  private armUsageGuardResumeTimer(
    reason: WorkflowPauseReason,
    resumeAt: number
  ): void {
    const entry = { reason, cancel: () => {} };
    this.usageGuardResumeTimer = entry;
    // `setTimeout` fires early or wraps past 2^31-1 ms, so wake in chunks and
    // re-read the clock until `resumeAt` has really passed.
    const schedule = (): void => {
      const remaining = resumeAt - this.usageGuardNow();
      entry.cancel = this.scheduleUsageGuardTimer(
        () => {
          if (this.usageGuardResumeTimer !== entry) return;
          if (resumeAt - this.usageGuardNow() > 0) {
            schedule();
            return;
          }
          this.usageGuardResumeTimer = undefined;
          void this.resumeAtUsageGuardReset(reason);
        },
        Math.min(Math.max(remaining, 0), MAX_TIMER_DELAY_MS)
      );
    };
    schedule();
  }

  private clearUsageGuardResumeTimer(): void {
    this.usageGuardResumeTimer?.cancel();
    this.usageGuardResumeTimer = undefined;
  }

  private isStillPausedFor(reason: WorkflowPauseReason): boolean {
    const current = this.workflowRuntime.getSnapshot();
    return (
      !this.disposed &&
      current.status === EXECUTION_STATES.PAUSED &&
      current.pauseReason !== undefined &&
      isSameUsageGuardPause(current.pauseReason, reason)
    );
  }

  /**
   * The timer's body: ask for a fresh quota reading of the harness, then take
   * the normal resume path. A failed refresh never blocks the resume (the
   * guard re-checks on dispatch, and stale data fails open), and no override
   * is recorded, so a window that is still full pauses the run again.
   */
  private async resumeAtUsageGuardReset(
    reason: WorkflowPauseReason
  ): Promise<void> {
    if (!this.isStillPausedFor(reason)) return;
    if (this.refreshHarnessUsage) {
      try {
        await this.refreshHarnessUsage(reason.harnessId as HarnessId);
      } catch (error) {
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Usage refresh before the usage-guard resume failed; resuming anyway: ${getErrorMessage(error)}`
        );
      }
      // The user may have resumed, stopped or re-paused during the refresh.
      if (!this.isStillPausedFor(reason)) return;
    }
    Log.info(
      `[inst:${this.id.slice(0, 8)}] Resuming at the ${reason.harnessId} ${reason.windowLabel} window's reset`
    );
    try {
      await this.resume(undefined, undefined, { automatic: true });
    } catch (error) {
      Log.warn(
        `[inst:${this.id.slice(0, 8)}] Automatic usage-guard resume failed; the run stays paused: ${getErrorMessage(error)}`
      );
    }
  }

  /**
   * Record that the user chose to push through a usage-guard pause: the guard
   * skips `harnessId` until the window's `resetAt` (until this instance is
   * disposed when there is none). `resume()` does this itself for the paused
   * run's own reason; the CLI calls it directly with the reason it loaded.
   */
  recordUsageGuardOverride(state: {
    status?: string;
    pauseReason?: WorkflowPauseReason;
  }): void {
    const reason = state.pauseReason;
    if (
      reason?.code !== PAUSE_REASON_CODES.USAGE_GUARD ||
      (state.status !== EXECUTION_STATES.PAUSED &&
        state.status !== EXECUTION_STATES.PAUSING)
    ) {
      return;
    }
    this.usageGuardOverrides.set(reason.harnessId, reason.resetAt);
  }

  /**
   * Opt this instance's executions into waiting out a harness usage limit:
   * a step that fails on one with a known reset time pauses the run until the
   * reset instead of ending `error`. The CLI's `--wait-for-quota`; per
   * instance, so a child workflow's own instance does not inherit it.
   */
  setWaitForQuota(enabled: boolean): void {
    this.waitForQuotaOnExhaustion = enabled;
  }

  /** Whether the user overrode the usage guard for `harnessId` and it still applies. */
  isUsageGuardOverridden(harnessId: string, now: number): boolean {
    if (!this.usageGuardOverrides.has(harnessId)) return false;
    const until = this.usageGuardOverrides.get(harnessId);
    if (until === undefined || now < until) return true;
    this.usageGuardOverrides.delete(harnessId);
    return false;
  }

  /**
   * Pause current execution. A `reason` marks a pause ctrlyoke requested itself
   * (for example the usage guard) rather than one the user asked for.
   */
  async pause(reason?: WorkflowPauseReason): Promise<void> {
    if (!this.workflowRuntime.pause(reason)) {
      return;
    }

    await this.forwardSubWorkflowControlToActiveTargets("pause");

    await this.promptQueue.commitRuntimeTransition();
  }

  /** Refuse resuming a relocated child run in place; its parent owns re-entry. */
  private assertNotDirectChildResume(): void {
    if (this.getRunAddress()?.child) {
      throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.CONTINUE);
    }
  }

  /** Settles when the current execution cycle ends (`SubWorkflowInstance`). */
  whenExecutionSettled(): Promise<void> {
    return this.executionSettledPromise;
  }

  /**
   * Cancel a pending pause request, resuming execution immediately.
   */
  async cancelPause(): Promise<void> {
    if (!this.workflowRuntime.cancelPause()) {
      return;
    }

    await this.forwardSubWorkflowControlToActiveTargets("cancelPause");

    await this.promptQueue.commitRuntimeTransition();
  }

  /**
   * Resume execution from paused state.
   *
   * Every caller is a user resume unless it says otherwise: resuming a run the
   * usage guard paused records an override for that harness (see
   * `recordUsageGuardOverride`), so the guard does not pause again at once
   * while the window is still full. Only the automatic resume at the window's
   * reset passes `automatic: true`, which records none.
   */
  async resume(
    historyFilePath?: string,
    targetRunIndices?: Map<string, number>,
    options: { automatic?: boolean } = {}
  ): Promise<void> {
    assertNewWorkAllowed();
    if (this.needsTreeReentryToResume()) {
      await this.resumeDirectChildContinuation(() =>
        this.resume(historyFilePath, targetRunIndices, options)
      );
      return;
    }
    if (!options.automatic) {
      this.recordUsageGuardOverride(this.workflowRuntime.getSnapshot());
    }
    if (this.workflowRuntime.status === EXECUTION_STATES.PAUSING) {
      await this.cancelPause();
      return;
    }

    // IDLE with currentIndex > 0 = user stopped, then used "set start position" to reposition.
    // Treat as a continuation from the set position so existing outputs are preserved.
    if (
      this.workflowRuntime.status === EXECUTION_STATES.IDLE &&
      this.promptQueue.getState().currentIndex > 0
    ) {
      this.assertNotDirectChildResume();
      await this.executeLoadedPromptFile(undefined, true);
      return;
    }

    // STOPPED = a step was appended to a completed workflow via reopenForContinuation().
    // ERROR = rewind the terminal queue failure, then retry it from that position.
    // Both use executeLoadedPromptFile so EXECUTION_STARTED is sent to the webview and
    // the history file is properly initialised for the new step's output.
    if (
      this.workflowRuntime.status === EXECUTION_STATES.STOPPED ||
      this.workflowRuntime.status === EXECUTION_STATES.ERROR
    ) {
      // A relocated child is re-entered only by its parent's step (D6, via
      // `executeContinuationAtAddress`), never resumed in place here, whether
      // or not its launch context was restored: it is identified by its
      // address under the parent run, not by what it recorded.
      this.assertNotDirectChildResume();
      if (this.workflowRuntime.status === EXECUTION_STATES.ERROR) {
        await this.promptQueue.rewindTerminalFailureForContinuation();
      } else {
        await this.promptQueue.rewindCancelledStepForContinuation();
      }
      await this.executeLoadedPromptFile(undefined, true);
      return;
    }

    // A stop pressed while paused is ending the run (it may be waiting for
    // the paused execution to unwind). The stop was pressed first.
    if (this.pausedRunStop) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.INFO,
        PAUSED_STOP_IGNORES_CONTINUE_MESSAGE
      );
      return;
    }

    // A step added (or emptied) while paused can never run; stay paused and
    // say which steps need writing rather than resuming into a failure.
    const unfinishedRefusal = unfinishedStepsRefusal(
      this.promptQueue.getState().steps,
      this.promptQueue.getWorkflowFile()?.finalStep
    );
    if (unfinishedRefusal) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: ${unfinishedRefusal}`
      );
      return;
    }

    if (!this.workflowRuntime.resume()) {
      return;
    }
    const stopRequestBaseline = this.workflowRuntime.stopRequestCount;

    // RUNNING from here, but nothing is in setup until this try ends: a stop
    // in between (even one landing after beginPreDispatchStartup has marked
    // the startup) is a stop of the paused run, which settles the paused
    // reservation (`stopIdlePausedRun`), and this resume ends.
    this.resumeEnteringSetup = true;
    let startup: NonNullable<WorkflowInstance["preDispatchStartup"]>;
    let resolvedHistoryFilePath: string;
    let workingFilePath: string | undefined;
    try {
      this.promptQueue.clearPendingRewind();
      await this.promptQueue.commitRuntimeTransition();

      if (this.workflowExecutor.isAwaitingResponse()) {
        Log.info(
          "[WorkflowInstance] Resuming while Copilot is still responding - will continue when response completes"
        );
        return;
      }

      if (this.startPending) {
        Log.info(
          "[WorkflowInstance] Waiting for the paused execution cycle to settle"
        );
        await this.executionSettledPromise;
      }
      if (this.isResumeSuperseded(stopRequestBaseline)) {
        return;
      }

      // A workflow paused mid-worktree-execution can reach this branch on a
      // freshly constructed instance (e.g. after an extension/host restart)
      // that never went through executeLoadedPromptFile for this run, so
      // worktreeResolution/executionWorkspace are still the constructor's
      // no-worktree defaults. Re-resolve and re-apply here — cheap and a
      // no-op when this.activeWorktree/this.executionLease are already set
      // from an in-process pause — or the resumed run silently executes
      // against the main checkout instead of its configured worktree.
      resolvedHistoryFilePath =
        historyFilePath ?? this.resolveHistoryFilePath();
      workingFilePath = this.promptQueue.getState().workingFilePath;
      startup = await this.beginPreDispatchStartup(stopRequestBaseline);
    } finally {
      this.resumeEnteringSetup = false;
    }
    try {
      // Stopped while beginPreDispatchStartup was marking this startup:
      // resumeEnteringSetup was still set, so that stop took the paused-run
      // branch (`stopIdlePausedRun`) and settled the reservation itself.
      if (this.isResumeSuperseded(stopRequestBaseline)) {
        return;
      }
      // RUNNING inside the startup guard: a stop or pause now acts on this cycle.
      this.notifyExecutionCycleStarted();
      await this.resumeAfterSetup(
        stopRequestBaseline,
        resolvedHistoryFilePath,
        workingFilePath,
        targetRunIndices
      );
    } finally {
      this.endPreDispatchStartup(startup);
    }
  }

  /** A stop (or another transition) has overtaken a resume before its setup. */
  private isResumeSuperseded(stopRequestBaseline: number): boolean {
    return (
      this.pausedRunStop !== undefined ||
      this.workflowRuntime.status !== EXECUTION_STATES.RUNNING ||
      this.workflowRuntime.stopRequestCount !== stopRequestBaseline
    );
  }

  private async resumeAfterSetup(
    stopRequestBaseline: number,
    resolvedHistoryFilePath: string,
    workingFilePath: string | undefined,
    targetRunIndices: Map<string, number> | undefined
  ): Promise<void> {
    let runStart: RunStartView;
    try {
      const authoredWorkflow = this.promptQueue.getWorkflowFile();
      // Continue re-resolves from the run file's vars, which a continue with
      // changed `--var` values has already rewritten; the definition keeps
      // its placeholders.
      runStart = RunStartView.resolve(
        authoredWorkflow,
        ConfigurationUtils.getDefaultWorktree()
      );
      const resolvedRunStartWorkflow = runStart.workflow;
      await this.ensureRunnerLock(workingFilePath);
      const state = this.promptQueue.getState();
      const lockWorkspaceRoot = this.getStateRoot();
      if (
        this.runnerLockCoordinator.ownsLock() &&
        state.workflowKey &&
        lockWorkspaceRoot
      )
        this.startRunnerLockHeartbeat(lockWorkspaceRoot, state.workflowKey);
      const recorded = (authoredWorkflow as WorkingFile)._runtime?.worktree;
      const continueWorkflow =
        recorded?.mode === WORKTREE_MODES.NAMED
          ? {
              ...resolvedRunStartWorkflow,
              worktree: {
                mode: WORKTREE_MODES.NAMED,
                branch: recorded.branchName,
                ...(recorded.directory
                  ? { directory: recorded.directory }
                  : {}),
              },
            }
          : resolvedRunStartWorkflow;
      // D4a: a child without a `worktree` key keeps its parent's checkout on
      // resume too, never `defaults.worktree`.
      const inheritsRoot = inheritsParentExecutionRoot(
        authoredWorkflow,
        Boolean(this.inheritedParentExecution)
      );
      this.worktreeResolution = await resolveWorktreeForStart(
        inheritsRoot ? false : continueWorkflow.worktree,
        inheritsRoot
          ? false
          : (runStart.defaultWorktree ??
              ConfigurationUtils.getDefaultWorktree()),
        this.platform.getNamedWorkspaceRoots(),
        (this.promptQueue.getWorkflowFile() as WorkingFile)._runtime?.worktree,
        true
      );
      await this.prepareExecutionWorktree(resolvedHistoryFilePath);
      // Same contract as WorkflowStartupPipeline.stopRequestedSinceStart.
      if (this.workflowRuntime.stopRequestCount !== stopRequestBaseline) {
        await this.abandonActiveWorktree();
        await this.releaseRunnerLock();
        return;
      }
    } catch (error) {
      this.stopRunnerLockHeartbeat();
      const lease = this.executionLease;
      this.executionLease = undefined;
      await lease
        ?.release()
        .catch((releaseError) =>
          Log.warn(
            `[inst:${this.id.slice(0, 8)}] Failed to release execution lease after resume setup failure:`,
            releaseError
          )
        );
      await this.releaseRunnerLock().catch((releaseError) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to release runner lock after resume setup failure:`,
          releaseError
        )
      );
      // Stop kills a running setup, which then surfaces here as a setup
      // failure. The run is already STOPPED; failing it would turn the
      // user's Stop into an error.
      if (this.workflowRuntime.stopRequestCount !== stopRequestBaseline) {
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Resume setup ended by stop: ${getErrorMessage(error)}`
        );
        return;
      }
      // The runtime is already RUNNING; rethrowing would leave it there with
      // nothing dispatched. Fail it the way a failed start does instead.
      await new WorkflowStartupPipeline(
        this.createWorkflowStartupPipelinePort()
      ).failResumeSetup(error);
      return;
    }

    Log.info("[WorkflowInstance] Resuming workflow from paused position");
    this.runStartView = runStart;
    try {
      await this.startWorkflowExecution(
        undefined,
        resolvedHistoryFilePath,
        workingFilePath,
        targetRunIndices
      );
    } catch (error) {
      // A start that throws before or out of `execute()` (the runner lock,
      // the lease, restoring a retained integration) has already settled
      // as an ending run, but leaves the runtime RUNNING with nothing
      // dispatched. Fail it as a failed resume setup does, unless a stop
      // ended it.
      if (
        this.workflowRuntime.stopRequestCount !== stopRequestBaseline ||
        this.workflowRuntime.status !== EXECUTION_STATES.RUNNING
      ) {
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Resumed execution threw after the run left RUNNING (${this.workflowRuntime.status}):`,
          error
        );
        return;
      }
      await new WorkflowStartupPipeline(
        this.createWorkflowStartupPipelinePort()
      ).failResumeSetup(error);
    }
  }

  /**
   * Stop current execution.
   */
  async stop(): Promise<void> {
    // A second stop of a paused run (a parent's forwarded stop beside a
    // direct one, a double click) joins the one already ending it. Driven
    // on its own it would find the run CANCELLING and take the cancellation
    // path: the next pending step's attempt cancelled, the detector's 10 s
    // fallback, and `startPending` cleared under the first stop's
    // settlement hold.
    if (this.pausedRunStop) {
      Log.info(
        `[inst:${this.id.slice(0, 8)}] stop() joined the stop already ending the paused run`
      );
      await this.pausedRunStop;
      return;
    }
    if (!this.isPausedWithNothingInFlight()) {
      await this.stopRun(false);
      return;
    }
    const pausedRunStop = this.stopRun(true);
    this.pausedRunStop = pausedRunStop;
    try {
      await pausedRunStop;
    } finally {
      if (this.pausedRunStop === pausedRunStop) {
        this.pausedRunStop = undefined;
      }
    }
  }

  /**
   * A PAUSED run, or one a Continue has made RUNNING but whose setup has not
   * begun (`resumeEnteringSetup`): a pause is confirmed only at a step
   * boundary, so no step is in flight. Its execution may still be unwinding
   * from that boundary.
   */
  private isPausedWithNothingInFlight(): boolean {
    const status = this.workflowRuntime.status;
    return (
      (status === EXECUTION_STATES.PAUSED ||
        (this.resumeEnteringSetup && status === EXECUTION_STATES.RUNNING)) &&
      this.activeTargetResources.size === 0
    );
  }

  /**
   * @param pausedAtEntry `isPausedWithNothingInFlight()` when the stop was
   *   pressed; the caller holds `pausedRunStop` for it.
   */
  private async stopRun(pausedAtEntry: boolean): Promise<void> {
    const stopReason = "Workflow stopped by user";

    Log.info(`[WorkflowInstance] stop() - stopping active target resources`);

    // Worktree setup is not a target resource, so the loop below would never
    // reach it. Kill its process tree first, whichever stop path follows.
    void this.activeWorktreeSetupRunner?.cancel();

    // A lane settling its managed worktree may be queued behind a sibling's
    // settlement or merge (D4d); end that wait. A run that has already
    // ended has nothing else to stop, and must not be driven back through
    // the cancellation path below.
    const settlementAbort = this.activeWorktreeSettlementAbort;
    if (settlementAbort) {
      settlementAbort.abort();
      if (!ACTIVE_EXECUTION_STATES.has(this.workflowRuntime.status)) {
        Log.info(
          `[inst:${this.id.slice(0, 8)}] stop() during managed worktree settlement - ended its wait`
        );
        return;
      }
    }

    // A paused run has no step in flight, but its execution may still be
    // unwinding from the pause's step boundary (a group run that just
    // returned `paused`, the queue loop breaking): wait for it, bounded,
    // rather than drive it through the cancellation path below, which only
    // the detector's timer would end. The stop was pressed first, so a
    // Continue pressed during the wait is ignored, and one pressed just
    // before it ends without starting (`isResumeSuperseded`): resuming here
    // would hand the still-live executor RUNNING, and it would carry on in
    // place under this wait.
    //
    // Then, with nothing in flight: as in setup below, nothing is cancelled
    // and nothing is skipped. The head (the next pending step, or a group a
    // Continue re-enters at its unstarted members) stays as the pause left
    // it. This comes before the setup branch: a Continue's resume marks its
    // startup before it has done any setup, and the reservation its pause
    // kept is settled here, not by that resume.
    //
    // The wait covers the pause's own settlement too, which runs after the
    // executor has returned (so it is no longer live) and is what parks the
    // integrations and keeps the reservation that the idle branch settles:
    // run beside it, that branch would miss the integrations not yet
    // parked, and the pause's settlement would clear `startPending` under it.
    if (pausedAtEntry) {
      const liveExecution = this.workflowExecutor.hasLiveExecution();
      if (liveExecution || this.startPending) {
        // A Continue pressed first has already made the run RUNNING, and the
        // still-live executor carries on in place when it sees that (the
        // Continue's resume waits for it rather than starting its own).
        // Requesting the stop now holds it at the step boundary it paused
        // at; nothing is in flight, so no attempt is cancelled.
        //
        // That execution then settles as an ended run, and its managed
        // worktree settlement may queue behind a sibling's (D4d), which
        // this wait would sit out: a settlement starting while it waits
        // ends that wait at once, as one already running did above.
        this.stopAwaitingExecutionSettlement = true;
        try {
          if (
            liveExecution &&
            this.workflowRuntime.status === EXECUTION_STATES.RUNNING &&
            this.workflowRuntime.requestStop()
          ) {
            await this.promptQueue.commitRuntimeTransition({ persist: false });
          }
          await this.waitForPausedExecutionToSettle();
        } finally {
          this.stopAwaitingExecutionSettlement = false;
        }
      }
      if (
        this.activeTargetResources.size === 0 &&
        !this.workflowExecutor.hasLiveExecution()
      ) {
        Log.info(
          `[inst:${this.id.slice(0, 8)}] stop() while paused - no step in flight, leaving the current step pending`
        );
        await this.stopIdlePausedRun();
        return;
      }
    }

    // Stopped while a start/resume is still in setup: no step has been
    // dispatched, so nothing is cancelled and nothing is skipped. The current
    // step stays pending for the next Continue; the startup sees the stop
    // request and releases its own reservations.
    if (this.preDispatchStartup && this.activeTargetResources.size === 0) {
      Log.info(
        `[inst:${this.id.slice(0, 8)}] stop() during startup setup - no step dispatched, leaving the current step pending`
      );
      if (this.workflowRuntime.requestStop()) {
        await this.promptQueue.commitRuntimeTransition({ persist: false });
      }
      if (this.workflowRuntime.confirmStopped()) {
        await this.promptQueue.commitRuntimeTransition();
      }
      return;
    }

    this.promptQueue.markInFlightPromptCancelled();
    const activeAttempts = this.workflowRuntime.getActiveAttempts();
    if (activeAttempts.length > 0) {
      this.workflowRuntime.cancelActiveAttempts(stopReason);
    } else {
      const currentTarget = this.getCurrentCancellationTarget();
      if (currentTarget) {
        const pendingAttempt = this.workflowRuntime.getAttempt(currentTarget);
        this.workflowRuntime.cancelAttempt(
          currentTarget,
          pendingAttempt?.attemptIndex ?? 0,
          stopReason
        );
      }
    }

    if (this.workflowRuntime.requestStop()) {
      await this.promptQueue.commitRuntimeTransition({ persist: false });
    }

    let confirmedStoppedCalled = false;

    const confirmStopped = async (): Promise<void> => {
      if (confirmedStoppedCalled) {
        return;
      }

      confirmedStoppedCalled = true;
      // Only a live execution has a group coordinator to commit member
      // cancellations. Once it has ended (a paused group returned and the
      // queue loop broke while this stop waited), confirm here.
      if (
        this.promptQueue.getCurrentParallelGroup() &&
        this.workflowExecutor.hasLiveExecution()
      ) {
        Log.info(
          "[WorkflowInstance] Parallel group cancellation requested; coordinator will commit member cancellations before STOPPED"
        );
        return;
      }
      if (!this.workflowRuntime.confirmStopped()) {
        return;
      }

      const stoppedIndex = this.promptQueue.getState().currentIndex;
      const advancedPastQueuePrompt =
        this.promptQueue.finalizeCancelledPromptAfterStop();

      await this.promptQueue.commitRuntimeTransition();
      if (advancedPastQueuePrompt) {
        Log.info(
          `[WorkflowInstance] Queue execution fully stopped - advanced past cancelled step ${stoppedIndex}`
        );
      } else {
        Log.info("[WorkflowInstance] Queue execution fully stopped");
      }
    };

    const integrations = new Set<HarnessIntegration>();
    let hasSubWorkflow = false;
    const processRunners = new Set(this.targetScriptProcessRunners.values());
    for (const resource of this.activeTargetResources.values()) {
      if (resource.integration) {
        integrations.add(resource.integration);
      }
      void resource.processRunner?.cancel();
      if (resource.processRunner) processRunners.add(resource.processRunner);
      if (resource.subWorkflow) {
        hasSubWorkflow = true;
        await forwardSubWorkflowControl(
          resource.subWorkflow,
          "stop",
          "WorkflowInstance"
        );
      }
      if (resource.ptySessionId) {
        getPtyProcessManager()?.killSession(
          resource.ptySessionId,
          TERMINAL_END_REASONS.STOPPED
        );
      }
    }
    if (integrations.size === 0 && !hasSubWorkflow && processRunners.size > 0) {
      // Script steps have no harness integration to emit onResponseComplete.
      // Their process runner is the cancellation boundary; waiting on the
      // detector here would force every stopped script through the 10s timer.
      // A prompt member beside them (parallel group) still needs the
      // integration path below, which cancels it.
      await Promise.allSettled(
        [...processRunners].map(async (runner) => {
          await runner.cancel();
          await runner.waitForProcessShutdown();
        })
      );
      await confirmStopped();
      this.workflowExecutor.clearResponseWaitState();
      this.startPending = false;
      return;
    }
    if (integrations.size === 0 && !hasSubWorkflow && this.disposed) {
      // dispose() already ended every step resource, so no response is left
      // to wait for; the detector belongs to the host, not to this run.
      await confirmStopped();
      // Its integrations' listeners went with them: wake a step still waiting
      // on a response through the abort path, so it settles as stopped and
      // the executor finishes. (confirmStopped() defers to a live group
      // coordinator when the head is in a group; group members use the
      // group's own signal, so this abort reaches only a sequential step.)
      this.disposedExecutionAbort.abort();
      this.workflowExecutor.clearResponseWaitState();
      this.startPending = false;
      return;
    }
    if (integrations.size === 0 && !hasSubWorkflow) {
      integrations.add(this.getDetectorIntegration());
    }

    if (integrations.size === 0 && hasSubWorkflow) {
      this.workflowExecutor.clearResponseWaitState();
      this.startPending = false;
      return;
    }

    const responseDisposables: Array<{ dispose(): void }> = [];
    const responseSettled = [...integrations].map(
      (integration) =>
        new Promise<void>((resolve) => {
          const disposable = integration.onResponseComplete(() => {
            disposable.dispose();
            resolve();
          });
          responseDisposables.push(disposable);
        })
    );
    const cancelPromises = [...integrations].map((integration) =>
      integration.cancel()
    );
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([
        Promise.allSettled(cancelPromises),
        ...responseSettled,
      ]).then(() => confirmStopped()),
      new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(() => {
          if (!confirmedStoppedCalled) {
            Log.warn(
              "[WorkflowInstance] Stop timeout: cancellation did not settle within 10s, forcing confirmedStopped()"
            );
            confirmStopped()
              .catch((err) => {
                Log.error(
                  "[WorkflowInstance] Failed to update working file after stop:",
                  err
                );
              })
              .finally(resolve);
          } else {
            resolve();
          }
        }, 10000);
      }),
    ]);
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
    for (const disposable of responseDisposables) {
      disposable.dispose();
    }

    this.workflowExecutor.clearResponseWaitState();
    this.startPending = false;
  }

  /**
   * Stop a run that has nothing in flight and no startup in setup: confirm
   * STOPPED, then end the reservation its pause kept for Continue (D3). A
   * pause settles execution while PAUSED, which keeps the worktree, its
   * lease and the runner lock; a stop ends the run, so they are settled
   * here as a stop of a running worktree run settles them. Until that is
   * done the run reads as still settling (`startPending`,
   * `whenExecutionSettled`), as a stopped running run does, so a launcher
   * reads the child's worktree outcome only once it is recorded.
   */
  private async stopIdlePausedRun(): Promise<void> {
    const settlesReservation = this.holdsRunEndReservation();
    let resolveSettled: (() => void) | undefined;
    if (settlesReservation) {
      this.startPending = true;
      this.executionSettledPromise = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });
    }
    try {
      if (this.workflowRuntime.requestStop()) {
        await this.promptQueue.commitRuntimeTransition({ persist: false });
      }
      if (this.workflowRuntime.confirmStopped()) {
        await this.promptQueue.commitRuntimeTransition();
      }
      this.workflowExecutor.clearResponseWaitState();
      if (settlesReservation) {
        // The pause already settled this run's execution integrations, so
        // none are passed; the ones it parked are settled strictly inside.
        await this.settleRunEndReservations(
          { workingFilePath: this.promptQueue.getState().workingFilePath },
          this.resolveRunEndReservation(false),
          undefined,
          true
        );
      }
    } finally {
      this.startPending = false;
      resolveSettled?.();
    }
  }

  /** Something a paused run keeps for Continue that a stop must release. */
  private holdsRunEndReservation(): boolean {
    return (
      this.activeWorktree !== undefined ||
      this.executionLease !== undefined ||
      this.runnerLockCoordinator.ownsLock()
    );
  }

  /**
   * Wait for an execution that confirmed PAUSED at a step boundary to finish
   * unwinding and settling, so `stop()` can treat it as an idle pause. The
   * unwind is bounded (`PAUSED_UNWIND_TIMEOUT_MS`; an execution still live
   * after it goes through the cancellation path). The settlement after it
   * is not: it is finite work (artifact cleanup, history finalization) and
   * the idle branch must not run beside it.
   */
  private async waitForPausedExecutionToSettle(): Promise<void> {
    Log.info(
      `[inst:${this.id.slice(0, 8)}] stop() while paused - waiting for the paused execution to unwind and settle`
    );
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.executionSettledPromise,
      new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(
          resolve,
          WorkflowInstance.PAUSED_UNWIND_TIMEOUT_MS
        );
      }),
    ]);
    clearTimeout(timeoutHandle);
    if (this.startPending && !this.workflowExecutor.hasLiveExecution()) {
      await this.executionSettledPromise;
    }
  }

  /**
   * Clear only the stale working file path without wiping prompts or currentPromptFile.
   * Used when the working file is deleted externally (removed from history) so that
   * ensureEphemeralWorkingFile() will create a fresh one on the next property write or run.
   */
  clearWorkingFilePath(): void {
    this.promptQueue.clearWorkingFilePath();
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] clearWorkingFilePath: stale working file path cleared`
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Queue operations
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Append a workflow file to the current queue. Without `subWorkflowStep`
   * the file's steps are spliced in; with it, that one workflow step (the
   * caller's `buildSubWorkflowReferenceStep` for `filePath`, built against
   * the workspace root the run resolves it from at launch) runs the file as a
   * child run. The file is parsed either way, so a broken file fails here
   * rather than when its child launches.
   */
  async appendFromFile(
    filePath: string,
    position: QueuePosition = QUEUE_POSITION.END,
    subWorkflowStep?: SubWorkflowStep
  ): Promise<void> {
    try {
      const parsed = await this.promptFileParser.parsePromptFile(filePath);
      const asSubWorkflow = subWorkflowStep !== undefined;

      if (
        !parsed ||
        (asSubWorkflow ? !hasExecutableSteps(parsed) : !parsed.steps?.length)
      ) {
        notifyUserFeedback(
          this.userFeedbackSink,
          "error",
          "No steps found in file"
        );
        return;
      }

      await this.appendTail({
        tail: subWorkflowStep ? [subWorkflowStep] : (parsed.steps ?? []),
        tailGroups: asSubWorkflow ? [] : parsed.parallelGroups,
        position,
        displayName: path.basename(filePath),
        queuedLabel: asSubWorkflow
          ? `"${path.basename(filePath)}" as a sub-workflow`
          : `${(parsed.steps ?? []).length} prompt(s)`,
        // A sub-workflow reference is already workspace-relative or absolute.
        rebaseFrom: asSubWorkflow ? undefined : filePath,
        // The child file is not this workflow's definition: recording it as the
        // source would make the parent's own lineage look like the child and
        // trip cycle detection at launch.
        adoptedFile: asSubWorkflow
          ? undefined
          : { filePath, promptFile: parsed },
      });
    } catch (error) {
      this.reportQueueFailure(error);
    }
  }

  /**
   * Append one already-built sub-workflow step (an inline copy of an existing
   * workflow) to the current queue, with `appendFromFile`'s sub-workflow
   * behaviour: an empty queue becomes a new workflow named `displayName`, a
   * settled one refuses, and the step limit applies.
   */
  async appendSubWorkflowStep(
    step: SubWorkflowStep,
    position: QueuePosition,
    displayName: string
  ): Promise<void> {
    try {
      await this.appendTail({
        tail: [step],
        tailGroups: [],
        position,
        displayName,
        queuedLabel: `"${displayName}" as a sub-workflow`,
      });
    } catch (error) {
      this.reportQueueFailure(error);
    }
  }

  private reportQueueFailure(error: unknown): void {
    notifyUserFeedback(
      this.userFeedbackSink,
      "error",
      `Failed to queue prompts: ${getErrorMessage(error)}`,
      undefined,
      error
    );
  }

  /**
   * The queue half of an append, shared by a file's steps, a file queued as one
   * sub-workflow step and an inline sub-workflow step. `rebaseFrom` is the file
   * whose steps' references are re-spelled for this queue; `adoptedFile` is the
   * file that becomes this workflow's source when it was empty.
   */
  private async appendTail(options: {
    tail: WorkflowStep[];
    tailGroups: PromptFile["parallelGroups"];
    position: QueuePosition;
    displayName: string;
    queuedLabel: string;
    rebaseFrom?: string;
    adoptedFile?: { filePath: string; promptFile: ParsedPromptFile };
  }): Promise<void> {
    const {
      tail,
      tailGroups,
      position,
      displayName,
      queuedLabel,
      rebaseFrom,
      adoptedFile,
    } = options;
    const workspaceRoot =
      this.getStateRoot() ??
      this.platform.getWorkspaceRoot() ??
      path.dirname(rebaseFrom ?? adoptedFile?.filePath ?? displayName);

    const queueState = this.promptQueue.getState();
    const currentSize = queueState.steps.length;

    if (currentSize === 0) {
      Log.debug(
        "[WorkflowInstance] Empty workflow, creating new workflow in IDLE state"
      );
      const workflowType = queueState.workflowName
        ? `workflow "${queueState.workflowName}"`
        : DEFAULT_WORKFLOW_NAME;

      await this.initializeNewWorkflow(
        tail,
        displayName,
        adoptedFile?.filePath,
        true,
        `Queued ${queuedLabel} to ${workflowType}`,
        tailGroups
      );
      return;
    }

    if (!this.promptQueue.canAppend()) {
      notifyUserFeedback(
        this.userFeedbackSink,
        "error",
        "Cannot queue prompts: Workflow must be cleared first"
      );
      return;
    }

    const newSize = currentSize + tail.length;
    const workflowMaxSteps = resolveWorkflowMaxSteps(
      this.promptQueue.getWorkflowFile()
    );
    const maxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      ConfigurationUtils.getGlobalMaxSteps()
    );

    if (exceedsLimit(newSize, maxSteps)) {
      notifyUserFeedback(
        this.userFeedbackSink,
        "warning",
        buildQueueSizeLimitStopReason(
          currentSize,
          maxSteps,
          getEffectiveMaxStepsSource(workflowMaxSteps)
        ).message
      );
      return;
    }

    const source = `User append (${position}): ${displayName}`;
    const rebasedSteps = rebaseFrom
      ? await rebaseWorkflowStepPaths(tail, rebaseFrom, workspaceRoot, {
          namedRoots: this.platform.getNamedWorkspaceRoots(),
          trustedRoots: this.platform.getWorkspaceRoots(),
          destinationDefinitionPath: this.sourceDefinitionPath,
        })
      : tail;
    this.reopenRuntimeForContinuationIfNeeded(false);
    // Steps from another file were linked against that file's presets; they
    // keep a link only where this workflow's preset gives the same content.
    const shiftWarning = await this.promptQueue.appendSteps(
      adoptLinkedSteps(rebasedSteps, this.promptQueue.getWorkflowFile()),
      source,
      position,
      tailGroups
    );
    this.syncCurrentPromptFileFromQueue();

    if (this.dashboardSink) {
      const updatedState = this.promptQueue.getState();
      this.dashboardSink.updateStepsExtended(
        updatedState.steps,
        this.promptQueue.getWorkflowFile().finalStep ?? null,
        undefined,
        updatedState.definitionRevision,
        this.id,
        updatedState.parallelGroups
      );
      this.dashboardSink.updateProgress(
        updatedState.currentIndex,
        updatedState.steps.length,
        this.id
      );
    }

    if (!this.currentPromptFile) {
      Log.debug(
        "[WorkflowInstance] No prompt file loaded, updating context (append mode)"
      );
      // A queued sub-workflow's file is the child's definition, not this one.
      if (adoptedFile) {
        this.currentPromptFile = adoptedFile;
      }
      const appendWorkingFilePath = this.promptQueue.getState().workingFilePath;
      if (appendWorkingFilePath) {
        this.setupPromptFileWatcher(appendWorkingFilePath);
      }
    }

    const positionText =
      position === QUEUE_POSITION.NEXT
        ? "after current prompt"
        : "at end of queue";
    notifyUserFeedback(
      this.userFeedbackSink,
      "info",
      `Queued ${queuedLabel} ${positionText}`
    );
    this.notifyShiftedReferences(shiftWarning);
  }

  /** Forget a pending rewind this instance still holds in memory. */
  clearPendingRewind(): void {
    this.promptQueue.clearPendingRewind();
  }

  /** Reconcile this resident instance with its current on-disk run snapshot. */
  async resyncWorkingFileFromDisk(): Promise<void> {
    await this.promptQueue.resyncFromDisk();
    this.syncCurrentPromptFileFromQueue();
  }

  async updateWorkflowName(workflowName: string): Promise<void> {
    if (!this.promptQueue) {
      throw new Error("No active queue");
    }
    // Update instance field first so ensureEphemeralWorkingFile uses the new
    // name when creating the working file for brand-new workflows.
    this.workflowName = workflowName;
    // Eagerly create a working file if one doesn't exist yet, so that renaming
    // a new workflow before adding prompts isn't lost when switching away.
    await this.ensureEphemeralWorkingFile();
    await this.promptQueue.updateWorkflowName(workflowName);
    this.propagateWorkflowNameToIntegrations();
  }

  /** Guard the next user definition mutation with its client-observed revision. */
  expectDefinitionRevision(revision: number | undefined): void {
    this.promptQueue.expectDefinitionRevision(revision);
  }

  async updateWorkingFileProperties(
    properties: Record<string, unknown>,
    options: {
      onlyIfUndefined?: boolean;
      ensureHarnessAndModel?: boolean;
      allowDeletes?: boolean;
      /** Step presets this write renames (old name to new name). */
      stepPresetRenames?: Readonly<Record<string, string>>;
    } = {}
  ): Promise<WorkingFilePropertiesResult | null> {
    return this.promptQueue.updateWorkingFileProperties(properties, options);
  }

  /**
   * Eagerly create a working file for a new ephemeral workflow the moment the
   * user first changes any workflow-level property (harness, model, finalStep,
   * etc.) before adding any prompts. This eliminates the need for a
   * pendingWorkflowProperties cache — every property write goes straight to disk.
   *
   * Idempotent: returns immediately if a working file already exists.
   */
  public async ensureEphemeralWorkingFile(options?: {
    /**
     * Properties the caller is about to write explicitly.
     * Passed to populateSettingsDefaults so they influence dependent lookups
     * (e.g. harness change → correct model default) without being overwritten
     * by the defaults computation.
     */
    initialProperties?: Record<string, unknown>;
  }): Promise<void> {
    if (this.promptQueue.getState().workingFilePath) {
      return;
    }

    if (!this.ensureWorkingFilePromise) {
      this.ensureWorkingFilePromise = this.doEnsureEphemeralWorkingFile(
        options
      ).finally(() => {
        this.ensureWorkingFilePromise = undefined;
      });
    }

    await this.ensureWorkingFilePromise;
  }

  private async doEnsureEphemeralWorkingFile(options?: {
    initialProperties?: Record<string, unknown>;
  }): Promise<void> {
    if (this.promptQueue.getState().workingFilePath) {
      return;
    }

    const workspaceFolderPath = this.getStateRoot();
    if (!workspaceFolderPath) {
      return;
    }

    const displayName =
      this.workflowName ||
      this.promptQueue.getState().workflowName ||
      DEFAULT_WORKFLOW_NAME;

    try {
      const workingFilePath = await this.promptQueue.createWorkingFile(
        displayName,
        [],
        workspaceFolderPath
      );
      Log.info(
        `[WorkflowInstance] Eagerly created working file: ${workingFilePath}`
      );

      // Keep currentPromptFile in sync so executeLoadedPromptFile doesn't
      // fail with "No prompt file loaded" when the user runs an ephemeral
      // prompt after changing a workflow property (harness, model, etc.)
      // before adding any prompts.
      if (!this.currentPromptFile) {
        this.currentPromptFile = {
          filePath: workingFilePath,
          promptFile: { steps: [] },
        };
        Log.debug(
          `[inst:${this.id.slice(0, 8)}] ensureEphemeralWorkingFile: set currentPromptFile ${path.basename(workingFilePath)}`
        );
      }

      // Populate VS Code defaults and write them (along with any explicit
      // initialProperties) to the file BEFORE notifying the webview.
      // This ensures sendWorkflowPropertiesToSettings() — called inside
      // updateFileSelected — reads a file that already contains the correct
      // values (e.g. additionalArgs harness default, resumeSession from an
      // in-progress user selection), preventing a brief reversion in the UI.
      // onlyIfUndefined ensures concurrent calls don't stomp each other.
      const explicitValues = options?.initialProperties ?? {};
      const settingsSnapshot = captureRunSettingsSnapshot();
      const defaults = PromptFileLoader.populateSettingsDefaults(
        explicitValues,
        true,
        new SnapshotSettingsSource(settingsSnapshot)
      );
      // Explicit values win; the merged toolPermissions/conditions defaults
      // already hold their explicit part.
      const merged = mergeSettingsDefaults(explicitValues, defaults);
      // Always written, even with nothing to default: the snapshot belongs to
      // the run tree this root starts, not only to its own defaults.
      await this.promptQueue.updateWorkingFileProperties(merged.values, {
        onlyIfUndefined: true,
        settingsDefaultedKeys: merged.defaultedKeys,
        settingsSnapshot,
      });

      // Notify the webview so the WorkflowSwitcher header transitions from
      // "No workflow loaded" to showing the new workflow name.
      if (this.dashboardSink) {
        const workflowName =
          this.promptQueue.getState().workflowName || displayName;
        await this.dashboardSink.updateFileSelected(
          workingFilePath,
          [],
          workflowName
        );
      }
    } catch (error) {
      Log.error(
        "[WorkflowInstance] Failed to eagerly create working file:",
        error
      );
    }
  }

  /**
   * Sync steps (and optionally finalStep) to match the state restored by a webview undo/redo.
   * Updates the in-memory queue and persists to the working file without broadcasting to the webview.
   */
  async syncStepsForUndoRedo(
    steps: WorkflowStep[],
    finalStep: WorkflowStep | null,
    parallelGroups?: ParallelGroupDefinition[]
  ): Promise<void> {
    await this.promptQueue.syncStepsForUndoRedo(
      steps,
      parallelGroups ?? this.promptQueue.getState().parallelGroups
    );

    // Sync finalStep if it changed
    if (finalStep !== null) {
      const persistableFinalStep = stripViewOnlyWorkflowStepFields(finalStep);
      this.promptQueue.updateWorkflowProperty(
        "finalStep",
        persistableFinalStep
      );
      await this.promptQueue.updateWorkingFileProperties({
        finalStep: persistableFinalStep,
      });
    } else {
      this.promptQueue.updateWorkflowProperty("finalStep", undefined);
      await this.promptQueue.updateWorkingFileProperties(
        { finalStep: undefined },
        { allowDeletes: true }
      );
    }

    this.dashboardSink?.notifyUndoRedoSynced();
    await this.reconcileExecutionStateAfterStepChange();
    Log.debug(
      `[WorkflowInstance] syncStepsForUndoRedo: ${steps.length} steps, finalStep=${finalStep ? "set" : "null"}`
    );
  }

  /** @returns A warning naming steps whose references the insert shifted. */
  async insertWorkflowStepAfterIndex(
    afterIndex: number,
    step: unknown,
    source: InsertStepSource = INSERT_STEP_SOURCES.PASTE,
    presetsPatch?: PresetsPatch
  ): Promise<string | undefined> {
    const sanitizedStep = sanitizeClipboardWorkflowStep(step);

    if (!this.promptQueue.getState().workingFilePath) {
      await this.ensureEphemeralWorkingFile();
    }

    this.reopenRuntimeForContinuationIfNeeded(false);
    const warning = await this.promptQueue.insertStepAfterIndex(
      afterIndex,
      sanitizedStep,
      INSERT_STEP_SOURCE_LABELS[source],
      presetsPatch
    );
    this.syncCurrentPromptFileFromQueue();

    if (this.dashboardSink) {
      const currentState = this.promptQueue.getState();
      this.dashboardSink.updateStepsExtended(
        currentState.steps,
        this.promptQueue.getWorkflowFile().finalStep ?? null,
        this.getAuthoritativeExecutionState(),
        currentState.definitionRevision,
        undefined,
        currentState.parallelGroups
      );
      this.dashboardSink.updateProgress(
        currentState.currentIndex,
        currentState.steps.length
      );
    }

    Log.debug(
      `[WorkflowInstance] Inserted workflow step after index ${afterIndex}: ${getWorkflowStepText(sanitizedStep).substring(0, 50)}...`
    );
    return warning;
  }

  async updatePromptInQueue(
    index: number,
    text: string,
    properties: unknown,
    promptName?: string,
    clearProperties?: string[],
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    await this.promptQueue.replaceStep(
      index,
      buildMergedStepEdit(
        this.promptQueue.getState().steps[index],
        text,
        properties,
        promptName,
        clearProperties
      ),
      presetsPatch
    );
    if (this.dashboardSink) {
      const currentState = this.promptQueue.getState();
      this.dashboardSink.updateStepsExtended(
        currentState.steps,
        this.promptQueue.getWorkflowFile().finalStep ?? null,
        undefined,
        currentState.definitionRevision
      );
    }
    Log.debug(
      `[WorkflowInstance] Updated prompt ${index}: ${text.substring(0, 50)}...`
    );
  }

  /**
   * Replace the step named by `stepKey` (a queue step's `stepId`, or
   * `finalStep`) with `build(existing)`, resolving it against the definition
   * the write persists. The inline-projection commit uses this to rewrite one
   * wrapper step; `build` refuses a wrapper that is gone or has started.
   */
  async replaceStepByKey(
    stepKey: string,
    build: (existing: WorkflowStep | undefined) => WorkflowStep,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    if (stepKey === STEP_KEY_FORMAT.FINAL_STEP) {
      // The final step is resolved and built inside the queue's operation
      // lock, from the file the write is about to replace, so a step that
      // starts while the write waits cannot be overwritten. The write applies
      // the property to the in-memory workflow file only once it is durable,
      // so a rejected write leaves memory untouched.
      const written = await this.promptQueue.updateWorkingFileProperties(
        {},
        {
          resolveProperties: (workingFile) => ({
            finalStep: build(workingFile.finalStep),
            ...(mergePresetsPatch(
              workingFile,
              presetsPatch,
              PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
            ) ?? {}),
          }),
        }
      );
      if (!written) {
        throw new Error("This workflow has no working file to edit");
      }
      this.syncCurrentPromptFileFromQueue?.();
      const replacement = written.workingFile.finalStep as WorkflowStep;
      if (this.currentPromptFile) {
        this.currentPromptFile.promptFile.finalStep = replacement;
      }
      this.dashboardSink?.updateFinalStep(
        replacement,
        undefined,
        this.promptQueue.getState().definitionRevision
      );
      return;
    }
    await this.promptQueue.replaceStepById(
      stepKey,
      (existing) => build(existing),
      presetsPatch
    );
    this.syncCurrentPromptFileFromQueue?.();
    const currentState = this.promptQueue.getState();
    this.dashboardSink?.updateStepsExtended(
      currentState.steps,
      this.promptQueue.getWorkflowFile().finalStep ?? null,
      undefined,
      currentState.definitionRevision,
      undefined,
      currentState.parallelGroups
    );
  }

  async updateStepColorInQueue(
    indices: number[],
    color: string | null
  ): Promise<void> {
    await this.promptQueue.updatePromptColors(indices, color);
    const currentState = this.promptQueue.getState();
    this.dashboardSink?.updateStepColor(
      indices,
      color,
      currentState.definitionRevision
    );
  }

  async updateStepsInQueue(
    indices: number[],
    properties: Record<string, unknown>,
    clearProperties?: string[],
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    await this.promptQueue.updateSteps(
      indices,
      properties,
      clearProperties,
      presetsPatch
    );
    const currentState = this.promptQueue.getState();
    this.dashboardSink?.updateStepsExtended(
      currentState.steps,
      this.promptQueue.getWorkflowFile().finalStep ?? null,
      undefined,
      currentState.definitionRevision,
      undefined,
      currentState.parallelGroups
    );
  }

  /**
   * @param presetsPatch Presets the final step refers to, written in the same
   *   save as the step. A conflicting name refuses the save before anything
   *   changes. Ignored when the final step is being removed.
   */
  async updateFinalStepInQueue(
    finalStep: WorkflowStep | null,
    clearProperties?: string[],
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    await this.ensureEphemeralWorkingFile();

    if (finalStep) {
      // Resolved before anything changes: a conflict refuses the save.
      const mergedPresets = mergePresetsPatch(
        this.promptQueue.getWorkflowFile(),
        presetsPatch,
        PRESETS_PATCH_ACTIONS.SAVE_FINAL_STEP
      );
      const normalized = buildMergedFinalStepEdit(
        this.promptQueue.getWorkflowFile().finalStep,
        finalStep,
        clearProperties
      );
      this.promptQueue.updateWorkflowProperty("finalStep", normalized);
      this.promptQueue.applyDefinitionProperties(mergedPresets);
      await this.promptQueue.updateWorkingFileProperties({
        finalStep: normalized,
        ...(mergedPresets ?? {}),
      });
      if (this.currentPromptFile) {
        this.currentPromptFile.promptFile.finalStep = normalized;
      }
    } else {
      this.promptQueue.updateWorkflowProperty("finalStep", undefined);
      await this.promptQueue.updateWorkingFileProperties(
        { finalStep: undefined },
        { allowDeletes: true }
      );
      await this.promptQueue.setFinalStepRuntime(undefined);
      if (this.currentPromptFile) {
        delete this.currentPromptFile.promptFile.finalStep;
      }
    }

    this.dashboardSink?.updateFinalStep(
      finalStep,
      undefined,
      this.promptQueue.getState().definitionRevision
    );
    if (!finalStep) {
      this.dashboardSink?.updateFinalStepStatus(null, 0, null);
    }

    Log.debug(
      `[WorkflowInstance] Updated finalStep (${finalStep ? "enabled" : "disabled"})`
    );
  }

  /** @returns The removal warning from `PromptQueue.deletePrompts`, if any. */
  async deletePromptFromQueue(indices: number[]): Promise<string | undefined> {
    const warning = await this.promptQueue.deletePrompts(indices);
    if (this.dashboardSink) {
      const currentState = this.promptQueue.getState();
      const fileName = this.currentPromptFile
        ? path.basename(this.currentPromptFile.filePath)
        : DEFAULT_WORKFLOW_NAME;
      this.dashboardSink.updatePromptDeleted(
        fileName,
        currentState.steps,
        this.promptQueue.getWorkflowFile().finalStep ?? null,
        currentState.parallelGroups,
        currentState.definitionRevision
      );
    }
    await this.reconcileExecutionStateAfterStepChange();
    Log.debug(`[WorkflowInstance] Deleted prompts ${indices.join(", ")}`);
    return warning;
  }

  /**
   * Move the start position of this instance's never-executed draft. The queue
   * owns the resulting state (prefix skip marks plus `currentIndex`) and
   * persists it to the draft file; the refreshed view is published by the
   * caller through the addressed draft-view invalidation, so nothing is pushed
   * to the dashboard sink from here.
   */
  async setDraftStartPosition(toIndex: number): Promise<void> {
    await this.promptQueue.setStartPosition(toIndex);
    Log.debug(`[WorkflowInstance] Draft start position set to step ${toIndex}`);
  }

  /**
   * Auto-transition execution state after a step list change triggered by a
   * user edit (delete or undo/redo):
   *
   * - STOPPED + all steps completed → COMPLETED
   *   Handles the case where a user deletes (or undoes the append of) the last
   *   pending step from a workflow that was re-opened for continuation after
   *   reaching COMPLETED. The state machine was set to STOPPED by
   *   `reopenForContinuation`; now that there is no pending work, it should
   *   revert to COMPLETED.
   *
   * - COMPLETED + non-terminal steps present → STOPPED (continuation)
   *   Handles the symmetric redo case: after undoing a delete (via Ctrl+Z/Y)
   *   the user may have restored a pending step. The state machine should go
   *   back to STOPPED so the "Resume" affordance is available.
   *
   * Calling `workflowRuntime.complete()` or `reopenForContinuation()` emits a
   * transition which is picked up by `onRuntimeTransition` → broadcasts
   * EXECUTION_STATE_CHANGED (and EXECUTION_COMPLETED for the COMPLETED case) to
   * the webview.  We then re-persist the working file so the on-disk state
   * matches the new status.
   */
  private async reconcileExecutionStateAfterStepChange(): Promise<void> {
    const status = this.workflowRuntime.status;
    const queueState = this.promptQueue.getState();
    const stepCount = queueState.steps.length;
    const terminalCount = this.promptQueue.getTerminalCount();
    const completedOrSkippedCount =
      this.promptQueue.getCompletedOrSkippedCount();

    if (
      status === EXECUTION_STATES.STOPPED &&
      stepCount > 0 &&
      completedOrSkippedCount === stepCount
    ) {
      Log.info(
        `[WorkflowInstance] reconcileExecutionState: all ${stepCount} step(s) completed while STOPPED — transitioning to COMPLETED`
      );
      this.workflowRuntime.complete();
      await this.promptQueue.updateWorkingFile();
    } else if (
      status === EXECUTION_STATES.COMPLETED &&
      stepCount > 0 &&
      terminalCount < stepCount
    ) {
      Log.info(
        `[WorkflowInstance] reconcileExecutionState: ${stepCount - terminalCount} non-terminal step(s) present while COMPLETED — reopening for continuation`
      );
      this.workflowRuntime.reopenForContinuation();
      await this.promptQueue.updateWorkingFile();
    }
  }

  /** @returns A warning naming steps whose references the reorder shifted. */
  async reorderPendingPrompts(
    newPendingOrder: number[],
    pendingGroups?: PendingParallelGroupRange[]
  ): Promise<string | undefined> {
    const warning = await this.promptQueue.reorderPendingPrompts(
      newPendingOrder,
      pendingGroups
    );
    if (this.dashboardSink) {
      const state = this.promptQueue.getState();
      this.dashboardSink.notifyPromptsReordered(
        state.steps,
        undefined,
        state.parallelGroups,
        state.definitionRevision
      );
    }
    return warning;
  }

  /**
   * Begins an addressed same-run rewind for the run already loaded by this
   * instance. Callers that address another historical run use the static
   * WorkingFileManager transaction and never rebind this executor.
   */
  async beginPendingRewind(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    fromStepIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number
  ): Promise<{ definitionRevision: number; descriptorRevision: number }> {
    const state = this.promptQueue.getState();
    if (state.workflowKey !== workflowKey || state.runRef !== runRef) {
      throw new Error(
        "Pending rewind target is not loaded by this workflow instance"
      );
    }
    const executionState = this.getAuthoritativeExecutionState();
    if (
      executionState === EXECUTION_STATES.RUNNING ||
      executionState === EXECUTION_STATES.PAUSING ||
      executionState === EXECUTION_STATES.CANCELLING
    ) {
      throw new Error(
        `Cannot set start position while in state ${executionState}`
      );
    }
    const workspaceRoot = this.getStateRoot();
    if (!workspaceRoot) {
      throw new Error("No workspace folder is open");
    }
    const result = await WorkingFileManager.beginPendingRewind(
      workspaceRoot,
      workflowKey,
      runRef,
      fromStepIndex,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    this.promptQueue.applyPendingRewind(
      result.workingFile._runtime?.pendingRewind?.fromStepIndex ??
        fromStepIndex,
      expectedDefinitionRevision,
      result.definitionRevision,
      executionState === EXECUTION_STATES.PAUSED
    );
    this.syncCurrentPromptFileFromQueue();
    return {
      definitionRevision: result.definitionRevision,
      descriptorRevision: result.descriptorRevision,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Ephemeral / dashboard prompts
  // ─────────────────────────────────────────────────────────────────────────

  /** Seed a fresh workflow with one dashboard prompt without starting it yet. */
  async initializeEphemeralPrompt(
    text: string,
    properties: unknown,
    promptName?: string
  ): Promise<HarnessId | undefined> {
    const { workflowName, step, stepHarness } = this.buildEphemeralPromptSeed(
      text,
      properties,
      promptName
    );

    await this.initializeNewWorkflow([step], workflowName);
    return stepHarness;
  }

  /**
   * Surface the warning an insert returned when it left positional step
   * references (never rewritten) resolving to a different step.
   */
  private notifyShiftedReferences(warning: string | undefined): void {
    if (warning) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.WARNING,
        warning
      );
    }
  }

  async executeEphemeralPrompt(
    text: string,
    properties: unknown,
    action: ActionType,
    promptName?: string,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    const {
      workflowName: generatedWorkflowName,
      step,
      stepHarness,
    } = this.buildEphemeralPromptSeed(text, properties, promptName);

    const currentState = this.promptQueue.getState();
    const hasWorkflow =
      currentState.steps.length > 0 || !!currentState.workingFilePath;
    const isCompleted =
      this.getAuthoritativeExecutionState() === EXECUTION_STATES.COMPLETED;

    if (action === ACTION_TYPES.RUN_PARALLEL) {
      if (hasPresetsPatch(presetsPatch)) {
        throw new Error(
          "Run in Parallel cannot add presets to the workflow yet. Add the presets the step uses to the workflow, or queue the step instead."
        );
      }
      await this.executeEphemeralParallelPrompt(step);
      return;
    }

    const position = queuePositionForAction(action);
    const shouldRun =
      action === ACTION_TYPES.RUN ||
      action === ACTION_TYPES.RUN_NEXT ||
      action === ACTION_TYPES.RUN_BEFORE_CURRENT;

    if (!hasWorkflow) {
      const workflowName = currentState.workflowName || generatedWorkflowName;
      Log.debug(
        `[inst:${this.id.slice(0, 8)}] executeEphemeralPrompt: no existing workflow — initializing new with name="${workflowName}", shouldRun=${shouldRun}, action=${action}`
      );
      await this.initializeNewWorkflow(
        [step],
        workflowName,
        undefined,
        false,
        undefined,
        [],
        presetsPatch
      );

      if (shouldRun) {
        await this.executeLoadedPromptFile(stepHarness);
      }
    } else {
      // If the workflow was eagerly created before any prompts were added (e.g., a
      // setting was changed first), the name is a generic placeholder like "new workflow".
      // Update it from the first prompt text so the session has a meaningful name.
      // Only do this if the user hasn't explicitly set a custom name — a non-empty
      // workflowName that differs from the default placeholder means the user named it.
      const hasUserDefinedName =
        this.workflowName && this.workflowName !== DEFAULT_WORKFLOW_NAME;
      if (currentState.steps.length === 0 && !hasUserDefinedName) {
        this.workflowName = generatedWorkflowName;
        this.promptQueue.setWorkflowName(generatedWorkflowName);
        await this.promptQueue.updateWorkingFile(true);
        Log.debug(
          `[inst:${this.id.slice(0, 8)}] executeEphemeralPrompt: updated workflow name from first prompt "${generatedWorkflowName}"`
        );
      }

      Log.debug(
        `[inst:${this.id.slice(0, 8)}] executeEphemeralPrompt: appending to existing workflow ` +
          `(status=${this.getAuthoritativeExecutionState()}, prompts=${currentState.steps.length}, shouldRun=${shouldRun}, action=${action})`
      );
      const stepLimitError = this.getStepLimitError(1);
      if (stepLimitError) {
        notifyUserFeedback(this.userFeedbackSink, "warning", stepLimitError);
        return;
      }
      this.reopenRuntimeForContinuationIfNeeded(shouldRun);
      const shiftWarning = await this.promptQueue.appendSteps(
        [step],
        "Dashboard editor",
        position,
        [],
        presetsPatch
      );
      this.syncCurrentPromptFileFromQueue();
      this.notifyShiftedReferences(shiftWarning);

      if (this.dashboardSink) {
        const updatedState = this.promptQueue.getState();
        this.dashboardSink.updateStepsExtended(
          updatedState.steps,
          this.promptQueue.getWorkflowFile().finalStep ?? null,
          undefined,
          updatedState.definitionRevision,
          this.id,
          updatedState.parallelGroups
        );
      }

      if (shouldRun) {
        const statusNow = this.getAuthoritativeExecutionState();
        const isStopped = statusNow === EXECUTION_STATES.STOPPED;
        const isIdleNow = statusNow === EXECUTION_STATES.IDLE;
        const isError = statusNow === EXECUTION_STATES.ERROR;
        const isCancelling = statusNow === EXECUTION_STATES.CANCELLING;
        Log.debug(
          `[inst:${this.id.slice(0, 8)}] executeEphemeralPrompt: post-append shouldRun=true, ` +
            `isIdle=${isIdleNow}, isCompleted=${isCompleted}, isStopped=${isStopped}, isError=${isError}, isCancelling=${isCancelling}, ` +
            `queueStatusNow=${statusNow}`
        );
        if (isCancelling) {
          this.pendingRunAfterCancel = { harness: stepHarness };
          Log.info(
            `[inst:${this.id.slice(0, 8)}] executeEphemeralPrompt: cancelling in progress — deferring run until confirmStopped`
          );
        } else if (isIdleNow || isCompleted || isStopped || isError) {
          await this.executeLoadedPromptFile(stepHarness, isStopped || isError);
        }
      }
    }
  }

  /**
   * Dispatch a new editor step beside the queue target that is executing now.
   * The topology mutation and the executor admission deliberately use the
   * shared PromptQueue/WorkflowExecutor paths used by other late joiners.
   */
  private async executeEphemeralParallelPrompt(
    step: WorkflowStep
  ): Promise<void> {
    const state = this.promptQueue.getState();
    const stepLimitError = this.getStepLimitError(1);
    if (stepLimitError) {
      throw new Error(stepLimitError);
    }
    const executionState = this.getAuthoritativeExecutionState();
    if (executionState !== EXECUTION_STATES.RUNNING) {
      throw new Error(
        executionState === EXECUTION_STATES.PAUSING
          ? "Workflow is pausing. Run in Parallel was rejected."
          : "No step is running. Run in Parallel was rejected."
      );
    }

    const finalStepRuntime = this.promptQueue.getFinalStepRuntime();
    if (finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP) {
      throw new Error(
        "The final step cannot run in parallel. Run in Parallel was rejected."
      );
    }

    const currentGroup = this.promptQueue.getCurrentParallelGroup();
    if (
      !isActiveQueueWorkRunning(state.steps, state.currentIndex, currentGroup)
    ) {
      throw new Error("No step is running. Run in Parallel was rejected.");
    }

    const effectiveWidth = getEffectiveParallelGroupWidth(
      ConfigurationUtils.getDynamicQueueConfig().maxParallelSteps
    );
    if (effectiveWidth <= 1) {
      throw new Error(
        "Parallel width is 1. Raise queue.maxParallelSteps to run in parallel."
      );
    }

    const activeRuntime = this.promptQueue.getActiveParallelGroupRuntime();
    const previousParallelGroups = state.parallelGroups.map((group) => ({
      ...group,
    }));
    const previousActiveRuntime = activeRuntime
      ? { ...activeRuntime }
      : undefined;
    let insertion: ParallelGroupMemberInsertion;
    let runtimePromotionUndoSuppressed = false;
    // The queue emits its topology echo before executor admission completes.
    // Suppress that provisional echo; the explicit success echo below is the
    // only history decision for this mutation.
    this.runtimePromotionUndoSuppressed = true;

    if (currentGroup) {
      if (
        !activeRuntime ||
        activeRuntime.groupId !== currentGroup.id ||
        activeRuntime.admission !== PARALLEL_GROUP_ADMISSION.ACCEPTING
      ) {
        throw new Error(
          "The running parallel group is no longer accepting members."
        );
      }
      try {
        insertion = await this.promptQueue.appendParallelGroupMember(
          currentGroup.id,
          step
        );
      } catch (error) {
        this.runtimePromotionUndoSuppressed = false;
        throw error;
      }
    } else {
      runtimePromotionUndoSuppressed = true;
      try {
        insertion = await this.promptQueue.promoteStepToParallelGroup(
          state.currentIndex,
          step,
          { failFast: false }
        );
      } catch (error) {
        this.runtimePromotionUndoSuppressed = false;
        throw error;
      }
    }

    const join = await this.workflowExecutor.joinRunningParallelGroup(
      insertion.stepIndex
    );
    if (!join.accepted) {
      await this.promptQueue.rollbackParallelGroupMemberInsertion(
        insertion,
        previousParallelGroups,
        previousActiveRuntime
      );
      this.runtimePromotionUndoSuppressed = false;
      throw new Error(join.diagnostic);
    }

    this.syncCurrentPromptFileFromQueue();
    this.syncParallelGroupTerminalSessions(insertion.stepIndex);
    this.notifyShiftedReferences(insertion.warning);
    if (this.dashboardSink) {
      const updatedState = this.promptQueue.getState();
      this.dashboardSink.updateStepsExtended(
        updatedState.steps,
        this.promptQueue.getWorkflowFile().finalStep ?? null,
        updatedState.status,
        updatedState.definitionRevision,
        this.id,
        updatedState.parallelGroups,
        runtimePromotionUndoSuppressed
      );
    }
  }

  private getStepLimitError(additionalSteps: number): string | undefined {
    const workflowMaxSteps = resolveWorkflowMaxSteps(
      this.promptQueue.getWorkflowFile()
    );
    const maxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      ConfigurationUtils.getGlobalMaxSteps()
    );
    const currentCount = this.promptQueue.getState().steps.length;
    const resultingCount = currentCount + additionalSteps;
    return exceedsLimit(resultingCount, maxSteps)
      ? buildQueueSizeLimitStopReason(
          currentCount,
          maxSteps,
          getEffectiveMaxStepsSource(workflowMaxSteps)
        ).message
      : undefined;
  }

  /**
   * Back-fill `parallelGroupId` onto PTY sessions whose step joined a group
   * *after* their terminal was already live.
   *
   * An ad-hoc promotion (Run in Parallel against a sequentially running step)
   * groups a step whose TUI already announced itself with
   * `parallelGroupId: undefined`. The webview keeps same-harness terminals
   * apart by that field alone (`hooks/terminalMessageHandlers.ts`
   * TERMINAL_STARTED reconciliation), so without this back-fill the joining
   * member's session evicts the promoted step's still-running terminal — the
   * user watches the step they were already invested in disappear.
   *
   * Mutating the `PtySession` matters as much as the broadcast: reconnect
   * replay (`TerminalMessageHandlers.reconnectPanel`,
   * `replayTerminalSessionsTo`) re-derives the payload from the session, so a
   * broadcast-only fix would come undone on the next webview reload.
   */
  private syncParallelGroupTerminalSessions(stepIndex: number): void {
    const ptyManager = getPtyProcessManager();
    if (!ptyManager) {
      return;
    }
    const group = this.promptQueue
      .getState()
      .parallelGroups.find(
        (candidate) =>
          stepIndex >= candidate.startIndex && stepIndex <= candidate.endIndex
      );
    if (!group) {
      return;
    }

    for (const session of ptyManager.getSessionsForWorkflow(this.id)) {
      if (
        session.status !== TERMINAL_SESSION_STATUS.RUNNING ||
        session.parallelGroupId === group.id ||
        session.stepIndex < group.startIndex ||
        session.stepIndex > group.endIndex
      ) {
        continue;
      }
      session.parallelGroupId = group.id;
      const terminalStartedMessage = buildTerminalStartedMessage(session);
      ptyPostMessage(terminalStartedMessage);
      Log.debug(
        `[inst:${this.id.slice(0, 8)}] Adopted PTY session ${session.id.slice(0, 8)} ` +
          `(step ${session.stepIndex}) into parallel group ${group.id}`
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private buildEphemeralPromptSeed(
    text: string,
    properties: unknown,
    promptName?: string
  ): {
    workflowName: string;
    step: WorkflowStep;
    stepHarness: HarnessId | undefined;
  } {
    const workflowName = generateWorkflowNameFromPrompt(text, promptName);
    const step = buildEphemeralWorkflowStep(text, properties, promptName);
    return {
      workflowName,
      step,
      stepHarness: isPromptStep(step) ? step.harness : undefined,
    };
  }

  /** Clear all output capture buffers — called at the start of a fresh (non-continuation) run. */
  private clearOutputBuffers(): void {
    this.outputCaptureBuffer.clear();
    this.sessionActivityRecorder.clear();
  }

  private recordCompletedActivityTarget(
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    integration?: HarnessIntegration
  ): void {
    this.sessionActivityRecorder.recordCompletedActivityTarget(
      target,
      runIndex,
      attemptIndex,
      integration
    );
  }

  private beginActivityTargetCapture(
    integration?: HarnessIntegration,
    target?: WorkflowAttemptTarget
  ): void {
    this.sessionActivityRecorder.beginActivityTargetCapture(
      integration,
      target
    );
  }

  private getExecutionTargetRunKey(
    target: OutputExecutionTarget | WorkflowAttemptTarget
  ): ReturnType<SessionActivityRecorder["getExecutionTargetRunKey"]> {
    return this.sessionActivityRecorder.getExecutionTargetRunKey(target);
  }

  private async handleSessionActivityResumed(
    events: CliEvent[],
    integration?: HarnessIntegration,
    sessionId?: string
  ): Promise<void> {
    return this.sessionActivityRecorder.handleSessionActivityResumed(
      events,
      integration,
      sessionId
    );
  }

  private publishOutputActivity(
    entry: import("../types/OutputHistoryTypes").OutputActivityEntry
  ): void {
    this.sessionActivityRecorder.publishOutputActivity(entry);
  }

  private async computeTargetRunIndices(
    historyFilePath: string,
    isContinuation: boolean
  ): Promise<Map<string, number>> {
    return new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).computeTargetRunIndices(historyFilePath, isContinuation);
  }
  /** Advance a completed final-step loop before it is reached again in this run. */
  private async prepareFinalStepContinuation(
    historyFilePath: string
  ): Promise<void> {
    await new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).prepareFinalStepContinuation(historyFilePath);
  }

  private warnBeforeWorkflowStart(
    queueState: QueueState,
    workflow: PromptFile,
    modeOverride: HarnessId | undefined,
    restartFromBeginning: boolean
  ): void {
    new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).warnBeforeWorkflowStart(
      queueState,
      workflow,
      modeOverride,
      restartFromBeginning
    );
  }

  private async spawnScriptPty(
    options: Parameters<
      NonNullable<WorkflowExecutionContext["spawnScriptPty"]>
    >[0]
  ): Promise<
    | number
    | {
        exitCode: number;
        errored?: boolean;
        error?: string;
        cancelled?: boolean;
      }
  > {
    return new Promise((resolve) => {
      const ptyManager = getPtyProcessManager();
      if (!ptyManager) {
        Log.warn("[spawnScriptPty] PtyProcessManager not available");
        resolve({
          exitCode: 1,
          errored: true,
          error: "PtyProcessManager not available",
        });
        return;
      }

      const preSessionId = `script-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      const {
        executable: shell,
        args: shellArgs,
        shellKind,
        windowsVerbatimArguments,
      } = resolveShellInvocation(options.script, options.shell);
      Log.debug(
        `[spawnScriptPty] resolved shell (${shellKind}): ${shell} ${shellArgs
          .map((a) => JSON.stringify(a))
          .join(" ")}`
      );
      const shellError = getShellInvocationError(options.script, shellKind);
      if (shellError) {
        Log.warn(`[spawnScriptPty] ${shellError}`);
        options.onOutput(shellError);
        resolve({ exitCode: 1, errored: true, error: shellError });
        return;
      }

      options.onSessionCreated?.(preSessionId);
      ptyPostMessage({
        type: MESSAGE_TYPES.TERMINAL_STARTED,
        workflowId: this.id,
        sessionId: preSessionId,
        stepName: options.stepName,
        stepIndex: options.stepIndex,
        kind: SESSION_KINDS.AI_CLI,
        parallelGroupId: options.parallelGroupId,
        controllerClientId: ptyManager.getExpectedController(this.id),
      });

      try {
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const session = ptyManager.spawnPty({
          workflowId: this.id,
          stepName: options.stepName,
          stepIndex: options.stepIndex,
          kind: SESSION_KINDS.AI_CLI,
          sessionId: preSessionId,
          parallelGroupId: options.parallelGroupId,
          command: shell,
          args: toPtySpawnArgs(shellArgs, windowsVerbatimArguments),
          cwd: options.cwd,
          env: buildScriptProcessEnv(process.env, options.vars, options.env),
          streamingSecretRedaction: true,
          onData: (session, chunk) => {
            ptyPostMessage({
              type: MESSAGE_TYPES.TERMINAL_OUTPUT,
              workflowId: session.workflowId,
              sessionId: session.id,
              data: chunk,
            });
            options.onOutput(chunk);
          },
          onExit: (session, exitCode, signal) => {
            if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
            options.onSessionEnded?.();
            ptyPostMessage(buildTerminalEndedMessage(session, exitCode));
            if (session.endReason === TERMINAL_END_REASONS.STOPPED) {
              resolve({ exitCode, cancelled: true });
            } else if (signal && !session.endReason) {
              const signalName =
                Object.entries(os.constants.signals).find(
                  ([, number]) => number === signal
                )?.[0] ?? String(signal);
              resolve({
                exitCode: 128 + signal,
                errored: true,
                error: `Process terminated by ${signalName}`,
              });
            } else {
              resolve(exitCode);
            }
          },
        });
        if (options.timeout > 0) {
          timeoutHandle = setTimeout(() => {
            Log.warn(
              `[spawnScriptPty] timed out after ${options.timeout}ms: ${options.stepName}`
            );
            options.onTimeout?.();
            ptyManager.killSession(session.id, TERMINAL_END_REASONS.TIMED_OUT);
          }, options.timeout);
        }
      } catch (error) {
        const message = getErrorMessage(error);
        Log.warn(`[spawnScriptPty] ${message}`);
        options.onSessionEnded?.();
        ptyPostMessage({
          type: MESSAGE_TYPES.TERMINAL_OUTPUT,
          workflowId: this.id,
          sessionId: preSessionId,
          data: `${message}\r\n`,
        });
        ptyPostMessage(
          buildTerminalEndedMessage(
            {
              workflowId: this.id,
              id: preSessionId,
              kind: SESSION_KINDS.AI_CLI,
              status: TERMINAL_SESSION_STATUS.FAILED,
            },
            1
          )
        );
        options.onOutput(message);
        resolve({ exitCode: 1, errored: true, error: message });
      }
    });
  }

  private shouldShowCliCommand(): boolean {
    return ConfigurationUtils.shouldShowCliCommand();
  }

  private getDynamicQueueConfig(): DynamicQueueConfig {
    return ConfigurationUtils.getDynamicQueueConfig();
  }

  private getScriptProcessRunner(
    target: WorkflowAttemptTarget
  ): ScriptProcessRunner {
    const targetKey = this.getExecutionTargetRunKey(target);
    const existing = this.targetScriptProcessRunners.get(targetKey);
    if (existing) {
      this.registerTargetProcessRunner(target, existing);
      return existing;
    }
    const runner = this.integrationFactory.createScriptProcessRunner(
      this.executionWorkspace.executionRoot
    );
    this.targetScriptProcessRunners.set(targetKey, runner);
    this.registerTargetProcessRunner(target, runner);
    return runner;
  }

  private registerTargetIntegration(
    target: WorkflowAttemptTarget,
    integration: HarnessIntegration
  ): void {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey) ?? { target };
    resource.integration = integration;
    this.activeTargetResources.set(targetKey, resource);
  }

  private clearTargetIntegration(target: WorkflowAttemptTarget): void {
    const resource = this.activeTargetResources.get(
      this.getExecutionTargetRunKey(target)
    );
    if (resource) resource.integration = undefined;
  }

  private unregisterActiveTarget(target: WorkflowAttemptTarget): void {
    this.activeTargetResources.delete(this.getExecutionTargetRunKey(target));
  }

  private registerTargetPtySession(
    target: WorkflowAttemptTarget,
    sessionId: string
  ): void {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey) ?? { target };
    resource.ptySessionId = sessionId;
    this.activeTargetResources.set(targetKey, resource);
  }

  private clearTargetPtySession(target: WorkflowAttemptTarget): void {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey);
    if (resource) {
      resource.ptySessionId = undefined;
    }
  }

  private registerActiveTarget(
    target: WorkflowAttemptTarget,
    attemptIndex: number,
    subWorkflow?: SubWorkflowControl | null
  ): void {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey) ?? { target };
    resource.attemptIndex = attemptIndex;
    if (subWorkflow !== undefined)
      resource.subWorkflow = subWorkflow ?? undefined;
    this.activeTargetResources.set(targetKey, resource);
  }

  private async forwardSubWorkflowControlToActiveTargets(
    action: "pause" | "cancelPause"
  ): Promise<void> {
    await Promise.all(
      [...this.activeTargetResources.values()].map((resource) =>
        forwardSubWorkflowControl(
          resource.subWorkflow,
          action,
          "WorkflowInstance"
        )
      )
    );
  }

  private registerTargetProcessRunner(
    target: WorkflowAttemptTarget,
    processRunner: ScriptProcessRunner
  ): void {
    const targetKey = this.getExecutionTargetRunKey(target);
    const resource = this.activeTargetResources.get(targetKey) ?? { target };
    resource.processRunner = processRunner;
    this.activeTargetResources.set(targetKey, resource);
  }

  private getActiveTargetKeys(): ReadonlySet<string> {
    return new Set(this.activeTargetResources.keys());
  }

  /**
   * Queue-step attempts report their zero-based `stepIndex`; final-step attempts
   * report the signed index `-(loopIndex + 1)` used by terminal metadata and the
   * dashboard execution system. The signed convention is the single terminal
   * step-identity notation, so emit one value per active attempt.
   *
   * Public because `WorkflowOrchestrator.deliverRunView` also needs it: the
   * addressed run-view snapshot it sends on a workflow switch is otherwise
   * built entirely from a disk read (`readAddressedRunView`), and this value
   * has no persisted `_runtime` counterpart — it only ever exists in memory.
   */
  getActiveStepIndices(): number[] {
    return this.workflowRuntime
      .getActiveAttempts()
      .flatMap((attempt) =>
        attempt.target.kind === FINAL_STEP_PHASES.QUEUE
          ? [attempt.target.stepIndex]
          : [-(attempt.target.loopIndex + 1)]
      )
      .sort((left, right) => left - right);
  }

  /**
   * Every integration this instance could still own a live PTY for, in
   * most-specific-first order: the per-target ones registered by the running
   * attempt, the target- and harness-keyed execution caches, the terminal-reuse
   * integrations retained between runs, and the unkeyed ones whose terminals
   * are retained for the rest of the run.
   */
  private *getLivePtyIntegrationCandidates(): Generator<HarnessIntegration> {
    for (const resource of this.activeTargetResources.values()) {
      if (resource.integration) {
        yield resource.integration;
      }
    }
    yield* this.targetExecutionIntegrations.values();
    yield* this.executionIntegrations.values();
    yield* this.liveReusableIntegrations.values();
    yield* this.unkeyedExecutionIntegrations;
  }

  /**
   * Find the integration that owns an interactive PTY session.
   *
   * Match on the integration's own activity session id rather than
   * `ActiveTargetResources.ptySessionId`: that field is only ever populated by
   * `registerTargetPtySession`, which the executor calls for interactive
   * *script* PTYs. An AI-CLI TUI is spawned by `CliTransportCoordinator`, which
   * reports its session through `getActivitySessionId()` — so a mid-run PTY
   * steer resolves here and nowhere else.
   */
  private findIntegrationForPtySession(
    sessionId: string
  ): HarnessIntegration | undefined {
    for (const integration of this.getLivePtyIntegrationCandidates()) {
      if (integration.getActivitySessionId() === sessionId) {
        return integration;
      }
    }

    return undefined;
  }

  private findIntegrationForHeadlessControlSession(
    sessionId: string
  ): HarnessIntegration | undefined {
    for (const integration of this.getLivePtyIntegrationCandidates()) {
      if (integration.getHeadlessControlSessionId() === sessionId) {
        return integration;
      }
    }

    return undefined;
  }

  /**
   * Retire every *other* live harness process in this workflow that still owns
   * `aiSessionId`, then drop its terminal tab.
   *
   * Sibling terminals are the point of the spawn-identity integration caches —
   * a model or MCP change spawns beside the previous step's TUI instead of
   * replacing it. That is only safe while the siblings own different
   * conversations: a step that changes a spawn-time property while still
   * resuming the previous step's session would otherwise `--resume` a session
   * the retained TUI still has open, which every harness rejects or corrupts.
   * The dispatching integration asks for this immediately before it spawns
   * (`CliIntegration.retireConflictingSiblingPty`), so the kill is ordered
   * before the takeover rather than racing it.
   *
   * The tab goes with the process: the incoming terminal continues that very
   * conversation, so leaving the dead one behind shows the same session twice.
   */
  private async releaseConflictingAiSession(
    aiSessionId: string,
    requester: HarnessIntegration
  ): Promise<void> {
    const visited = new Set<HarnessIntegration>();
    for (const integration of this.getLivePtyIntegrationCandidates()) {
      if (integration === requester || visited.has(integration)) {
        continue;
      }
      visited.add(integration);
      if (!integration.ownsLiveAiSession(aiSessionId)) {
        continue;
      }

      const ptySessionId = await integration.releaseLiveAiSession(aiSessionId);
      Log.info(
        `[inst:${this.id.slice(0, 8)}] Retired terminal ${ptySessionId?.slice(0, 8) ?? "(none)"} — its AI session ${aiSessionId} is being resumed by a new process`
      );
      if (ptySessionId) {
        getPtyProcessManager()?.forgetTab(ptySessionId);
        ptyPostMessage(buildTerminalRemovedMessage(this.id, ptySessionId));
      }
    }
  }

  /** Send a steer message directly to a live AI-CLI PTY or headless session. */
  async sendSteerMessage(sessionId: string, text: string): Promise<void> {
    const session = getPtyProcessManager()?.getSession(sessionId);
    let integration: HarnessIntegration | undefined;
    if (session) {
      if (
        session.workflowId !== this.id ||
        session.kind !== SESSION_KINDS.AI_CLI ||
        session.status !== TERMINAL_SESSION_STATUS.RUNNING
      ) {
        throw new Error(
          "That harness session has ended. The steer message was not sent."
        );
      }
      integration = this.findIntegrationForPtySession(sessionId);
    } else {
      integration = this.findIntegrationForHeadlessControlSession(sessionId);
    }

    if (!integration) {
      if (!session) {
        throw new Error(
          "That harness session has ended. The steer message was not sent."
        );
      }
      throw new Error("No live harness session for this workflow.");
    }

    const sent = await integration.sendSteerMessage(text, sessionId);
    if (!sent) {
      throw new Error(
        "That harness session has ended. The steer message was not sent."
      );
    }
  }

  async interruptHeadlessTurn(sessionId: string): Promise<void> {
    const integration =
      this.findIntegrationForHeadlessControlSession(sessionId);
    if (!integration) {
      throw new Error(
        "That headless turn has ended. The interrupt was not sent."
      );
    }

    const interrupted = await integration.interruptHeadlessTurn(sessionId);
    if (interrupted) return;

    if (integration.getHeadlessControlSessionId() !== sessionId) {
      throw new Error(
        "That headless turn has ended. The interrupt was not sent."
      );
    }
    throw new Error(
      "This headless harness session does not support turn interruption."
    );
  }

  respondToHeadlessApproval(
    controlSessionId: string,
    approvalId: string,
    decision: ApprovalDecision,
    message?: string
  ): boolean {
    return this.headlessApprovalPolicyService.respond(
      controlSessionId,
      approvalId,
      decision,
      message
    );
  }

  replayPendingHeadlessApprovals(
    send: (message: HeadlessApprovalRequestMessage) => void
  ): void {
    this.headlessApprovalPolicyService.replayPendingRequests(send);
  }

  /**
   * Re-announce every open headless steer target. A dashboard that connects or
   * reloads mid-step starts with an empty target list, and the channel only
   * publishes on open and close, so without this the step cannot be steered
   * from that client until its next turn opens a new channel.
   */
  replayOpenHeadlessControlTargets(
    send: (message: HeadlessControlTargetMessage) => void
  ): void {
    const seen = new Set<HarnessIntegration>();
    for (const integration of this.getLivePtyIntegrationCandidates()) {
      if (seen.has(integration)) continue;
      seen.add(integration);
      const target = integration.getOpenHeadlessControlTarget();
      if (target) {
        send({ ...target, workflowId: this.id });
      }
    }
  }

  private createIntegrationForMode(
    harnessOverride?: HarnessId,
    target?: WorkflowAttemptTarget,
    resolvedProperties?: ResolvedProperties,
    resumeAiSessionId?: string
  ): HarnessIntegration {
    const harness =
      resolvedProperties?.harness ??
      harnessOverride ??
      ConfigurationUtils.getIntegrationMode();
    const targetKey = target
      ? this.getExecutionTargetRunKey(target)
      : undefined;

    if (targetKey) {
      const targetCached = this.targetExecutionIntegrations.get(targetKey);
      if (targetCached) {
        return targetCached;
      }

      if (harnessOverride) {
        Log.info(
          `[WorkflowInstance] Using harness override: ${harnessOverride}`
        );
      }
      const targetIntegration = this.createExecutionIntegration(harness);
      this.targetExecutionIntegrations.set(targetKey, targetIntegration);
      return targetIntegration;
    }

    // Calls made before the executor has resolved a prompt (notably the initial
    // setup integration) cannot identify a compatible cache entry safely. Keep
    // that integration provisional; prompt selection below resolves the exact
    // spawn-identity key before it is used for a prompt.
    if (!resolvedProperties) {
      return this.createUnkeyedExecutionIntegration(harness);
    }

    const integrationKey = this.getSequentialIntegrationKey(resolvedProperties);

    if (resumeAiSessionId !== undefined) {
      const owner = this.reclaimSupersededConversation(
        integrationKey,
        resumeAiSessionId
      );
      if (owner) {
        return owner;
      }
    }

    // A fresh-session prompt must never reuse an existing integration, even
    // when its other spawn-time properties happen to match a previous prompt.
    // It does, however, become the conversation that spawn identity now names:
    // the next compatible prompt auto-resumes the session this one is about to
    // create, so it has to select this integration rather than the superseded
    // one still holding the older session. A prompt resuming a session nothing
    // holds is the same case when the identity's integration keeps a reusable
    // terminal for another conversation: restarting there would kill that
    // unrelated terminal, so it is superseded instead.
    if (
      !resolvedProperties.resumeSession ||
      (resumeAiSessionId !== undefined &&
        this.spawnIdentityHoldsAnotherConversation(
          integrationKey,
          resumeAiSessionId
        ))
    ) {
      const fresh = this.createExecutionIntegration(harness);
      this.claimSpawnIdentityKey(integrationKey, fresh);
      return fresh;
    }

    // If a live integration from the previous run is waiting in liveReusableIntegrations,
    // promote it into executionIntegrations immediately — before checking the cache or
    // creating a new instance. This ensures the live one wins even when
    // executeLoadedPromptFile calls createIntegrationForMode() before startWorkflowExecution
    // has a chance to run its own restore loop.
    const live = this.liveReusableIntegrations.get(integrationKey);
    if (live) {
      this.liveReusableIntegrations.delete(integrationKey);
      if (this.reviveRetainedIntegration(live)) {
        this.executionIntegrations.set(integrationKey, live);
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Reusing live reusable integration (key=${integrationKey}) from previous run`
        );
        return live;
      }
    }

    const cached = this.executionIntegrations.get(integrationKey);
    if (cached) {
      cached.setSourceDefinitionPath(this.sourceDefinitionPath);
      Log.debug(
        `[WorkflowInstance] Reusing cached integration for key: ${integrationKey}`
      );
      return cached;
    }
    if (harnessOverride) {
      Log.info(`[WorkflowInstance] Using harness override: ${harnessOverride}`);
    }
    const integration = this.createExecutionIntegration(harness);
    this.executionIntegrations.set(integrationKey, integration);
    return integration;
  }

  /**
   * Make `integration` the conversation `integrationKey` names, demoting
   * whatever held that key. The superseded integration keeps its terminal —
   * nothing about it conflicts with the new process — and moves to a
   * superseded key of the same spawn identity, so it is retained across
   * passes like any other and a later prompt resuming its session can still
   * reach it (`reclaimSupersededConversation`).
   */
  private claimSpawnIdentityKey(
    integrationKey: string,
    integration: HarnessIntegration
  ): void {
    for (const registry of [
      this.executionIntegrations,
      this.liveReusableIntegrations,
    ]) {
      const superseded = registry.get(integrationKey);
      if (!superseded || superseded === integration) {
        continue;
      }
      const supersededKey = `${integrationKey}${WorkflowInstance.SUPERSEDED_KEY_SEPARATOR}${++this.supersededKeySequence}`;
      registry.delete(integrationKey);
      registry.set(supersededKey, superseded);
      Log.info(
        `[inst:${this.id.slice(0, 8)}] Superseded integration for key ${integrationKey}; its terminal stays open as ${supersededKey}`
      );
    }
    this.executionIntegrations.set(integrationKey, integration);
  }

  /**
   * A resuming prompt continues whichever integration still holds its AI
   * session. When that is a conversation a fresh-session prompt displaced from
   * this spawn identity, promote it back to the identity's key so its running
   * terminal is reused instead of being killed and replaced by a `--resume`
   * of the same session in a new tab.
   */
  private reclaimSupersededConversation(
    integrationKey: string,
    aiSessionId: string
  ): HarnessIntegration | undefined {
    const supersededPrefix = `${integrationKey}${WorkflowInstance.SUPERSEDED_KEY_SEPARATOR}`;
    for (const registry of [
      this.executionIntegrations,
      this.liveReusableIntegrations,
    ]) {
      for (const [key, candidate] of registry) {
        if (
          !key.startsWith(supersededPrefix) ||
          !candidate.ownsLiveAiSession(aiSessionId)
        ) {
          continue;
        }
        registry.delete(key);
        if (
          registry === this.liveReusableIntegrations &&
          !this.reviveRetainedIntegration(candidate)
        ) {
          return undefined;
        }
        candidate.setSourceDefinitionPath(this.sourceDefinitionPath);
        this.claimSpawnIdentityKey(integrationKey, candidate);
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Reclaimed superseded integration ${key} — it still holds AI session ${aiSessionId}`
        );
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * Does the integration `integrationKey` names keep a reusable terminal for a
   * conversation other than `aiSessionId`? Gated on reuse: without it the
   * terminal could never take another prompt, so there is nothing to preserve.
   */
  private spawnIdentityHoldsAnotherConversation(
    integrationKey: string,
    aiSessionId: string
  ): boolean {
    const holder =
      this.executionIntegrations.get(integrationKey) ??
      this.liveReusableIntegrations.get(integrationKey);
    return (
      holder !== undefined &&
      holder.canReuseRunningTerminal() &&
      !holder.ownsLiveAiSession(aiSessionId)
    );
  }

  /**
   * Prepare an integration taken out of `liveReusableIntegrations` for this
   * pass, or retire it when it belongs to another execution workspace.
   */
  private reviveRetainedIntegration(live: HarnessIntegration): boolean {
    if (!this.canReuseExecutionIntegration(live)) {
      void this.cleanupRetainedIntegrationArtifacts(live);
      live.closeTerminalGracefully(TERMINAL_END_REASONS.SUPERSEDED);
      live.dispose();
      return false;
    }
    live.resetForNewRun();
    live.setSourceDefinitionPath(this.sourceDefinitionPath);
    return true;
  }

  /** Drop `integration` from `liveReusableIntegrations` under whatever key it holds. */
  private forgetLiveReusableIntegration(integration: HarnessIntegration): void {
    for (const [key, retained] of this.liveReusableIntegrations) {
      if (retained === integration) {
        this.liveReusableIntegrations.delete(key);
      }
    }
  }

  private getSequentialIntegrationKey(
    resolvedProperties: ResolvedProperties
  ): string {
    return `${resolvedProperties.harness}::${spawnIdentityHash(
      resolvedProperties
    )}`;
  }

  private createUnkeyedExecutionIntegration(
    harness: HarnessId
  ): HarnessIntegration {
    const integration = this.createExecutionIntegration(harness);
    this.unkeyedExecutionIntegrations.add(integration);
    return integration;
  }

  /** Build a configured execution integration without registering it anywhere. */
  private createExecutionIntegration(harness: HarnessId): HarnessIntegration {
    const integration = this.integrationFactory.createForExecution(
      harness,
      this.executionWorkspace
    );
    this.configureExecutionIntegration(integration);
    return integration;
  }

  private async getHarnessReadinessError(
    harnessId: HarnessId
  ): Promise<string | undefined> {
    const integration = this.getDetectorIntegration(harnessId);
    let status = integration.getDetailedStatus();
    if (status.initializationStatus === HarnessStatus.Initializing) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          subscription.dispose();
          clearTimeout(timer);
          resolve();
        };
        const subscription = integration.onDidChangeStatus(settle);
        const timer = setTimeout(settle, 35_000);
      });
      status = integration.getDetailedStatus();
    }
    return status.initializationStatus === HarnessStatus.Ready
      ? undefined
      : status.message || "Harness is unavailable";
  }

  private configureExecutionIntegration(integration: HarnessIntegration): void {
    integration.setWorkflowName(this.workflowName || undefined);
    integration.setSourceDefinitionPath(this.sourceDefinitionPath);
    integration.onStreamingEvents((events) =>
      this._streamingEventsEmitter.fire(events)
    );
    integration.onHeadlessControlTarget((target) =>
      this.dashboardSink?.updateHeadlessControlTarget?.(target)
    );
    integration.onStreamingChunk((chunk) =>
      this._streamingChunkEmitter.fire(chunk)
    );
    integration.onResponseComplete(() =>
      this._responseCompleteEmitter.fire(undefined)
    );
    integration.onHookArtifact((artifact) => this.handleHookArtifact(artifact));
    integration.onNotificationEvent((event) =>
      this.dashboardSink?.notifyNotificationEvent?.(event)
    );
    // Wired once at creation (not per-run) so `SessionActivityWatcher` activity
    // captured between step completions — not just after the whole workflow
    // finishes — reaches the dashboard/history. The integration instance
    // persists across runs when parked in `liveReusableIntegrations`, so this
    // subscription persists with it.
    integration.onSessionActivityResumed((payload) => {
      void this.handleSessionActivityResumed(
        payload.events,
        integration,
        integration.getActivitySessionId()
      );
    });
  }

  private async configureExecutionWorkspace(
    executionWorkspace: ExecutionWorkspace
  ): Promise<void> {
    const identity = getExecutionWorkspaceIdentity(executionWorkspace);
    if (identity === this.executionWorkspaceIdentity) return;

    this.endConditionEvaluator.dispose();
    this.executionWorkspace = executionWorkspace;
    this.executionWorkspaceIdentity = identity;
    this.endConditionEvaluator = new EndConditionEvaluator(
      this.platform,
      executionWorkspace
    );
    this.endConditionHandler = new EndConditionHandler(
      this.endConditionEvaluator,
      this.promptQueue,
      this.statusMessageReporter,
      this.userFeedbackSink
    );
    this.workflowExecutor = new WorkflowExecutor(
      this.promptQueue,
      this.endConditionHandler,
      this.endConditionEvaluator,
      this.platform,
      this.userFeedbackSink,
      undefined,
      this.dashboardHostActions
    );
  }

  /**
   * The step this execution runs first, mirroring the executor's choice: the
   * pending queue step, or the final step when the queue is drained. Run-level
   * worktree setup output is filed under it so the output pane shows it where
   * the run started. Filing it under queue step 0 when the queue is empty put
   * it in a step the final step queues later, which then sorted above the
   * final step's own output.
   */
  private getFirstExecutionTarget(): OutputExecutionTarget {
    if (
      this.promptQueue.hasNext() ||
      !this.promptQueue.getWorkflowFile().finalStep
    ) {
      return {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: this.promptQueue.getState().currentIndex,
      };
    }
    return {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: this.promptQueue.getFinalStepRuntime()?.loopCount ?? 0,
    };
  }

  private createWorktreeSetupRunner(
    historyFilePath: string
  ): WorktreeSetupRunner {
    return {
      run: async (args) => {
        const target = this.getFirstExecutionTarget();
        const processRunner = this.integrationFactory.createScriptProcessRunner(
          args.executionRoot
        );
        this.activeWorktreeSetupRunner = processRunner;
        const reporter = new ScriptExecutionReporter(
          this.endConditionEvaluator
        );
        let processResult: ScriptProcessResult | undefined;
        try {
          await reporter.report({
            context: {
              executionWorkspace: {
                ...this.executionWorkspace,
                executionRoot: args.executionRoot,
              },
              workspaceFolderPath: args.executionRoot,
              historyFilePath,
              dashboardProvider: this.dashboardSink,
              outputHistoryManager: this.outputHistoryManager,
              getDefinitionRevisionContext: () =>
                this.getDefinitionRevisionContext(),
              onScriptOutput: (target, output) =>
                this._targetedScriptOutputEmitter.fire({ target, output }),
              onScriptCompletedOutput: (target, output) =>
                this._targetedScriptOutputEmitter.fire({ target, output }),
            } satisfies ScriptExecutionReporterContext,
            source: SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP,
            properties: resolveReportedScriptProperties({
              script: args.command,
              compareSource: COMPARE_SOURCES.EXIT_CODE,
            }),
            phase: EXECUTION_PHASES.WORKTREE_SETUP,
            target,
            signedStepIndex: getSignedStepIndex(target),
            runIndex: 0,
            attemptIndex: args.attemptIndex,
            timestampMs: Date.now(),
            onPass: CONDITION_ACTIONS.CONTINUE,
            onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
            actionForErrored: CONDITION_ACTIONS.STOP_WORKFLOW,
            vars: args.vars,
            evaluate: async (onOutput): Promise<EvaluationResult> => {
              const startedAt = Date.now();
              const invocation = resolveScriptInvocation(args.command);
              // A cancel before the process exists kills nothing, so a stop
              // that already arrived (e.g. during `git worktree add`) has to
              // be honored here instead of spawning the setup anyway.
              processResult = this.isStopRequestedDuringStartup()
                ? {
                    success: false,
                    result: "",
                    stdout: "",
                    stderr: "",
                    error: "Worktree setup cancelled: workflow stopped",
                    cancelled: true,
                    errored: false,
                  }
                : await processRunner.run({
                    cwd: args.executionRoot,
                    timeout: args.timeoutMs,
                    argv: invocation.argv,
                    vars: args.vars,
                    onOutput,
                    windowsVerbatimArguments:
                      invocation.windowsVerbatimArguments,
                  });
              const comparison =
                await this.endConditionEvaluator.evaluateResult(
                  {
                    result: processResult.result,
                    stdout: processResult.stdout,
                    stderr: processResult.stderr,
                    exitCode: processResult.exitCode,
                    success: processResult.success,
                  },
                  { compareSource: COMPARE_SOURCES.EXIT_CODE }
                );
              return {
                ...comparison,
                errored: processResult.errored ?? false,
                stdout: comparison.stdout,
                stderr: comparison.stderr,
                result: comparison.result,
                error: processResult.error,
                timeout: processResult.timeout,
                cancelled: processResult.cancelled,
                duration: Date.now() - startedAt,
                exitCode: processResult.exitCode,
              };
            },
          });
          if (!processResult) {
            throw new Error("Worktree setup did not produce a process result");
          }
          return processResult;
        } finally {
          if (this.activeWorktreeSetupRunner === processRunner) {
            this.activeWorktreeSetupRunner = undefined;
          }
          processRunner.dispose();
        }
      },
    };
  }

  private async getNextWorktreeSetupAttemptIndex(
    historyFilePath: string
  ): Promise<number> {
    if (!historyFilePath) {
      return 0;
    }
    try {
      return await this.outputHistoryManager.findNextAttemptIndexForPhase(
        historyFilePath,
        EXECUTION_PHASES.WORKTREE_SETUP
      );
    } catch (error) {
      Log.warn(
        `[inst:${this.id.slice(0, 8)}] Failed to read prior worktree setup attempts:`,
        error
      );
      return 0;
    }
  }

  /**
   * Turns a caught execution-start error into the text shown to the user via
   * notifyUserFeedback/updateStatusMessage. Only ExecutionLeaseConflictError
   * gets special handling — everything else keeps its plain message.
   */
  private async describeExecutionFailure(error: unknown): Promise<string> {
    if (error instanceof ExecutionLeaseConflictError) {
      return this.describeLeaseConflict(error);
    }
    return new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).describeExecutionFailure(error);
  }

  /**
   * A lease conflict is common and actionable — unlike most execution
   * errors, the fix is simply "wait for or stop the other run" — so it gets
   * a message naming the worktree and the owning workflow instead of
   * ExecutionRootLeaseManager's technical detail (workflowKey/runRef/PID).
   * ExecutionRootLeaseManager itself stays generic (shared-native leases
   * have no worktree at all), so this enrichment happens here rather than
   * there.
   */
  private async describeLeaseConflict(
    error: ExecutionLeaseConflictError
  ): Promise<string> {
    return new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).describeLeaseConflict(error);
  }

  private async prepareExecutionWorktree(
    historyFilePath: string
  ): Promise<void> {
    const config = this.worktreeResolution.config;
    if (!config) {
      if (
        this.inheritedParentExecution &&
        (this.loadedParentRun || this.directChildContinuation)
      ) {
        return;
      }
      await this.abandonActiveWorktree();
      await this.configureExecutionWorkspace(this.defaultExecutionWorkspace);
      return;
    }
    if (this.activeWorktree && this.executionLease) {
      await this.configureExecutionWorkspace(
        this.activeWorktree.executionWorkspace
      );
      return;
    }

    const workspaceCheckoutRoot = this.getStateRoot();
    // D4b: a sub-workflow child's worktree branches from, and merges into,
    // its parent's execution checkout. History stays under the state root.
    const parentCheckoutRoot = this.loadedParentRun
      ? this.inheritedParentExecution?.executionCheckoutRoot
      : undefined;
    const sourceCheckoutRoot = parentCheckoutRoot ?? workspaceCheckoutRoot;
    const runAddress = this.getRunAddress();
    if (!sourceCheckoutRoot || !runAddress) {
      throw new Error(
        "Named worktree execution requires a promoted workflow run and Git workspace."
      );
    }
    // A child run records its worktree under its execution identity (the
    // root's key and a ref derived from its child path).
    const runIdentity = WorkflowPaths.runExecutionIdentity(runAddress);

    const setupAttemptIndex = config.setup?.trim()
      ? await this.getNextWorktreeSetupAttemptIndex(historyFilePath)
      : 0;
    const sharedOptions = {
      sourceCheckoutRoot,
      ...(parentCheckoutRoot && workspaceCheckoutRoot
        ? { workspaceCheckoutRoot }
        : {}),
      base: config.base,
      stateRoot: this.executionWorkspace.stateRoot,
      workspaceRoots: this.platform.getWorkspaceRoots(),
      namedWorkspaceRoots: this.platform.getNamedWorkspaceRoots(),
      approvedExternalRoots: getCurrentApprovedExternalRoots(
        this.platform,
        this.executionWorkspace
      ),
      workflowKey: runIdentity.workflowKey,
      runRef: runIdentity.runRef,
      runner: isCli() ? RUNNER_IDS.CLI : RUNNER_IDS.VSCODE,
      instanceId: this.id,
      worktree: this.worktreeResolution,
      setup: config.setup,
      vars: this.promptQueue.getWorkflowFile().vars,
      setupAttemptIndex,
      worktreeSetupRunner: this.createWorktreeSetupRunner(historyFilePath),
      reportUnresolvedVariables: (placeholders: readonly string[]) =>
        this.reportUnresolvedWorktreeVariables(
          placeholders,
          SettingsPropertyResolver.resolveHarnessValue(
            undefined,
            this.promptQueue.getWorkflowFile().harness
          )
        ),
    } as const;
    const info =
      config.mode === WORKTREE_MODES.MANAGED
        ? await this.worktreeManager.ensureManagedWorktree({
            ...sharedOptions,
            workflowName:
              this.promptQueue.getState().workflowName || this.workflowName,
            ...(runAddress.child ? { childPath: runAddress.child } : {}),
            targetBranch: undefined,
            delegationChain: this.loadedDelegationChain,
          })
        : config.branch
          ? await this.worktreeManager.resolveNamedWorktree({
              ...sharedOptions,
              branchName: config.branch,
              ...(config.directory !== undefined
                ? { directory: config.directory }
                : {}),
            })
          : (() => {
              throw new Error("Named worktree execution requires a branch.");
            })();
    if (this.activeWorktree) {
      this.worktreeManager.releaseRuntimeTrust(this.activeWorktree);
    }
    this.activeWorktree = info;
    this.activeWorktreeSettlement = managedWorktreeSettlement(config);
    this.executionLease = info.lease;
    await this.configureExecutionWorkspace(info.executionWorkspace);
  }

  /**
   * Settle and release a worktree this run was using before it was resumed
   * onto no worktree — e.g. paused mid-run, then the workflow's worktree
   * config was edited to "none" before resuming. The normal
   * terminal-completion cleanup in `startWorkflowExecution`'s `finally`
   * never runs for this transition (the run isn't ending), so this is the
   * only place that settles it; without it, `activeWorktree` would linger
   * stale for the rest of the run, still reporting a worktree this run no
   * longer executes in.
   */
  private async abandonActiveWorktree(): Promise<void> {
    const worktree = this.activeWorktree;
    if (!worktree) return;
    const settlement = this.activeWorktreeSettlement;
    this.activeWorktree = undefined;
    this.activeWorktreeSettlement = undefined;

    // Any PTY retained across the pause for reuse belongs to the worktree
    // being abandoned and cannot follow execution to the new workspace —
    // settlement below must not race a still-live process in that directory.
    for (const liveIntegration of this.liveReusableIntegrations.values()) {
      await this.cleanupRetainedIntegrationArtifacts(liveIntegration);
      liveIntegration.closeTerminalGracefully(
        TERMINAL_END_REASONS.WORKTREE_RELEASED
      );
      liveIntegration.dispose();
    }
    this.liveReusableIntegrations.clear();

    this.worktreeManager.releaseRuntimeTrust(worktree);

    if (worktree.mode === WORKTREE_MODES.MANAGED) {
      try {
        await this.settleManagedWorktree(
          worktree,
          { artifactsClean: true },
          settlement
        );
      } catch (error) {
        Log.error(
          `[inst:${this.id.slice(0, 8)}] Failed to settle abandoned managed worktree:`,
          error
        );
        await worktree.lease?.release().catch(() => undefined);
      }
      this.executionLease = undefined;
    } else if (this.executionLease) {
      const lease = this.executionLease;
      this.executionLease = undefined;
      await lease
        .release()
        .catch((err) =>
          Log.warn(
            `[inst:${this.id.slice(0, 8)}] Failed to release abandoned worktree lease:`,
            err
          )
        );
    }
  }

  /**
   * Stop exactly one live descendant, named by its path relative to this
   * instance's run (a targeted stop request, or a child view's Stop). The
   * first entry names a step's child here; the rest is handed down to it.
   * A path naming nothing live is a no-op: the child already settled.
   */
  async stopChild(childPath: ChildRunPath): Promise<boolean> {
    const [head, ...rest] = childPath;
    const own = this.getRunAddress();
    if (!head || !own) return false;
    const wanted = WorkflowPaths.childAddressOf(own, [
      ...(own.child ?? []),
      head,
    ]);
    for (const resource of [...this.activeTargetResources.values()]) {
      const control = resource.subWorkflow;
      if (!control) continue;
      if (!control.address) {
        // The step is still loading its child or preparing its worktree, so
        // there is no handle to match yet. Match it by the segment it will
        // launch under and latch the stop on its relay: the relay replays it
        // once the handle binds. Nothing exists below a launching child.
        if (
          rest.length ||
          this.segmentOfTarget(resource.target) !== head.segment
        )
          continue;
        const runtime = (
          resource.target.kind === FINAL_STEP_PHASES.FINAL_STEP
            ? this.promptQueue.getWorkflowFile().finalStep?._runtime
            : this.promptQueue.getState().steps[resource.target.stepIndex]
                ?._runtime
        ) as SubWorkflowRuntimeMetadata | undefined;
        const recorded =
          resource.target.kind === FINAL_STEP_PHASES.FINAL_STEP
            ? runtime?.childRunsByPass?.[resource.target.loopIndex + 1]
            : runtime?.childRun;
        // Only a stop older than the recorded attempt is stale. One naming
        // the recorded attempt may be for the attempt this step is about to
        // resume (a completed record is reattached and ignores the latch).
        if (recorded && head.attempt < recorded.attempt) continue;
        await forwardSubWorkflowControl(control, "stop", "WorkflowInstance");
        return true;
      }
      if (!WorkflowPaths.isSameRunAddress(control.address, wanted)) continue;
      if (rest.length) return (await control.stopChild?.(rest)) ?? false;
      await forwardSubWorkflowControl(control, "stop", "WorkflowInstance");
      return true;
    }
    return false;
  }

  /** The child run segment a sub-workflow step at `target` publishes under. */
  private segmentOfTarget(target: WorkflowAttemptTarget): string | undefined {
    try {
      if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        return formatChildRunSegment(
          STEP_KEY_FORMAT.FINAL_STEP,
          target.loopIndex + 1
        );
      }
      const stepId =
        this.promptQueue.getState().steps[target.stepIndex]?._runtime?.stepId;
      return stepId ? formatChildRunSegment(stepId) : undefined;
    } catch {
      return undefined;
    }
  }

  private async ensureRunnerLock(workingFilePath?: string): Promise<void> {
    return this.runnerLockCoordinator.ensureRunnerLock(workingFilePath);
  }

  private stopStopRequestPolling(): void {
    this.runnerLockCoordinator.stopStopRequestPolling();
  }

  private async releaseRunnerLock(): Promise<void> {
    return this.runnerLockCoordinator.releaseRunnerLock();
  }

  private startRunnerLockHeartbeat(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): void {
    this.runnerLockCoordinator.startHeartbeat(workspaceRoot, workflowKey);
  }

  private stopRunnerLockHeartbeat(): void {
    this.runnerLockCoordinator.stopHeartbeat();
  }

  private async startWorkflowExecution(
    integration?: HarnessIntegration,
    historyFilePath = this.resolveHistoryFilePath(),
    workingFilePath?: string,
    targetRunIndices?: Map<string, number>
  ): Promise<void> {
    await new WorkflowStartupPipeline(
      this.createWorkflowStartupPipelinePort()
    ).startWorkflowExecution(
      integration,
      historyFilePath,
      workingFilePath,
      targetRunIndices
    );
  }

  private async restoreRetainedExecutionIntegrations(): Promise<void> {
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] startWorkflowExecution: retained same-run integrations available=${this.liveReusableIntegrations.size}`
    );
    for (const [integrationKey, liveIntegration] of this
      .liveReusableIntegrations) {
      if (!this.canReuseExecutionIntegration(liveIntegration)) {
        this.liveReusableIntegrations.delete(integrationKey);
        await this.cleanupRetainedIntegrationArtifacts(liveIntegration);
        liveIntegration.closeTerminalGracefully(
          TERMINAL_END_REASONS.SUPERSEDED
        );
        liveIntegration.dispose();
        continue;
      }
      liveIntegration.resetForNewRun();
      this.executionIntegrations.set(integrationKey, liveIntegration);
      Log.info(
        `[inst:${this.id.slice(0, 8)}] Restored live reusable integration (key=${integrationKey}) at workflow start`
      );
    }
    this.liveReusableIntegrations.clear();
  }

  private async settleWorkflowExecution(options: {
    historyFilePath: string;
    workingFilePath: string | undefined;
  }): Promise<void> {
    this.runStartView = undefined;
    const status = this.workflowRuntime.status;
    // A Continue pressed once the executor confirmed its pause has already
    // made the run RUNNING, but the execution still ended on that pause,
    // and the Continue (waiting for this settlement) carries on in its
    // worktree: settle it as paused. A CANCELLING run is ending and settles
    // here (a stop pressed after that Continue while the execution was
    // live requested it; one that fell back to the cancellation path after
    // the unwind cap settles nothing itself), as does an ended one.
    const paused =
      status === EXECUTION_STATES.PAUSED ||
      status === EXECUTION_STATES.PAUSING ||
      (status === EXECUTION_STATES.RUNNING &&
        this.workflowExecutor.endedOnPause());
    // Settlement always finishes: `finishExecutionHistory` is what clears
    // `startPending` and resolves `whenExecutionSettled`, which a stop of a
    // paused run, every later stop joining it, and a Continue all wait on.
    // A throw here is the cleanup's own failure, not the run's: it is
    // logged and reported, and never replaces the execution's own error
    // (this runs in the startup pipeline's `finally`), nor fails a run
    // whose outcome is already recorded.
    try {
      const cancelled = this.workflowRuntime.stopped;
      const reservation = this.resolveRunEndReservation(paused);
      const integrationCleanup = await this.settleExecutionIntegrations(
        options,
        reservation.preserveWorktreeReservation,
        reservation.terminalWorktreeRun,
        this.executionWorkspace.stateRoot
      );
      await this.settleRunEndReservations(
        options,
        reservation,
        integrationCleanup,
        cancelled
      );
    } catch (error) {
      Log.error(
        `[inst:${this.id.slice(0, 8)}] Settling the execution failed:`,
        error
      );
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.WARNING,
        `ctrlyoke: Cleaning up after the run failed: ${getErrorMessage(error)}`,
        undefined,
        error
      );
    } finally {
      await this.finishExecutionHistory(options.historyFilePath);
    }
  }

  /**
   * Run one settlement action whose throw must not stop the rest of the
   * settlement (one integration's dispose must not leave the others, the
   * worktree and the runner lock unsettled). Returns whether it succeeded.
   */
  private trySettlementAction(
    description: string,
    action: () => void
  ): boolean {
    try {
      action();
      return true;
    } catch (error) {
      Log.error(
        `[inst:${this.id.slice(0, 8)}] ${description} failed during settlement:`,
        error
      );
      return false;
    }
  }

  /**
   * What the end of an execution does with its worktree reservation. A
   * paused run keeps it for Continue; a named worktree keeps it while a
   * reusable terminal (parked by this execution, or retained across its
   * pause) still runs in it; any other run with a worktree settles it.
   */
  private resolveRunEndReservation(paused: boolean): RunEndReservation {
    const pausedWorktreeReservation =
      paused && Boolean(this.executionWorkspace.worktree);
    const namedWorktreeReuseRetention =
      !paused &&
      this.activeWorktree?.mode === WORKTREE_MODES.NAMED &&
      ConfigurationUtils.isReuseRunningTerminalEnabled() &&
      [
        ...this.executionIntegrations.values(),
        ...this.liveReusableIntegrations.values(),
      ].some((integration) => integration.canReuseRunningTerminal());
    const preserveWorktreeReservation =
      pausedWorktreeReservation ||
      namedWorktreeReuseRetention ||
      (paused &&
        isCli() &&
        this.workflowRuntime.getSnapshot().pauseReason?.resumeAt !== undefined);
    const terminalWorktreeRun =
      !preserveWorktreeReservation && Boolean(this.activeWorktree);
    return {
      preserveWorktreeReservation,
      terminalWorktreeRun,
      managedTerminalRun:
        terminalWorktreeRun &&
        this.activeWorktree?.mode === WORKTREE_MODES.MANAGED,
    };
  }

  /**
   * The terminal half of a run's end, once its execution integrations are
   * settled: retained terminals, the worktree (merged per its config through
   * `settleManagedWorktree`), then the lease, heartbeat and runner lock.
   * Execution settlement reaches it when the run ends; `stopIdlePausedRun`
   * when a stop ends a run whose pause had kept them. `cleanup` is the
   * strict artifact cleanup of the execution integrations settled just
   * before (`settleExecutionIntegrations`); a stopped pause has none left,
   * and the integrations its pause parked are cleaned strictly in
   * `settleRetainedIntegrations`, whose result decides the landing.
   */
  private async settleRunEndReservations(
    options: { workingFilePath: string | undefined },
    reservation: RunEndReservation,
    cleanup: StrictArtifactCleanup = {
      strictArtifactCleanupSucceeded: true,
      strictArtifactCleanupMessage: undefined,
    },
    cancelled = false
  ): Promise<void> {
    // Only a started run reaches settlement, and a run needs a state root.
    const workspaceRoot = this.executionWorkspace.stateRoot;
    const retainedCleanup = await this.settleRetainedIntegrations(
      options,
      reservation.terminalWorktreeRun,
      workspaceRoot,
      cleanup
    );
    await this.settleActiveExecutionWorktree(
      reservation.terminalWorktreeRun,
      reservation.managedTerminalRun,
      retainedCleanup.strictArtifactCleanupSucceeded,
      retainedCleanup.strictArtifactCleanupMessage,
      cancelled
    );
    await this.releaseExecutionReservations(
      reservation.preserveWorktreeReservation,
      reservation.managedTerminalRun
    );
  }

  private async settleExecutionIntegrations(
    options: { historyFilePath: string; workingFilePath: string | undefined },
    preserveWorktreeReservation: boolean,
    terminalWorktreeRun: boolean,
    workspaceRoot: string
  ): Promise<StrictArtifactCleanup> {
    let cleanup: StrictArtifactCleanup = {
      strictArtifactCleanupSucceeded: true,
      strictArtifactCleanupMessage: undefined,
    };
    this.lastRunIntegrations = [];
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] startWorkflowExecution finally: executionIntegrations.size=${this.executionIntegrations.size}`
    );
    const executionIntegrationEntries = [
      ...this.executionIntegrations.entries(),
      ...Array.from(
        this.unkeyedExecutionIntegrations,
        (execIntegration, index) =>
          [`unkeyed:${index}`, execIntegration] as const
      ),
    ];
    for (const [harnessKey, execIntegration] of executionIntegrationEntries) {
      try {
        cleanup = await this.settleExecutionIntegration(
          harnessKey,
          execIntegration,
          options,
          preserveWorktreeReservation,
          terminalWorktreeRun,
          workspaceRoot,
          cleanup
        );
      } catch (error) {
        // The rest still settle; a worktree whose integration could not be
        // settled is not proven clean, so it does not land.
        Log.error(
          `[inst:${this.id.slice(0, 8)}] Settling execution integration ${harnessKey} failed:`,
          error
        );
        cleanup = withStrictCleanupFailure(
          cleanup,
          `Settling a harness integration failed: ${getErrorMessage(error)}`
        );
      }
    }
    this.executionIntegrations.clear();
    this.unkeyedExecutionIntegrations.clear();

    for (const targetIntegration of this.targetExecutionIntegrations.values()) {
      const released = this.trySettlementAction(
        "Releasing a target integration",
        () => {
          targetIntegration.closeTerminalGracefully(
            terminalWorktreeRun
              ? TERMINAL_END_REASONS.WORKTREE_RELEASED
              : TERMINAL_END_REASONS.STEP_COMPLETE
          );
          targetIntegration.dispose();
        }
      );
      if (!released && terminalWorktreeRun) {
        cleanup = withStrictCleanupFailure(
          cleanup,
          "A harness integration could not be released."
        );
      }
    }
    this.targetExecutionIntegrations.clear();
    for (const runner of this.targetScriptProcessRunners.values()) {
      this.trySettlementAction("Disposing a script process runner", () =>
        runner.dispose()
      );
    }
    this.targetScriptProcessRunners.clear();
    this.activeTargetResources.clear();

    return cleanup;
  }

  /** Settle one execution integration: park it for reuse, or clean it up. */
  private async settleExecutionIntegration(
    harnessKey: string,
    execIntegration: HarnessIntegration,
    options: { historyFilePath: string; workingFilePath: string | undefined },
    preserveWorktreeReservation: boolean,
    terminalWorktreeRun: boolean,
    workspaceRoot: string,
    cleanup: StrictArtifactCleanup
  ): Promise<StrictArtifactCleanup> {
    const isUnkeyedIntegration =
      this.unkeyedExecutionIntegrations.has(execIntegration);
    const retainIntegration =
      !isUnkeyedIntegration &&
      ((preserveWorktreeReservation &&
        execIntegration.canReuseRunningTerminal()) ||
        (!this.executionWorkspace.worktree &&
          (execIntegration.canReuseRunningTerminal() ||
            execIntegration.shouldPersistForSessionActivity())));
    if (retainIntegration) {
      // Either the PTY is still alive with running-terminal context set (CLI), or the
      // integration wants to stay alive for its own post-completion session
      // watcher (non-PTY harness). Keep it alive for the next run rather
      // than destroying it. Store under the same map key so the restore code
      // can insert it where createIntegrationForMode looks. Register a
      // one-shot exit callback so we dispose it if the terminal is killed
      // between runs (no-op for non-PTY harnesses).
      this.liveReusableIntegrations.set(harnessKey, execIntegration);
      if (
        workspaceRoot &&
        execIntegration.shouldRetainWorkflowArtifactsForReuse()
      ) {
        this.retainedIntegrationArtifactContexts.set(execIntegration, {
          workingFilePath: options.workingFilePath,
          workspaceRoot: execIntegration.getExecutionRoot() ?? workspaceRoot,
        });
      } else {
        await this.cleanupRetainedIntegrationArtifacts(
          execIntegration,
          options.workingFilePath,
          workspaceRoot
        );
      }
      execIntegration.onPtySessionEnded(() => {
        // Look the integration up by identity: a fresh-session prompt may
        // have moved it to a superseded key since it was parked.
        this.forgetLiveReusableIntegration(execIntegration);
        void this.cleanupRetainedIntegrationArtifacts(execIntegration).finally(
          () => {
            execIntegration.dispose();
            void this.releaseNamedWorktreeRetentionAfterPtyExit();
          }
        );
      });
    } else {
      // A worktree-targeted terminal run cannot park a PTY or watcher:
      // cleanup is the barrier that makes the lease safe to release.
      // Dispose first so no background reader can recreate an artifact
      // while provider cleanup is proving the directory clean.
      if (terminalWorktreeRun) {
        execIntegration.closeTerminalGracefully(
          TERMINAL_END_REASONS.WORKTREE_RELEASED
        );
        execIntegration.dispose();
      }
      cleanup = await this.settleIntegrationArtifacts(
        execIntegration,
        options.workingFilePath,
        workspaceRoot,
        terminalWorktreeRun,
        cleanup
      );
      // Normal path: terminal closed or terminal reuse not active — dispose now
      // and save so the next run can close any VS Code terminal tab left open.
      if (!terminalWorktreeRun) {
        this.lastRunIntegrations.push(execIntegration);
        execIntegration.dispose();
      }
    }
    return cleanup;
  }

  private async settleRetainedIntegrations(
    options: { workingFilePath: string | undefined },
    terminalWorktreeRun: boolean,
    workspaceRoot: string,
    cleanup: StrictArtifactCleanup
  ): Promise<StrictArtifactCleanup> {
    // A retained entry can survive an unusual handoff path even when it was
    // not reinserted into executionIntegrations. It is still part of the
    // worktree cleanup barrier and must never outlive the lease. So are the
    // integrations a pause parked in `lastRunIntegrations`: the pause kept
    // the worktree, so it settled them non-terminally (best-effort artifact
    // cleanup, terminal tab left open), and a stop ending that paused run
    // (`stopIdlePausedRun`) settles them here, as the terminal settlement it
    // is: their terminals released with the worktree, and the strict
    // cleanup's result deciding whether the worktree may land.
    if (terminalWorktreeRun) {
      const parked = this.lastRunIntegrations;
      this.lastRunIntegrations = [];
      for (const integration of parked) {
        // Already disposed by the pause; only its terminal is left.
        this.trySettlementAction("Closing a parked terminal", () =>
          integration.closeTerminal(TERMINAL_END_REASONS.WORKTREE_RELEASED)
        );
      }
      for (const retained of this.liveReusableIntegrations.values()) {
        const released = this.trySettlementAction(
          "Releasing a retained integration",
          () => {
            retained.closeTerminalGracefully(
              TERMINAL_END_REASONS.WORKTREE_RELEASED
            );
            retained.dispose();
          }
        );
        if (!released) {
          cleanup = withStrictCleanupFailure(
            cleanup,
            "A retained harness integration could not be released."
          );
        }
      }
      for (const integration of [
        ...parked,
        ...this.liveReusableIntegrations.values(),
      ]) {
        cleanup = await this.settleIntegrationArtifacts(
          integration,
          options.workingFilePath,
          workspaceRoot,
          true,
          cleanup
        );
      }
      this.liveReusableIntegrations.clear();
    }

    return cleanup;
  }

  /**
   * Clean up one settled integration's workflow artifacts in its own
   * execution root (strictly when its worktree is being settled) and fold
   * the result into `cleanup`: a strict failure blocks the landing, with
   * its message joined to any earlier one.
   */
  private async settleIntegrationArtifacts(
    integration: HarnessIntegration,
    workingFilePath: string | undefined,
    workspaceRoot: string,
    strict: boolean,
    cleanup: StrictArtifactCleanup
  ): Promise<StrictArtifactCleanup> {
    let result: { cleaned: boolean; message?: string };
    try {
      result = await this.cleanupIntegrationArtifactsForSettlement(
        integration,
        workingFilePath,
        integration.getExecutionRoot() ?? workspaceRoot,
        strict
      );
    } catch (error) {
      Log.error(
        `[inst:${this.id.slice(0, 8)}] Workflow artifact cleanup failed during settlement:`,
        error
      );
      result = {
        cleaned: false,
        message: `Workflow artifact cleanup failed: ${getErrorMessage(error)}`,
      };
    }
    return result.cleaned
      ? cleanup
      : withStrictCleanupFailure(cleanup, result.message);
  }

  /**
   * The one way this instance settles a managed worktree. Merge and keep
   * come from `settlement`, by default the current worktree config. While
   * it runs, `stop()` aborts `activeWorktreeSettlementAbort`, which ends a
   * wait for the repository-wide mutation lock or a sibling's merge lease
   * (D4d).
   */
  private async settleManagedWorktree(
    worktree: WorktreeInfo,
    cleanup: ManagedWorktreeCleanup,
    settlement: ManagedWorktreeSettlement = managedWorktreeSettlement(
      this.worktreeResolution.config
    )
  ): Promise<WorktreeCompletionResult> {
    const options: Omit<CompleteManagedRunOptions, "signal"> = {
      merge: settlement?.merge === true,
      keep: settlement?.keep === true,
      ...cleanup,
    };
    const abort = new AbortController();
    if (this.stopAwaitingExecutionSettlement) {
      abort.abort();
    }
    this.activeWorktreeSettlementAbort = abort;
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] Settling managed worktree ${worktree.branchName} (merge=${options.merge === true})`
    );
    try {
      return await this.worktreeManager.completeManagedRun(worktree, {
        ...options,
        signal: abort.signal,
      });
    } finally {
      if (this.activeWorktreeSettlementAbort === abort) {
        this.activeWorktreeSettlementAbort = undefined;
      }
    }
  }

  private async settleActiveExecutionWorktree(
    terminalWorktreeRun: boolean,
    managedTerminalRun: boolean,
    strictArtifactCleanupSucceeded: boolean,
    strictArtifactCleanupMessage: string | undefined,
    cancelled: boolean
  ): Promise<void> {
    if (terminalWorktreeRun && this.activeWorktree) {
      const worktree = this.activeWorktree;
      // Runtime trust is only needed while integrations are live. Remove it
      // before the Git landing guard/commit, as required by finalization order.
      this.worktreeManager.releaseRuntimeTrust(worktree);
      if (managedTerminalRun) {
        try {
          await this.settleManagedWorktree(
            worktree,
            {
              artifactsClean: strictArtifactCleanupSucceeded,
              cleanupMessage: strictArtifactCleanupMessage,
            },
            cancelled
              ? {
                  ...managedWorktreeSettlement(this.worktreeResolution.config),
                  merge: false,
                }
              : undefined
          );
        } catch (error) {
          Log.error(
            `[inst:${this.id.slice(0, 8)}] Managed worktree settlement failed:`,
            error
          );
          await worktree.lease?.release().catch(() => undefined);
        }
      }
      if (managedTerminalRun) {
        this.executionLease = undefined;
      }
      this.activeWorktree = undefined;
    }
  }

  private async releaseExecutionReservations(
    preserveWorktreeReservation: boolean,
    managedTerminalRun: boolean
  ): Promise<void> {
    // A worktree lease is released only after every process, watcher,
    // sidecar, and workspace artifact owned by the run is gone. Otherwise a
    // retained integration could still mutate a directory after its lease
    // was handed to another run.
    if (!preserveWorktreeReservation) {
      this.stopRunnerLockHeartbeat();
      this.stopStopRequestPolling();
    }
    if (
      !preserveWorktreeReservation &&
      !managedTerminalRun &&
      this.executionLease
    ) {
      const lease = this.executionLease;
      this.executionLease = undefined;
      await lease
        .release()
        .catch((err) =>
          Log.warn(
            `[inst:${this.id.slice(0, 8)}] startWorkflowExecution: failed to release execution lease:`,
            err
          )
        );
    }
    if (!preserveWorktreeReservation) {
      await this.releaseRunnerLock().catch((err) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] startWorkflowExecution: failed to release lock:`,
          err
        )
      );
    } else {
      // A paused or terminal-retaining child keeps its worktree and lease but
      // is not executing, so it leaves the root's executing list. A resume
      // registers it again (`ensureRunnerLock`).
      await this.runnerLockCoordinator
        .unregisterMembership()
        .catch((err) =>
          Log.warn(
            `[inst:${this.id.slice(0, 8)}] startWorkflowExecution: failed to unregister child run from the tree lock:`,
            err
          )
        );
    }
  }

  private async finishExecutionHistory(historyFilePath: string): Promise<void> {
    try {
      await this.pendingRuntimeTransitionHistoryWrite;

      if (historyFilePath) {
        const runStepCount = this.promptQueue.getProgress().total;
        await this.outputHistoryManager
          .finalizeRun(
            historyFilePath,
            this.getAuthoritativeExecutionState() as Parameters<
              OutputHistoryManager["finalizeRun"]
            >[1],
            runStepCount,
            this.promptQueue.getState().totalExecutionTime
          )
          .catch((err) =>
            Log.warn(
              `[inst:${this.id.slice(0, 8)}] Failed to finalize history run:`,
              err
            )
          );
      }
    } finally {
      // Whatever happened above, the execution has settled: a stop, a
      // Continue and a launcher all wait on this.
      this.releaseActiveRunRedactor?.();
      this.releaseActiveRunRedactor = undefined;
      this.activeRunRedactor = undefined;
      this.startPending = false;
      this.resolveExecutionSettled?.();
      this.resolveExecutionSettled = undefined;
    }
  }
  private async releaseNamedWorktreeRetentionAfterPtyExit(): Promise<void> {
    const executionStillOwnsReservation = this.executionOwnsReservation();
    const worktree = this.activeWorktree;
    const hasReusableTerminalIntegration = Array.from(
      this.liveReusableIntegrations.values()
    ).some((integration) => integration.canReuseRunningTerminal());
    if (
      executionStillOwnsReservation ||
      hasReusableTerminalIntegration ||
      worktree?.mode !== WORKTREE_MODES.NAMED
    ) {
      return;
    }

    this.worktreeManager.releaseRuntimeTrust(worktree);
    this.activeWorktree = undefined;
    if (this.runnerLockCoordinator.ownsLock() || this.executionLease) {
      this.stopRunnerLockHeartbeat();
      this.stopStopRequestPolling();
    }

    const lease = this.executionLease;
    this.executionLease = undefined;
    await lease
      ?.release()
      .catch((error) =>
        Log.warn(
          `[inst:${this.id.slice(0, 8)}] Failed to release retained named-worktree execution lease:`,
          error
        )
      );
    await this.releaseRunnerLock().catch((error) =>
      Log.warn(
        `[inst:${this.id.slice(0, 8)}] Failed to release retained named-worktree runner lock:`,
        error
      )
    );
  }

  private async cleanupRetainedIntegrationArtifacts(
    integration: HarnessIntegration,
    fallbackWorkingFilePath?: string,
    fallbackWorkspaceRoot?: string
  ): Promise<void> {
    const retainedContext =
      this.retainedIntegrationArtifactContexts.get(integration);
    this.retainedIntegrationArtifactContexts.delete(integration);
    const workingFilePath = retainedContext
      ? retainedContext.workingFilePath
      : fallbackWorkingFilePath;
    const workspaceRoot = retainedContext
      ? retainedContext.workspaceRoot
      : fallbackWorkspaceRoot;
    if (!workspaceRoot) return;

    await integration
      .cleanupWorkflowArtifacts(workingFilePath, workspaceRoot)
      .catch((err) =>
        Log.warn(
          "[WorkflowInstance] Failed to clean up workflow artifacts:",
          err
        )
      );
  }

  private async cleanupIntegrationArtifactsForSettlement(
    integration: HarnessIntegration,
    workingFilePath: string | undefined,
    workspaceRoot: string,
    strict: boolean
  ): Promise<{ cleaned: boolean; message?: string }> {
    const retainedContext =
      this.retainedIntegrationArtifactContexts.get(integration);
    this.retainedIntegrationArtifactContexts.delete(integration);
    const effectiveWorkingFilePath = retainedContext
      ? retainedContext.workingFilePath
      : workingFilePath;
    const effectiveWorkspaceRoot = retainedContext
      ? retainedContext.workspaceRoot
      : workspaceRoot;
    if (!strict) {
      await this.cleanupRetainedIntegrationArtifacts(
        integration,
        effectiveWorkingFilePath,
        effectiveWorkspaceRoot
      );
      return { cleaned: true };
    }
    const result = await integration.cleanupWorkflowArtifactsStrict(
      effectiveWorkingFilePath,
      effectiveWorkspaceRoot
    );
    return result.cleaned
      ? { cleaned: true }
      : { cleaned: false, message: result.failures.join("; ") };
  }

  private propagateWorkflowNameToIntegrations(): void {
    const state = this.promptQueue.getState();
    const name =
      state.workflowName ||
      (this.currentPromptFile
        ? PromptQueue.extractWorkflowName(this.currentPromptFile.filePath)
        : undefined);
    // Keep instance field in sync so createIntegrationForMode reads the right value.
    this.workflowName = name ?? "";
    // Push to all cached execution integrations created for this run.
    for (const integration of this.executionIntegrations.values()) {
      integration.setWorkflowName(name);
    }
    // Push to the detector singletons (terminal tab labeling for the idle harness).
    this.onWorkflowNameChange(name);
  }

  /**
   * Adopt the definition another writer committed to this run's file now,
   * as the file watcher would on its next event: a joined child's
   * transaction nudges the live child and its root through this (design
   * §5.4). A run with no working file has nothing to adopt.
   */
  async adoptDiskDefinition(): Promise<void> {
    const workingFilePath = this.promptQueue.getState().workingFilePath;
    if (workingFilePath) await this.adoptWorkingFile(workingFilePath);
  }

  /**
   * The files a joined child's definition is read from besides its working
   * file: its root run file (the wrapper) and its `run.json` (design §5.4).
   * Any other run is read from its working file alone.
   */
  private joinedChildCompanionPaths(workingFilePath: string): string[] {
    const statePath =
      WorkflowPaths.childRunStatePathForWorkingFile(workingFilePath);
    const rootPath =
      WorkflowPaths.rootRunFilePathForChildWorkingFile(workingFilePath);
    // Only a joined child has a `run.json` (a published one: a launch's
    // staging file has none yet, and the watcher re-points on promotion).
    return statePath && rootPath && fs.existsSync(statePath)
      ? [rootPath, statePath]
      : [];
  }

  private setupPromptFileWatcher(filePath: string): void {
    this.promptFileWatcher.setupFileWatcher(
      filePath,
      (changedFilePath: string) => this.adoptWorkingFile(changedFilePath),
      (deletedFilePath: string) => {
        // A promoted draft is moved, not lost. `WorkingFileManager.finalizeRun`
        // removes `draft/workflow.ctrlyoke.json` once its content lives on in
        // `run-<ts>/workflow.ctrlyoke.json`, and the watcher is never
        // re-pointed off the draft — so that delete lands here, asynchronously,
        // often only after the user has already pressed Run again. The queue
        // has switched to the run's file by then, so a delete for anything
        // other than the queue's *current* working file means the definition
        // moved rather than disappeared. Clearing `currentPromptFile` on it
        // made the next Run bail at the "No prompt file loaded" guard and
        // silently do nothing — a real re-run-after-completion failure that
        // reproduced about half the time, purely on watcher delivery timing.
        const activeWorkingFile = this.promptQueue.getState().workingFilePath;
        if (
          activeWorkingFile &&
          !pathsEqual(activeWorkingFile, deletedFilePath)
        ) {
          return;
        }
        this.currentPromptFile = undefined;
      },
      (workingFilePath) => this.joinedChildCompanionPaths(workingFilePath)
    );
  }

  private async adoptWorkingFile(changedFilePath: string): Promise<void> {
    await this.promptFileLoader.reloadFromWorkingFile(
      changedFilePath,
      undefined,
      false,
      this.getStateRoot()
    );

    const workingFile = await this.readWorkingFile(changedFilePath);
    if (workingFile?.steps) {
      const fp =
        (await this.readRunSourceDefinition(changedFilePath, workingFile))
          .sourceDefinitionPath ?? changedFilePath;
      this.currentPromptFile = {
        filePath: fp,
        promptFile: {
          steps: workingFile.steps,
          parallelGroups: workingFile.parallelGroups,
        },
      };
    }
  }

  /**
   * The base a run's workflow-relative references resolve against, and the
   * identity its trust approvals are keyed by. A child run reads its own
   * recorded `launchContext`, never the lineage's latest `originalFile`: one
   * child lineage serves a parent step across runs, so that slot can name
   * file A, file B or no file at all. A run without a context (a root run, an
   * older child, an imported bundle) reads the descriptor as before.
   */
  private async readRunSourceDefinition(
    workingFilePath: string,
    workingFile?: Pick<WorkingFile, "_runtime">
  ): Promise<RunDefinitionSource> {
    this.restoredLaunchContext = undefined;
    const workspaceRoot = this.getStateRoot();
    const childAddress = workspaceRoot
      ? WorkflowPaths.parseRunAddressFromWorkingFile(
          workspaceRoot,
          workingFilePath
        )
      : undefined;
    if (childAddress?.child && workspaceRoot) {
      // A relocated child: its launch is read by its own address, and its
      // parent is the run its path names. It has no descriptor of its own.
      const launch = await readRunLaunch(workspaceRoot, childAddress);
      this.restoredLaunchContext = launch.launchContext;
      // Inside a Test run's tree, but a child, not the Test run itself.
      this.testRunOf = undefined;
      this.restoredTestIsolation = await isRestoredTestIsolation(
        launch,
        this.lineageRepository,
        workspaceRoot,
        childAddress.workflowKey
      );
      return runDefinitionSourceOf(
        childAddress,
        launch.launchContext,
        undefined
      );
    }
    const address =
      WorkflowPaths.parseWorkingFileAddressFromPath(workingFilePath);
    if (!address || !workspaceRoot) return {};
    const descriptor = await this.lineageRepository.tryReadDescriptor(
      workspaceRoot,
      address.workflowKey
    );
    this.testRunOf = descriptor?.testRunOf;
    if (address.runRef) {
      const launch = await readRunLaunch(
        workspaceRoot,
        { workflowKey: address.workflowKey, runRef: address.runRef },
        {
          imported: Boolean(
            descriptor?.importedFrom || workingFile?._runtime?.importedFrom
          ),
        }
      );
      const launchContext = launch.launchContext;
      this.restoredTestIsolation = await isRestoredTestIsolation(
        launch,
        this.lineageRepository,
        workspaceRoot,
        address.workflowKey
      );
      return runDefinitionSourceOf({}, launchContext, descriptor);
    }
    return runDefinitionSourceOf({}, undefined, descriptor);
  }

  private getAuthoritativeExecutionState(): QueueState["status"] {
    return this.workflowRuntime.status;
  }

  /** Current definitionRevision + snapshot to commit before this revision's first output. */
  private getDefinitionRevisionContext(): DefinitionRevisionContext {
    const state = this.promptQueue.getState();
    const workflowFile = this.promptQueue.getWorkflowFile();
    return {
      // A joined child's attempts record its own timeline revision (design
      // §5.5), not its root's definition revision.
      definitionRevision: this.promptQueue.getTimelineRevision(),
      // A joined child's snapshot keeps its step ids: an orphan joins its
      // `run.json` runtime onto the newest one (design §4.2, §5.5).
      definition: this.promptQueue.hasChildTimeline()
        ? buildChildDefinitionSnapshot(state.workflowName ?? "", {
            steps: state.steps,
            parallelGroups: state.parallelGroups,
            finalStep: workflowFile.finalStep,
            worktree: workflowFile.worktree,
          })
        : buildDefinitionSnapshot(
            state.workflowName ?? "",
            state.steps,
            undefined,
            workflowFile.finalStep,
            workflowFile.worktree,
            state.parallelGroups
          ),
    };
  }

  private reopenRuntimeForContinuationIfNeeded(
    willRunImmediately: boolean
  ): void {
    if (willRunImmediately) {
      return;
    }

    const status = this.workflowRuntime.status;
    if (
      status !== EXECUTION_STATES.COMPLETED &&
      status !== EXECUTION_STATES.ERROR
    ) {
      return;
    }

    Log.info(
      `[WorkflowInstance] appendSteps: Setting to STOPPED (appended to ${status} queue, ${this.promptQueue.getCompletedCount()} steps previously completed, user can Resume)`
    );
    this.workflowRuntime.reopenForContinuation();
  }

  private onRuntimeTransition(transition: WorkflowRuntimeTransition): void {
    this.syncUsageGuardResumeTimer(transition.current);
    if (
      transition.command === WORKFLOW_RUNTIME_COMMANDS.REOPEN_FOR_CONTINUATION
    ) {
      return;
    }

    // Resolved rather than read straight off the field: the transition that
    // starts a resume (paused -> running) fires *before* startWorkflowExecution
    // assigns the field, so a restored instance would otherwise drop the very
    // transition that reopens the run.
    const historyFilePath = this.resolveHistoryFilePath();
    if (historyFilePath) {
      this.pendingRuntimeTransitionHistoryWrite =
        this.pendingRuntimeTransitionHistoryWrite
          .then(() =>
            this.outputHistoryManager.appendRuntimeTransition(
              historyFilePath,
              transition
            )
          )
          .catch((error) => {
            Log.warn(
              `[inst:${this.id.slice(0, 8)}] Failed to persist runtime transition history:`,
              error
            );
          });
    }

    const state = this.promptQueue.getState();
    const runtimeTransitionDetails =
      `Runtime transition ${transition.command}: ${transition.previous.status} -> ${transition.current.status} ` +
      `(step ${state.currentIndex}/${state.steps.length})`;
    switch (transition.command) {
      case WORKFLOW_RUNTIME_COMMANDS.START_EXECUTION: {
        Log.info(`[inst:${this.id.slice(0, 8)}] Workflow started`);
        const workflowFile = this.promptQueue.getWorkflowFile();
        const hasEndCondition =
          workflowFile.endCondition != null ||
          state.steps.some(
            (step) => isPromptStep(step) && step.endCondition != null
          );
        reportWorkflowStarted({
          harness: SettingsPropertyResolver.resolveHarnessValue(
            undefined,
            workflowFile.harness
          ),
          executionMode: SettingsPropertyResolver.resolveExecutionMode(
            { executionMode: undefined },
            workflowFile
          ),
          stepCount: state.steps.length,
          hasFinalStep:
            workflowFile.finalStep != null &&
            workflowFile.finalStep.enabled !== false,
          hasEndCondition,
          resumeSession: Boolean(workflowFile.resumeSession),
          dynamicQueueEnabled: state.parallelGroups.length > 0,
          mcpEnabled: Boolean(workflowFile.mcpServers?.length),
        });
        break;
      }
      case WORKFLOW_RUNTIME_COMMANDS.COMPLETE:
      case WORKFLOW_RUNTIME_COMMANDS.FAIL:
      case WORKFLOW_RUNTIME_COMMANDS.CONFIRM_STOPPED: {
        let outcome: WorkflowTelemetryOutcome;
        switch (transition.command) {
          case WORKFLOW_RUNTIME_COMMANDS.COMPLETE:
            Log.info(`[inst:${this.id.slice(0, 8)}] Workflow completed`);
            outcome = WORKFLOW_TELEMETRY_OUTCOMES.SUCCESS;
            break;
          case WORKFLOW_RUNTIME_COMMANDS.FAIL:
            Log.info(`[inst:${this.id.slice(0, 8)}] Workflow failed`);
            outcome = WORKFLOW_TELEMETRY_OUTCOMES.ERROR;
            break;
          default:
            Log.info(`[inst:${this.id.slice(0, 8)}] Workflow stopped`);
            outcome = WORKFLOW_TELEMETRY_OUTCOMES.CANCELLED;
            break;
        }
        const workflowFile = this.promptQueue.getWorkflowFile();
        reportWorkflowCompleted({
          harness: SettingsPropertyResolver.resolveHarnessValue(
            undefined,
            workflowFile.harness
          ),
          executionMode: SettingsPropertyResolver.resolveExecutionMode(
            { executionMode: undefined },
            workflowFile
          ),
          outcome,
          stepCount: state.steps.length,
          totalDurationMs: this.workflowRuntime.getActiveExecutionTime(),
        });
        break;
      }
      case WORKFLOW_RUNTIME_COMMANDS.REQUEST_STOP:
        Log.info(`[inst:${this.id.slice(0, 8)}] Workflow stopped`);
        break;
      default:
        Log.debug(`[inst:${this.id.slice(0, 8)}] ${runtimeTransitionDetails}`);
        break;
    }

    const executionState = this.getAuthoritativeExecutionState();

    if (this.dashboardSink) {
      this.dashboardSink.updateExecutionState(
        executionState,
        undefined,
        this.getActiveStepIndices(),
        transition.current.stopReason,
        transition.current.pauseReason
      );
      if (transition.command === WORKFLOW_RUNTIME_COMMANDS.COMPLETE) {
        this.dashboardSink.updateExecutionCompleted?.();
      }
    }

    if (
      transition.command === WORKFLOW_RUNTIME_COMMANDS.CONFIRM_STOPPED &&
      this.pendingRunAfterCancel !== null
    ) {
      const { harness } = this.pendingRunAfterCancel;
      this.pendingRunAfterCancel = null;
      Log.info(
        `[inst:${this.id.slice(0, 8)}] onRuntimeTransition: firing deferred run after cancel completed`
      );
      this.executeLoadedPromptFile(harness, true).catch((err) =>
        Log.error(
          `[inst:${this.id.slice(0, 8)}] Failed to execute deferred run after cancel:`,
          err
        )
      );
    }
  }

  private onAttemptTransition(transition: WorkflowAttemptTransition): void {
    const target = transition.current.target;
    if (
      transition.command === WORKFLOW_ATTEMPT_COMMANDS.COMPLETE ||
      transition.command === WORKFLOW_ATTEMPT_COMMANDS.FAIL ||
      transition.command === WORKFLOW_ATTEMPT_COMMANDS.CANCEL ||
      transition.command === WORKFLOW_ATTEMPT_COMMANDS.SCHEDULE_RETRY
    ) {
      const key = outputTargetKey(target);
      this.lastHookAwaitingTimestampByTarget.delete(key);
      if (this.hookAwaitingTargets.delete(key)) this.fireAttentionChanged();
    }
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      this.reportQueueAttemptTransition(transition, target.stepIndex);
    }

    // Every attempt transition, final-step ones included, changes the active
    // set. A final step begins without a workflow runtime transition (the run
    // stays `running`), so this is the only push that tells the dashboard its
    // signed index is live — skipping it leaves the final step's terminal
    // closeable while it runs.
    this.dashboardSink?.updateActiveStepIndices?.(this.getActiveStepIndices());
  }

  private reportQueueAttemptTransition(
    transition: WorkflowAttemptTransition,
    stepIndex: number
  ): void {
    const state = this.promptQueue.getState();
    const step = state.steps[stepIndex];

    switch (transition.command) {
      case WORKFLOW_ATTEMPT_COMMANDS.BEGIN:
        if (step) {
          const command = getWorkflowStepText(step);
          const harness = isPromptStep(step)
            ? (step._runtime?.harness ??
              SettingsPropertyResolver.resolve(
                step,
                this.promptQueue.getWorkflowFile(),
                { hostCanProvidePty: this.hostCanProvidePty }
              ).harness)
            : undefined;
          Log.info(
            `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1}/${state.steps.length} started ` +
              `(attempt ${transition.current.attemptIndex + 1}, command="${command}"` +
              (harness ? `, harness=${harness}` : "") +
              ")"
          );
        } else {
          Log.info(
            `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1} started ` +
              `(attempt ${transition.current.attemptIndex + 1})`
          );
        }
        if (transition.current.attemptIndex > 0) {
          this.dashboardSink?.updateStepStatus(stepIndex, {
            state: STEP_STATUS.RUNNING,
          });
        }
        break;
      case WORKFLOW_ATTEMPT_COMMANDS.SCHEDULE_RETRY:
        Log.debug(
          `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1} retry scheduled ` +
            `(attempt ${transition.current.attemptIndex + 1})`
        );
        this.outputCaptureBuffer.captureRetryState(
          stepIndex,
          transition.current.retryCount ?? transition.current.attemptIndex,
          transition.current.maxRetries ?? DEFAULT_ERROR_BEHAVIOR_RETRIES
        );
        this.dashboardSink?.updateRetryAttempt(
          stepIndex,
          transition.current.retryCount ?? transition.current.attemptIndex,
          transition.current.maxRetries ?? DEFAULT_ERROR_BEHAVIOR_RETRIES
        );
        break;
      case WORKFLOW_ATTEMPT_COMMANDS.CANCEL:
        Log.debug(
          `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1} cancelled ` +
            `(attempt ${transition.current.attemptIndex + 1})`
        );
        this.dashboardSink?.updateStepStatus(stepIndex, {
          state: STEP_STATUS.CANCELLED,
        });
        break;
      case WORKFLOW_ATTEMPT_COMMANDS.COMPLETE:
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1} completed ` +
            `(attempt ${transition.current.attemptIndex + 1})`
        );
        if (transition.current.attemptIndex > 0) {
          this.dashboardSink?.updateRetryAttempt(stepIndex, 0, 0);
        }
        break;
      case WORKFLOW_ATTEMPT_COMMANDS.FAIL:
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Step ${stepIndex + 1} failed ` +
            `(attempt ${transition.current.attemptIndex + 1}, failureReason="${transition.current.failureReason ?? "unknown"}")`
        );
        break;
      default:
        break;
    }
  }

  /** A queue index, or the final step's current pass while it runs. */
  private attemptTargetForPromptIndex(
    promptIndex: number
  ): WorkflowAttemptTarget | undefined {
    const finalStepRuntime = this.promptQueue.getFinalStepRuntime();
    if (
      finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP &&
      finalStepRuntime.status === STEP_STATUS.RUNNING
    ) {
      return {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: finalStepRuntime.loopCount,
      };
    }
    if (
      promptIndex >= 0 &&
      promptIndex < this.promptQueue.getState().steps.length
    ) {
      return { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: promptIndex };
    }
    return undefined;
  }

  private getCurrentCancellationTarget(): WorkflowAttemptTarget | undefined {
    const finalStepRuntime = this.promptQueue.getFinalStepRuntime();
    if (finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP) {
      return {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: finalStepRuntime.loopCount,
      };
    }

    const state = this.promptQueue.getState();
    if (state.currentIndex >= state.steps.length) {
      return undefined;
    }

    return {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: state.currentIndex,
    };
  }

  private onQueueStateChanged(state: QueueState): void {
    const executionState = this.getAuthoritativeExecutionState();
    // An awaiting-input hook only means something while the turn is running.
    if (state.status !== EXECUTION_STATES.RUNNING) {
      this.clearHookAwaitingInput();
    }
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] Queue state ${executionState} (step ${state.currentIndex}/${state.steps.length})`
    );
    this.onStatusBarUpdate();

    const suppressRuntimePromotionUndo = this.runtimePromotionUndoSuppressed;
    this.runtimePromotionUndoSuppressed = false;

    if (this.dashboardSink) {
      // Detect workflow name changes and push them to the dashboard immediately.
      const newWorkflowName = state.workflowName ?? "";
      if (newWorkflowName && newWorkflowName !== this.lastKnownWorkflowName) {
        this.dashboardSink.updateWorkflowName(
          newWorkflowName,
          undefined,
          state.definitionRevision
        );
      }

      // Active workflow: forward state changes directly to the dashboard.
      // Runtime transitions now flow through WorkflowStateMachine.onDidTransition.
      // Queue state changes stay responsible for queue topology updates only.
      // When prompts increase, piggyback the current execution state onto the
      // STEPS_EXTENDED message so prompt-growth + lifecycle updates still land
      // in one render and avoid the React 19 detached-fiber issue.
      const hasNewPrompts = state.steps.length > this.lastKnownStepCount;

      if (hasNewPrompts) {
        Log.info(
          `[inst:${this.id.slice(0, 8)}] Detected prompt count increase: ${this.lastKnownStepCount} -> ${state.steps.length}. Notifying dashboard.`
        );
        // Include executionState so both updates reach the webview in one message.
        this.dashboardSink.updateStepsExtended(
          state.steps,
          this.promptQueue.getWorkflowFile().finalStep ?? null,
          executionState,
          state.definitionRevision,
          undefined,
          state.parallelGroups,
          suppressRuntimePromotionUndo
        );
        this.dashboardSink.updateProgress(
          state.currentIndex,
          state.steps.length
        );
      }
    }

    this.lastKnownStepCount = state.steps.length;
    this.lastKnownWorkflowName = state.workflowName ?? "";
  }

  private async initializeNewWorkflow(
    steps: WorkflowStep[],
    displayName: string,
    originalFilePath?: string,
    reuseExistingWorkingFile: boolean = false,
    notificationMessage?: string,
    parallelGroups: ParallelGroupDefinition[] = [],
    /**
     * Presets the first step refers to. Merged against the reused working
     * file's maps (when `reuseExistingWorkingFile` is true) or the
     * settings-seeded maps before anything is written, so a conflicting name
     * refuses the creation with nothing on disk.
     */
    presetsPatch?: PresetsPatch
  ): Promise<string | undefined> {
    let workingFilePath: string | undefined;
    let existingWorkingFile: PromptFile | undefined;
    if (reuseExistingWorkingFile) {
      const queueState = this.promptQueue.getState();
      workingFilePath = queueState.workingFilePath;
      if (workingFilePath) {
        Log.debug(
          `[WorkflowInstance] Reusing existing working file: ${workingFilePath}`
        );
        existingWorkingFile = await this.readWorkingFile(workingFilePath);
      }
    }

    // Resolved before any state changes or writes: a conflict refuses it all.
    const settingsSnapshot = existingWorkingFile
      ? undefined
      : captureRunSettingsSnapshot();
    const seededDefaults = settingsSnapshot
      ? PromptFileLoader.populateSettingsDefaults(
          {},
          true,
          new SnapshotSettingsSource(settingsSnapshot)
        )
      : undefined;
    const adoptionBase = existingWorkingFile ?? seededDefaults!;
    const mergedPresets = mergePresetsPatch(adoptionBase, presetsPatch);
    // The first step keeps a link only where the target workflow's presets
    // (the reused draft's maps or seeded defaults, plus the patch) give it the
    // same content.
    steps = adoptLinkedSteps(
      steps,
      linkScopeAfterPatch(adoptionBase, mergedPresets)
    );
    // Set instance-level name so getSummary() returns it immediately
    this.workflowName = displayName;
    this.setSourceDefinition(originalFilePath);

    Log.debug(
      `[inst:${this.id.slice(0, 8)}] initializeNewWorkflow: displayName="${displayName}" ` +
        `originalFile=${originalFilePath ? path.basename(originalFilePath) : "(none)"} ` +
        `reuseExisting=${reuseExistingWorkingFile} ` +
        `instance.workflowName="${this.workflowName}" instance.filePath="${this.filePath}" ` +
        `queue.workflowName="${this.promptQueue.getState().workflowName || "(unset)"}"`
    );

    const workspaceFolderPath = this.getStateRoot();
    if (!workingFilePath && workspaceFolderPath) {
      try {
        workingFilePath = await this.promptQueue.createWorkingFile(
          displayName,
          steps,
          workspaceFolderPath,
          originalFilePath,
          undefined,
          parallelGroups
        );
        Log.info(`[WorkflowInstance] Created working file: ${workingFilePath}`);

        // Populate all execution properties from VS Code settings so the
        // working file always has explicit values for every workflow-level
        // setting, making it the sole source of truth regardless of the
        // user's VS Code defaults on any machine. onlyIfUndefined ensures
        // any properties already written (e.g. from ensureEphemeralWorkingFile)
        // are not overwritten.
        const defaults = { ...seededDefaults!, ...(mergedPresets ?? {}) };
        await this.promptQueue.updateWorkingFileProperties(defaults, {
          onlyIfUndefined: true,
          settingsDefaultedKeys: Object.keys(seededDefaults!).filter(
            (key) => !(mergedPresets && key in mergedPresets)
          ),
          settingsSnapshot,
        });
      } catch (error) {
        Log.error("[WorkflowInstance] Failed to create working file:", error);
      }
    } else if (!workingFilePath) {
      Log.warn(
        "[WorkflowInstance] No workspace folder, skipping working file creation (MCP won't work)"
      );
    }

    let promptFile: PromptFile;
    if (workingFilePath) {
      promptFile =
        existingWorkingFile ?? (await this.readWorkingFile(workingFilePath));
      if (!promptFile.steps || promptFile.steps.length === 0) {
        promptFile = {
          ...promptFile,
          ...(mergedPresets ?? {}),
          steps: steps,
          parallelGroups,
        };
      }
    } else {
      promptFile = { steps, parallelGroups, ...(mergedPresets ?? {}) };
    }
    this.promptQueue.loadPrompts(promptFile, workingFilePath);

    // Log the final state of name resolution after loadPrompts
    const postLoadState = this.promptQueue.getState();
    Log.debug(
      `[inst:${this.id.slice(0, 8)}] initializeNewWorkflow: post-load state — ` +
        `queue.workflowName="${postLoadState.workflowName || '(unset)"'}` +
        `, instance.workflowName="${this.workflowName}", instance.filePath="${this.filePath}"` +
        `, getSummary().workflowName="${this.getSummary().workflowName || "(empty)"}"`
    );

    if (this.dashboardSink) {
      const queueState = this.promptQueue.getState();
      this.dashboardSink.updateFileSelected(
        displayName,
        steps,
        queueState.workflowName || undefined,
        promptFile.finalStep ?? null,
        this.promptQueue.getFinalStepRuntime(),
        undefined,
        undefined,
        promptFile.parallelGroups
      );
    }

    if (originalFilePath) {
      this.currentPromptFile = {
        filePath: originalFilePath,
        promptFile,
      };
    } else {
      this.currentPromptFile = {
        filePath: displayName,
        promptFile,
      };
    }

    if (workingFilePath) {
      this.setupPromptFileWatcher(workingFilePath);
    }

    if (notificationMessage) {
      notifyUserFeedback(this.userFeedbackSink, "info", notificationMessage);
    }

    return workingFilePath;
  }
}
