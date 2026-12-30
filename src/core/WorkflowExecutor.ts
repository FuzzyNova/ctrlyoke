import * as path from "path";
import {
  secretGrantsTrustStore,
  type SecretGrantsTrustStore,
} from "../config/SecretGrantsTrustStore";
import {
  PlatformAdapter,
  requireWorkspaceRoot,
  getCurrentApprovedExternalRoots,
} from "../platform/PlatformAdapter";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import {
  assertNever,
  DynamicQueueConfig,
  EXECUTION_STATES,
  FinalStepRuntimeState,
  getExecutionRuntime,
  getStepType,
  getSubWorkflowDisplayName,
  HarnessId,
  isExecutionStep,
  isPromptStep,
  isScriptStep,
  isSubWorkflowStep,
  PromptStep,
  ScriptStep,
  type AuthoredScriptStep,
  isScriptStepReference,
  getScriptStepLabelText,
  SubWorkflowStep,
  WorkflowStep,
  type ErrorBehavior,
  type ParallelGroupDefinition,
  type ParallelGroupOutcome,
  type PreConditionAction,
  type PromptFile,
  describeEmptyStep,
  emptyStepLabel,
  isUnfinishedStep,
  unresolvedPresetReason,
  type ScriptProperties,
  type StepExecutionOutcome,
  type StepLifecycleRuntime,
  type WorkflowAttemptTarget,
  type WorkflowPauseReason,
  type WorkflowStopReason,
} from "../types/CtrlYokeTypes";
import {
  ATTEMPT_COST_CACHE_RELATIONSHIPS,
  ATTEMPT_COST_UNAVAILABLE_REASONS,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  CLI_EVENT_TYPES,
  COMPARE_SOURCES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CONDITION_ACTIONS,
  CONTEXT_RESOLUTION_FAILURE_MODES,
  CTRLYOKE_ENV_VARS,
  DEFAULT_COMPARE_SOURCE,
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
  DEFAULT_SCRIPT_OPERATOR,
  ERROR_BEHAVIOR_ACTIONS,
  EXECUTION_MODES,
  EXECUTION_PHASES,
  FAILURE_KINDS,
  FINAL_STEP_PHASES,
  getEffectiveParallelGroupWidth,
  isErrorBehaviorRetry,
  PARALLEL_GROUP_ADMISSION,
  PROMPT_DIAGNOSTIC_CODES,
  PROMPT_TERMINAL_STATUS,
  RETRY_PROMPT_SEND_DISPOSITIONS,
  SCRIPT_OUTPUT_SOURCES,
  SCRIPT_SOURCE_LABELS,
  SCRIPT_VERDICT_OUTCOMES,
  SNAPSHOT_STRATEGIES,
  STATUS_MESSAGE_SEVERITY,
  STEP_CLAIM_OUTCOMES,
  STEP_STATUS,
  STEP_TYPES,
  TOKEN_TOTAL_CONFIDENCE,
  USAGE_GUARD_ACTIONS,
  WORKFLOW_EXECUTION_OUTCOMES,
  END_CONDITION_FAILURE_TEXT,
  type ConditionAction,
  type ExecutionMode,
  type StatusMessageSeverity,
  type WorkflowExecutionOutcome,
} from "../types/DashboardConstants";
import type { IDashboardSink } from "../types/IDashboardSink";
import {
  OutputExecutionTarget,
  WorkspaceSnapshot,
} from "../types/OutputHistoryTypes";
import type {
  RunnerTreeLease,
  SubWorkflowControl,
  SubWorkflowHost,
} from "../types/SubWorkflowTypes";
import { CliEvent, CliOutput } from "../types/WebviewMessageTypes";
import type { HarnessQuotaSnapshot } from "../types/UsageTypes";
import {
  WorkflowContext,
  type ExecutionWorkspace,
  type RuntimeStepTarget,
  type WorkflowWorkingFilePersistence,
} from "../types/WorkflowContextTypes";
import {
  TIMELINE_ATTEMPT_START_REASONS,
  TIMELINE_ATTEMPT_TERMINAL_STATES,
  TIMELINE_STORAGE_FILES,
  type TimelineAttemptStartReason,
  type TimelineAttemptTerminalState,
} from "../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import {
  resolveScriptStepReference,
  resolveWorkflowUsageGuard,
} from "../types/ExecutionPropertyResolver";
import { assertContextResolutionDiagnosticsAllowed } from "../utils/ContextResolutionPolicy";
import { getErrorMessage } from "../utils/ErrorUtils";
import { execGit } from "../utils/GitUtils";
import { formatParallelStepsLabel } from "../utils/FinalStepLabels";
import {
  buildPromptTimeoutStopReason,
  buildQueueSizeLimitStopReason,
  buildWorkflowTimeLimitStopReason,
} from "../utils/GuardrailStopMessages";
import {
  exceedsLimit,
  formatRetryDenominator,
  isUnlimited,
} from "../utils/LimitUtils";
import { Log } from "../utils/Log";
import { McpServerNormalizer } from "../utils/McpServerNormalizer";
import { calculateAttemptCost } from "../utils/ModelPricing";
import { outputTargetKey } from "../utils/OutputTargetKeys";
import { findMcpMutationRefusals } from "../utils/McpMutationRefusal";
import {
  getEffectiveMaxStepsSource,
  resolveEffectiveMaxSteps,
} from "../utils/QueueLimitUtils";
import { RunStartView } from "../utils/RunStartView";
import { resolveReportedScriptProperties } from "../utils/ScriptComparison";
import type { RunSecretRedactor } from "../utils/SecretRedactionService";
import { getEffectiveSecretGrants } from "../utils/SecretReferenceParser";
import {
  assertSecretGrantTrust,
  buildSecretProcessEnvironment,
  expandSecretInterpolations,
  findMissingSecretNames,
  findSecretInterpolationsInPrompt,
  findUnapprovedSecretGrants,
  getDeclaredSecretGrants,
  getProcessMapSecretNames,
  MissingSecretError,
  resolveSecretEnvironment,
} from "../utils/SecretResolver";
import { SessionResolver } from "../utils/SessionResolver";
import { getHarnessModelIdsSync } from "../utils/ModelRegistry";
import {
  SettingsPropertyResolver,
  type ResolvedProperties,
} from "../utils/SettingsPropertyResolver";
import { getTargetStreamingStepName } from "../utils/TargetStreamingStepName";
import { HARNESS_TOKEN_SEMANTICS } from "../utils/TokenSemantics";
import { summarizeCompactionEvents } from "../utils/TokenUsage";
import { VAR_SUBSTITUTION_PHASES } from "../utils/VarSubstitutionPolicy";
import {
  EmptyStepError,
  VarSubstitutionValidationError,
  ScriptStepReferenceError,
  VarSubstitutor,
} from "../utils/VarSubstitutor";
import {
  RawWorkspaceState,
  WorkspaceSnapshotService,
} from "../utils/WorkspaceSnapshotService";
import {
  EndConditionEvaluator,
  type EvaluationResult,
} from "./EndConditionEvaluator";
import { isCheckerScript } from "./conditions/BuiltInCheckers";
import {
  EndConditionHandler,
  type ResolvedEndConditionStep,
  SendRetryPromptCallback,
  type RetryContext,
  type SendRetryPromptResult,
} from "./EndConditionHandler";
import {
  CliOutputFormatter,
  DashboardOutput,
} from "./harness/shared/CliOutputFormatter";
import { HARNESS_REPORTED_ERROR } from "./harness/shared/interfaces/INotificationMonitor";
import {
  decideUsageGuardAction,
  type UsageGuardLookups,
  type UsageGuardStepInput,
} from "./harness/shared/usage/UsageGuardDecision";
import {
  buildQuotaWaitPauseReason,
  isPlausibleQuotaWaitReset,
  buildUsageGuardPauseReason,
} from "./harness/shared/usage/UsageSelectionAssist";
import { classifyHarnessQuotaError } from "../utils/HarnessQuotaErrorClassifier";
import { exhaustedQuotaResetAt } from "../utils/RunEndReasonDerivation";
import { HarnessIntegration } from "./HarnessIntegration";
import type { DashboardHostActions } from "./HostPorts";
import {
  OutputHistoryManager,
  type DefinitionRevisionContext,
} from "./orchestration/OutputHistoryManager";
import {
  createConditionEvaluationSummary,
  ScriptExecutionReporter,
} from "./orchestration/ScriptExecutionReporter";
import {
  buildScriptProcessEnv,
  type ScriptProcessRunner,
} from "./orchestration/ScriptProcessRunner";
import {
  getSignedStepIndex as getSignedWorkflowStepIndex,
  toOutputExecutionTarget as toWorkflowOutputExecutionTarget,
  type StatusMessageReporter,
} from "./orchestration/StatusMessageReporter";
import {
  preflightParallelGroup,
  preflightParallelGroupMember,
  runsInMainCheckout,
  throwIfParallelGroupPreflightFailed,
  type ParallelGroupMemberPreflightResult,
  type ParallelGroupPreflightMember,
  type ParallelGroupPreflightOptions,
} from "./ParallelGroupPreflight";
import { ParallelGroupRun } from "./ParallelGroupRun";
import {
  buildPromptFileResolutionOptions,
  type PromptFileResolutionInput,
  type PromptFileResolutionOptions,
} from "./PromptFileResolutionOptions";
import { PromptQueue } from "./PromptQueue";
import {
  resolvePromptFileTextWithVariables,
  resolvePromptTextWithVariables,
} from "./PromptTextResolver";
import { LiveUsageRecorder } from "./orchestration/LiveUsageRecorder";
import type { ChildSnapshotAccess } from "./orchestration/ChildSnapshotRecorder";
import {
  finalPassLiveUsageKey,
  queueLiveUsageKey,
} from "../utils/LiveUsageFile";
import { RecordedTargetFailureError } from "./RecordedTargetFailureError";
import {
  RETRY_PROMPT_SOURCES,
  type RetryPromptSource,
} from "../utils/RetryBudget";
import { findStepIndexById } from "./StepIdentity";
import {
  SubWorkflowStepRunner,
  type NonHarnessStepSettlement,
} from "./SubWorkflowStepRunner";
import type { UserFeedbackSink } from "./UserFeedbackSink";

/** Live harness output of one attempt, with the target that produced it. */
interface TargetStreamingOutput {
  target: WorkflowAttemptTarget;
  stepName: string;
  /**
   * How the attempt runs. An interactive attempt's output is already on screen
   * in its harness TUI, so a terminal renderer leaves it out.
   */
  executionMode?: ExecutionMode;
}

export interface TargetStreamingEventsData extends TargetStreamingOutput {
  events: CliEvent[];
}

export interface TargetStreamingChunkData extends TargetStreamingOutput {
  chunk: string;
}

export interface WorkflowExecutionContext extends PromptFileResolutionInput {
  /** Immutable state/execution roots for this workflow run. */
  executionWorkspace: ExecutionWorkspace;
  /**
   * The run-start resolution startup/continue built before preflight. The
   * executor consumes it instead of running the run-start phase itself; when
   * a caller supplies none, `execute()` builds one from the live definition.
   */
  runStartView?: RunStartView;
  /** Whether this host can provide a PTY for interactive execution. */
  hostCanProvidePty?: boolean;
  /** The workflow session ID was supplied by a host-level run option. */
  workflowSessionIdFromOverride?: boolean;
  /** Whether this host can multiplex concurrent interactive sessions. */
  supportsConcurrentInteractiveSessions?: boolean;
  workspaceFolderPath: string | undefined;
  /**
   * Open workspace roots (multi-root). Passed to WorkspaceSnapshotService so
   * capture/undo span every root's repo, not just the primary. Empty/one-entry
   * in single-root, where snapshot behavior stays byte-identical.
   */
  namedWorkspaceRoots?: readonly ResolverWorkspaceFolder[];
  currentPromptFilePath: string | undefined;
  /** Authored workflow definition used as the semantic base for prompt-file refs. */
  sourceDefinitionPath?: string;
  /**
   * The identity workflow-scoped trust approvals are keyed by
   * (`WorkflowInstance.getWorkflowTrustSourcePath`). Never a reference base.
   */
  workflowTrustSourcePath?: string;
  /** Host port for launching nested workflow runs. */
  subWorkflowHost?: SubWorkflowHost;
  prepareSubWorkflowWorktreeChild?: () => Promise<void>;
  /** Resolved active workflow chain, root first. */
  ancestorPaths?: readonly string[];
  /** This run is inside a Test run's tree (I11): its child launches stay isolated. */
  testIsolation?: boolean;
  /**
   * Where a file child's snapshot is read from and recorded. Defaults to the
   * root run file (`childSnapshotAccess`); a host with no run files (a unit
   * test's in-memory queue) supplies its own.
   */
  childSnapshots?: ChildSnapshotAccess;
  delegationChain?: readonly string[];
  getExecutionLeaseOwnerToken?(): string | undefined;
  /** The runner lock this run executes under, for its children to register on. */
  getRunTreeLease?(): RunnerTreeLease | undefined;
  statusReporter: StatusMessageReporter;
  dashboardProvider?: IDashboardSink;
  reportCompatibilityDiagnostics?: WorkflowContext["reportCompatibilityDiagnostics"];
  requestHeadlessApproval?: WorkflowContext["requestHeadlessApproval"];
  analyzeCompatibilityForPrompt?: WorkflowContext["analyzeCompatibilityForPrompt"];
  shouldShowCliCommand: boolean;
  dynamicQueueConfig: DynamicQueueConfig;
  /** Allows coordinator tests to exercise fan-out while the production gate is closed. */
  parallelGroupFanOutEnabled?: boolean;
  /**
   * Cancellation signal for target leaves: a parallel group's or a
   * sequential step's own, and at the top level the instance's, which only a
   * stop of a disposed instance aborts.
   */
  abortSignal?: AbortSignal;
  getIntegrationForPrompt: (
    prompt: PromptStep,
    resolvedProperties: ResolvedProperties,
    target?: ExecutionTarget,
    /** The AI session the prompt resumes, when known; see `resolveResumedAiSessionId`. */
    resumeAiSessionId?: string
  ) => HarnessIntegration;
  /** Retire a sibling integration's PTY when this dispatch takes over its session. */
  releaseConflictingAiSession?: WorkflowContext["releaseConflictingAiSession"];
  /** Wait for the detector singleton to prove a required harness ready. */
  ensureHarnessReady?: (harnessId: HarnessId) => Promise<string | undefined>;
  /**
   * The cached quota snapshot the usage guard checks before dispatch. It
   * reads what the host already has and never refreshes providers; absent
   * means the host has no quota source, and the guard does nothing.
   */
  readHarnessQuota?: (
    harnessId: HarnessId
  ) => Promise<HarnessQuotaSnapshot | undefined>;
  /**
   * Whether the user resumed past a full quota window for `harnessId`, which
   * the usage guard then skips until that window resets. Absent: no overrides.
   */
  isUsageGuardOverridden?: (harnessId: HarnessId, now: number) => boolean;
  /**
   * `--wait-for-quota`, for this execution only: a prompt step, parallel lane
   * or final-step pass that fails on its harness's own usage-limit error, with
   * a known reset time, pauses the run until the reset instead of ending it
   * `error`. Never a setting. Absent: a usage-limit failure ends the run.
   */
  waitForQuota?: boolean;
  /** Enables isolated target-keyed integrations for a parallel coordinator. */
  targetKeyedExecution?: boolean;
  registerActiveTarget?: (
    target: ExecutionTarget,
    attemptIndex: number,
    subWorkflow?: SubWorkflowControl | null
  ) => void;
  registerTargetPtySession?: (
    target: ExecutionTarget,
    sessionId: string
  ) => void;
  clearTargetPtySession?: (target: ExecutionTarget) => void;
  /**
   * Drop the harness integration recorded for a target that dispatches no
   * prompt (script and workflow steps). Startup records the run's initial
   * integration on the first target before its step kind is known.
   */
  clearTargetIntegration?: (target: ExecutionTarget) => void;
  unregisterActiveTarget?: (target: ExecutionTarget) => void;
  /** Mark the target's interactive context unavailable for later terminal reuse. */
  markTargetIntegrationNotReusable?: (target: ExecutionTarget) => void;
  cancelTarget?: (target: ExecutionTarget) => Promise<void>;
  releaseTargetResources?: (target: ExecutionTarget) => Promise<void>;
  /** Close the addressed coordination participant when a target settles. */
  closeCoordinationParticipant?: (
    target: WorkflowAttemptTarget
  ) => Promise<void>;
  /** Release all claims held by members of a group at its join boundary. */
  releaseCoordinationGroupClaims?: (
    group: ParallelGroupDefinition
  ) => Promise<void>;
  getScriptProcessRunner?: (target: ExecutionTarget) => ScriptProcessRunner;
  historyFilePath: string;
  workingFilePath?: string;
  /** Runtime addresses for generated built-in MCP skill instructions. */
  mcpToolSkillContext?: WorkflowContext["mcpToolSkillContext"];
  suppressHeadlessPermissionWarning?: WorkflowContext["suppressHeadlessPermissionWarning"];
  instanceTag?: string;
  /** Workflow instance UUID — used as the PTY workflowId so terminal sessions
   *  are keyed by the same ID the webview uses for activeWorkflowId. */
  instanceId?: string;
  onStatusMessage?: (
    stepIndex: number,
    message: string,
    severity: string
  ) => void;
  onTargetStreamingEvents?: (data: TargetStreamingEventsData) => void;
  onTargetStreamingChunk?: (data: TargetStreamingChunkData) => void;
  /** Fires script command/output updates with the execution target that produced them. */
  onScriptOutput?: (target: OutputExecutionTarget, output: CliOutput) => void;
  /** Fires completed script output, including the structured verdict. */
  onScriptCompletedOutput?: (
    target: OutputExecutionTarget,
    output: CliOutput
  ) => void;
  outputHistoryManager?: OutputHistoryManager;
  /** Run-owned redactor populated only with values resolved during execution. */
  secretRedactor?: RunSecretRedactor;
  /**
   * Always-on callback to capture the init state for a queue step's output (called even when
   * the workflow is inactive/backgrounded). Used to buffer output for replay when switching
   * back to this workflow instance.
   */
  captureOutputInit?: (
    stepIndex: number,
    prompt: string,
    cliCommand: string | undefined,
    cliCommandSentToRunningTerminal: boolean | undefined,
    workingDirectory: string | undefined,
    timestampMs: number,
    attemptIndex: number,
    rawTextOutput?: boolean,
    runIndex?: number
  ) => void;
  /** Always-on chunk buffer for queue steps — enables output replay on workflow switch. */
  captureChunk?: (stepIndex: number, chunk: string) => void;
  /** Always-on completed-output capture for queue steps — enables replay on workflow switch. */
  captureCompletedOutput?: (
    stepIndex: number,
    output: any,
    integration?: HarnessIntegration
  ) => void;
  /** Always-on structured event buffer for queue steps — enables replay on workflow switch. */
  captureEvents?: (stepIndex: number, events: CliEvent[]) => void;
  /**
   * Always-on live context-window buffer for queue steps — enables the
   * running-step gauge to be replayed immediately on workflow switch instead
   * of waiting for the harness's next update (which may be seconds/minutes
   * away, or never arrive again if the step finishes clean).
   */
  captureContextWindow?: (
    stepIndex: number,
    used: number,
    size: number
  ) => void;
  /** Always-on live context-window buffer for final-step passes. */
  captureFinalStepContextWindow?: (
    loopIndex: number,
    used: number,
    size: number
  ) => void;
  /** Snapshot of in-flight queue output already sent to the dashboard. */
  getBufferedOutput?: (stepIndex: number) => CliOutput | undefined;
  /** Mirror of captureOutputInit for finalStep loops, keyed by loopIndex. */
  captureFinalStepOutputInit?: (
    loopIndex: number,
    prompt: string,
    cliCommand: string | undefined,
    cliCommandSentToRunningTerminal: boolean | undefined,
    workingDirectory: string | undefined,
    timestampMs: number,
    attemptIndex: number,
    rawTextOutput?: boolean,
    runIndex?: number
  ) => void;
  /**
   * Switch post-completion session activity attribution to the prompt about to
   * be dispatched. Called immediately before sendPrompt synchronously parks the
   * prior step's watcher.
   */
  beginSessionActivityTargetCapture?: (
    integration: HarnessIntegration,
    target: ExecutionTarget
  ) => void;
  captureFinalStepChunk?: (loopIndex: number, chunk: string) => void;
  captureFinalStepEvents?: (loopIndex: number, events: CliEvent[]) => void;
  captureFinalStepCompletedOutput?: (
    loopIndex: number,
    output: any,
    integration?: HarnessIntegration
  ) => void;
  /** Snapshot of in-flight finalStep output already sent to the dashboard. */
  getFinalStepBufferedOutput?: (loopIndex: number) => CliOutput | undefined;
  onFinalStepStatusMessage?: (
    loopIndex: number,
    message: string,
    severity: string
  ) => void;
  /** WorkspaceSnapshotService instance — shared across the workflow run */
  snapshotService?: WorkspaceSnapshotService;
  /** Callback to emit live snapshot data to the webview after a prompt completes */
  onSnapshotCaptured?: (
    target: ExecutionTarget,
    snapshot: WorkspaceSnapshot
  ) => void;
  /**
   * Spawn a PTY session for interactive script execution.
   * Wraps the script in a shell so PTY interactive input works correctly.
   * Sends TERMINAL_STARTED / TERMINAL_OUTPUT / TERMINAL_ENDED to the webview and
   * resolves with the process exit code when the PTY exits.
   * Only available when running inside the VS Code extension (not CLI mode).
   */
  spawnScriptPty?: (options: {
    /** Human-readable step label shown in the terminal tab header. */
    stepName: string;
    /** Signed step index used as the CLI output slot. */
    stepIndex: number;
    /** Parallel group identity for grouped queue steps. */
    parallelGroupId?: string;
    /** Resource-registry key for the owning execution target. */
    targetKey: string;
    /** Raw script string from the step definition (e.g. ".ctrlyoke/scripts/check.py arg"). */
    script: string;
    /** Optional shell executable for inline script execution. */
    shell?: string;
    /** Working directory for the script process. */
    cwd: string;
    /** Environment overrides for the script process. */
    env?: Record<string, string>;
    /** Workflow variables exposed as CTRLYOKE_VAR_<NAME>. */
    vars?: Record<string, string>;
    /** Called for each output chunk — used to stream text to the CliOutput panel. */
    onOutput: (chunk: string) => void;
    /** Maximum runtime in milliseconds before the PTY is killed. */
    timeout: number;
    /** Called when the PTY is killed because its timeout expired. */
    onTimeout?: () => void;
    onSessionCreated?: (sessionId: string) => void;
    onSessionEnded?: () => void;
  }) => Promise<
    | number
    | {
        exitCode: number;
        errored?: boolean;
        error?: string;
        cancelled?: boolean;
      }
  >;
  targetRunIndices?: Map<string, number>;
  /**
   * The definitionRevision producing this run's current output, plus the snapshot to
   * commit before its first attempt. A getter so it reflects the live queue definition
   * (append/edit can advance it mid-run), evaluated fresh on every output write.
   */
  getDefinitionRevisionContext?: () => DefinitionRevisionContext | undefined;
  /** Timeline-backed response source for prior-context prompt construction. */
  resolvePriorContextItems?: WorkflowContext["resolvePriorContextItems"];
}

export type ParallelGroupJoinResult =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly diagnostic: string };

type ExecutionTarget = WorkflowAttemptTarget;
type FinalPassTarget = Extract<
  ExecutionTarget,
  { kind: typeof FINAL_STEP_PHASES.FINAL_STEP }
>;

/**
 * A usage-limit pause a failed target asks for under `--wait-for-quota`, with
 * the failure status message it held back: the message reads as a normal
 * "Stopping workflow" failure unless the run then pauses (or stops or resumes)
 * instead of ending `error`.
 */
interface TargetQuotaPause {
  readonly reason: WorkflowPauseReason;
  readonly target: ExecutionTarget;
  /** The attempt that failed. */
  readonly attemptIndex: number;
  readonly failureLabel: string;
  readonly failureReason: string;
  readonly timestampMs: number;
}

/** What `pauseForQuotaFailure` did with a failure that would end the run `error`. */
const QUOTA_FAILURE_OUTCOMES = {
  /** No pause: the caller ends the run `error` as without the flag. */
  NOT_HANDLED: "notHandled",
  /** The run paused (with this or a user pause's reason). */
  PAUSED: "paused",
  /** A stop reached the run while it paused; it is now stopped. */
  STOPPED: "stopped",
  /** A resume cancelled the pause; the rewound work runs again now. */
  RESUMED: "resumed",
} as const;
type QuotaFailureOutcome =
  (typeof QUOTA_FAILURE_OUTCOMES)[keyof typeof QUOTA_FAILURE_OUTCOMES];

function getExecutionTargetRunKey(target: ExecutionTarget): string {
  return outputTargetKey(target);
}

function isStepEnabled(step: WorkflowStep | undefined | null): boolean {
  return step != null && step.enabled !== false;
}

/** Map condition-authored script fields through the shared comparison resolver. */
function toReportedConditionProperties(condition: ScriptProperties) {
  return resolveReportedScriptProperties({
    script: condition.script,
    env: condition.env,
    compareSource: condition.compareSource,
    operator: condition.operator,
    expected: condition.expected,
    ignoreCase: condition.ignoreCase,
    timeoutSec: condition.timeoutSec,
    shell: condition.shell,
  });
}

type PromptFailureDisposition =
  | {
      outcome: typeof WORKFLOW_EXECUTION_OUTCOMES.RETRY;
      nextErrorRetryCount?: number;
    }
  | { outcome: typeof WORKFLOW_EXECUTION_OUTCOMES.CONTINUE }
  | { outcome: typeof WORKFLOW_EXECUTION_OUTCOMES.STOP };

type PhaseDisposition = {
  outcome: WorkflowExecutionOutcome;
  actionText?: string;
  nextAttemptIndex?: number;
  nextErrorRetryCount?: number;
  retryScope?: typeof RETRY_PROMPT_SEND_DISPOSITIONS.RETRY_WHOLE_STEP;
};

function canRetryErrorBehavior(
  errorBehavior: ErrorBehavior,
  attemptIndex: number
): boolean {
  return (
    isErrorBehaviorRetry(errorBehavior.onError) &&
    attemptIndex < (errorBehavior.maxRetries ?? DEFAULT_ERROR_BEHAVIOR_RETRIES)
  );
}

/** True when an errorBehavior policy retries only the phase that errored. */
function isPhaseRetryPolicy(
  errorBehavior: ErrorBehavior | null | undefined
): boolean {
  return errorBehavior?.onError === ERROR_BEHAVIOR_ACTIONS.RETRY_PHASE;
}

function getErrorBehaviorDecision(
  errorBehavior: ErrorBehavior,
  errorRetryCount: number
): { canRetry: boolean; action: ConditionAction; actionText: string } {
  const maxRetries = errorBehavior.maxRetries ?? DEFAULT_ERROR_BEHAVIOR_RETRIES;
  const canRetry = canRetryErrorBehavior(errorBehavior, errorRetryCount);
  if (canRetry) {
    return {
      canRetry,
      action: CONDITION_ACTIONS.RETRY,
      actionText: `${isPhaseRetryPolicy(errorBehavior) ? "retry phase" : "retry"} ${errorRetryCount + 1} of ${formatRetryDenominator(maxRetries)}`,
    };
  }
  const action =
    errorBehavior.onError === CONDITION_ACTIONS.CONTINUE
      ? CONDITION_ACTIONS.CONTINUE
      : CONDITION_ACTIONS.STOP_WORKFLOW;
  // Name the configured action itself ("stopWorkflow", "continue"), never an
  // internal outcome such as "stop".
  return { canRetry, action, actionText: action };
}

/** Phase label for a dispatch-phase variable substitution failure. */
const VAR_SUBSTITUTION_PHASE_LABEL = "Variable substitution";
const SCRIPT_STEP_PRESET_PHASE_LABEL = "Script step preset";
const EMPTY_STEP_PHASE_LABEL = "Empty step";
const UNRESOLVED_STEP_PRESET_PHASE_LABEL = "Unresolved step preset";

class UnresolvedStepPresetError extends EmptyStepError {}

/**
 * A dispatch substitution failure as an errored evaluation, so it takes the
 * same `errorBehavior` route as a condition script that could not run.
 */
function evaluationErrorResult(
  message: string,
  duration = 0
): EvaluationResult {
  return {
    passed: false,
    actual: "",
    errored: true,
    stdout: "",
    stderr: "",
    result: "",
    error: message,
    duration,
  };
}

function getAttemptStartReason(
  attemptIndex: number
): TimelineAttemptStartReason {
  return attemptIndex > 0
    ? TIMELINE_ATTEMPT_START_REASONS.RETRY
    : TIMELINE_ATTEMPT_START_REASONS.INITIAL;
}

/**
 * A field checked for unresolved `{{var}}` placeholders. `fencedCodeProtected`
 * must match that field's entry in `VarSubstitutionPolicy` (prompt bodies and
 * retry prompts): substitution leaves fenced placeholders literal there, so
 * the check must skip them too.
 */
interface VariableCheckField {
  field: string;
  value: string | undefined;
  fencedCodeProtected?: boolean;
}

/**
 * Drives the sequential execution loop for a ctrlyoke workflow.
 *
 * The outer loop has two phases:
 *   1. **Queue phase** — drains normal prompts via `promptQueue.hasNext()`.
 *   2. **finalStep phase** — runs the orchestrator gate once the queue is empty.
 *      If the gate appends new prompts, the outer loop repeats
 *      (queue → finalStep → queue → …).
 *
 * Pause requests are honored only at a fully finalized step boundary: response
 * persistence, post-conditions, attempt completion, stats, and queue advancement
 * all finish before execution transitions from PAUSING to PAUSED.
 */
export class WorkflowExecutor {
  private readonly waitingResponseTargets = new Set<string>();
  /** Run-start view built by `execute()` when the context supplies none. */
  private fallbackRunStartView: RunStartView | undefined;
  private readonly targetExecutionErrors = new Map<string, unknown>();
  private readonly targetRunStopReasons = new Map<string, WorkflowStopReason>();
  /** Usage-limit pauses recorded by a failed target, taken where the run would end `error`. */
  private readonly targetQuotaPauses = new Map<string, TargetQuotaPause>();
  /**
   * The reset each `--wait-for-quota` pause of this run waited for, by
   * harness. Kept across the CLI's resumes (the executor is reused) and
   * cleared when a fresh run starts.
   */
  private readonly quotaWaitResetsByHarness = new Map<string, number>();
  /**
   * Parallel members whose child was stopped directly (D9), by run key. A
   * mark lives only until its member's outcome is handed to the group, the
   * member is claimed again, or a new execution cycle finds the member no
   * longer settled CANCELLED (see `pruneStaleJoinMarks`).
   */
  private readonly membersStoppingWorkflowAtJoin = new Map<
    string,
    ExecutionTarget
  >();
  /**
   * Abort controllers of the sequential steps in flight, by run key. An
   * ad-hoc promotion adopts such a step as a group member, and a group's
   * fail-fast cancels it through this signal as it does a dispatched member
   * through the group's.
   */
  private readonly sequentialStepAborts = new Map<string, AbortController>();
  private readonly noTurnStartedTargets = new Set<string>();
  private readonly scriptExecutionReporter: ScriptExecutionReporter;
  private activeParallelGroupRun:
    ParallelGroupRun<WorkflowExecutionContext> | undefined;
  private activeParallelGroupPreflightMembers:
    Map<number, ParallelGroupPreflightMember> | undefined;
  private parallelGroupJoinQueue: Promise<void> = Promise.resolve();
  private readonly subWorkflowRunner: SubWorkflowStepRunner;
  /**
   * The context and snapshot strategy of the execution currently draining the
   * queue. An ad-hoc promotion arrives from outside the loop and needs both to
   * start the promoted group's run beside the in-flight anchor.
   */
  private activeExecution:
    | {
        readonly context: WorkflowExecutionContext;
        readonly snapshotStrategy: "git" | "filesystem" | undefined;
      }
    | undefined;
  /**
   * A group run started by an ad-hoc promotion while its anchor was still
   * executing sequentially. The sequential settlement consumes it; it is never
   * re-created by the queue loop for the same group.
   */
  private promotedParallelGroupRun:
    | {
        readonly groupId: string;
        readonly run: ParallelGroupRun<WorkflowExecutionContext>;
        readonly outcome: Promise<ParallelGroupOutcome>;
      }
    | undefined;
  /**
   * A sequential step can become a group's started anchor while it is still
   * executing. Keep its captured before-state until the promoted group has
   * settled so the group snapshot retains the original undo boundary.
   */
  private readonly pendingSequentialSnapshotBeforeStates = new Map<
    string,
    RawWorkspaceState
  >();
  /**
   * Whether the current (or last) execution ended on a pause `execute()`
   * confirmed. Settlement reads this instead of the run's status: a Continue
   * pressed once the pause is confirmed makes the run RUNNING before the
   * settlement starts, and the run still ended on that pause. Cleared when
   * the queue loop carries on in place after such a Continue, and when a
   * new execution begins (`beginExecution`): a start that fails before
   * `execute()` must not settle on an earlier execution's pause.
   */
  private pauseConfirmed = false;
  /** Usage-guard notices already logged this execution, so each logs once. */
  private readonly usageGuardNotices = new Set<string>();
  /**
   * The usage guard's fallback harness and model per step, keyed by
   * `usageGuardFallbackKey`. Set by the pre-dispatch check, applied to that
   * step's dispatch and retries, and decided afresh at its next check.
   */
  private readonly usageGuardFallbacks = new Map<
    string,
    { harness: HarnessId; model: string }
  >();

  constructor(
    private readonly promptQueue: PromptQueue,
    private readonly endConditionHandler: EndConditionHandler,
    private readonly endConditionEvaluator: EndConditionEvaluator,
    private readonly platform: PlatformAdapter,
    _userFeedbackSink?: UserFeedbackSink,
    private readonly secretGrantTrustStore: Pick<
      SecretGrantsTrustStore,
      "getDecision"
    > = secretGrantsTrustStore,
    private readonly dashboardHostActions?: Pick<
      DashboardHostActions,
      "focusDashboard"
    >
  ) {
    this.subWorkflowRunner = new SubWorkflowStepRunner({
      promptQueue: this.promptQueue,
      platform: this.platform,
      getRunStartView: (context) => this.getRunStartView(context),
      settleNonHarnessStep: (options) => this.settleNonHarnessStep(options),
      isParallelGroupMemberTarget: (target) =>
        this.isParallelGroupMemberTarget(target),
      getRunIndexForTarget: (context, target) =>
        this.getRunIndexForTarget(context, target),
      markMemberStoppingWorkflowAtJoin: (target) =>
        this.membersStoppingWorkflowAtJoin.set(
          getExecutionTargetRunKey(target),
          target
        ),
      getPromptFileResolutionOptions: (context) =>
        this.getPromptFileResolutionOptions(context),
      reportStatus: (context, target, attemptIndex, message, severity) =>
        void this.trackStatusMessage(
          context,
          target,
          attemptIndex,
          message,
          severity
        ),
      getParallelGroupStartBoundary: (stepIndex) =>
        this.getParallelGroupStartBoundary(stepIndex),
    });
    this.scriptExecutionReporter = new ScriptExecutionReporter(
      endConditionEvaluator
    );
    this.promptQueue.onDidMergeDiskSteps((steps) => {
      const groupRun = this.activeParallelGroupRun;
      if (!groupRun) {
        this.admitMergedPromotionMembers(steps);
        return;
      }
      const group = this.promptQueue
        .getState()
        .parallelGroups.find((candidate) => candidate.id === groupRun.group.id);
      if (!group) {
        return;
      }
      const survivingIds = steps
        .map((step) => step._runtime?.stepId)
        .filter((stepId): stepId is string => stepId !== undefined)
        .filter((stepId) => {
          const index = this.promptQueue
            .getState()
            .steps.findIndex(
              (candidate) => candidate._runtime?.stepId === stepId
            );
          return index >= group.startIndex && index <= group.endIndex;
        });
      groupRun.reconcileMembers(survivingIds);
    });
  }

  private getRuntime() {
    return this.promptQueue.getRuntimeStateMachine();
  }

  /** Call `onStop` when the run starts cancelling or stops. */
  private subscribeToRuntimeStop(onStop: () => void): { dispose(): void } {
    return this.getRuntime().onDidTransition((transition) => {
      if (
        transition.current.status === EXECUTION_STATES.CANCELLING ||
        transition.current.status === EXECUTION_STATES.STOPPED
      ) {
        onStop();
      }
    });
  }

  /**
   * Capture the workspace state, ending the capture at once if the run is
   * stopped (or the group's signal aborts) while it is in progress. A stop
   * that happened before the call does not abort it, so a stopped step still
   * records the after-state for its undo.
   *
   * @throws SnapshotUnavailableError when the capture is aborted or its
   *   filesystem walk exceeds its budget.
   */
  private async captureWorkspaceStateUntilStopped(
    snapshotService: WorkspaceSnapshotService,
    strategy: "git" | "filesystem",
    context: WorkflowExecutionContext
  ): Promise<RawWorkspaceState> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const status = this.getRuntime().status;
    // A run already stopping keeps moving (CANCELLING → STOPPED) while the
    // after-state is captured; that transition is not a new stop.
    const stopSubscription =
      status === EXECUTION_STATES.CANCELLING ||
      status === EXECUTION_STATES.STOPPED
        ? undefined
        : this.subscribeToRuntimeStop(abort);
    context.abortSignal?.addEventListener("abort", abort, { once: true });
    try {
      return await snapshotService.captureWorkspaceState(
        context.executionWorkspace.executionRoot,
        strategy,
        context.executionWorkspace.namedWorkspaceRoots,
        { signal: controller.signal }
      );
    } finally {
      stopSubscription?.dispose();
      context.abortSignal?.removeEventListener("abort", abort);
    }
  }

  private takeTargetRunStopReason(
    target: ExecutionTarget
  ): WorkflowStopReason | undefined {
    const key = getExecutionTargetRunKey(target);
    const reason = this.targetRunStopReasons.get(key);
    this.targetRunStopReasons.delete(key);
    return reason;
  }

  /**
   * Take and forget the usage-limit pauses `targets` recorded. Every path that
   * settles a target drains it, whatever the outcome: the executor is reused
   * across the CLI's resumes, so a stale entry would otherwise turn a later,
   * unrelated failure of the same target into a pause.
   */
  private takeQuotaPauses(
    targets: readonly ExecutionTarget[]
  ): Map<string, TargetQuotaPause> {
    const taken = new Map<string, TargetQuotaPause>();
    for (const target of targets) {
      const key = getExecutionTargetRunKey(target);
      const pause = this.targetQuotaPauses.get(key);
      this.targetQuotaPauses.delete(key);
      if (pause) taken.set(key, pause);
    }
    return taken;
  }

  /**
   * Post the failure messages `pauses` held back. `stopping`: the run ends
   * `error` after all, so each reads as it would without `--wait-for-quota`;
   * otherwise each reads as a plain failure the run is about to wait out.
   */
  private async reportHeldQuotaFailures(
    pauses: Iterable<TargetQuotaPause>,
    context: WorkflowExecutionContext,
    stopping: boolean
  ): Promise<void> {
    for (const pause of pauses) {
      await this.trackStatusMessage(
        context,
        pause.target,
        pause.attemptIndex,
        stopping
          ? `${pause.failureLabel}. Stopping workflow. ${pause.failureReason}`
          : `${pause.failureLabel}. ${pause.failureReason}`,
        stopping
          ? STATUS_MESSAGE_SEVERITY.ERROR
          : STATUS_MESSAGE_SEVERITY.WARNING,
        pause.timestampMs
      );
    }
  }

  /** Drain `targets`' usage-limit pauses where no pause is decided: they end as plain failures. */
  private async dropQuotaPauses(
    targets: readonly ExecutionTarget[],
    context: WorkflowExecutionContext
  ): Promise<void> {
    await this.reportHeldQuotaFailures(
      this.takeQuotaPauses(targets).values(),
      context,
      true
    );
  }

  /**
   * Where failed targets would end the run `error`: if every terminally failed
   * outcome failed on a usage limit it can wait out (`handleHarnessFailure`
   * recorded the pause), return the work to pending, as `continue` rewinds an
   * `error` run, and pause until the latest reset instead. A member resolved by
   * `onError: continue` is not terminal, and a fail-fast sibling cancelled by
   * the failure is not a failure (it re-runs on resume like any cancelled
   * member). One terminal failure for another reason keeps the run ending
   * `error` with that failure's stop reason. Every outcome's entry is drained,
   * and the failure messages they held back are posted.
   *
   * Once the work is rewound the failure is gone, so the run must not end
   * `error` any more: a stop that reaches it while it pauses stops it, and a
   * resume that cancels the pause runs the rewound work again.
   */
  private async pauseForQuotaFailure(
    outcomes: readonly StepExecutionOutcome[],
    context: WorkflowExecutionContext
  ): Promise<QuotaFailureOutcome> {
    const pauses = this.takeQuotaPauses(
      outcomes.map((outcome) => outcome.target)
    );
    const outcome = await this.decideQuotaPause(outcomes, pauses, context);
    if (outcome === QUOTA_FAILURE_OUTCOMES.NOT_HANDLED) {
      await this.reportHeldQuotaFailures(pauses.values(), context, true);
    }
    return outcome;
  }

  private async decideQuotaPause(
    outcomes: readonly StepExecutionOutcome[],
    pauses: Map<string, TargetQuotaPause>,
    context: WorkflowExecutionContext
  ): Promise<QuotaFailureOutcome> {
    const failed = outcomes.filter(
      (outcome) =>
        outcome.status === PROMPT_TERMINAL_STATUS.FAILED &&
        outcome.terminalFailure !== false
    );
    const failedPauses = failed.map((outcome) =>
      pauses.get(getExecutionTargetRunKey(outcome.target))
    );
    if (
      failedPauses.length === 0 ||
      failedPauses.some((pause) => pause === undefined)
    ) {
      return QUOTA_FAILURE_OUTCOMES.NOT_HANDLED;
    }
    const limited = failedPauses as TargetQuotaPause[];
    const runtime = this.getRuntime();
    // Only a running (or already pausing) run can pause. A stop that got here
    // first must leave the failure recorded, so nothing is rewound.
    if (
      runtime.status !== EXECUTION_STATES.RUNNING &&
      runtime.status !== EXECUTION_STATES.PAUSING
    ) {
      return QUOTA_FAILURE_OUTCOMES.NOT_HANDLED;
    }
    const reason = limited
      .map((pause) => pause.reason)
      .reduce((latest, next) =>
        (next.resumeAt ?? 0) > (latest.resumeAt ?? 0) ? next : latest
      );
    // Enter PAUSING before the queue changes, so a stop racing the rewind
    // meets a pausing run. A user pause already under way keeps its reason,
    // and then this is not a usage-limit pause: nothing below announces or
    // records one.
    runtime.pause(reason);
    const finalTarget = failed
      .map((outcome) => outcome.target)
      .find(
        (target): target is FinalPassTarget =>
          target.kind === FINAL_STEP_PHASES.FINAL_STEP
      );
    const rewound = finalTarget
      ? await this.rewindFinalPassForQuotaPause(finalTarget, context)
      : await this.promptQueue.rewindTerminalFailureForQuotaPause();
    if (!rewound) {
      // Nothing to re-run on resume; the caller ends the run `error`.
      return QUOTA_FAILURE_OUTCOMES.NOT_HANDLED;
    }
    // From here the failures are no longer the run's end: post them as such
    // (and take them out of `pauses`, which still owes a message only for
    // what is left).
    await this.reportHeldQuotaFailures(limited, context, false);
    for (const pause of limited) {
      pauses.delete(getExecutionTargetRunKey(pause.target));
    }
    // Re-read after every await: the rewind and the commit both write, and a
    // stop or a resume may reach the run during either.
    if (this.getRuntime().status !== EXECUTION_STATES.CANCELLING) {
      await this.promptQueue.commitRuntimeTransition();
    }
    switch (this.getRuntime().status) {
      case EXECUTION_STATES.CANCELLING:
        if (runtime.confirmStopped()) {
          await this.promptQueue.commitRuntimeTransition();
        }
        return QUOTA_FAILURE_OUTCOMES.STOPPED;
      case EXECUTION_STATES.STOPPED:
        return QUOTA_FAILURE_OUTCOMES.STOPPED;
      case EXECUTION_STATES.RUNNING:
        Log.info(
          "[WorkflowExecutor] Usage-limit pause cancelled by a resume; running the failed work again"
        );
        return QUOTA_FAILURE_OUTCOMES.RESUMED;
      default:
        break;
    }
    // Whether the pause about to be confirmed is this call's: a user pause
    // that was under way, or one requested after a resume cancelled this one,
    // carries its own reason.
    const ownsPause = runtime.getSnapshot().pauseReason === reason;
    if (
      !(await this.confirmPauseAndStop(
        "[WorkflowExecutor] Workflow paused on a usage limit"
      ))
    ) {
      return QUOTA_FAILURE_OUTCOMES.NOT_HANDLED;
    }
    if (!ownsPause) {
      return QUOTA_FAILURE_OUTCOMES.PAUSED;
    }
    // Every limited member's harness, so the rollover check covers each.
    for (const { reason: limit } of limited) {
      if (limit.harnessId && limit.resetAt !== undefined) {
        const previous = this.quotaWaitResetsByHarness.get(limit.harnessId);
        if (previous === undefined || limit.resetAt > previous) {
          this.quotaWaitResetsByHarness.set(limit.harnessId, limit.resetAt);
        }
      }
    }
    Log.info(
      `[WorkflowExecutor] Pausing until ${new Date(reason.resumeAt ?? 0).toISOString()}: ${reason.message}`
    );
    const announced = limited.find((pause) => pause.reason === reason);
    if (announced && reason.message) {
      await this.trackStatusMessage(
        context,
        announced.target,
        // The wait is the run's, not the limited attempt's.
        undefined,
        reason.message,
        STATUS_MESSAGE_SEVERITY.WARNING
      );
    }
    return QUOTA_FAILURE_OUTCOMES.PAUSED;
  }

  /**
   * The pause a failed step's own error asks for under `--wait-for-quota`:
   * the error must be one the step's harness's classifier recognizes and the
   * reset time must be known (the stored quota window when it reports the
   * window exhausted, else the time in the error text) and still ahead.
   */
  private async resolveQuotaWaitPause(
    context: WorkflowExecutionContext,
    harnessId: HarnessId | undefined,
    failureReason: string
  ): Promise<WorkflowPauseReason | undefined> {
    if (!context.waitForQuota || !harnessId) return undefined;
    const now = this.usageGuardNow();
    const classified = classifyHarnessQuotaError(harnessId, failureReason, now);
    if (!classified.exhausted) return undefined;
    const stored = await Promise.resolve(
      context.readHarnessQuota?.(harnessId)
    ).catch(() => undefined);
    const resetAt = exhaustedQuotaResetAt(stored, now) ?? classified.resetAt;
    if (resetAt === undefined || resetAt <= now) return undefined;
    if (
      !isPlausibleQuotaWaitReset(
        resetAt,
        now,
        this.quotaWaitResetsByHarness.get(harnessId)
      )
    ) {
      Log.info(
        `[WorkflowExecutor] Not waiting for ${harnessId}'s usage limit: the reset ${new Date(resetAt).toISOString()} is not a plausible quota window`
      );
      return undefined;
    }
    return buildQuotaWaitPauseReason(harnessId, resetAt, failureReason);
  }

  /**
   * The failed final pass goes back to the state a usage-guard pause before
   * the final step leaves: phase `queue` at the same pass number. On resume
   * the executor loop then runs exactly what `continue` runs on the same run
   * ended `error`: steps the pass appended before failing drain first, then
   * the pass runs again under its own number. Out-of-process appends are
   * merged now, as `continue` reads them from disk, so the order cannot
   * depend on when the file watcher catches up.
   */
  private async rewindFinalPassForQuotaPause(
    target: FinalPassTarget,
    context: WorkflowExecutionContext
  ): Promise<boolean> {
    await this.promptQueue.mergeDiskStepsUnderLock();
    await this.setFinalStepRuntime(context, {
      phase: FINAL_STEP_PHASES.QUEUE,
      loopCount: target.loopIndex,
    });
    return true;
  }

  /**
   * Execute the workflow. Supports resume from a paused or previously-stopped
   * run — the queue's `currentIndex` and `finalStepRuntime` phase are both
   * restored from the working file before this is called, so the loop picks up
   * exactly where it left off.
   */
  async execute(
    _defaultIntegration: HarnessIntegration,
    context: WorkflowExecutionContext
  ): Promise<void> {
    this.clearResponseWaitState();
    this.fallbackRunStartView = undefined;
    this.pruneStaleJoinMarks();
    this.pauseConfirmed = false;
    const runtime = this.promptQueue.getRuntimeStateMachine();
    if (runtime.startTime === undefined) {
      this.usageGuardNotices.clear();
      this.quotaWaitResetsByHarness.clear();
    }
    this.usageGuardFallbacks.clear();
    if (runtime.startExecution()) {
      await this.promptQueue.commitRuntimeTransition();
    }
    if (runtime.startExecutionTimer()) {
      await this.promptQueue.commitRuntimeTransition({
        persist: false,
        emitStateChange: false,
      });
    }

    await this.showDashboard();

    if (
      await this.checkStepLimit(
        this.getRunStartWorkflow(context).maxSteps,
        this.promptQueue.getState().steps.length
      )
    ) {
      return;
    }

    this.logWorkflowStart(context, this.promptQueue.getProgress().total);

    const snapshotStrategy = await this.selectSnapshotStrategy(context);
    // Published for the duration of the drain so an out-of-loop admission
    // (Run in Parallel / an MCP live join) can start a promoted group's run
    // with the same context and snapshot strategy the loop would have used.
    this.activeExecution = { context, snapshotStrategy };
    try {
      await this.initializeFinalStepRuntime(context);

      const getFinalStep = () => this.promptQueue.getWorkflowFile().finalStep;

      const initialFinalStep = getFinalStep();

      // Only skip the queue drain and go straight to the finalStep when resuming
      // a run that was interrupted mid-finalStep AND there are no pending queue
      // items waiting to run. If there are pending items (e.g. an ephemeral
      // prompt was appended to a completed workflow), drain the queue first so
      // the new prompts are not skipped.
      let runFinalStepFirst =
        !!initialFinalStep &&
        this.promptQueue.getFinalStepRuntime()?.phase ===
          FINAL_STEP_PHASES.FINAL_STEP &&
        !this.promptQueue.hasNext();
      while (true) {
        if (!runFinalStepFirst) {
          while (this.promptQueue.hasNext()) {
            // Never claim the next step once a stop is under way: claiming
            // starts it, and the stopped outcome would then cancel it and
            // advance past it without it ever running.
            if (
              runtime.status === EXECUTION_STATES.STOPPED ||
              runtime.status === EXECUTION_STATES.CANCELLING
            ) {
              break;
            }
            const state = this.promptQueue.getState();
            if (
              await this.checkExecutionTimeLimit(
                this.promptQueue.getProgress().total
              )
            ) {
              break;
            }
            const group = state.parallelGroups.find((candidate) => {
              if (candidate.startIndex === state.currentIndex) {
                return true;
              }
              // A sequential anchor advances currentIndex when it settles. If
              // it was promoted while in flight, resume at the next unsettled
              // member but keep the group's original start boundary.
              return (
                state.currentIndex > candidate.startIndex &&
                state.currentIndex <= candidate.endIndex &&
                state.steps
                  .slice(candidate.startIndex, state.currentIndex)
                  .every((step) => step._runtime?.completedAt !== undefined)
              );
            });
            if (group) {
              // A promoted group's run is already under way beside its anchor.
              if (
                this.promotedParallelGroupRun?.groupId !== group.id &&
                (await this.pauseIfUsageGuardTriggered(
                  state.steps
                    .slice(group.startIndex, group.endIndex + 1)
                    .map((step, offset) => ({
                      step,
                      viewIndex: group.startIndex + offset,
                    }))
                    .filter(
                      ({ step }) => step._runtime?.completedAt === undefined
                    ),
                  context
                ))
              ) {
                break;
              }
              const groupOutcome = await this.executeParallelGroup(
                group,
                context,
                snapshotStrategy
              );
              if (
                groupOutcome.paused &&
                this.getRuntime().status === EXECUTION_STATES.CANCELLING
              ) {
                // A stop that reached the paused run while this loop unwound
                // deferred to a coordinator that has already returned.
                if (this.getRuntime().confirmStopped()) {
                  await this.promptQueue.commitRuntimeTransition();
                }
              }
              if (
                groupOutcome.paused ||
                groupOutcome.stopped ||
                groupOutcome.terminalFailure
              ) {
                break;
              }
              continue;
            }

            const target: ExecutionTarget = {
              kind: FINAL_STEP_PHASES.QUEUE,
              stepIndex: state.currentIndex,
            };
            const prompt = state.steps[state.currentIndex];
            const stepId = prompt?._runtime?.stepId;
            if (!stepId) {
              throw new Error(
                `Cannot dispatch queue step ${state.currentIndex}: missing stepId`
              );
            }
            // Before the claim: claiming marks the step started, and a paused
            // step must stay unstarted so resuming dispatches it.
            if (
              await this.pauseIfUsageGuardTriggered(
                [{ step: prompt, viewIndex: state.currentIndex }],
                context
              )
            ) {
              break;
            }
            const claim = await this.claimStepById(
              stepId,
              Date.now(),
              context.executionWorkspace.stateRoot
            );
            if (claim.status === STEP_CLAIM_OUTCOMES.MISSING) {
              continue;
            }
            if (claim.status !== STEP_CLAIM_OUTCOMES.CLAIMED) {
              throw new Error(
                `Cannot dispatch step ${stepId}: claim ${claim.status}`
              );
            }
            const outcome = await this.executeSequentialStep(
              { ...target, stepIndex: claim.stepIndex },
              claim.step,
              context,
              snapshotStrategy
            );
            const shouldContinue = await this.commitSequentialOutcome(
              outcome,
              context
            );

            if (!shouldContinue) {
              break;
            }
          }
        }

        runFinalStepFirst = false;

        const statusAfterQueue = runtime.status;
        // Resume can race the short unwind after a confirmed pause. If it does,
        // keep using this execution loop instead of skipping the remaining queue.
        if (
          statusAfterQueue === EXECUTION_STATES.RUNNING &&
          this.promptQueue.hasNext()
        ) {
          // The pause it confirmed no longer ends this execution.
          this.pauseConfirmed = false;
          continue;
        }
        if (statusAfterQueue !== EXECUTION_STATES.RUNNING) {
          break;
        }

        const currentFinalStep = getFinalStep();
        if (!currentFinalStep) {
          break;
        }
        if (
          await this.checkExecutionTimeLimit(
            this.promptQueue.getProgress().total
          )
        ) {
          break;
        }

        // Initialize runtime if a final step was added after execution started
        if (!this.promptQueue.getFinalStepRuntime()) {
          await this.setFinalStepRuntime(context, {
            phase: FINAL_STEP_PHASES.QUEUE,
            loopCount: 0,
          });
        }

        if (
          await this.pauseIfUsageGuardTriggered(
            [{ step: currentFinalStep, viewIndex: -1 }],
            context
          )
        ) {
          break;
        }

        const finalStepRuntime = this.promptQueue.getFinalStepRuntime();
        const loopIndex = finalStepRuntime?.loopCount ?? 0;
        const queueSizeBefore = this.promptQueue.getState().steps.length;

        await this.setFinalStepRuntime(context, {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: loopIndex,
          status: STEP_STATUS.RUNNING,
          startedAt: Date.now(),
        });

        const finalTarget: ExecutionTarget = {
          kind: FINAL_STEP_PHASES.FINAL_STEP,
          loopIndex,
        };
        const finalOutcome = await this.executeWithSnapshot(
          finalTarget,
          currentFinalStep,
          context,
          snapshotStrategy
        );
        await this.settleCoordinationParticipant(finalOutcome.target, context);
        const shouldContinue =
          finalOutcome.status === PROMPT_TERMINAL_STATUS.COMPLETED;
        if (finalOutcome.status !== PROMPT_TERMINAL_STATUS.FAILED) {
          await this.dropQuotaPauses([finalOutcome.target], context);
        }

        if (finalOutcome.status === PROMPT_TERMINAL_STATUS.NO_TURN_STARTED) {
          await this.persistInterruptedFinalStepRuntime(context);
          break;
        }

        if (!shouldContinue) {
          if (finalOutcome.status === PROMPT_TERMINAL_STATUS.FAILED) {
            const stopReason = this.takeTargetRunStopReason(
              finalOutcome.target
            );
            const quotaOutcome = await this.pauseForQuotaFailure(
              [finalOutcome],
              context
            );
            if (quotaOutcome === QUOTA_FAILURE_OUTCOMES.RESUMED) {
              // The pass was rewound and the pause cancelled: drain what it
              // appended, then run it again, as on a resume.
              continue;
            }
            if (quotaOutcome !== QUOTA_FAILURE_OUTCOMES.NOT_HANDLED) {
              break;
            }
            runtime.fail(stopReason);
            await this.promptQueue.commitRuntimeTransition();
          } else if (
            finalOutcome.status === PROMPT_TERMINAL_STATUS.CANCELLED &&
            runtime.status === EXECUTION_STATES.CANCELLING
          ) {
            runtime.confirmStopped();
            await this.promptQueue.commitRuntimeTransition();
          }
          await this.persistInterruptedFinalStepRuntime(context);
          break;
        }

        const statusAfterFinal = runtime.status;
        if (
          statusAfterFinal === EXECUTION_STATES.STOPPED ||
          statusAfterFinal === EXECUTION_STATES.CANCELLING ||
          statusAfterFinal === EXECUTION_STATES.ERROR
        ) {
          await this.persistInterruptedFinalStepRuntime(context);
          break;
        }

        // An out-of-process writer (MCP append_step, a script final step)
        // may have appended work the file watcher hasn't merged yet.
        await this.promptQueue.mergeDiskStepsUnderLock();
        const queueSizeAfter = this.promptQueue.getState().steps.length;
        if (queueSizeAfter > queueSizeBefore) {
          const hitQueueSizeLimit = await this.checkStepLimit(
            this.getRunStartWorkflow(context).maxSteps,
            queueSizeAfter
          );
          if (hitQueueSizeLimit) {
            break;
          }

          await this.settleFinalStepRuntime(context, {
            phase: FINAL_STEP_PHASES.QUEUE,
            loopCount: loopIndex + 1,
            status: STEP_STATUS.COMPLETED,
            startedAt:
              this.promptQueue.getFinalStepRuntime()?.startedAt ?? Date.now(),
            completedAt: Date.now(),
          });

          if (
            await this.confirmPauseAndStop(
              "[WorkflowExecutor] Workflow paused after final step appended queue work"
            )
          ) {
            break;
          }

          continue;
        }

        await this.settleFinalStepRuntime(context, {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: loopIndex,
          status: STEP_STATUS.COMPLETED,
          startedAt: this.promptQueue.getFinalStepRuntime()?.startedAt,
          completedAt: Date.now(),
        });

        if (
          await this.confirmPauseAndStop(
            "[WorkflowExecutor] Workflow paused after final step"
          )
        ) {
          break;
        }

        break;
      }

      Log.info("[WorkflowExecutor] Workflow execution complete");
      await this.finalizeWorkflowExecution();
      this.logWorkflowCompletion(context, this.promptQueue.getProgress().total);
    } finally {
      this.activeExecution = undefined;
    }
  }

  private async preflightGroup(
    group: ParallelGroupDefinition,
    context: WorkflowExecutionContext
  ) {
    const preflight = await preflightParallelGroup(
      this.getParallelGroupPreflightOptions(group, context, true)
    );

    Log.info(
      `[WorkflowExecutor] ${formatParallelStepsLabel(group)}: effective width ${preflight.effectiveWidth}`
    );
    if (preflight.issues.length > 0) {
      await Promise.all(
        preflight.members.map((member) =>
          context.releaseTargetResources?.({
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex: member.stepIndex,
          })
        )
      );
      throwIfParallelGroupPreflightFailed(preflight);
    }
    for (const member of preflight.members) {
      this.warnIfParallelMemberStartsFresh(member);
    }
    return preflight;
  }

  /** Explain why a parallel member that asked to resume starts a new session. */
  private warnIfParallelMemberStartsFresh(
    member: ParallelGroupPreflightMember
  ): void {
    if (
      isScriptStep(member.step) ||
      !member.resolvedProperties.resumeSession ||
      member.resolvedSessionId !== undefined
    ) {
      return;
    }
    const label = `Step ${member.stepIndex + 1}${member.step.name ? ` ("${member.step.name}")` : ""}`;
    Log.warn(
      member.autoResumeSharedWith !== undefined
        ? `[WorkflowExecutor] Parallel preflight: ${label} would resume the same ${member.resolvedProperties.harness} session as step ${member.autoResumeSharedWith + 1}, which runs concurrently in its group; starting fresh. Set sessionId to resume a different earlier step.`
        : `[WorkflowExecutor] Parallel preflight: ${label} has no historical ${member.resolvedProperties.harness} session at the group boundary; starting fresh.`
    );
  }

  private getParallelGroupPreflightOptions(
    group: ParallelGroupDefinition,
    context: WorkflowExecutionContext,
    deferSnapshots = false
  ): ParallelGroupPreflightOptions {
    const workflow = this.promptQueue.getWorkflowFile();
    return {
      workflow,
      runStartView: this.getRunStartView(context),
      group,
      defaults: SettingsPropertyResolver.createContext({
        hostCanProvidePty: context.hostCanProvidePty,
      }).defaults,
      hostCanProvidePty: context.hostCanProvidePty ?? true,
      supportsConcurrentInteractiveSessions:
        context.supportsConcurrentInteractiveSessions ?? true,
      configuredWidth: context.dynamicQueueConfig.maxParallelSteps,
      fanOutEnabled: context.parallelGroupFanOutEnabled,
      excludeTerminalMembers: true,
      ...this.getPromptFileResolutionOptions(context),
      normalizeProperties: async (
        properties,
        memberStep,
        effectivePromptText
      ) =>
        isPromptStep(memberStep)
          ? (
              await McpServerNormalizer.applyFromRegistryWithDiagnostics(
                properties,
                context.workspaceFolderPath ??
                  context.executionWorkspace.executionRoot,
                effectivePromptText ?? ""
              )
            ).properties
          : properties,
      checkHarnessReady: context.ensureHarnessReady,
      dispatchOverride: (stepIndex) =>
        this.usageGuardFallbacks.get(
          this.usageGuardFallbackKeyForTarget({
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex,
          })
        ),
      ensureIsolatedIntegration: (member) =>
        context.getIntegrationForPrompt(
          member.step as PromptStep,
          member.resolvedProperties,
          {
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex: member.stepIndex,
          }
        ),
      finalStepSessionId: getExecutionRuntime(workflow.finalStep)?.sessionId as
        string | undefined,
      workflowSessionIdFromOverride: context.workflowSessionIdFromOverride,
      // A `worktree: false` child runs in the workspace's main checkout,
      // which is this parent's checkout only when the parent runs there.
      parentRunsInMainCheckout: runsInMainCheckout(
        context.executionWorkspace.executionRoot,
        context.executionWorkspace.stateRoot
      ),
      prepareSubWorkflowMember: (memberStep, stepIndex) =>
        this.subWorkflowRunner.prepareParallelSubWorkflowMember(
          memberStep,
          stepIndex,
          context,
          deferSnapshots
        ),
    };
  }

  private async preflightGroupMember(
    group: ParallelGroupDefinition,
    step: WorkflowStep,
    stepIndex: number,
    context: WorkflowExecutionContext,
    runningMembers: readonly ParallelGroupPreflightMember[],
    admissionOnly = false
  ): Promise<ParallelGroupMemberPreflightResult> {
    const result = await preflightParallelGroupMember({
      ...this.getParallelGroupPreflightOptions(group, context, true),
      step,
      stepIndex,
      reservedMembers: runningMembers,
    });
    this.warnIfParallelMemberStartsFresh(result.member);
    // Admission rejection must leave no snapshot. A member already admitted
    // to the group records at its start even if dispatch preflight rejects
    // its plan, as the sequential start path does (§3.1).
    if (!admissionOnly && isSubWorkflowStep(step)) {
      const recorded = await this.subWorkflowRunner.recordGroupSnapshots(
        { members: [result.member] },
        context
      );
      // The winning snapshot can change the worktree plan. Check that plan
      // before dispatch, just as for the initial group's batched record.
      if (recorded)
        return this.preflightGroupMember(
          group,
          step,
          stepIndex,
          context,
          runningMembers
        );
    }
    return result;
  }

  /**
   * Claim a queue step for dispatch. A claimed step starts a fresh
   * execution, so a join mark left by an earlier execution of it is stale.
   */
  private async claimStepById(
    stepId: string,
    startedAt: number,
    stateRoot: string
  ): ReturnType<PromptQueue["claimStepById"]> {
    const claim = await this.promptQueue.claimStepById(
      stepId,
      startedAt,
      stateRoot
    );
    if (
      claim.status === STEP_CLAIM_OUTCOMES.CLAIMED &&
      claim.stepIndex !== undefined
    ) {
      this.membersStoppingWorkflowAtJoin.delete(
        getExecutionTargetRunKey({
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex: claim.stepIndex,
        })
      );
    }
    return claim;
  }

  /**
   * At the start of an execution cycle, keep only the join marks a group
   * will still consume: those of members still settled CANCELLED (a promoted
   * anchor whose run had not started, recovered by the group the loop starts
   * next). A member reset since (a continue's rewind, a retry) re-runs, and
   * its earlier direct stop no longer applies.
   */
  private pruneStaleJoinMarks(): void {
    const steps = this.promptQueue.getState().steps;
    for (const [key, target] of this.membersStoppingWorkflowAtJoin) {
      const runtime =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? steps[target.stepIndex]?._runtime
          : undefined;
      if (
        runtime?.completedAt === undefined ||
        runtime.terminalStatus !== PROMPT_TERMINAL_STATUS.CANCELLED
      ) {
        this.membersStoppingWorkflowAtJoin.delete(key);
      }
    }
  }

  /**
   * Run one sequential step under its own abort signal, chained to the
   * context's, so a group that adopts it (an ad-hoc promotion) can cancel it.
   */
  private async executeSequentialStep(
    target: ExecutionTarget,
    step: WorkflowStep,
    context: WorkflowExecutionContext,
    snapshotStrategy: "git" | "filesystem" | undefined
  ): Promise<StepExecutionOutcome> {
    const runKey = getExecutionTargetRunKey(target);
    const controller = new AbortController();
    const forward = () => controller.abort();
    if (context.abortSignal?.aborted) controller.abort();
    context.abortSignal?.addEventListener("abort", forward, { once: true });
    this.sequentialStepAborts.set(runKey, controller);
    try {
      return await this.executeWithSnapshot(
        target,
        step,
        withAbortSignal(context, controller.signal),
        snapshotStrategy
      );
    } finally {
      this.sequentialStepAborts.delete(runKey);
      context.abortSignal?.removeEventListener("abort", forward);
    }
  }

  /** Whether `target` is a queue step inside a parallel group right now. */
  private isParallelGroupMemberTarget(target: ExecutionTarget): boolean {
    if (target.kind !== FINAL_STEP_PHASES.QUEUE) return false;
    return this.promptQueue
      .getState()
      .parallelGroups.some(
        (group) =>
          target.stepIndex >= group.startIndex &&
          target.stepIndex <= group.endIndex
      );
  }

  /**
   * Consume the record that `outcome`'s member had its child stopped
   * directly, marking a CANCELLED outcome to stop the workflow at the join.
   */
  private withStopsWorkflowAtJoin(
    outcome: StepExecutionOutcome
  ): StepExecutionOutcome {
    const stopsAtJoin = this.membersStoppingWorkflowAtJoin.delete(
      getExecutionTargetRunKey(outcome.target)
    );
    return stopsAtJoin && outcome.status === PROMPT_TERMINAL_STATUS.CANCELLED
      ? { ...outcome, stopsWorkflowAtJoin: true }
      : outcome;
  }

  private getRecoveredGroupOutcome(
    stepIndex: number
  ): StepExecutionOutcome | undefined {
    const step = this.promptQueue.getState().steps[stepIndex];
    if (step?._runtime?.completedAt === undefined) {
      return undefined;
    }
    // A promoted anchor that settled before any group run existed (width 1,
    // or no live context) hands its direct stop to the group the queue loop
    // starts next. Across a restart the continue rewind reattaches it instead.
    return this.withStopsWorkflowAtJoin({
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      status: step._runtime.terminalStatus ?? PROMPT_TERMINAL_STATUS.COMPLETED,
      ...(step._runtime.failureMessage
        ? { failureReason: step._runtime.failureMessage }
        : {}),
      ...(step._runtime.terminalFailure === false
        ? { terminalFailure: false }
        : {}),
    });
  }

  private async executeParallelGroup(
    group: ParallelGroupDefinition,
    context: WorkflowExecutionContext,
    snapshotStrategy: "git" | "filesystem" | undefined
  ): Promise<ParallelGroupOutcome> {
    // An ad-hoc promotion already started this group beside its anchor. Reuse
    // that run instead of forking a second coordinator for the same group.
    const promoted = this.takePromotedParallelGroupRun(group.id);
    if (promoted) {
      return this.finishParallelGroupRun(
        promoted.run,
        promoted.outcome,
        group,
        context
      );
    }
    try {
      return await this.dispatchParallelGroup(group, context, snapshotStrategy);
    } finally {
      // The prepared members belong to this dispatch alone, whichever way it
      // ends: a preflight that throws leaves no group run whose `finally`
      // would clear them, and a Continue must prepare the children afresh.
      this.subWorkflowRunner.clearPreparedMembers();
    }
  }

  /** `executeParallelGroup` for a group no promotion has started. */
  private async dispatchParallelGroup(
    group: ParallelGroupDefinition,
    context: WorkflowExecutionContext,
    snapshotStrategy: "git" | "filesystem" | undefined
  ): Promise<ParallelGroupOutcome> {
    const preflight = await this.preflightGroup(group, context);
    await this.subWorkflowRunner.prepareParentCheckoutForGroup(
      preflight,
      context
    );
    await this.subWorkflowRunner.recordGroupSnapshots(preflight, context);
    let groupBeforeState: RawWorkspaceState | undefined;
    const state = this.promptQueue.getState();
    if (preflight.effectiveWidth > 1 && snapshotStrategy) {
      const anchorId = state.steps[group.startIndex]?._runtime?.stepId;
      groupBeforeState = anchorId
        ? this.pendingSequentialSnapshotBeforeStates.get(anchorId)
        : undefined;
      if (!groupBeforeState) {
        const hasSettledMember = state.steps
          .slice(group.startIndex, group.endIndex + 1)
          .some((step) => step._runtime?.completedAt !== undefined);
        if (!hasSettledMember && context.snapshotService) {
          try {
            groupBeforeState = await this.captureWorkspaceStateUntilStopped(
              context.snapshotService,
              snapshotStrategy,
              context
            );
          } catch (error) {
            Log.warn(
              "[WorkflowExecutor] Failed to capture parallel group workspace snapshot:",
              error
            );
          }
        }
      }
    }
    const pendingIds: string[] = [];
    const initialOutcomes = new Map<string, StepExecutionOutcome>();
    const admissionTargets = new Map<string, number>();
    for (
      let stepIndex = group.startIndex;
      stepIndex <= group.endIndex;
      stepIndex += 1
    ) {
      const step = state.steps[stepIndex];
      const stepId = step?._runtime?.stepId;
      if (!step || !stepId) {
        throw new Error(
          `Cannot initialize parallel step ${stepIndex}: missing step identity`
        );
      }
      const recovered = this.getRecoveredGroupOutcome(stepIndex);
      if (recovered) {
        initialOutcomes.set(stepId, recovered);
      } else if (step.enabled === false) {
        const skipped: StepExecutionOutcome = {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
          status: PROMPT_TERMINAL_STATUS.SKIPPED,
        };
        initialOutcomes.set(stepId, skipped);
        await this.persistGroupSettlement(skipped, context);
        if (groupBeforeState && snapshotStrategy) {
          await this.captureAndEmitSnapshot(
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: group.startIndex },
            groupBeforeState,
            snapshotStrategy,
            context,
            group.id
          ).catch((error) =>
            Log.warn(
              "[WorkflowExecutor] Failed to capture parallel group workspace snapshot:",
              error
            )
          );
        }
      } else {
        pendingIds.push(stepId);
        admissionTargets.set(stepId, stepIndex);
      }
    }
    await this.promptQueue.setActiveParallelGroupAdmission(
      group.id,
      PARALLEL_GROUP_ADMISSION.ACCEPTING
    );
    const groupRun = this.createParallelGroupRun({
      group,
      context,
      snapshotStrategy,
      pendingIds,
      initialOutcomes,
      admissionTargets,
      effectiveWidth: preflight.effectiveWidth,
      groupBeforeState,
    });
    this.activeParallelGroupRun = groupRun;
    this.activeParallelGroupPreflightMembers = new Map(
      preflight.members.map((member) => [member.stepIndex, member])
    );
    return this.finishParallelGroupRun(
      groupRun,
      groupRun.run(),
      group,
      context
    );
  }

  /**
   * Build the coordinator for one active parallel group. Both the queue loop
   * and an ad-hoc promotion construct their run here so admission, dispatch,
   * settlement, and join behave identically however the group came to exist.
   */
  private createParallelGroupRun(options: {
    readonly group: ParallelGroupDefinition;
    readonly context: WorkflowExecutionContext;
    readonly snapshotStrategy: "git" | "filesystem" | undefined;
    readonly pendingIds: readonly string[];
    readonly initialOutcomes: ReadonlyMap<string, StepExecutionOutcome>;
    readonly admissionTargets: ReadonlyMap<string, number>;
    readonly effectiveWidth: number;
    readonly groupBeforeState: RawWorkspaceState | undefined;
    readonly adoptedMemberIds?: readonly string[];
    /** Reservations held by members this run did not dispatch itself. */
    readonly adoptedReservations?: () => readonly ParallelGroupPreflightMember[];
  }): ParallelGroupRun<WorkflowExecutionContext> {
    const {
      group,
      context,
      snapshotStrategy,
      pendingIds,
      initialOutcomes,
      admissionTargets,
      groupBeforeState,
    } = options;
    return new ParallelGroupRun<WorkflowExecutionContext>({
      group,
      pendingIds,
      initialOutcomes,
      effectiveWidth: options.effectiveWidth,
      context,
      snapshotStrategy,
      groupBeforeState,
      ...(options.adoptedMemberIds
        ? { adoptedMemberIds: options.adoptedMemberIds }
        : {}),
      resolveStepById: (stepId) => {
        const stepIndex = this.promptQueue
          .getState()
          .steps.findIndex(
            (candidate) => candidate._runtime?.stepId === stepId
          );
        const step =
          stepIndex >= 0
            ? this.promptQueue.getState().steps[stepIndex]
            : undefined;
        return step ? { step, stepIndex } : undefined;
      },
      releaseRemovedPendingMember: async (stepId) => {
        const stepIndex = admissionTargets.get(stepId);
        if (stepIndex === undefined) return;
        await context.releaseTargetResources?.({
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex,
        });
      },
      claimStepById: (stepId, startedAt, groupContext) =>
        this.claimStepById(
          stepId,
          startedAt,
          groupContext.executionWorkspace.stateRoot
        ),
      preflightMember: async ({ step, stepIndex, runningMembers }) => {
        const liveGroup = this.promptQueue
          .getState()
          .parallelGroups.find((candidate) => candidate.id === group.id);
        if (!liveGroup) {
          throw new Error(
            `Cannot preflight parallel group ${group.id}: group is missing from the current definition`
          );
        }
        return this.preflightGroupMember(liveGroup, step, stepIndex, context, [
          // A member adopted from the sequential path holds a live session and
          // integration this run never reserved, so its reservation has to be
          // supplied explicitly or a joiner could collide with it.
          ...(options.adoptedReservations?.() ?? []),
          ...runningMembers,
        ]);
      },
      // A sub-workflow member failing its dispatch preflight (a late joiner's
      // WORKTREE_COLLISION or MERGE_INTO_SHARED_ROOT) fails through the same
      // prepared-launch failure a group-preflight failure produces, so its
      // own `onFail` settles it. Prompt and script members have no such
      // policy and settle FAILED.
      failedPreflightMember: (preflight) =>
        isSubWorkflowStep(preflight.member.step)
          ? {
              ...preflight.member,
              subWorkflowLaunch: {
                ok: false,
                failureMessage: preflight.failureMessage,
              },
            }
          : undefined,
      executeMember: async (
        target,
        step,
        groupContext,
        memberSnapshotStrategy,
        member
      ) => {
        const runKey = getExecutionTargetRunKey(target);
        try {
          const outcome = await this.executeWithSnapshot(
            target,
            step,
            groupContext,
            memberSnapshotStrategy,
            member && {
              ...member,
              groupEffectiveWidth: options.effectiveWidth,
            }
          );
          return this.withStopsWorkflowAtJoin(outcome);
        } finally {
          this.targetExecutionErrors.delete(runKey);
          this.membersStoppingWorkflowAtJoin.delete(runKey);
        }
      },
      persistSettlement: (outcome, settlementContext) =>
        this.persistGroupSettlement(outcome, settlementContext),
      captureGroupSnapshot: async (
        target,
        beforeState,
        strategy,
        groupId,
        snapshotContext
      ) => {
        try {
          await this.captureAndEmitSnapshot(
            target,
            beforeState,
            strategy,
            snapshotContext,
            groupId
          );
        } catch (error) {
          Log.warn(
            "[WorkflowExecutor] Failed to capture parallel group workspace snapshot:",
            error
          );
        }
      },
      cancelTarget: async (target) => {
        // An adopted member runs on the sequential path, outside the group's
        // abort signal: abort its own first, so a response its cancel then
        // completes reads as a cancellation rather than a finished turn.
        this.sequentialStepAborts
          .get(getExecutionTargetRunKey(target))
          ?.abort();
        await context.cancelTarget?.(target);
      },
      releaseTargetResources: context.releaseTargetResources,
      getRuntimeStatus: () => this.getRuntime().status,
      subscribeToStop: (onStop) => this.subscribeToRuntimeStop(onStop),
      getCurrentGroup: (groupId) =>
        this.promptQueue
          .getState()
          .parallelGroups.find((candidate) => candidate.id === groupId),
      commitJoin: (joinGroup, outcomes) =>
        this.promptQueue.commitParallelGroupJoin(joinGroup, outcomes),
      persistAdmission: (admission) =>
        this.promptQueue.setActiveParallelGroupAdmission(group.id, admission),
      reconcileAndClose: ({
        groupId,
        outcomes,
        isKnownMember,
        reconcileMembers,
      }) =>
        this.promptQueue.reconcileAndCloseParallelGroup(
          groupId,
          outcomes,
          isKnownMember,
          reconcileMembers
        ),
      confirmPause: () =>
        this.confirmPauseAndStop(
          "[WorkflowExecutor] Workflow paused after parallel group members settled"
        ).then(() => undefined),
    });
  }

  /**
   * Await one group run to completion and apply the run-level consequences.
   * Shared by the queue loop and by the sequential settlement that consumes a
   * run started early by an ad-hoc promotion.
   */
  private async finishParallelGroupRun(
    groupRun: ParallelGroupRun<WorkflowExecutionContext>,
    runOutcome: Promise<ParallelGroupOutcome>,
    group: ParallelGroupDefinition,
    context: WorkflowExecutionContext
  ): Promise<ParallelGroupOutcome> {
    const anchorSnapshotId =
      this.promptQueue.getState().steps[group.startIndex]?._runtime?.stepId;
    let settledOutcome: ParallelGroupOutcome | undefined;
    try {
      const groupOutcome = await runOutcome;
      settledOutcome = groupOutcome;
      let result = groupOutcome;
      let resumedAfterQuotaPause = false;
      if (!groupOutcome.paused) {
        if (groupOutcome.stopped) {
          // A lane stopped directly asked for no stop while its siblings
          // ran; the joined group requests it now, and a stop already
          // requested is confirmed here exactly once either way.
          if (
            this.getRuntime().status !== EXECUTION_STATES.CANCELLING &&
            this.getRuntime().status !== EXECUTION_STATES.STOPPED
          ) {
            this.getRuntime().requestStop();
          }
          if (
            this.getRuntime().status === EXECUTION_STATES.CANCELLING &&
            this.getRuntime().confirmStopped()
          ) {
            await this.promptQueue.commitRuntimeTransition();
          }
        }
        // Drain every member's reason so a non-terminal failure leaves none behind.
        const stopReason = groupOutcome.outcomes
          .map((outcome) => this.takeTargetRunStopReason(outcome.target))
          .find((reason) => reason !== undefined);
        if (groupOutcome.terminalFailure && !groupOutcome.stopped) {
          const quotaOutcome = await this.pauseForQuotaFailure(
            groupOutcome.outcomes,
            context
          );
          if (quotaOutcome !== QUOTA_FAILURE_OUTCOMES.NOT_HANDLED) {
            // RESUMED: the loop re-enters the rewound group at once.
            resumedAfterQuotaPause =
              quotaOutcome === QUOTA_FAILURE_OUTCOMES.RESUMED;
            result = {
              ...groupOutcome,
              paused: quotaOutcome === QUOTA_FAILURE_OUTCOMES.PAUSED,
              stopped: quotaOutcome === QUOTA_FAILURE_OUTCOMES.STOPPED,
              terminalFailure: false,
            };
          } else {
            this.getRuntime().fail(stopReason);
            await this.promptQueue.commitRuntimeTransition();
          }
        }
      }
      if (!result.paused && !resumedAfterQuotaPause) {
        // The promoted anchor's held before-state has now been consumed as the
        // group snapshot. Release it here rather than leaving a workspace
        // capture pinned for the lifetime of the executor. A paused group
        // (user, usage guard or usage limit), or one whose usage-limit pause a
        // resume cancelled, is re-entered and still needs it and its
        // coordination claims, so both are kept in that case.
        if (anchorSnapshotId) {
          this.pendingSequentialSnapshotBeforeStates.delete(anchorSnapshotId);
        }
        try {
          await context.releaseCoordinationGroupClaims?.(groupOutcome.group);
        } catch (error) {
          Log.warn(
            "[WorkflowExecutor] Failed to release parallel-group coordination claims:",
            error
          );
        }
      }
      if (!groupOutcome.paused) {
        this.broadcastProgress(context);
      }
      return result;
    } finally {
      // Whatever the group's end (paused, stopped, failed, or a rejection,
      // which leaves no outcomes to read), no member's usage-limit pause may
      // outlive it.
      const memberTargets: ExecutionTarget[] = [
        ...(settledOutcome?.outcomes.map((outcome) => outcome.target) ?? []),
      ];
      for (let index = group.startIndex; index <= group.endIndex; index++) {
        memberTargets.push({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index });
      }
      await this.dropQuotaPauses(memberTargets, context);
      if (this.activeParallelGroupRun === groupRun) {
        this.activeParallelGroupRun = undefined;
        this.activeParallelGroupPreflightMembers = undefined;
        // A group re-entered after a pause prepares (and checks) again.
        this.subWorkflowRunner.clearPreparedMembers();
      }
      if (this.promotedParallelGroupRun?.run === groupRun) {
        this.promotedParallelGroupRun = undefined;
      }
    }
  }

  private takePromotedParallelGroupRun(groupId: string) {
    const promoted = this.promotedParallelGroupRun;
    if (!promoted || promoted.groupId !== groupId) {
      return undefined;
    }
    this.promotedParallelGroupRun = undefined;
    return promoted;
  }

  /**
   * Start the coordinator for a group created by an ad-hoc promotion, with the
   * still-executing sequential anchor adopted as a member.
   *
   * Without this the new member would sit pending until the anchor settled and
   * the queue loop re-entered the group, which defeats the point of "run this
   * beside the step that is running now". The sequential settlement hands the
   * anchor's outcome to this run (`commitSequentialOutcome`) and then awaits it.
   *
   * A rejection here leaves the group untouched — `executeEphemeralParallelPrompt`
   * rolls the member back — and never fails the anchor.
   */
  private async startPromotedParallelGroupRun(
    group: ParallelGroupDefinition,
    anchorIndex: number,
    memberIndex: number
  ): Promise<ParallelGroupJoinResult> {
    const active = this.activeExecution;
    const state = this.promptQueue.getState();
    const anchor = state.steps[anchorIndex];
    const anchorId = anchor?._runtime?.stepId;
    const member = state.steps[memberIndex];
    const memberId = member?._runtime?.stepId;
    if (!anchor || !anchorId || !member || !memberId) {
      return {
        accepted: false,
        diagnostic: `Step ${memberIndex + 1} is missing its stable identity.`,
      };
    }
    if (member.enabled === false) {
      return {
        accepted: false,
        diagnostic: `Step ${memberIndex + 1} is disabled and cannot run in parallel.`,
      };
    }
    // Without a live execution context there is nothing to attach a run to.
    // Accept the member anyway: the queue loop still starts the promoted group
    // once the anchor settles, which is strictly better than rejecting it.
    if (!active) {
      return { accepted: true };
    }
    const effectiveWidth = getEffectiveParallelGroupWidth(
      active.context.dynamicQueueConfig.maxParallelSteps,
      active.context.parallelGroupFanOutEnabled
    );
    if (effectiveWidth <= 1) {
      return { accepted: true };
    }

    // The anchor is mid-flight: resolving it again must not mint a second
    // integration for a target that already owns one, so its reservation is
    // resolved without `ensureIsolatedIntegration`. It exists only so the new
    // member's preflight can see the session the anchor is holding.
    let anchorReservation: ParallelGroupPreflightMember;
    try {
      const { ensureIsolatedIntegration: _ignored, ...preflightOptions } =
        this.getParallelGroupPreflightOptions(group, active.context, true);
      anchorReservation = (
        await preflightParallelGroupMember({
          ...preflightOptions,
          step: anchor,
          stepIndex: anchorIndex,
        })
      ).member;
    } catch (error: unknown) {
      this.subWorkflowRunner.clearPreparedMembers();
      return {
        accepted: false,
        diagnostic: `Parallel-group promotion failed to resolve the running step: ${getErrorMessage(
          error
        )}`,
      };
    }
    const liveAnchorSessionId = getExecutionRuntime(anchor)?.sessionId;
    if (typeof liveAnchorSessionId === "string") {
      anchorReservation = {
        ...anchorReservation,
        resolvedSessionId: liveAnchorSessionId,
      };
    }

    let preflight: ParallelGroupMemberPreflightResult;
    try {
      preflight = await this.preflightGroupMember(
        group,
        member,
        memberIndex,
        active.context,
        [anchorReservation],
        true
      );
    } catch (error: unknown) {
      // No group run exists to own the preparations this promotion made.
      this.subWorkflowRunner.clearPreparedMembers();
      await this.releaseRejectedParallelGroupMemberResources(
        active.context,
        memberIndex
      );
      return {
        accepted: false,
        diagnostic: `Parallel step ${memberIndex + 1} failed preflight: ${getErrorMessage(
          error
        )}`,
      };
    }
    if (preflight.issues.length > 0) {
      this.subWorkflowRunner.clearPreparedMembers();
      await this.releaseRejectedParallelGroupMemberResources(
        active.context,
        memberIndex
      );
      return { accepted: false, diagnostic: preflight.failureMessage };
    }

    const groupRun = this.createParallelGroupRun({
      group,
      context: active.context,
      snapshotStrategy: active.snapshotStrategy,
      pendingIds: [memberId],
      initialOutcomes: new Map<string, StepExecutionOutcome>(),
      admissionTargets: new Map([[memberId, memberIndex]]),
      effectiveWidth,
      // The anchor's own before-state is the group's before-state: it was
      // captured before any sibling existed (PARALLEL_STEPS_PLAN Decision 8).
      groupBeforeState:
        this.pendingSequentialSnapshotBeforeStates.get(anchorId),
      adoptedMemberIds: [anchorId],
      adoptedReservations: () =>
        this.promptQueue
          .getState()
          .steps.find((candidate) => candidate._runtime?.stepId === anchorId)
          ?._runtime?.completedAt === undefined
          ? [anchorReservation]
          : [],
    });
    this.activeParallelGroupRun = groupRun;
    this.activeParallelGroupPreflightMembers = new Map([
      [anchorIndex, anchorReservation],
      [memberIndex, preflight.member],
    ]);
    const outcome = groupRun.run();
    // The sequential settlement is what awaits this; keep the rejection from
    // surfacing as an unhandled promise in the meantime.
    outcome.catch(() => undefined);
    this.promotedParallelGroupRun = {
      groupId: group.id,
      run: groupRun,
      outcome,
    };
    Log.info(
      `[WorkflowExecutor] ${formatParallelStepsLabel(group)}: ` +
        `step ${memberIndex + 1} joined the promoted group beside running step ${anchorIndex + 1} ` +
        `(effective width ${effectiveWidth})`
    );
    return { accepted: true };
  }

  /**
   * An MCP `parallelWithCurrent` append over a lone running step promotes it
   * on disk (`RunContinuationService.appendStepsToActiveParallelGroup`), so
   * the executor only learns of it from a disk merge — while the anchor still
   * holds the sequential path and no `ParallelGroupRun` exists. Admit each
   * merged member of the promoted group through the same join the dashboard's
   * in-process promotion uses: the first starts the run beside the anchor and
   * the rest join it, in step order. Without this the members waited for the
   * anchor to settle, so an agent waiting on its "parallel" helper deadlocked.
   *
   * Steps the dashboard path inserted are already in memory, so a merge never
   * reports them and they are never admitted twice.
   */
  private admitMergedPromotionMembers(steps: readonly WorkflowStep[]): void {
    const activeRuntime = this.promptQueue.getActiveParallelGroupRuntime();
    if (activeRuntime?.admission !== PARALLEL_GROUP_ADMISSION.ACCEPTING) {
      return;
    }
    const state = this.promptQueue.getState();
    const group = state.parallelGroups.find(
      (candidate) =>
        candidate.id === activeRuntime.groupId &&
        candidate.startIndex === state.currentIndex
    );
    if (!group) {
      return;
    }
    const memberIds = steps
      .map((step) => step._runtime?.stepId)
      .filter((stepId): stepId is string => stepId !== undefined)
      .map((stepId) => ({
        stepId,
        index: findStepIndexById(state.steps, stepId),
      }))
      .filter(
        ({ index }) => index > group.startIndex && index <= group.endIndex
      )
      .sort((left, right) => left.index - right.index)
      .map(({ stepId }) => stepId);
    if (memberIds.length === 0) {
      return;
    }
    void (async () => {
      for (const stepId of memberIds) {
        // Resolve each index just before its join: an earlier admission
        // awaits, and the topology may move in between.
        const stepIndex = findStepIndexById(
          this.promptQueue.getState().steps,
          stepId
        );
        if (stepIndex < 0) {
          continue;
        }
        const join = await this.joinRunningParallelGroup(stepIndex);
        if (!join.accepted) {
          // The queue loop still runs the member once the anchor settles.
          Log.info(
            `[WorkflowExecutor] Merged parallel step ${stepIndex + 1} did not join beside the running step: ${join.diagnostic}`
          );
        }
      }
    })();
  }

  public joinRunningParallelGroup(
    stepIndex: number
  ): Promise<ParallelGroupJoinResult> {
    const join = this.parallelGroupJoinQueue.then(() =>
      this.admitParallelGroupMember(stepIndex)
    );
    this.parallelGroupJoinQueue = join.then(
      () => undefined,
      () => undefined
    );
    return join.catch((error: unknown) => ({
      accepted: false,
      diagnostic: `Parallel-group join failed: ${getErrorMessage(error)}`,
    }));
  }

  private async admitParallelGroupMember(
    stepIndex: number
  ): Promise<ParallelGroupJoinResult> {
    const groupRun = this.activeParallelGroupRun;
    if (!groupRun) {
      // An ad-hoc promotion happens while the anchor is still in the
      // sequential execution path, so there is no ParallelGroupRun object to
      // admit into yet. Start one that adopts the in-flight anchor, so the new
      // member runs beside it instead of waiting for it to settle.
      const state = this.promptQueue.getState();
      const activeRuntime = this.promptQueue.getActiveParallelGroupRuntime();
      // Any non-anchor member may start the run: a multi-step MCP promotion
      // merges several members at once and admits them in order, so the
      // first one is not the group's last step.
      const promotedGroup = state.parallelGroups.find(
        (candidate) =>
          candidate.id === activeRuntime?.groupId &&
          candidate.startIndex === state.currentIndex &&
          stepIndex > candidate.startIndex &&
          stepIndex <= candidate.endIndex
      );
      const anchor = state.steps[state.currentIndex];
      if (
        activeRuntime &&
        promotedGroup?.id === activeRuntime.groupId &&
        activeRuntime.admission === PARALLEL_GROUP_ADMISSION.ACCEPTING &&
        anchor?._runtime?.startedAt !== undefined &&
        anchor._runtime.completedAt === undefined &&
        state.steps[stepIndex]?._runtime?.startedAt === undefined
      ) {
        return this.startPromotedParallelGroupRun(
          promotedGroup,
          state.currentIndex,
          stepIndex
        );
      }
      if (
        activeRuntime &&
        activeRuntime.admission !== PARALLEL_GROUP_ADMISSION.ACCEPTING
      ) {
        return {
          accepted: false,
          diagnostic:
            "The promoted parallel group is no longer accepting members.",
        };
      }
      return {
        accepted: false,
        diagnostic: "No parallel group is currently running.",
      };
    }
    if (!groupRun.isAdmissionOpen) {
      return {
        accepted: false,
        diagnostic:
          "The running parallel group is no longer accepting members.",
      };
    }

    const liveGroup = this.promptQueue
      .getState()
      .parallelGroups.find((candidate) => candidate.id === groupRun.group.id);
    if (!liveGroup) {
      return {
        accepted: false,
        diagnostic: `Parallel group ${groupRun.group.id} is missing from the current definition.`,
      };
    }
    if (stepIndex < liveGroup.startIndex || stepIndex > liveGroup.endIndex) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} is not a member of the running parallel group.`,
      };
    }

    const step = this.promptQueue.getState().steps[stepIndex];
    if (!step) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} does not exist in the current definition.`,
      };
    }
    if (
      step._runtime?.startedAt !== undefined ||
      step._runtime?.completedAt !== undefined
    ) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} has already started and cannot join the running parallel group.`,
      };
    }
    if (step.enabled === false) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} is disabled and cannot join the running parallel group.`,
      };
    }

    const stepId = step._runtime?.stepId;
    if (!stepId) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} is missing its stable identity.`,
      };
    }
    if (
      groupRun.pendingIds.includes(stepId) ||
      groupRun.running.has(stepId) ||
      groupRun.outcomes.has(stepId)
    ) {
      return {
        accepted: false,
        diagnostic: `Step ${stepIndex + 1} is already admitted to the running parallel group.`,
      };
    }

    let preflight: ParallelGroupMemberPreflightResult;
    try {
      const reservedMembers = new Map(
        this.activeParallelGroupPreflightMembers ?? []
      );
      for (const member of groupRun.running.values()) {
        if (member.preflightMember) {
          reservedMembers.set(
            member.preflightMember.stepIndex,
            member.preflightMember
          );
        }
      }
      preflight = await this.preflightGroupMember(
        liveGroup,
        step,
        stepIndex,
        groupRun.groupContext,
        [...reservedMembers.values()].filter(
          (member) =>
            member.stepIndex !== stepIndex &&
            member.stepIndex >= liveGroup.startIndex &&
            member.stepIndex <= liveGroup.endIndex
        ),
        true
      );
    } catch (error: unknown) {
      await this.releaseRejectedParallelGroupMemberResources(
        groupRun.groupContext,
        stepIndex
      );
      return {
        accepted: false,
        diagnostic: `Parallel step ${stepIndex + 1} failed preflight: ${getErrorMessage(
          error
        )}`,
      };
    }

    if (preflight.issues.length > 0) {
      await this.releaseRejectedParallelGroupMemberResources(
        groupRun.groupContext,
        stepIndex
      );
      return { accepted: false, diagnostic: preflight.failureMessage };
    }

    if (!groupRun.admit(stepId)) {
      await this.releaseRejectedParallelGroupMemberResources(
        groupRun.groupContext,
        stepIndex
      );
      return {
        accepted: false,
        diagnostic: `The running parallel group stopped accepting members before step ${stepIndex + 1} could join.`,
      };
    }

    return { accepted: true };
  }

  private async releaseRejectedParallelGroupMemberResources(
    context: WorkflowExecutionContext,
    stepIndex: number
  ): Promise<void> {
    const stepId =
      this.promptQueue.getState().steps[stepIndex]?._runtime?.stepId;
    if (stepId) this.subWorkflowRunner.discardPreparedMember(stepId);
    try {
      await context.releaseTargetResources?.({
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex,
      });
    } catch (error) {
      Log.warn(
        `[WorkflowExecutor] Failed to release rejected parallel-group join resources for step ${stepIndex}:`,
        error
      );
    }
  }

  private async persistGroupSettlement(
    outcome: StepExecutionOutcome,
    context: WorkflowExecutionContext
  ): Promise<void> {
    await this.promptQueue.persistStepOutcome(outcome);
    await this.settleCoordinationParticipant(outcome.target, context);
    this.broadcastProgress(context);
  }

  private async settleCoordinationParticipant(
    target: WorkflowAttemptTarget,
    context: WorkflowExecutionContext
  ): Promise<void> {
    try {
      await context.closeCoordinationParticipant?.(target);
    } catch (error) {
      // Coordination is advisory. A board failure must not turn a settled
      // workflow target into an execution failure.
      Log.warn(
        "[WorkflowExecutor] Failed to close coordination participant lease:",
        error
      );
    }
  }

  /**
   * `PROGRESS_UPDATE.current` is the dashboard's `currentStep` — the boundary
   * between settled and pending work — and never a count of finished steps.
   * A live parallel group deliberately holds `currentIndex` at its anchor
   * until every member settles (`reconcileGroupOutcomes`), so broadcasting the
   * settled *count* from here moved that boundary into the middle of a running
   * group: the steps panel then had no container left to draw the group in and
   * painted the running outline on whichever member the moved boundary landed
   * on — a step showing a completed check. Always publish the queue's own
   * `currentIndex`, exactly like every other `updateProgress` call site.
   */
  private broadcastProgress(context: WorkflowExecutionContext): void {
    const progress = this.promptQueue.getProgress();
    context.dashboardProvider?.updateProgress(progress.current, progress.total);
  }

  private async commitSequentialOutcome(
    outcome: StepExecutionOutcome,
    context: WorkflowExecutionContext
  ): Promise<boolean> {
    const settlement =
      await this.promptQueue.commitStepOutcomeAndAdvance(outcome);
    this.noTurnStartedTargets.delete(getExecutionTargetRunKey(outcome.target));
    // Only a terminal failure decided below may use the target's usage-limit
    // pause; every other outcome, including a promoted anchor handed to its
    // group, forgets it here.
    const terminalFailure =
      !settlement.promotedGroup &&
      outcome.status === PROMPT_TERMINAL_STATUS.FAILED &&
      outcome.terminalFailure !== false;
    if (!terminalFailure) {
      await this.dropQuotaPauses([outcome.target], context);
    }
    await this.settleCoordinationParticipant(outcome.target, context);
    this.broadcastProgress(context);

    // A promotion committed while the sequential target was running owns the
    // target's outcome as a group member. Leave currentIndex at the group's
    // anchor so the normal loop starts one shared ParallelGroupRun, and hand
    // the outcome to an already-running coordinator when one exists.
    if (settlement.promotedGroup) {
      const stepId =
        outcome.target.kind === FINAL_STEP_PHASES.QUEUE
          ? this.promptQueue.getState().steps[outcome.target.stepIndex]
              ?._runtime?.stepId
          : undefined;
      // A promotion that started its own run adopted this target. Hand it the
      // outcome and let that run finish here, so the queue loop never forks a
      // second coordinator for a group that is already live.
      const promoted = this.takePromotedParallelGroupRun(
        settlement.promotedGroup.id
      );
      if (promoted && stepId) {
        await promoted.run.settleAdoptedMember(
          stepId,
          this.withStopsWorkflowAtJoin(outcome)
        );
        const groupOutcome = await this.finishParallelGroupRun(
          promoted.run,
          promoted.outcome,
          settlement.promotedGroup,
          context
        );
        return !(
          groupOutcome.paused ||
          groupOutcome.stopped ||
          groupOutcome.terminalFailure
        );
      }
      if (promoted) {
        this.promotedParallelGroupRun = promoted;
      }
      if (stepId) {
        this.activeParallelGroupRun?.reconcileMembers([stepId]);
      }
      // No group run exists to confirm a stop that reached this anchor (a
      // promotion at width 1, or with no live context), and the loop will not
      // start one while the run is stopping: confirm it here, as the
      // sequential path does for a cancelled step.
      if (
        !promoted &&
        this.getRuntime().status === EXECUTION_STATES.CANCELLING
      ) {
        this.getRuntime().confirmStopped();
        await this.promptQueue.commitRuntimeTransition();
        return false;
      }
      if (
        await this.confirmPauseAndStop("[WorkflowExecutor] Workflow paused")
      ) {
        return false;
      }
      return true;
    }

    if (outcome.status === PROMPT_TERMINAL_STATUS.FAILED) {
      // Always drain so an `onError: continue` failure leaves no stale reason.
      const stopReason = this.takeTargetRunStopReason(outcome.target);
      if (outcome.terminalFailure !== false) {
        const quotaOutcome = await this.pauseForQuotaFailure(
          [outcome],
          context
        );
        if (quotaOutcome !== QUOTA_FAILURE_OUTCOMES.NOT_HANDLED) {
          this.targetExecutionErrors.delete(
            getExecutionTargetRunKey(outcome.target)
          );
          // RESUMED: the rewound step is next in the queue; run it now.
          return quotaOutcome === QUOTA_FAILURE_OUTCOMES.RESUMED;
        }
        this.getRuntime().fail(stopReason);
        await this.promptQueue.commitRuntimeTransition();
        const targetKey = getExecutionTargetRunKey(outcome.target);
        const executionError = this.targetExecutionErrors.get(targetKey);
        this.targetExecutionErrors.delete(targetKey);
        if (executionError !== undefined) {
          throw new RecordedTargetFailureError(outcome.target, executionError);
        }
        return false;
      }
      return true;
    }
    if (outcome.status === PROMPT_TERMINAL_STATUS.CANCELLED) {
      if (this.getRuntime().status === EXECUTION_STATES.CANCELLING) {
        this.getRuntime().confirmStopped();
        await this.promptQueue.commitRuntimeTransition();
      }
      return false;
    }
    if (await this.confirmPauseAndStop("[WorkflowExecutor] Workflow paused")) {
      return false;
    }
    return true;
  }

  /**
   * Settle an interactive prompt whose submitted input never began an AI turn.
   * The watchdog added in Phase 3b calls this single entry point.
   */
  async markNoTurnStarted(target: WorkflowAttemptTarget): Promise<void> {
    const key = getExecutionTargetRunKey(target);
    const context = this.activeExecution?.context;
    this.noTurnStartedTargets.add(key);
    context?.markTargetIntegrationNotReusable?.(target);
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      await this.promptQueue.skipStep(
        target.stepIndex,
        PROMPT_TERMINAL_STATUS.NO_TURN_STARTED
      );
    } else {
      await this.settleFinalStepRuntime(context!, {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: target.loopIndex,
        status: STEP_STATUS.NO_TURN_STARTED,
        startedAt: this.promptQueue.getFinalStepRuntime()?.startedAt,
        completedAt: Date.now(),
      });
    }
    const step =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? this.promptQueue.getState().steps[target.stepIndex]
        : undefined;
    if (target.kind === FINAL_STEP_PHASES.QUEUE && step && isPromptStep(step)) {
      const resolved = SettingsPropertyResolver.resolve(
        step,
        this.promptQueue.getWorkflowFile(),
        { hostCanProvidePty: context?.hostCanProvidePty }
      );
      if (resolved.endCondition) {
        this.promptQueue.recordEndConditionSummary(target.stepIndex, {
          passed: false,
          skipped: true,
          script: resolved.endCondition.script,
          expected:
            resolved.endCondition.expected === undefined
              ? undefined
              : String(resolved.endCondition.expected),
          compareSource: resolved.endCondition.compareSource,
          operator: resolved.endCondition.operator,
          actual: "",
          stdout: "",
          stderr: "",
          durationMs: 0,
        });
      }
    }
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      context?.dashboardProvider?.updateStepStatus(target.stepIndex, {
        state: STEP_STATUS.NO_TURN_STARTED,
        message:
          "The harness handled this input itself, e.g. a TUI command like /config, so no AI turn started.",
        endConditionResult: {
          passed: false,
          skipped: true,
          message: "Skipped because no AI turn started",
        },
      });
    }
    if (context) {
      const attempt = this.getRuntime().getAttempt(target);
      if (attempt) {
        this.getRuntime().completeAttempt(target, attempt.attemptIndex);
        await this.recordAttemptTerminal(
          context,
          target,
          attempt.attemptIndex,
          TIMELINE_ATTEMPT_TERMINAL_STATES.NO_TURN_STARTED
        );
      }
      await this.trackStatusMessage(
        context,
        target,
        attempt?.attemptIndex,
        "The harness handled this input itself, e.g. a TUI command like /config, so no AI turn started.",
        STATUS_MESSAGE_SEVERITY.WARNING
      );
      await context.cancelTarget?.(target);
    }
  }

  /**
   * The AI session this dispatch will resume, resolved the same way the
   * harness integration resolves it before spawning. Integration selection
   * needs it up front: a retained terminal already holding that session is
   * the one to continue, whatever newer conversation took its spawn identity.
   */
  private resolveResumedAiSessionId(
    prompt: PromptStep,
    target: WorkflowAttemptTarget,
    resolvedProperties: ResolvedProperties,
    workflowFile: PromptFile,
    preflightMember?: ParallelGroupPreflightMember
  ): string | undefined {
    if (!resolvedProperties.resumeSession) {
      return undefined;
    }
    if (preflightMember) {
      return preflightMember.resolvedSessionId;
    }
    const steps = this.promptQueue.getState().steps;
    return SessionResolver.resolveWithProperties(
      prompt,
      target.kind === FINAL_STEP_PHASES.QUEUE ? target.stepIndex : steps.length,
      steps,
      resolvedProperties,
      getExecutionRuntime(workflowFile.finalStep)?.sessionId as
        string | undefined,
      undefined,
      false
    );
  }

  private async executeTarget(
    target: ExecutionTarget,
    step: WorkflowStep,
    context: WorkflowExecutionContext,
    preflightMember?: ParallelGroupPreflightMember
  ): Promise<StepExecutionOutcome> {
    let shouldContinue: boolean;
    try {
      shouldContinue = await this.executeTargetContract(
        target,
        step,
        context,
        preflightMember
      );
    } catch (error) {
      const failureReason = getErrorMessage(error);
      if (
        context.abortSignal?.aborted ||
        this.getRuntime().status === EXECUTION_STATES.CANCELLING ||
        this.getRuntime().status === EXECUTION_STATES.STOPPED
      ) {
        const attempt = this.getRuntime().getAttempt(target);
        if (attempt) {
          this.getRuntime().cancelAttempt(
            target,
            attempt.attemptIndex,
            failureReason
          );
        }
        return {
          target,
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          failureReason,
        };
      }
      this.targetExecutionErrors.set(getExecutionTargetRunKey(target), error);
      const attempt = this.getRuntime().getAttempt(target);
      if (attempt) {
        this.getRuntime().failAttempt(
          target,
          attempt.attemptIndex,
          failureReason
        );
      }
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.failStep(target.stepIndex, failureReason);
        context.dashboardProvider?.updateStepStatus(target.stepIndex, {
          state: STEP_STATUS.FAILED,
          message: failureReason,
        });
      } else {
        await this.settleFinalStepRuntime(context, {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: target.loopIndex,
          status: STEP_STATUS.FAILED,
          startedAt:
            this.promptQueue.getFinalStepRuntime()?.startedAt ?? Date.now(),
          completedAt: Date.now(),
        });
      }
      return {
        target,
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failureReason,
      };
    }
    if (
      target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
      shouldContinue &&
      this.promptQueue.getFinalStepRuntime()?.status !== STEP_STATUS.FAILED
    ) {
      // finalStep passes share one `_runtime`, so the next pass records its own.
      await this.clearStepStartHead(target);
    }
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      const result = this.promptQueue.getState().results[target.stepIndex];
      if (result?.status === STEP_STATUS.NO_TURN_STARTED) {
        return { target, status: PROMPT_TERMINAL_STATUS.NO_TURN_STARTED };
      }
      if (result?.status === STEP_STATUS.SKIPPED) {
        return { target, status: PROMPT_TERMINAL_STATUS.SKIPPED };
      }
      if (result?.status === STEP_STATUS.CANCELLED) {
        return { target, status: PROMPT_TERMINAL_STATUS.CANCELLED };
      }
      if (result?.status === STEP_STATUS.FAILED) {
        return {
          target,
          status: PROMPT_TERMINAL_STATUS.FAILED,
          ...(result.error ? { failureReason: result.error } : {}),
          ...(shouldContinue ? { terminalFailure: false } : {}),
        };
      }
    } else {
      const finalStatus = this.promptQueue.getFinalStepRuntime()?.status;
      if (finalStatus === STEP_STATUS.NO_TURN_STARTED) {
        return { target, status: PROMPT_TERMINAL_STATUS.NO_TURN_STARTED };
      }
      if (finalStatus === STEP_STATUS.SKIPPED) {
        return { target, status: PROMPT_TERMINAL_STATUS.SKIPPED };
      }
      if (finalStatus === STEP_STATUS.FAILED) {
        return { target, status: PROMPT_TERMINAL_STATUS.FAILED };
      }
    }

    if (shouldContinue) {
      return { target, status: PROMPT_TERMINAL_STATUS.COMPLETED };
    }
    const runtime = this.getRuntime();
    return {
      target,
      status:
        context.abortSignal?.aborted ||
        runtime.status === EXECUTION_STATES.CANCELLING ||
        runtime.status === EXECUTION_STATES.STOPPED
          ? PROMPT_TERMINAL_STATUS.CANCELLED
          : PROMPT_TERMINAL_STATUS.FAILED,
    };
  }

  /** The run-start view this run resolves with (see `RunStartView`). */
  private getRunStartView(context: WorkflowExecutionContext): RunStartView {
    if (context.runStartView) return context.runStartView;
    this.fallbackRunStartView ??= RunStartView.resolve(
      this.promptQueue.getWorkflowFile()
    );
    return this.fallbackRunStartView;
  }

  /** The live definition with this run's resolved run-start root fields. */
  private getRunStartWorkflow(context: WorkflowExecutionContext): PromptFile {
    return this.getRunStartView(context).applyToWorkflow(
      this.promptQueue.getWorkflowFile()
    );
  }

  /**
   * Resolve `prompt`'s execution properties for dispatch: step, workflow
   * and settings precedence over the run-start-resolved definition, then one
   * policy walk of the result. Resolved properties already merge every level,
   * so a placeholder authored on the step, the workflow root or a settings
   * default is substituted by the same walk.
   */
  private resolveDispatchProperties(
    prompt: PromptStep,
    target: WorkflowAttemptTarget,
    context: WorkflowExecutionContext,
    vars: Readonly<Record<string, string>>
  ): ResolvedProperties {
    const fallback = this.usageGuardFallbacks.get(
      this.usageGuardFallbackKeyForTarget(target)
    );
    return VarSubstitutor.applyToResolvedProperties(
      SettingsPropertyResolver.resolve(
        fallback ? { ...prompt, ...fallback } : prompt,
        this.getRunStartWorkflow(context),
        {
          hostCanProvidePty: context.hostCanProvidePty,
          substituteConditionReference:
            VarSubstitutor.conditionReferenceSubstitution(vars),
        }
      ),
      vars
    );
  }

  private async executeTargetContract(
    target: ExecutionTarget,
    step: WorkflowStep,
    context: WorkflowExecutionContext,
    preflightMember?: ParallelGroupPreflightMember
  ): Promise<boolean> {
    const runStartView = this.getRunStartView(context);
    const variables = {
      ...(preflightMember?.variables ?? runStartView.vars),
    };
    const viewIndex =
      target.kind === FINAL_STEP_PHASES.QUEUE ? target.stepIndex : -1;
    // Run-start fields only: dispatch fields are substituted per attempt
    // below, where a failure takes the step's errorBehavior route.
    const authoredStep = runStartView.resolveStep(step, viewIndex);
    const state = this.promptQueue.getState();
    const runtime = this.getRuntime();
    const currentStatus = runtime.status;

    if (
      context.abortSignal?.aborted ||
      currentStatus === EXECUTION_STATES.STOPPED ||
      currentStatus === EXECUTION_STATES.CANCELLING
    ) {
      Log.info(
        "[WorkflowExecutor] Workflow stopped before executing next prompt"
      );
      return false;
    }

    const progress = this.promptQueue.getProgress();

    if (!isStepEnabled(authoredStep)) {
      return this.handleSkippedStep(
        this.substituteStepLabel(authoredStep, variables, viewIndex),
        target,
        context,
        undefined,
        "Skipped because enabled=false",
        "[Disabled]"
      );
    }

    // Route script steps directly — no AI harness interaction needed
    const authoredStepType = getStepType(authoredStep);
    if (authoredStepType !== STEP_TYPES.PROMPT) {
      // Otherwise stop() waits on an idle integration's response for its
      // 10 s fallback instead of cancelling the step's own resource.
      context.clearTargetIntegration?.(target);
    }
    switch (authoredStepType) {
      case STEP_TYPES.SCRIPT:
        return this.executeScriptStep(
          authoredStep as AuthoredScriptStep,
          viewIndex,
          context,
          target
        );
      case STEP_TYPES.PROMPT:
        break;
      case STEP_TYPES.WORKFLOW:
        return this.subWorkflowRunner.executeSubWorkflowStep(
          authoredStep as SubWorkflowStep,
          viewIndex,
          context,
          target,
          preflightMember
        );
      default:
        return assertNever(authoredStepType);
    }

    let prompt: PromptStep = authoredStep as PromptStep;

    // After worktree setup, before the first pre-condition: the baseline the
    // step's scripts see as CTRLYOKE_STEP_START_HEAD.
    await this.ensureStepStartHead(context, target);

    // The attempt loop intentionally encloses the entire step contract:
    // pre-condition -> prompt -> end-condition. A whole-step retry therefore
    // re-runs the gate before spending another harness call.
    let attemptIndex = 0;
    let preConditionErrorRetryCount = 0;
    const promptErrorRetryCounter = { count: 0 };
    let endConditionErrorRetryCount = 0;
    let substitutionErrorRetryCount = 0;
    // Routes a substitution failure of the current attempt; `undefined`
    // means a retry was scheduled and the loop goes on.
    const failSubstitution = async (
      error: unknown
    ): Promise<boolean | undefined> => {
      const disposition = await this.routeVarSubstitutionFailure(
        error,
        context,
        target,
        authoredStep,
        variables,
        attemptIndex,
        substitutionErrorRetryCount
      );
      if (disposition.outcome !== CONDITION_ACTIONS.RETRY) {
        return disposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.CONTINUE;
      }
      attemptIndex = disposition.nextAttemptIndex ?? attemptIndex + 1;
      substitutionErrorRetryCount =
        disposition.nextErrorRetryCount ?? substitutionErrorRetryCount + 1;
      return undefined;
    };
    // Set when an `onError: retryPhase` prompt failure re-sends the prompt:
    // the pre-condition already passed, so the next attempt skips it.
    let skipPreCondition = false;
    while (true) {
      if (context.abortSignal?.aborted) {
        return false;
      }
      runtime.beginAttempt(target, attemptIndex, Date.now());
      context.registerActiveTarget?.(target, attemptIndex);

      // Substitute every dispatch field before any side effect of this
      // attempt (pre-condition, hooks, harness launch).
      const preVars = variables;
      let preResolvedProperties: ResolvedProperties;
      try {
        if (preflightMember?.varSubstitutionError) {
          throw preflightMember.varSubstitutionError;
        }
        this.assertStepHasText(authoredStep, viewIndex);
        prompt = VarSubstitutor.substituteStepView(
          authoredStep as PromptStep,
          variables,
          VAR_SUBSTITUTION_PHASES.DISPATCH,
          viewIndex
        );
        preResolvedProperties =
          preflightMember?.resolvedProperties ??
          this.resolveDispatchProperties(prompt, target, context, preVars);
      } catch (error) {
        const shouldContinue = await failSubstitution(error);
        if (shouldContinue === undefined) continue;
        return shouldContinue;
      }

      // Evaluate pre-condition gate before running the AI prompt.
      const resolvedPreCondition = preResolvedProperties.preCondition;
      this.reportUnresolvedVariables(
        [
          {
            field: "preCondition.script",
            value: resolvedPreCondition?.script,
          },
          ...this.getEnvironmentFields(
            "preCondition.env",
            resolvedPreCondition?.env
          ),
        ],
        preVars,
        preResolvedProperties.harness,
        context,
        target,
        prompt
      );
      const preErrorBehavior = preResolvedProperties.errorBehavior;
      const preSecretNames = getEffectiveSecretGrants(
        prompt,
        preResolvedProperties.secrets,
        getProcessMapSecretNames(preResolvedProperties)
      );
      const resolvedPreSecretNames = await this.registerResolvedSecrets(
        preSecretNames,
        context,
        target,
        attemptIndex
      );
      await this.promptQueue.persistRuntimeMetadata(
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? target.stepIndex
          : this.promptQueue.getState().steps.length,
        { secrets: resolvedPreSecretNames }
      );

      const runPreCondition = !skipPreCondition;
      skipPreCondition = false;
      const unresolvedPre =
        preResolvedProperties.unresolvedConditions?.preCondition;
      if (runPreCondition) {
        const preReport = resolvedPreCondition?.script?.trim()
          ? await this.scriptExecutionReporter.report({
              context,
              source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
              properties: toReportedConditionProperties(resolvedPreCondition),
              phase: EXECUTION_PHASES.PRE_CONDITION,
              target: this.toOutputExecutionTarget(target),
              signedStepIndex: this.getSignedStepIndex(target),
              runIndex: this.getRunIndexForTarget(context, target),
              attemptIndex,
              startReason: getAttemptStartReason(attemptIndex),
              timestampMs: Date.now(),
              onPass: resolvedPreCondition.onPass ?? CONDITION_ACTIONS.CONTINUE,
              onFail:
                resolvedPreCondition.onFail ?? CONDITION_ACTIONS.SKIP_PROMPT,
              timeoutMs:
                ConfigurationUtils.secondsToMs(
                  resolvedPreCondition.timeoutSec
                ) ?? ConfigurationUtils.getScriptTimeoutMs(),
              vars: preVars,
              secretNames: resolvedPreSecretNames,
              stepStartHead: this.getStepStartHead(target),
              actionForErrored: this.getErrorConditionAction(
                preErrorBehavior,
                preConditionErrorRetryCount
              ),
              actionDetail: this.errorRetryActionDetail(
                preErrorBehavior,
                preConditionErrorRetryCount
              ),
            })
          : undefined;
        const preResult = unresolvedPre
          ? evaluationErrorResult(unresolvedPre.message)
          : preReport?.evaluationResult;
        if (preResult?.cancelled) {
          await this.cancelConditionAttempt(context, target, attemptIndex);
          return false;
        }
        if (preResult) {
          this.recordPreConditionSummary(
            target,
            createConditionEvaluationSummary(
              resolvedPreCondition?.script ?? "",
              preResult,
              {
                action:
                  preReport?.verdict.action ??
                  this.getErrorConditionAction(
                    preErrorBehavior,
                    preConditionErrorRetryCount
                  ),
                expected: preReport?.verdict.expected,
                compareSource: preReport?.verdict.compareSource,
                operator: preReport?.verdict.operator,
              }
            )
          );
        }

        if (preResult?.errored) {
          const preDisposition = await this.handleEvaluationError(
            context,
            target,
            this.getSignedStepIndex(target),
            SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.PRE_CONDITION],
            preResult,
            preErrorBehavior,
            attemptIndex,
            preConditionErrorRetryCount,
            false,
            preReport !== undefined
          );
          if (preDisposition.outcome === CONDITION_ACTIONS.RETRY) {
            if (await this.checkExecutionTimeLimitBeforeRetry()) {
              return false;
            }
            attemptIndex = preDisposition.nextAttemptIndex ?? attemptIndex + 1;
            preConditionErrorRetryCount =
              preDisposition.nextErrorRetryCount ??
              preConditionErrorRetryCount + 1;
            continue;
          }
          if (preDisposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.STOP) {
            return false;
          }
        } else if (preResult && resolvedPreCondition) {
          const preAction: PreConditionAction = preResult.passed
            ? (resolvedPreCondition.onPass ?? CONDITION_ACTIONS.CONTINUE)
            : (resolvedPreCondition.onFail ?? CONDITION_ACTIONS.SKIP_PROMPT);

          Log.info(
            `[WorkflowExecutor] Pre-condition ${
              preResult.passed
                ? SCRIPT_VERDICT_OUTCOMES.PASSED
                : SCRIPT_VERDICT_OUTCOMES.FAILED
            } action: ${preAction}`
          );

          if (preAction === CONDITION_ACTIONS.SKIP_PROMPT) {
            runtime.completeAttempt(target, attemptIndex);
            return this.handleSkippedStep(
              prompt,
              target,
              context,
              attemptIndex
            );
          }
          if (preAction === CONDITION_ACTIONS.STOP_WORKFLOW) {
            Log.info("[WorkflowExecutor] Pre-condition stopWorkflow triggered");
            await this.failStepForInternalError(
              context,
              target,
              this.getSignedStepIndex(target),
              attemptIndex,
              "Pre-condition requested stopWorkflow"
            );
            return false;
          }
          // CONTINUE — fall through and run the step.
        }
      }

      const workflowFile = this.getRunStartWorkflow(context);
      const vars = variables;
      let resolvedProperties: ResolvedProperties;
      try {
        resolvedProperties =
          preflightMember?.resolvedProperties ??
          this.resolveDispatchProperties(prompt, target, context, vars);
      } catch (error) {
        // The live definition changed while the pre-condition ran.
        const shouldContinue = await failSubstitution(error);
        if (shouldContinue === undefined) continue;
        return shouldContinue;
      }

      // Substitute first, then resolve a standalone prompt-file reference into
      // a local copy. The queue and working file retain the authored path so
      // edits to the target file are visible on the next run.
      const effectivePromptText =
        preflightMember?.effectivePromptText ??
        (await this.resolveEffectivePrompt(prompt.prompt, context, vars));
      if (!effectivePromptText.trim()) {
        throw new Error("Prompt is empty after resolving its prompt file");
      }
      this.reportUnresolvedVariables(
        this.getResolvedPropertyVariableFields(resolvedProperties, {
          includePreCondition: false,
        }).concat({
          field: "prompt text",
          value: effectivePromptText,
          fencedCodeProtected: true,
        }),
        vars ?? {},
        resolvedProperties.harness,
        context,
        target,
        prompt
      );
      this.reportIgnoredSecretInterpolations(
        effectivePromptText,
        resolvedProperties,
        context
      );

      const mcpNormalization =
        await McpServerNormalizer.applyFromRegistryWithDiagnostics(
          resolvedProperties,
          context.workspaceFolderPath ??
            context.executionWorkspace.executionRoot,
          effectivePromptText
        );
      resolvedProperties = mcpNormalization.properties;
      const secretNames = getEffectiveSecretGrants(
        prompt,
        resolvedProperties.secrets,
        getProcessMapSecretNames(resolvedProperties)
      );
      const resolvedSecrets = await this.resolveGrantedSecretValues(
        secretNames,
        context,
        target,
        attemptIndex,
        mcpNormalization.trustedUserScopeSecretNames
      );
      context.secretRedactor?.addResolvedValues(resolvedSecrets.values);
      resolvedProperties = {
        ...resolvedProperties,
        secrets: resolvedSecrets.resolvedNames,
        hooks:
          resolvedProperties.hooks === null
            ? null
            : resolvedProperties.hooks?.map((hook) => ({
                ...hook,
                env: expandSecretInterpolations(
                  hook.env,
                  resolvedSecrets.values,
                  secretNames
                ),
              })),
      };
      context.reportCompatibilityDiagnostics?.(mcpNormalization.diagnostics);
      assertContextResolutionDiagnosticsAllowed(mcpNormalization.diagnostics);

      const integration = context.getIntegrationForPrompt(
        prompt,
        resolvedProperties,
        target,
        this.resolveResumedAiSessionId(
          prompt,
          target,
          resolvedProperties,
          workflowFile,
          preflightMember
        )
      );

      const runtimeStepIndex =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? target.stepIndex
          : state.steps.length;
      await this.promptQueue.persistRuntimeMetadata(runtimeStepIndex, {
        harness: resolvedProperties.harness,
        model: resolvedProperties.model,
        // Record the resolved value, then clear the previous attempt's launch
        // decision and harness report.
        reasoningEffort: resolvedProperties.reasoningEffort,
        reasoningEffortPlanRecorded: undefined,
        sentReasoningEffort: undefined,
        effectiveReasoningEffort: undefined,
        executionMode: resolvedProperties.executionMode,
        agent: resolvedProperties.agent,
        skills: resolvedProperties.skills,
        secrets: resolvedProperties.secrets,
      });

      // Preserve the queue-owned _runtime object added above. Harness runtime
      // bookkeeping mutates that object to publish the resolved session ID;
      // only the prompt text itself is a just-in-time local copy.
      prompt = { ...prompt, prompt: effectivePromptText };

      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        this.updateDashboardForPromptStart(
          context,
          prompt,
          target.stepIndex,
          resolvedProperties
        );
        integration.setWorkflowProgress(target.stepIndex + 1, progress.total);
        Log.info(
          `[WorkflowExecutor] Executing prompt ${target.stepIndex + 1}/${progress.total}`
        );
      } else {
        Log.info(
          `[WorkflowExecutor] Executing finalStep loop ${target.loopIndex + 1}`
        );
      }

      const signedStepIndex = this.getSignedStepIndex(target);
      const runIndex = this.getRunIndexForTarget(context, target);
      const sendPromptIndex =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? target.stepIndex
          : state.steps.length;

      let result: { duration: number } | null = null;
      // Fixed here: `attemptIndex` moves on when a retry is scheduled.
      const runningAttemptIndex = attemptIndex;
      const attemptProperties =
        attemptIndex === 0
          ? resolvedProperties
          : {
              ...resolvedProperties,
              // Whole-step retries deliberately start a fresh harness session.
              resumeSession: false,
              sessionId: undefined,
            };

      result = await this.executeWithStreaming(
        prompt,
        integration,
        context,
        target,
        target.kind === FINAL_STEP_PHASES.QUEUE ? signedStepIndex : undefined,
        runIndex,
        attemptIndex,
        {
          promptIndex: sendPromptIndex,
          stepTarget: this.liveUsageKeyFor(target),
          runtimeTarget: this.runtimeTargetFor(target),
          terminalStepIndex: signedStepIndex,
          allPrompts: state.steps,
          filePath: context.currentPromptFilePath,
          sourceDefinitionPath: context.sourceDefinitionPath,
          workflowTrustSourcePath: context.workflowTrustSourcePath,
          workflowName: this.promptQueue.getState().workflowName,
          instanceId: context.instanceId,
          workingFilePath: context.workingFilePath,
          mcpToolSkillContext: this.getMcpToolSkillContext(
            context,
            sendPromptIndex,
            workflowFile
          ),
          suppressHeadlessPermissionWarning:
            context.suppressHeadlessPermissionWarning,
          resolvedProperties: attemptProperties,
          workflowFile,
          hostCanProvidePty: context.hostCanProvidePty,
          workingFilePersistence: this.promptQueue,
          preConditionResult: this.promptQueue.getPreConditionSummary(target),
          // End-condition output is only available to retry prompts. Leaving
          // this unset keeps first-attempt prompt text deterministic.
          reportCompatibilityDiagnostics:
            context.reportCompatibilityDiagnostics,
          requestHeadlessApproval: context.requestHeadlessApproval,
          reportStatusMessage: (message, severity) =>
            void this.trackStatusMessage(
              context,
              target,
              runningAttemptIndex,
              message,
              severity
            ),
          markNoTurnStarted: () => this.markNoTurnStarted(target),
          analyzeCompatibilityForPrompt: context.analyzeCompatibilityForPrompt,
          resolvePriorContextItems: context.resolvePriorContextItems,
          ...(target.kind === FINAL_STEP_PHASES.FINAL_STEP
            ? { finalStepPassesVisible: target.loopIndex }
            : {}),
          releaseConflictingAiSession: context.releaseConflictingAiSession,
          ...(preflightMember
            ? {
                groupStartBoundary:
                  preflightMember.stepIndex >= 0
                    ? this.getParallelGroupStartBoundary(
                        preflightMember.stepIndex
                      )
                    : undefined,
                preflightSession: {
                  sessionId: preflightMember.resolvedSessionId,
                },
              }
            : {}),
          secretEnvironment: resolvedSecrets.values,
          finalStepSessionId: getExecutionRuntime(workflowFile.finalStep)
            ?.sessionId as string | undefined,
        },
        async () => {
          if (target.kind === FINAL_STEP_PHASES.QUEUE) {
            await this.promptQueue.markStepAsSent(target.stepIndex);
          }
        },
        "initial",
        false
      );

      if (this.noTurnStartedTargets.has(getExecutionTargetRunKey(target))) {
        return true;
      }

      // A harness can still report success after the user stopped this step,
      // e.g. when a completion signal that was held back arrives as the
      // process dies. stop() has already cancelled the step and advanced past
      // it, so the late success is a stop, not a completion.
      if (result && runtime.stopped) {
        result = null;
      }

      if (!result) {
        if (this.noTurnStartedTargets.has(getExecutionTargetRunKey(target))) {
          return true;
        }
        const failureDisposition = await this.handlePromptSendFailure(
          integration,
          context,
          target,
          signedStepIndex,
          runIndex,
          attemptIndex,
          promptErrorRetryCounter.count,
          resolvedProperties
        );

        if (failureDisposition.outcome === CONDITION_ACTIONS.RETRY) {
          if (await this.checkExecutionTimeLimitBeforeRetry()) {
            return false;
          }
          attemptIndex++;
          promptErrorRetryCounter.count =
            failureDisposition.nextErrorRetryCount ??
            promptErrorRetryCounter.count + 1;
          skipPreCondition = isPhaseRetryPolicy(
            resolvedProperties.errorBehavior
          );
          continue;
        }

        return (
          failureDisposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.CONTINUE
        );
      }

      const { duration } = result;

      await this.updateDashboardWithResponse(
        context,
        integration,
        target,
        target.kind === FINAL_STEP_PHASES.QUEUE ? signedStepIndex : undefined,
        duration,
        runIndex,
        attemptIndex,
        resolvedProperties.harness
      );
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.persistRuntimeMetadata(target.stepIndex, {
          elapsed: duration,
        });
      }
      // Use the resolved end condition (handles workflow-level inheritance via SettingsPropertyResolver)
      // rather than reading prompt.endCondition directly, which misses workflow-level defaults.
      const resolvedEndCondition = resolvedProperties.endCondition;
      const unresolvedEnd =
        resolvedProperties.unresolvedConditions?.endCondition;
      const promptForEval = { ...prompt, endCondition: resolvedEndCondition };

      if (resolvedEndCondition || unresolvedEnd) {
        const responseAttemptIndex = attemptIndex;
        const evaluateEnd = () =>
          this.evaluateEndCondition(
            promptForEval,
            integration,
            context,
            target,
            target.kind === FINAL_STEP_PHASES.QUEUE
              ? signedStepIndex
              : undefined,
            runIndex,
            attemptIndex,
            duration,
            promptErrorRetryCounter,
            endConditionErrorRetryCount,
            vars && Object.keys(vars).length > 0 ? vars : undefined,
            resolvedProperties.errorBehavior,
            resolvedProperties.secrets,
            responseAttemptIndex,
            unresolvedEnd?.message
          );
        let endDisposition = await evaluateEnd();

        // `onError: retryPhase` re-runs only the end-condition script. The
        // response it validates is already on disk, so no AI call is spent.
        while (
          endDisposition.outcome === CONDITION_ACTIONS.RETRY &&
          isPhaseRetryPolicy(resolvedProperties.errorBehavior)
        ) {
          if (await this.checkExecutionTimeLimitBeforeRetry()) {
            return false;
          }
          if (context.abortSignal?.aborted) {
            return false;
          }
          attemptIndex = endDisposition.nextAttemptIndex ?? attemptIndex + 1;
          endConditionErrorRetryCount =
            endDisposition.nextErrorRetryCount ??
            endConditionErrorRetryCount + 1;
          runtime.beginAttempt(target, attemptIndex, Date.now());
          context.registerActiveTarget?.(target, attemptIndex);
          endDisposition = await evaluateEnd();
        }

        if (endDisposition.outcome === CONDITION_ACTIONS.RETRY) {
          if (await this.checkExecutionTimeLimitBeforeRetry()) {
            return false;
          }
          if (
            endDisposition.retryScope ===
            RETRY_PROMPT_SEND_DISPOSITIONS.RETRY_WHOLE_STEP
          ) {
            promptErrorRetryCounter.count =
              endDisposition.nextErrorRetryCount ??
              promptErrorRetryCounter.count + 1;
            attemptIndex = endDisposition.nextAttemptIndex ?? attemptIndex + 1;
            skipPreCondition = false;
            continue;
          }
          attemptIndex = endDisposition.nextAttemptIndex ?? attemptIndex + 1;
          endConditionErrorRetryCount =
            endDisposition.nextErrorRetryCount ??
            endConditionErrorRetryCount + 1;
          continue;
        }

        if (endDisposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.STOP) {
          if (
            target.kind === FINAL_STEP_PHASES.QUEUE &&
            this.promptQueue.getState().results[target.stepIndex]?.status ===
              STEP_STATUS.CANCELLED
          ) {
            return false;
          }
          Log.info(
            "[WorkflowExecutor] Workflow stopped due to end condition failure"
          );
          if (target.kind === FINAL_STEP_PHASES.QUEUE) {
            await this.promptQueue.failStep(
              target.stepIndex,
              "End condition requested stopWorkflow"
            );
          }
          return false;
        }

        if (
          target.kind === FINAL_STEP_PHASES.QUEUE &&
          context.dashboardProvider
        ) {
          context.dashboardProvider.updateStepStatus(
            signedStepIndex,
            { state: STEP_STATUS.COMPLETED, duration },
            {
              harness: prompt._runtime?.harness,
              model: prompt._runtime?.model,
            }
          );
        }
      } else {
        runtime.completeAttempt(target, attemptIndex);
        if (
          target.kind === FINAL_STEP_PHASES.QUEUE &&
          context.dashboardProvider
        ) {
          context.dashboardProvider.updateStepStatus(
            signedStepIndex,
            { state: STEP_STATUS.COMPLETED, duration },
            {
              harness: prompt._runtime?.harness,
              model: prompt._runtime?.model,
            }
          );
        }
      }

      return true;
    }
  }

  /**
   * Handle a step that has been skipped by a pre-condition gate.
   *
   * For mid-queue steps: broadcasts SKIPPED status and advances the queue.
   * For finalStep: marks the loop as skipped and exits cleanly (treated as "resolved").
   *
   * @returns true to continue to the next step, false to stop (finalStep skip exits loop)
   */
  private async handleSkippedStep(
    step: WorkflowStep,
    target: ExecutionTarget,
    context: WorkflowExecutionContext,
    /** The attempt whose pre-condition skipped it; `undefined` when none began. */
    attemptIndex: number | undefined,
    reason: string = "Skipped by pre-condition",
    logPrefix: string = "[Pre-condition]"
  ): Promise<boolean> {
    const stepLabel = (() => {
      const stepType = getStepType(step);
      switch (stepType) {
        case STEP_TYPES.PROMPT:
          return (step as PromptStep).name || "prompt";
        case STEP_TYPES.SCRIPT:
          return getScriptStepLabelText(step as AuthoredScriptStep).split(
            /\s+/
          )[0];
        case STEP_TYPES.WORKFLOW:
          return isSubWorkflowStep(step)
            ? getSubWorkflowDisplayName(step)
            : "workflow";
        default:
          return assertNever(stepType);
      }
    })();

    Log.info(`${logPrefix} Step skipped — ${stepLabel}`);
    await this.trackStatusMessage(
      context,
      target,
      attemptIndex,
      `${reason}: ${stepLabel}`,
      STATUS_MESSAGE_SEVERITY.INFO
    );

    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      const stepIndex = target.stepIndex;
      if (context.dashboardProvider && stepIndex >= 0) {
        context.dashboardProvider.updateStepStatus(stepIndex, {
          state: STEP_STATUS.SKIPPED,
          message: reason,
        });
      }
      await this.promptQueue.skipStep(stepIndex);
      return true;
    }

    // finalStep — skip = loop exits cleanly (the condition we were fixing is resolved)
    await this.settleFinalStepRuntime(context, {
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: target.loopIndex,
      status: STEP_STATUS.SKIPPED,
      startedAt:
        this.promptQueue.getFinalStepRuntime()?.startedAt ?? Date.now(),
      completedAt: Date.now(),
    });

    return false;
  }

  /**
   * Execute a script step — runs a shell command with no AI harness interaction.
   *
   * In headless mode the script runs in a child process with stdout streamed live
   * to the CliOutput panel via updateCliStreamingChunk.
   *
   * In interactive mode the script runs inside a PTY session so it can prompt for
   * user input. Output is simultaneously streamed to the CliOutput panel (ANSI
   * stripped) and sent as TERMINAL_OUTPUT to the embedded xterm terminal.
   *
   * @param authoredStep The ScriptStep to execute, with run-start fields
   *                  resolved; its dispatch fields are substituted here
   * @param stepIndex The queue step index (use -1 for finalStep)
   * @param context   Workflow execution context
   * @param target    Execution target for status machine tracking
   * @returns true to continue the workflow, false to stop
   */
  private async executeScriptStep(
    authoredStepOrReference: AuthoredScriptStep,
    stepIndex: number,
    context: WorkflowExecutionContext,
    target: ExecutionTarget
  ): Promise<boolean> {
    const runtime = this.getRuntime();
    const scriptVars = this.getRunStartView(context).vars;
    const scriptWorkflow = this.getRunStartWorkflow(context);
    const substituteForDispatch = () => {
      // A `use` reference resolves against this workflow's own `conditions`
      // before anything reads a script from it; an unresolved one is an
      // internal error, never a skipped gate.
      this.assertStepHasText(authoredStepOrReference, stepIndex);
      const resolvedStep = this.resolveScriptStepForDispatch(
        authoredStepOrReference,
        scriptWorkflow
      );
      const step = VarSubstitutor.substituteStepView(
        resolvedStep,
        scriptVars,
        VAR_SUBSTITUTION_PHASES.DISPATCH,
        stepIndex
      );
      return {
        step,
        effectiveStep: VarSubstitutor.applyToScriptStep(step, scriptVars),
        // A script step inherits only these two from the workflow; they walk
        // the same resolved-properties entries as a prompt step's.
        inherited: VarSubstitutor.applyToResolvedProperties(
          {
            executionMode: SettingsPropertyResolver.resolveExecutionMode(
              step,
              scriptWorkflow,
              { hostCanProvidePty: context.hostCanProvidePty }
            ),
            errorBehavior:
              step.errorBehavior === null
                ? undefined
                : (step.errorBehavior ??
                  scriptWorkflow.errorBehavior ??
                  undefined),
          },
          scriptVars
        ),
      };
    };
    // Begin each whole-step attempt before the script executes. An evaluator
    // retry therefore re-runs the complete script step with the same budget.
    let attemptIndex = 0;
    let errorRetryCount = 0;
    // Substitution comes first: a failure must not resolve secrets or spawn.
    let substituted: ReturnType<typeof substituteForDispatch>;
    while (true) {
      try {
        substituted = substituteForDispatch();
        break;
      } catch (error) {
        if (!(error instanceof VarSubstitutionValidationError)) throw error;
        if (context.abortSignal?.aborted) return false;
        runtime.beginAttempt(target, attemptIndex, Date.now());
        const disposition = await this.routeVarSubstitutionFailure(
          error,
          context,
          target,
          authoredStepOrReference,
          scriptVars,
          attemptIndex,
          errorRetryCount
        );
        if (disposition.outcome !== CONDITION_ACTIONS.RETRY) {
          return disposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.CONTINUE;
        }
        attemptIndex = disposition.nextAttemptIndex ?? attemptIndex + 1;
        errorRetryCount =
          disposition.nextErrorRetryCount ?? errorRetryCount + 1;
      }
    }
    const { step, effectiveStep, inherited } = substituted;
    const stepLabel = step.name ?? effectiveStep.script.split(/\s+/)[0];
    const resolvedScriptHarness = SettingsPropertyResolver.resolveHarnessValue(
      undefined,
      scriptWorkflow.harness
    );
    this.reportUnresolvedVariables(
      [
        { field: "script-step.script", value: effectiveStep.script },
        ...this.getEnvironmentFields("script-step.env", effectiveStep.env),
      ],
      scriptVars,
      resolvedScriptHarness,
      context,
      target,
      step
    );
    const runIndex = this.getRunIndexForTarget(context, target);
    const declaredSecretNames = getDeclaredSecretGrants(
      step,
      this.promptQueue.getWorkflowFile()
    );
    const resolvedSecrets = await this.resolveGrantedSecretValues(
      declaredSecretNames,
      context,
      target,
      attemptIndex
    );
    context.secretRedactor?.addResolvedValues(resolvedSecrets.values);
    const secretNames = resolvedSecrets.resolvedNames;
    Log.info(`[WorkflowExecutor] Executing script step: ${stepLabel}`);
    await this.ensureStepStartHead(context, target);

    // Mark step as running in the dashboard
    if (context.dashboardProvider && stepIndex >= 0) {
      context.dashboardProvider.updateStepStatus(stepIndex, {
        state: STEP_STATUS.RUNNING,
      });
    }

    // Persist resolved script metadata after the dispatch claim.
    await this.promptQueue.persistRuntimeMetadata(
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? stepIndex
        : this.promptQueue.getState().steps.length,
      { secrets: secretNames }
    );

    while (true) {
      if (context.abortSignal?.aborted) {
        return false;
      }
      runtime.beginAttempt(target, attemptIndex, Date.now());

      const timeout =
        ConfigurationUtils.secondsToMs(step.timeoutSec) ??
        ConfigurationUtils.getScriptTimeoutMs();

      const signedStepIndex = this.getSignedStepIndex(target);
      const timestampMs = Date.now();

      // ─── Interactive mode: run inside a PTY so the user can provide input ────
      const resolvedExecutionMode = inherited.executionMode;
      await this.promptQueue.persistRuntimeMetadata(
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? stepIndex
          : this.promptQueue.getState().steps.length,
        { executionMode: resolvedExecutionMode }
      );
      const requestedInteractive =
        resolvedExecutionMode === EXECUTION_MODES.INTERACTIVE;
      const stderrComparison = step.compareSource === COMPARE_SOURCES.STDERR;
      // A `ctrlyoke:<name>` check runs in-process, so there is no shell to
      // show in a terminal.
      const isInteractive =
        requestedInteractive &&
        !stderrComparison &&
        !isCheckerScript(effectiveStep.script);
      if (requestedInteractive && stderrComparison) {
        Log.warn(
          `[script:interactive] compareSource=stderr requires separate stderr; ` +
            `running headless: ${stepLabel}`
        );
      }
      const resolvedProperties = resolveReportedScriptProperties({
        script: effectiveStep.script,
        env: effectiveStep.env,
        compareSource: step.compareSource,
        operator: step.operator,
        expected: step.expected,
        ignoreCase: step.ignoreCase,
        timeoutSec: step.timeoutSec,
        shell: effectiveStep.shell,
      });
      const outputChunks: string[] = [];
      let ptyExitCode: number | undefined;
      let ptyErrored = false;
      let ptyError: string | undefined;
      let ptyTimedOut = false;
      let ptyCancelled = false;

      const evaluation = async (onOutput: (chunk: string) => void) => {
        if (isInteractive && context.spawnScriptPty) {
          Log.info(`[script:interactive] spawning PTY for: ${stepLabel}`);
          const ptyResult = await context.spawnScriptPty({
            stepName: stepLabel,
            stepIndex: signedStepIndex,
            parallelGroupId:
              stepIndex >= 0
                ? this.promptQueue
                    .getState()
                    .parallelGroups.find(
                      (group) =>
                        stepIndex >= group.startIndex &&
                        stepIndex <= group.endIndex
                    )?.id
                : undefined,
            targetKey: getExecutionTargetRunKey(target),
            script: effectiveStep.script,
            shell: effectiveStep.shell,
            cwd: context.executionWorkspace.executionRoot,
            env: buildScriptProcessEnv(
              process.env,
              scriptVars,
              await this.resolveScriptEnvironment(
                effectiveStep.env,
                secretNames,
                context,
                this.getStepStartHead(target)
              )
            ),
            vars: scriptVars,
            onOutput: (chunk) => {
              outputChunks.push(chunk);
              onOutput(chunk);
            },
            timeout,
            onTimeout: () => {
              ptyTimedOut = true;
            },
            onSessionCreated: (sessionId) =>
              context.registerTargetPtySession?.(target, sessionId),
            onSessionEnded: () => context.clearTargetPtySession?.(target),
          });
          if (typeof ptyResult === "number") ptyExitCode = ptyResult;
          else {
            ptyExitCode = ptyResult.exitCode;
            ptyErrored = ptyResult.errored === true;
            ptyError = ptyResult.error;
            ptyCancelled = ptyResult.cancelled === true;
          }
        }

        if (!isInteractive || ptyExitCode === undefined) {
          return this.endConditionEvaluator.evaluateCondition(
            resolvedProperties,
            context.executionWorkspace.executionRoot,
            scriptVars,
            onOutput,
            secretNames,
            context.getScriptProcessRunner?.(target),
            context.workingFilePath,
            this.getStepStartHead(target)
          );
        }

        const exitCode = ptyExitCode ?? 1;
        if (ptyCancelled) {
          const cancelledResult =
            await this.endConditionEvaluator.evaluateResult(
              {
                result: outputChunks.join(""),
                stdout: outputChunks.join(""),
                stderr: "",
                success: false,
                exitCode,
              },
              resolvedProperties
            );
          return {
            ...cancelledResult,
            cancelled: true,
            errored: cancelledResult.errored ?? false,
            duration: Date.now() - timestampMs,
          };
        }
        const comparison = await this.endConditionEvaluator.evaluateResult(
          {
            result: outputChunks.join(""),
            stdout: outputChunks.join(""),
            stderr: "",
            success: exitCode === 0,
            exitCode,
          },
          resolvedProperties
        );
        return {
          ...comparison,
          errored: ptyErrored || ptyTimedOut || comparison.errored === true,
          error: ptyError ?? comparison.error,
          stdout: comparison.stdout,
          stderr: comparison.stderr,
          result: comparison.result,
          duration: Date.now() - timestampMs,
          exitCode,
          timeout: ptyTimedOut,
        };
      };

      const errorBehavior = inherited.errorBehavior;
      const report = await this.scriptExecutionReporter.report({
        context,
        source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
        properties: resolvedProperties,
        phase: EXECUTION_PHASES.PROMPT,
        target,
        signedStepIndex,
        runIndex,
        attemptIndex,
        startReason: getAttemptStartReason(attemptIndex),
        timestampMs,
        onPass: step.onPass ?? CONDITION_ACTIONS.CONTINUE,
        onFail: step.onFail ?? CONDITION_ACTIONS.STOP_WORKFLOW,
        timeoutMs: timeout,
        vars: scriptVars,
        secretNames,
        stepStartHead: this.getStepStartHead(target),
        evaluate: evaluation,
        actionForErrored: this.getErrorConditionAction(
          errorBehavior,
          errorRetryCount
        ),
        actionDetail: this.errorRetryActionDetail(
          errorBehavior,
          errorRetryCount
        ),
      });

      const evalResult = report.evaluationResult;

      if (evalResult.cancelled) {
        return this.settleNonHarnessStep({
          context,
          target,
          stepIndex,
          attemptIndex,
          cancelled: true,
        });
      }

      if (evalResult.errored) {
        const errorDisposition = await this.handleEvaluationError(
          context,
          target,
          signedStepIndex,
          SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP],
          evalResult,
          errorBehavior,
          attemptIndex,
          errorRetryCount
        );
        if (errorDisposition.outcome === CONDITION_ACTIONS.RETRY) {
          if (await this.checkExecutionTimeLimitBeforeRetry()) {
            return false;
          }
          attemptIndex = errorDisposition.nextAttemptIndex ?? attemptIndex + 1;
          errorRetryCount =
            errorDisposition.nextErrorRetryCount ?? errorRetryCount + 1;
          continue;
        }
        if (errorDisposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.STOP) {
          return false;
        }
      }

      const succeeded = !evalResult.errored && evalResult.passed;

      const onPass = step.onPass ?? CONDITION_ACTIONS.CONTINUE;
      const onFail = step.onFail ?? CONDITION_ACTIONS.STOP_WORKFLOW;
      const shouldContinue = evalResult.errored
        ? errorBehavior?.onError === CONDITION_ACTIONS.CONTINUE
        : succeeded
          ? onPass !== CONDITION_ACTIONS.STOP_WORKFLOW
          : onFail !== CONDITION_ACTIONS.STOP_WORKFLOW;
      const terminalStatus =
        shouldContinue && !evalResult.errored
          ? STEP_STATUS.COMPLETED
          : STEP_STATUS.FAILED;
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.persistRuntimeMetadata(target.stepIndex, {
          elapsed: evalResult.duration / 1000,
        });
      }

      if (!succeeded && onFail === CONDITION_ACTIONS.STOP_WORKFLOW) {
        Log.error(
          `[WorkflowExecutor] Script step failed (exit code ${evalResult.exitCode}): ${stepLabel}`
        );
      } else if (succeeded && onPass === CONDITION_ACTIONS.STOP_WORKFLOW) {
        Log.info(
          `[WorkflowExecutor] Script step passed but onPass=stopWorkflow, stopping: ${stepLabel}`
        );
      } else if (!succeeded) {
        Log.warn(
          `[WorkflowExecutor] Script step failed but onFail=continue, continuing: ${stepLabel}`
        );
      }

      return this.settleNonHarnessStep({
        context,
        target,
        stepIndex,
        attemptIndex,
        shouldContinue,
        attemptCompleted: shouldContinue && !evalResult.errored,
        terminalStatus,
        durationSeconds: evalResult.duration / 1000,
        attemptFailureMessage: `Script exited with code ${evalResult.exitCode}`,
        queueFailureMessage: evalResult.errored
          ? (evalResult.error ?? "Script could not run")
          : `Script exited with code ${evalResult.exitCode}`,
      });
    }
  }

  private async settleNonHarnessStep(
    options: NonHarnessStepSettlement
  ): Promise<boolean> {
    const {
      context,
      target,
      stepIndex,
      attemptIndex,
      cancelled = false,
      shouldContinue = false,
    } = options;
    const attemptCompleted = options.attemptCompleted ?? shouldContinue;
    const runtime = this.getRuntime();
    if (cancelled) {
      runtime.cancelAttempt(target, attemptIndex);
      await this.recordAttemptTerminal(
        context,
        target,
        attemptIndex,
        TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED
      );
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.cancelStep(target.stepIndex);
      }
      if (options.stopWorkflowOnCancel) {
        // CANCELLING only: the outcome coordinator confirms STOPPED and
        // commits the transition, as it does for a user stop.
        runtime.requestStop();
      }
      return false;
    }

    const failureMessage = options.attemptFailureMessage;
    if (attemptCompleted) runtime.completeAttempt(target, attemptIndex);
    else
      runtime.failAttempt(
        target,
        attemptIndex,
        failureMessage ?? "Step failed"
      );
    await this.recordAttemptTerminal(
      context,
      target,
      attemptIndex,
      attemptCompleted
        ? TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED
        : TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED,
      attemptCompleted ? undefined : failureMessage
    );
    if (options.runtimeFailureMessage) {
      const runtimeIndex =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? target.stepIndex
          : this.promptQueue.getState().steps.length;
      await this.promptQueue.persistRuntimeMetadata(runtimeIndex, {
        failureMessage: options.runtimeFailureMessage,
      });
    }
    if (context.dashboardProvider && stepIndex >= 0 && options.terminalStatus) {
      context.dashboardProvider.updateStepStatus(stepIndex, {
        state: options.terminalStatus,
        ...(options.durationSeconds === undefined
          ? {}
          : { duration: options.durationSeconds }),
      });
    }
    if (!attemptCompleted && target.kind === FINAL_STEP_PHASES.QUEUE) {
      const reason =
        options.queueFailureMessage ?? failureMessage ?? "Step failed";
      // A script that errored under `onError: continue` still fails its queue
      // step (long-standing script behaviour); an `onFail: continue` that
      // resolves the failure leaves the outcome to the coordinator.
      if (!(shouldContinue && options.continueResolvesFailure)) {
        await this.promptQueue.failStep(target.stepIndex, reason);
      }
    }
    return shouldContinue;
  }

  /**
   * The timestamp every CLI output record for this attempt's *prompt* is
   * stamped with. Falls back to the whole-step attempt start only before the
   * prompt phase has begun — an attempt starts at its pre-condition gate, so
   * using `startedAt` here back-dates the prompt output ahead of the
   * pre-condition output it must follow.
   */
  private getPromptPhaseStartedAt(target: ExecutionTarget): number | undefined {
    const attempt = this.promptQueue
      .getRuntimeStateMachine()
      .getAttempt(target);
    return attempt?.promptStartedAt ?? attempt?.startedAt;
  }

  private async captureAndEmitSnapshot(
    target: ExecutionTarget,
    beforeState: RawWorkspaceState,
    strategy: "git" | "filesystem",
    context: WorkflowExecutionContext,
    parallelGroupId?: string
  ): Promise<void> {
    if (!context.snapshotService) {
      return;
    }

    const executionRoot = context.executionWorkspace.executionRoot;
    const afterState = await this.captureWorkspaceStateUntilStopped(
      context.snapshotService,
      strategy,
      context
    );

    const changedFiles = await context.snapshotService.computeSnapshotChanges(
      beforeState,
      afterState,
      executionRoot
    );

    const gitRepositories = afterState.segments.flatMap((afterSegment) => {
      if (afterSegment.strategy !== SNAPSHOT_STRATEGIES.GIT) return [];
      const beforeSegment = beforeState.segments.find(
        (segment) =>
          segment.prefix === afterSegment.prefix &&
          path.resolve(segment.root) === path.resolve(afterSegment.root)
      );
      const outcome = {
        ...(afterState.segments.length > 1
          ? { prefix: afterSegment.prefix }
          : {}),
        ...(beforeSegment?.git?.headCommit
          ? { headAtStart: beforeSegment.git.headCommit }
          : {}),
        ...(afterSegment.git?.headCommit
          ? { headAtEnd: afterSegment.git.headCommit }
          : {}),
        ...(afterSegment.dirty === undefined
          ? {}
          : { dirtyAtEnd: afterSegment.dirty }),
      };
      const hasGitData =
        outcome.headAtStart !== undefined ||
        outcome.headAtEnd !== undefined ||
        outcome.dirtyAtEnd !== undefined;
      return hasGitData ? [outcome] : [];
    });
    const gitOutcome =
      gitRepositories.length > 0
        ? {
            repositories: gitRepositories,
            ...(afterState.segments.every(
              (segment) =>
                segment.strategy === SNAPSHOT_STRATEGIES.GIT &&
                segment.dirty !== undefined
            )
              ? {
                  dirtyAtEnd: afterState.segments.some(
                    (segment) => segment.dirty
                  ),
                }
              : {}),
          }
        : undefined;

    let snapshot: WorkspaceSnapshot = {
      capturedAt: afterState.capturedAt,
      strategy,
      git: afterState.git,
      repos: context.snapshotService.snapshotRepoInfos(afterState),
      changedFiles,
      ...(gitOutcome ? { gitOutcome } : {}),
      ...(parallelGroupId ? { parallelGroupId } : {}),
    };

    snapshot = await context.snapshotService.enrichSnapshotBeforeContent(
      snapshot,
      executionRoot
    );

    if (context.historyFilePath && context.outputHistoryManager) {
      await context.outputHistoryManager.saveSnapshotForTarget(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        snapshot
      );
    }

    // Publish after persistence so a client that immediately requests file
    // content can resolve it through OutputHistoryManager's enriched reader.
    context.onSnapshotCaptured?.(target, snapshot);
  }

  /** Refusals already written to the timeline, so a call seen twice counts once. */
  private readonly recordedMcpRefusalKeys = new Set<string>();

  /**
   * Write a timeline event for each ctrlyoke MCP mutation the step's own
   * harness was refused. The server cannot write the timeline, so this host
   * (its only writer) finds the refusal in the step's tool results.
   */
  private recordMcpMutationRefusals(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    events: readonly CliEvent[]
  ): void {
    const historyFilePath = context.historyFilePath;
    const manager = context.outputHistoryManager;
    if (!historyFilePath || !manager) return;
    const outputTarget = this.toOutputExecutionTarget(target);
    for (const refusal of findMcpMutationRefusals(events)) {
      const key = `${historyFilePath}|${outputTargetKey(outputTarget)}|${refusal.key}`;
      if (this.recordedMcpRefusalKeys.has(key)) continue;
      this.recordedMcpRefusalKeys.add(key);
      void manager.appendMcpMutationRefusal(
        historyFilePath,
        outputTarget,
        refusal
      );
    }
  }

  private toOutputExecutionTarget(
    target: ExecutionTarget
  ): OutputExecutionTarget {
    return toWorkflowOutputExecutionTarget(target);
  }

  private async recordAttemptTerminal(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number,
    terminalState: TimelineAttemptTerminalState,
    reason?: string,
    harnessId?: HarnessId,
    failure?: {
      kind?: import("../types/DashboardConstants").FailureKind;
      source?: import("../types/DashboardConstants").FailureSource;
    }
  ): Promise<void> {
    if (!context.historyFilePath || !context.outputHistoryManager) {
      return;
    }

    await context.outputHistoryManager.recordAttemptTerminal(
      context.historyFilePath,
      this.toOutputExecutionTarget(target),
      this.getRunIndexForTarget(context, target),
      attemptIndex,
      terminalState,
      context.getDefinitionRevisionContext?.(),
      reason,
      harnessId,
      failure
    );
  }

  private async cancelConditionAttempt(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number
  ): Promise<void> {
    this.getRuntime().cancelAttempt(target, attemptIndex);
    await this.recordAttemptTerminal(
      context,
      target,
      attemptIndex,
      TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED
    );
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      await this.promptQueue.cancelStep(target.stepIndex);
    }
  }

  /**
   * Maps an ExecutionTarget to the signed integer index used by the dashboard
   * and CLI. Queue steps use their zero-based stepIndex; finalStep loops use
   * negative values (-(loopIndex+1)) so they never collide with queue indices
   * and callers can detect them with `< 0`.
   */
  private getSignedStepIndex(target: ExecutionTarget): number {
    return getSignedWorkflowStepIndex(target);
  }

  private getRunIndexForTarget(
    context: WorkflowExecutionContext,
    target: ExecutionTarget
  ): number {
    return context.targetRunIndices?.get(getExecutionTargetRunKey(target)) ?? 0;
  }

  private async selectSnapshotStrategy(
    context: WorkflowExecutionContext
  ): Promise<"git" | "filesystem" | undefined> {
    if (context.snapshotService) {
      try {
        return await context.snapshotService.selectStrategy(
          context.executionWorkspace.executionRoot
        );
      } catch {
        // ignore — snapshots unavailable
      }
    }
    return undefined;
  }

  private async initializeFinalStepRuntime(
    context: WorkflowExecutionContext
  ): Promise<void> {
    const initialFinalStep = this.promptQueue.getWorkflowFile().finalStep;

    if (initialFinalStep && !this.promptQueue.getFinalStepRuntime()) {
      await this.setFinalStepRuntime(context, {
        phase: FINAL_STEP_PHASES.QUEUE,
        loopCount: 0,
      });
    } else if (initialFinalStep) {
      const runtime = this.promptQueue.getFinalStepRuntime();
      context.dashboardProvider?.updateFinalStepStatus(
        runtime?.status ?? null,
        runtime?.loopCount ?? 0,
        runtime?.phase ?? null
      );
    } else {
      context.dashboardProvider?.updateFinalStepStatus(null, 0, null);
    }
  }

  private async executeWithSnapshot(
    target: ExecutionTarget,
    step: WorkflowStep,
    context: WorkflowExecutionContext,
    snapshotStrategy: "git" | "filesystem" | undefined,
    preflightMember?: ParallelGroupPreflightMember
  ): Promise<StepExecutionOutcome> {
    let beforeState: RawWorkspaceState | undefined;
    if (context.snapshotService && snapshotStrategy) {
      try {
        beforeState = await this.captureWorkspaceStateUntilStopped(
          context.snapshotService,
          snapshotStrategy,
          context
        );
      } catch {
        // No before-state (capture failed, was stopped, or its filesystem
        // walk exceeded its budget, which the service logs): the step runs
        // without a diff/undo snapshot.
      }
    }

    const sequentialStepId =
      target.kind === FINAL_STEP_PHASES.QUEUE && preflightMember === undefined
        ? step._runtime?.stepId
        : undefined;
    if (beforeState && sequentialStepId) {
      this.pendingSequentialSnapshotBeforeStates.set(
        sequentialStepId,
        beforeState
      );
    }

    try {
      const outcome = await this.executeTarget(
        target,
        step,
        context,
        preflightMember
      );

      if (beforeState && context.snapshotService && snapshotStrategy) {
        try {
          const promotedGroup = this.getPromotedGroupForTarget(
            target,
            preflightMember
          );
          await this.captureAndEmitSnapshot(
            promotedGroup
              ? {
                  kind: FINAL_STEP_PHASES.QUEUE,
                  stepIndex: promotedGroup.startIndex,
                }
              : target,
            beforeState,
            snapshotStrategy,
            context,
            promotedGroup?.id
          );
        } catch (e) {
          Log.warn(
            "[WorkflowExecutor] Failed to capture workspace snapshot:",
            e
          );
        }
      }
      if (!this.getPromotedGroupForTarget(target, preflightMember)) {
        if (sequentialStepId) {
          this.pendingSequentialSnapshotBeforeStates.delete(sequentialStepId);
        }
      }
      return outcome;
    } finally {
      context.unregisterActiveTarget?.(target);
    }
  }

  private getPromotedGroupForTarget(
    target: ExecutionTarget,
    preflightMember?: ParallelGroupPreflightMember
  ): ParallelGroupDefinition | undefined {
    if (target.kind !== FINAL_STEP_PHASES.QUEUE || preflightMember) {
      return undefined;
    }
    return this.promptQueue
      .getState()
      .parallelGroups.find(
        (group) =>
          target.stepIndex >= group.startIndex &&
          target.stepIndex <= group.endIndex
      );
  }

  /**
   * The harness a step dispatches to. `harness` is a run-start field, so the
   * run-start view alone resolves it, the same way dispatch does. Throws for
   * an invalid value, which dispatch reports on its own.
   */
  private resolveRunStartHarness(
    step: PromptStep,
    viewIndex: number,
    context: WorkflowExecutionContext
  ): HarnessId {
    return SettingsPropertyResolver.resolve(
      this.getRunStartView(context).resolveStep(step, viewIndex),
      this.getRunStartWorkflow(context),
      { hostCanProvidePty: context.hostCanProvidePty }
    ).harness;
  }

  /**
   * What the usage guard needs to know about a prompt step: its harness and
   * model, resolved through the run-start view the way dispatch resolves
   * them, and whether it would resume a session. Throws for an invalid
   * harness value, which dispatch reports on its own.
   */
  private resolveUsageGuardStepInput(
    step: PromptStep,
    viewIndex: number,
    context: WorkflowExecutionContext
  ): UsageGuardStepInput {
    const runStartView = this.getRunStartView(context);
    const workflow = this.getRunStartWorkflow(context);
    const resolvedStep = runStartView.resolveStep(step, viewIndex);
    let resolved = SettingsPropertyResolver.resolve(resolvedStep, workflow, {
      hostCanProvidePty: context.hostCanProvidePty,
    });
    try {
      resolved = VarSubstitutor.applyToResolvedProperties(
        resolved,
        runStartView.vars
      );
    } catch {
      // Dispatch reports the substitution failure; the guard keeps the
      // unsubstituted values, whose model then matches no fallback family.
    }
    const steps = this.promptQueue.getState().steps;
    const resumesSession =
      resolved.resumeSession &&
      SessionResolver.resolveWithProperties(
        resolvedStep,
        viewIndex < 0 ? steps.length : viewIndex,
        steps,
        resolved,
        getExecutionRuntime(workflow.finalStep)?.sessionId as
          string | undefined,
        undefined,
        false
      ) !== undefined;
    return {
      harnessId: resolved.harness,
      model: resolved.model,
      resumesSession,
    };
  }

  /** The `usageGuardFallbacks` key of a step: its stepId, or `final` for the final step. */
  private usageGuardFallbackKey(step: WorkflowStep, viewIndex: number): string {
    if (viewIndex < 0) return FINAL_STEP_PHASES.FINAL_STEP;
    return step._runtime?.stepId ?? `index:${viewIndex}`;
  }

  private usageGuardFallbackKeyForTarget(
    target: WorkflowAttemptTarget
  ): string {
    if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return FINAL_STEP_PHASES.FINAL_STEP;
    }
    const step = this.promptQueue.getState().steps[target.stepIndex];
    return step
      ? this.usageGuardFallbackKey(step, target.stepIndex)
      : `index:${target.stepIndex}`;
  }

  /** The clock the usage guard compares quota freshness and resets against. */
  protected usageGuardNow(): number {
    return Date.now();
  }

  /** The models a fallback harness offers, which the guard maps a step's model onto. */
  protected usageGuardModelIds(harnessId: HarnessId): readonly string[] {
    return getHarnessModelIdsSync(harnessId);
  }

  /** Log a usage-guard notice once per execution. */
  private logUsageGuardNoticeOnce(key: string, message: string): void {
    if (this.usageGuardNotices.has(key)) return;
    this.usageGuardNotices.add(key);
    Log.warn(message);
  }

  /**
   * The guard's quota, readiness and model lookups for one check. Each
   * harness's quota and readiness are read at most once per check.
   */
  private createUsageGuardLookups(
    context: WorkflowExecutionContext,
    readHarnessQuota: NonNullable<WorkflowExecutionContext["readHarnessQuota"]>,
    now: number
  ): UsageGuardLookups {
    const quotas = new Map<
      HarnessId,
      Promise<HarnessQuotaSnapshot | undefined>
    >();
    const readiness = new Map<HarnessId, Promise<string | undefined>>();
    return {
      readQuota: (harnessId) => {
        let quota = quotas.get(harnessId);
        if (!quota) {
          quota = Promise.resolve().then(() => readHarnessQuota(harnessId));
          quotas.set(harnessId, quota);
        }
        return quota;
      },
      checkReady: (harnessId) => {
        let ready = readiness.get(harnessId);
        if (!ready) {
          ready = Promise.resolve()
            .then(() => context.ensureHarnessReady?.(harnessId))
            .catch((error: unknown) => getErrorMessage(error));
          readiness.set(harnessId, ready);
        }
        return ready;
      },
      modelIds: (harnessId) => this.usageGuardModelIds(harnessId),
      isOverridden: (harnessId) =>
        context.isUsageGuardOverridden?.(harnessId, now) ?? false,
    };
  }

  /**
   * The usage guard's pre-dispatch check. When the run's workflow has a
   * `usageGuard` (its own, or `defaults.usageGuard` when it sets none) and an
   * enabled prompt step in `candidates` would dispatch to
   * a harness whose quota window is at or over the threshold, the step moves
   * to the first qualifying `fallbackHarnesses` entry for this dispatch, or,
   * when none qualifies, the run pauses at this boundary with a usage-guard
   * reason and this returns true; the steps stay unstarted, so resuming
   * dispatches them. A parallel group's members fall back on their own, and
   * any member that can't pauses the whole group. Script and workflow steps
   * use no quota and are never checked. Missing, stale or unreadable quota,
   * and usage tracking turned off, never pause (fail open).
   */
  private async pauseIfUsageGuardTriggered(
    candidates: ReadonlyArray<{ step: WorkflowStep; viewIndex: number }>,
    context: WorkflowExecutionContext
  ): Promise<boolean> {
    for (const { step, viewIndex } of candidates) {
      this.usageGuardFallbacks.delete(
        this.usageGuardFallbackKey(step, viewIndex)
      );
    }
    const guard = resolveWorkflowUsageGuard(
      this.getRunStartWorkflow(context).usageGuard,
      ConfigurationUtils.getDefaultUsageGuard()
    );
    if (!guard) return false;
    const prompts = candidates.flatMap(({ step, viewIndex }) =>
      isStepEnabled(step) && isPromptStep(step) ? [{ step, viewIndex }] : []
    );
    if (prompts.length === 0) return false;
    if (!ConfigurationUtils.shouldTrackHarnessUsage()) {
      this.logUsageGuardNoticeOnce(
        "tracking-off",
        "[WorkflowExecutor] usageGuard is set, but usageTracking.enabled is off, so the usage guard does nothing this run"
      );
      return false;
    }
    const readHarnessQuota = context.readHarnessQuota;
    if (!readHarnessQuota) {
      this.logUsageGuardNoticeOnce(
        "no-reader",
        "[WorkflowExecutor] usageGuard is set, but this host has no quota source, so the usage guard does nothing this run"
      );
      return false;
    }

    const now = this.usageGuardNow();
    const lookups = this.createUsageGuardLookups(
      context,
      readHarnessQuota,
      now
    );
    const fallbacks: Array<{
      key: string;
      fallback: { harness: HarnessId; model: string };
      message: string;
    }> = [];
    for (const { step, viewIndex } of prompts) {
      let input: UsageGuardStepInput;
      try {
        input = this.resolveUsageGuardStepInput(step, viewIndex, context);
      } catch (error) {
        Log.warn(
          `[WorkflowExecutor] Usage guard skipped a step whose harness did not resolve: ${getErrorMessage(error)}`
        );
        continue;
      }
      const decision = await decideUsageGuardAction(input, guard, now, lookups);
      const skipped =
        decision.action !== USAGE_GUARD_ACTIONS.PROCEED &&
        decision.skippedFallbacks.length > 0
          ? ` (fallbacks skipped: ${decision.skippedFallbacks.join("; ")})`
          : "";
      switch (decision.action) {
        case USAGE_GUARD_ACTIONS.PROCEED:
          if (decision.notice) {
            this.logUsageGuardNoticeOnce(
              decision.notice.key,
              `[WorkflowExecutor] ${decision.notice.message}`
            );
          }
          continue;
        case USAGE_GUARD_ACTIONS.FALL_BACK:
          fallbacks.push({
            key: this.usageGuardFallbackKey(step, viewIndex),
            fallback: { harness: decision.harnessId, model: decision.model },
            message: `[WorkflowExecutor] Usage guard moved ${viewIndex < 0 ? "the final step" : `step ${viewIndex + 1}`} from ${input.harnessId}${input.model ? ` (${input.model})` : ""} to ${decision.harnessId} (${decision.model}) for this dispatch: ${input.harnessId} ${decision.window.label} at ${decision.window.percentUsed ?? 100}% >= ${guard.pauseAtPercentUsed}%${skipped}`,
          });
          continue;
        case USAGE_GUARD_ACTIONS.PAUSE: {
          const reason = buildUsageGuardPauseReason(
            input.harnessId,
            decision.window,
            guard
          );
          Log.info(
            `[WorkflowExecutor] Usage guard pausing before dispatch: ${input.harnessId} ${decision.window.label} at ${reason.percentUsed}% >= ${guard.pauseAtPercentUsed}%${
              reason.resumeAt !== undefined
                ? `, resumeAt ${new Date(reason.resumeAt).toISOString()}`
                : ""
            }${skipped}`
          );
          return this.pauseWithReasonAndStop(
            reason,
            `[WorkflowExecutor] ${reason.message}`
          );
        }
        default:
          return assertNever(decision);
      }
    }
    for (const { key, fallback, message } of fallbacks) {
      this.usageGuardFallbacks.set(key, fallback);
      Log.info(message);
    }
    return false;
  }

  /**
   * Pauses the run at a step boundary on ctrlyoke's own initiative and confirms
   * it, recording `reason` on the runtime state. Returns true when the caller
   * should stop execution (the run is now PAUSED).
   */
  async pauseWithReasonAndStop(
    reason: WorkflowPauseReason,
    logMessage: string
  ): Promise<boolean> {
    if (this.getRuntime().pause(reason)) {
      await this.promptQueue.commitRuntimeTransition();
    }
    return this.confirmPauseAndStop(logMessage);
  }

  /**
   * If the workflow is paused (or pausing), confirms the pause transition and
   * returns true so the caller can stop execution. Returns false otherwise.
   */
  private async confirmPauseAndStop(logMessage: string): Promise<boolean> {
    const runtime = this.getRuntime();
    if (
      runtime.status === EXECUTION_STATES.PAUSED ||
      runtime.status === EXECUTION_STATES.PAUSING
    ) {
      if (runtime.status === EXECUTION_STATES.PAUSING) {
        runtime.confirmPaused();
        await this.promptQueue.commitRuntimeTransition();
      }
      this.pauseConfirmed = true;
      Log.info(logMessage);
      return true;
    }
    return false;
  }

  /**
   * Routes a CliOutput to the dashboard — queue steps via `updateCliOutput`,
   * finalStep loops via `updateFinalStepOutput`.
   */
  private dispatchDashboardOutput(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    output: CliOutput
  ): void {
    if (signedStepIndex !== undefined && signedStepIndex >= 0) {
      context.dashboardProvider?.updateCliOutput(signedStepIndex, output);
    } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      context.dashboardProvider?.updateFinalStepOutput(
        target.loopIndex,
        output
      );
    }
  }

  /**
   * Dispatches a completed CliOutput to the dashboard and the always-on
   * capture buffer (for replay when the workflow is inactive/backgrounded).
   */
  private dispatchCompletedOutput(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    output: CliOutput,
    integration: HarnessIntegration
  ): void {
    this.dispatchDashboardOutput(context, target, signedStepIndex, output);
    if (signedStepIndex !== undefined && signedStepIndex >= 0) {
      context.captureCompletedOutput?.(signedStepIndex, output, integration);
    } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      context.captureFinalStepCompletedOutput?.(
        target.loopIndex,
        output,
        integration
      );
    }
  }

  /** Persists a completed CliOutput to the history file, logging (not throwing) on failure. */
  private async persistExecutionOutput(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    output: CliOutput,
    logContext: string
  ): Promise<void> {
    if (!context.historyFilePath || !context.outputHistoryManager) {
      return;
    }
    await context.outputHistoryManager
      .saveExecutionOutput(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        [output],
        context.getDefinitionRevisionContext?.()
      )
      .catch((err) =>
        Log.warn(
          `[WorkflowExecutor] Failed to save ${logContext} to history:`,
          err
        )
      );
  }

  /** Dispatches a completed CliOutput to the dashboard/capture buffer and persists it to history. */
  private async finalizeAndPersistOutput(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    output: CliOutput,
    integration: HarnessIntegration,
    logContext: string
  ): Promise<void> {
    // The history manager's streaming buffer holds trailing text for up to
    // its age cap and only pushes it live once written. Land that tail first:
    // a streamed batch reaching the dashboard after this `isStreaming: false`
    // output reads as post-completion activity and draws a spurious
    // "Follow-up" divider. Same ordering as ScriptExecutionReporter.
    if (context.historyFilePath && context.outputHistoryManager) {
      await context.outputHistoryManager
        .flushPendingWrites(context.historyFilePath)
        .catch((err) =>
          Log.warn(
            `[WorkflowExecutor] Failed to flush streamed ${logContext} before completion:`,
            err
          )
        );
    }
    this.dispatchCompletedOutput(
      context,
      target,
      signedStepIndex,
      output,
      integration
    );
    await this.persistExecutionOutput(context, target, output, logContext);
  }

  /**
   * Emits an `isStreaming: true` placeholder CliOutput to the dashboard and
   * the always-on init-capture buffer. Used both for the initial placeholder
   * and the `onPromptReady` update (which fills in `cliCommand`).
   */
  private emitStreamingPlaceholder(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    prompt: string,
    cliCommand: string | undefined,
    cliCommandSentToRunningTerminal: boolean | undefined,
    timestampMs: number,
    runIndex: number,
    attemptIndex: number,
    rawTextOutput: boolean | undefined
  ): CliOutput {
    const placeholder: CliOutput = {
      elapsed: 0,
      tokens: undefined,
      isStreaming: true,
      cliCommand,
      cliCommandSentToRunningTerminal,
      workingDirectory: context.executionWorkspace.executionRoot,
      timestampMs,
      runIndex,
      attemptIndex,
      rawTextOutput,
    };

    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      if (signedStepIndex === undefined) {
        return placeholder;
      }
      context.dashboardProvider?.updateCliOutput(
        signedStepIndex,
        placeholder,
        undefined,
        prompt
      );
      context.captureOutputInit?.(
        signedStepIndex,
        prompt,
        cliCommand,
        cliCommandSentToRunningTerminal,
        context.executionWorkspace.executionRoot,
        timestampMs,
        attemptIndex,
        rawTextOutput,
        runIndex
      );
    } else {
      context.dashboardProvider?.updateFinalStepOutput(
        target.loopIndex,
        placeholder,
        undefined,
        prompt
      );
      context.captureFinalStepOutputInit?.(
        target.loopIndex,
        prompt,
        cliCommand,
        cliCommandSentToRunningTerminal,
        context.executionWorkspace.executionRoot,
        timestampMs,
        attemptIndex,
        rawTextOutput,
        runIndex
      );
    }

    return placeholder;
  }

  /** One recorder per run's `live-usage.json`, keyed by the run's events path. */
  private readonly liveUsageRecorders = new Map<string, LiveUsageRecorder>();

  /**
   * The attempt target's live-usage key, which is also the step's
   * `CTRLYOKE_STEP_TARGET`: the queue step's `stepId`, or `final:<pass>`.
   * `undefined` for a queue step that has no `stepId` yet.
   */
  private liveUsageKeyFor(target: ExecutionTarget): string | undefined {
    if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return finalPassLiveUsageKey(target.loopIndex + 1);
    }
    const stepId =
      this.promptQueue.getState().steps[target.stepIndex]?._runtime?.stepId;
    return stepId ? queueLiveUsageKey(stepId) : undefined;
  }

  private runtimeTargetFor(
    target: ExecutionTarget
  ): RuntimeStepTarget | undefined {
    if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return { kind: FINAL_STEP_PHASES.FINAL_STEP };
    }
    const stepId =
      this.promptQueue.getState().steps[target.stepIndex]?._runtime?.stepId;
    return stepId ? { kind: FINAL_STEP_PHASES.QUEUE, stepId } : undefined;
  }

  /** Seam for tests to inject a fake clock and timers. */
  protected createLiveUsageRecorder(filePath: string): LiveUsageRecorder {
    return new LiveUsageRecorder(filePath);
  }

  /**
   * Publishes a running attempt's usage to the run's `live-usage.json` so the
   * MCP server (a separate process) can read it. Best effort: it must never
   * disturb the step.
   */
  private recordLiveUsage(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number,
    integration: HarnessIntegration,
    used: number,
    size: number
  ): void {
    if (!context.historyFilePath) {
      return;
    }
    try {
      const key = this.liveUsageKeyFor(target);
      if (!key) {
        return;
      }
      let recorder = this.liveUsageRecorders.get(context.historyFilePath);
      if (!recorder) {
        recorder = this.createLiveUsageRecorder(
          path.join(
            path.dirname(context.historyFilePath),
            TIMELINE_STORAGE_FILES.LIVE_USAGE
          )
        );
        this.liveUsageRecorders.set(context.historyFilePath, recorder);
      }
      const tokens = this.resolveTokenCounts(
        integration.getLastParsedOutput?.()
      );
      recorder.record(key, {
        target: key,
        attemptIndex,
        ...(tokens ? { tokens } : {}),
        contextWindow: { usedTokens: used, size },
        ...(tokens?.compactionCount !== undefined
          ? { compactionCount: tokens.compactionCount }
          : {}),
        asOf: Date.now(),
      });
    } catch (error) {
      Log.debug(
        `[WorkflowExecutor] Live usage reading skipped: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  /** Resolves token usage stats from parsed output metadata. */
  protected resolveTokenCounts(
    parsedOutput: ReturnType<HarnessIntegration["getLastParsedOutput"]>
  ): CliOutput["tokens"] {
    if (parsedOutput?.metadata.usage) {
      const u = parsedOutput.metadata.usage;
      const harness = parsedOutput.metadata.harness;
      const cacheInputIsSubset =
        harness !== undefined &&
        HARNESS_TOKEN_SEMANTICS[harness].cacheInputRelationship ===
          ATTEMPT_COST_CACHE_RELATIONSHIPS.SUBSET;
      const compactionSummary = summarizeCompactionEvents(parsedOutput.events);
      const costResult = harness
        ? calculateAttemptCost({
            harnessId: harness,
            modelId: parsedOutput.metadata.model,
            pricingOverride: parsedOutput.metadata.model
              ? ConfigurationUtils.getModelPricingOverride(
                  harness,
                  parsedOutput.metadata.model
                )
              : undefined,
            harnessReportedCostUsd:
              parsedOutput.metadata.harnessReportedCostUsd,
            prompt: u.inputTokens,
            completion: u.outputTokens,
            cached: u.cachedInputTokens,
            cacheCreated: u.cacheCreatedTokens,
            cacheCreatedLongTtl: u.cacheCreatedLongTtlTokens,
            reasoning: u.reasoningOutputTokens,
            modelUsage: u.modelUsage,
            totalConfidence: u.totalConfidence,
          })
        : {
            costUnavailableReason:
              ATTEMPT_COST_UNAVAILABLE_REASONS.UNKNOWN_MODEL,
          };
      // The attempt total counts tokens new to the model: cache reads are
      // excluded, cache writes are included. Subset harnesses count writes
      // inside input; disjoint harnesses report them beside a total that
      // leaves them out (Claude's own total_tokens included).
      const total = cacheInputIsSubset
        ? Math.max(u.inputTokens - (u.cachedInputTokens ?? 0), 0) +
          u.outputTokens
        : u.totalTokens === undefined
          ? undefined
          : u.totalTokens + (u.cacheCreatedTokens ?? 0);
      return {
        prompt: u.inputTokens,
        completion: u.outputTokens,
        cached: u.cachedInputTokens,
        cacheCreated: u.cacheCreatedTokens,
        reasoning: u.reasoningOutputTokens,
        total,
        contextWindowUsed: u.contextWindowUsedTokens,
        contextWindowSize: u.contextWindowSize,
        ...compactionSummary,
        totalConfidence: cacheInputIsSubset
          ? TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
          : u.totalConfidence,
        ...costResult,
      };
    }
    return undefined;
  }

  private describeExecutionTarget(target: ExecutionTarget): string {
    return target.kind === FINAL_STEP_PHASES.QUEUE
      ? `queue prompt ${target.stepIndex + 1}`
      : `finalStep loop ${target.loopIndex + 1}`;
  }

  private async persistInterruptedFinalStepRuntime(
    context: WorkflowExecutionContext
  ): Promise<void> {
    const runtime = this.promptQueue.getFinalStepRuntime();
    if (!runtime) {
      return;
    }

    const executionState = this.getRuntime().status;
    const status =
      executionState === EXECUTION_STATES.ERROR
        ? STEP_STATUS.FAILED
        : executionState === EXECUTION_STATES.STOPPED ||
            executionState === EXECUTION_STATES.CANCELLING
          ? STEP_STATUS.CANCELLED
          : (runtime.status ?? STEP_STATUS.RUNNING);

    await this.setFinalStepRuntime(context, {
      ...runtime,
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      status,
      ...(executionState === EXECUTION_STATES.ERROR ||
      executionState === EXECUTION_STATES.STOPPED ||
      executionState === EXECUTION_STATES.CANCELLING
        ? { completedAt: Date.now() }
        : {}),
    });
  }

  private async trackStatusMessage(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    /** The attempt the message is about; `undefined` when it is about the run. */
    attemptIndex: number | undefined,
    message: string,
    severity: string = STATUS_MESSAGE_SEVERITY.INFO,
    timestampMs?: number
  ): Promise<void> {
    const resolvedTimestampMs = timestampMs ?? Date.now();

    // Queue steps keep non-negative indices; finalStep loops use negative
    // signed indices (-(loopIndex+1)) to avoid collisions with queue steps.
    // The webview sorts output rows by timestamp (see core.instructions.md),
    // so this extension-clock timestamp must ride along with the live message
    // instead of being re-stamped on receipt — a webview-side Date.now() races
    // the CLI/script row it's meant to precede.
    context.statusReporter.report(
      target,
      message,
      severity as StatusMessageSeverity,
      {
        timestampMs: resolvedTimestampMs,
        ...(attemptIndex === undefined
          ? {}
          : {
              attempt: {
                runIndex: this.getRunIndexForTarget(context, target),
                attemptIndex,
              },
            }),
      }
    );
  }

  /** Where a target's `_runtime` lives: its queue index, or `steps.length` for finalStep. */
  private getRuntimeIndexForTarget(target: WorkflowAttemptTarget): number {
    return target.kind === FINAL_STEP_PHASES.QUEUE
      ? target.stepIndex
      : this.promptQueue.getState().steps.length;
  }

  /** The step's recorded starting commit, if any (`_runtime.stepStartHead`). */
  private getStepStartHead(target: WorkflowAttemptTarget): string | undefined {
    return (
      this.promptQueue.getRuntimeStepRuntime(
        this.getRuntimeIndexForTarget(target)
      ) as StepLifecycleRuntime | undefined
    )?.stepStartHead;
  }

  /**
   * Record `HEAD` of the step's execution directory as the step's starting
   * commit, once. Call after worktree setup and before the pre-condition. A
   * value already in `_runtime` is kept, so retries, Stop then Continue and
   * crash recovery share the first baseline. Outside a git repository or
   * before the first commit nothing is recorded; this never throws.
   */
  private async ensureStepStartHead(
    context: WorkflowExecutionContext,
    target: WorkflowAttemptTarget
  ): Promise<void> {
    if (this.getStepStartHead(target)) {
      return;
    }
    let head: string;
    try {
      const { stdout } = await execGit(["rev-parse", "--verify", "HEAD"], {
        cwd: context.executionWorkspace.executionRoot,
      });
      head = stdout.trim();
    } catch (error) {
      Log.debug(
        `[WorkflowExecutor] No starting commit for step: ${getErrorMessage(error)}`
      );
      return;
    }
    if (!/^[0-9a-f]{40,64}$/i.test(head)) {
      return;
    }
    await this.promptQueue.persistRuntimeMetadata(
      this.getRuntimeIndexForTarget(target),
      { stepStartHead: head }
    );
  }

  private async clearStepStartHead(
    target: WorkflowAttemptTarget
  ): Promise<void> {
    if (!this.getStepStartHead(target)) {
      return;
    }
    await this.promptQueue.persistRuntimeMetadata(
      this.getRuntimeIndexForTarget(target),
      { stepStartHead: undefined }
    );
  }

  private async resolveScriptEnvironment(
    processEnv: Record<string, string> | undefined,
    secretNames: readonly string[],
    context: WorkflowExecutionContext,
    stepStartHead?: string
  ): Promise<Record<string, string> | undefined> {
    const resolvedSecrets = await resolveSecretEnvironment(secretNames, {
      workspaceRoot: requireWorkspaceRoot(this.platform),
      secretStore: this.platform.getSecretStore?.(),
    });
    context.secretRedactor?.addResolvedValues(resolvedSecrets);
    const env = {
      ...(buildSecretProcessEnvironment(
        processEnv,
        resolvedSecrets,
        secretNames
      ) ?? {}),
    };
    if (context.workingFilePath) {
      env[CTRLYOKE_ENV_VARS.WORKING_FILE] = WorkflowPaths.agentWorkingFilePath(
        context.workingFilePath
      ).replace(/\\/g, "/");
    }
    if (stepStartHead) {
      env[CTRLYOKE_ENV_VARS.STEP_START_HEAD] = stepStartHead;
    }
    return env;
  }

  private async registerResolvedSecrets(
    names: readonly string[],
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number
  ): Promise<string[]> {
    if (names.length === 0) {
      return [];
    }
    const resolved = await this.resolveGrantedSecretValues(
      names,
      context,
      target,
      attemptIndex
    );
    context.secretRedactor?.addResolvedValues(resolved.values);
    return resolved.resolvedNames;
  }

  /**
   * Resolves a step's granted secrets. A name that cannot resolve is reported
   * as a warning status row (persisted to history like every other
   * context-resolution warning) and simply omitted from the returned map —
   * mirroring `execution.contextResolutionFailure`'s "warn" contract for every
   * other declared-reference category, instead of hard-stopping the run the
   * way this used to unconditionally. `"fail"` mode keeps today's hard stop
   * so `secret check`'s guarantee still has a live-run counterpart. A name
   * left unresolved here still throws downstream if something actually tries
   * to interpolate it (e.g. `expandSecretInterpolations`), so a step that
   * genuinely needs the credential still fails — just at the point of use,
   * not at preflight.
   *
   * The trust check runs only on names that resolve: a grant with no value
   * hands the step nothing, so there is nothing for approval to protect, and
   * an unapproved-but-missing name takes the missing-secret path above (its
   * warning also notes the missing approval). This matters most for steps
   * appended mid-run, which never pass the start-time approval prompt.
   */
  private async resolveGrantedSecretValues(
    names: readonly string[],
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number,
    trustedNames: readonly string[] = []
  ): Promise<{ values: Record<string, string>; resolvedNames: string[] }> {
    if (names.length === 0) {
      return { values: {}, resolvedNames: [] };
    }
    const workspaceRoot = requireWorkspaceRoot(this.platform);
    const resolutionContext = {
      workspaceRoot,
      secretStore: this.platform.getSecretStore?.(),
    };
    const missing = await findMissingSecretNames(names, resolutionContext);
    const resolvable = names.filter((name) => !missing.includes(name));
    assertSecretGrantTrust(
      resolvable,
      workspaceRoot,
      trustedNames,
      this.secretGrantTrustStore
    );
    if (missing.length > 0) {
      if (
        ConfigurationUtils.getContextResolutionFailureMode() ===
        CONTEXT_RESOLUTION_FAILURE_MODES.FAIL
      ) {
        throw new MissingSecretError(missing[0], missing);
      }
      const unapprovedMissing = findUnapprovedSecretGrants(
        missing,
        workspaceRoot,
        trustedNames,
        this.secretGrantTrustStore
      );
      const approvalNote =
        unapprovedMissing.length > 0
          ? ` The grant${
              unapprovedMissing.length > 1 ? "s" : ""
            } for ${unapprovedMissing.join(", ")} ${
              unapprovedMissing.length > 1 ? "are" : "is"
            } also not approved for this workspace; approve ${
              unapprovedMissing.length > 1 ? "them" : "it"
            } once a value is set.`
          : "";
      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        `Context resolution warning: declared secret${
          missing.length > 1 ? "s are" : " is"
        } not available: ${missing.join(", ")}.${approvalNote}`,
        STATUS_MESSAGE_SEVERITY.WARNING
      );
    }
    return {
      values: await resolveSecretEnvironment(resolvable, resolutionContext),
      resolvedNames: resolvable,
    };
  }

  private recordPreConditionSummary(
    target: ExecutionTarget,
    summary: ReturnType<typeof createConditionEvaluationSummary>
  ): void {
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      this.promptQueue.recordPreConditionSummary(target.stepIndex, summary);
    } else {
      this.promptQueue.recordFinalStepPreConditionSummary(summary);
    }
  }

  private recordEndConditionSummary(
    target: ExecutionTarget,
    summary: ReturnType<typeof createConditionEvaluationSummary>
  ): void {
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      this.promptQueue.recordEndConditionSummary(target.stepIndex, summary);
    } else {
      this.promptQueue.recordFinalStepEndConditionSummary(summary);
    }
  }

  private getErrorConditionAction(
    errorBehavior: ErrorBehavior | null | undefined,
    errorRetryCount = 0
  ): ConditionAction {
    return errorBehavior
      ? getErrorBehaviorDecision(errorBehavior, errorRetryCount).action
      : CONDITION_ACTIONS.STOP_WORKFLOW;
  }

  /**
   * The verdict detail for an errored script, when an error retry is scheduled.
   */
  private errorRetryActionDetail(
    errorBehavior: ErrorBehavior | null | undefined,
    errorRetryCount: number
  ): (result: EvaluationResult) => string | undefined {
    const policy = errorBehavior ?? {
      onError: CONDITION_ACTIONS.STOP_WORKFLOW,
    };
    return (result) => {
      if (!result.errored) {
        return undefined;
      }
      const decision = getErrorBehaviorDecision(policy, errorRetryCount);
      return decision.canRetry ? decision.actionText : undefined;
    };
  }

  private getEvaluationErrorMessage(result: EvaluationResult): string {
    if (result.timeout) {
      return `timed out after ${result.duration}ms`;
    }
    return result.error ?? "evaluation failed";
  }

  /** Route an evaluator error through the one policy shared by all step phases. */
  private async handleEvaluationError(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number,
    phase: string,
    result: EvaluationResult,
    errorBehavior: ErrorBehavior | null | undefined,
    attemptIndex: number,
    errorRetryCount: number,
    completeAttemptOnContinue: boolean = false,
    scriptOutputShown: boolean = true,
    responseAttemptIndex?: number
  ): Promise<PhaseDisposition> {
    const policy = errorBehavior ?? {
      onError: CONDITION_ACTIONS.STOP_WORKFLOW,
    };
    const decision = getErrorBehaviorDecision(policy, errorRetryCount);
    const { canRetry, actionText } = decision;
    const severity =
      canRetry || policy.onError === CONDITION_ACTIONS.CONTINUE
        ? STATUS_MESSAGE_SEVERITY.WARNING
        : STATUS_MESSAGE_SEVERITY.ERROR;
    const reason = this.getEvaluationErrorMessage(result);

    // A script that ran already shows this verdict, action included, on its
    // own output row; only an evaluation that never produced one needs a
    // status row to say what happened.
    if (!scriptOutputShown) {
      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        `${phase} could not run: ${reason} → ${actionText}`,
        severity
      );
    }

    if (canRetry) {
      const nextAttemptIndex = attemptIndex + 1;
      const runtime = this.getRuntime();
      // An end-condition `retryPhase` re-runs only the script against the
      // response already produced, so that AI attempt keeps its `completed`
      // terminal unless the phase retries are exhausted (below).
      if (!(responseAttemptIndex !== undefined && isPhaseRetryPolicy(policy))) {
        runtime.failAttempt(target, attemptIndex, reason);
        await this.recordAttemptTerminal(
          context,
          target,
          attemptIndex,
          TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED,
          reason
        );
      }
      runtime.scheduleErrorRetry(target, nextAttemptIndex);
      const retryDelayMs = ConfigurationUtils.secondsToMs(policy.retryDelaySec);
      if ((retryDelayMs ?? 0) > 0) {
        await this.delay(retryDelayMs!);
      }
      return {
        outcome: WORKFLOW_EXECUTION_OUTCOMES.RETRY,
        actionText,
        nextAttemptIndex,
        nextErrorRetryCount: errorRetryCount + 1,
      };
    }

    if (policy.onError === CONDITION_ACTIONS.CONTINUE) {
      if (completeAttemptOnContinue) {
        this.getRuntime().completeAttempt(target, attemptIndex);
      }
      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.CONTINUE, actionText };
    }

    await this.failStepForInternalError(
      context,
      target,
      signedStepIndex,
      attemptIndex,
      `${phase}: ${reason}`,
      result.timeout ? FAILURE_KINDS.TIMEOUT : undefined
    );
    // Condition attempts are invisible to the run projection, so the failure
    // must also land on the AI attempt whose response the phase retries
    // validated, as it does with `maxRetries: 0` or `onError: retry`.
    if (
      responseAttemptIndex !== undefined &&
      responseAttemptIndex !== attemptIndex &&
      isPhaseRetryPolicy(policy)
    ) {
      await this.recordAttemptTerminal(
        context,
        target,
        responseAttemptIndex,
        TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED,
        `${phase}: ${reason}`
      );
    }
    return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP, actionText };
  }

  /**
   * The script step to run: the step itself, or a `use` reference resolved
   * against the workflow's own `conditions`.
   * @throws ScriptStepReferenceError when the reference cannot be resolved
   */
  private resolveScriptStepForDispatch(
    step: AuthoredScriptStep,
    workflow: PromptFile
  ): ScriptStep {
    if (!isScriptStepReference(step)) return step;
    const result = resolveScriptStepReference(workflow, step);
    if (!result.resolved) {
      throw new ScriptStepReferenceError(
        `Script step preset '${step.use}': ${result.message}`
      );
    }
    return result.value;
  }

  /**
   * An enabled step with no prompt or script text is unfinished and must not
   * run: it would send a blank prompt to a harness or an empty command to a
   * shell. Raised ahead of any dispatch work, so it routes as an internal
   * error under the step's `errorBehavior`.
   * @param viewIndex The queue step index (-1 for the final step)
   * @throws EmptyStepError when the step is enabled and empty
   */
  private assertStepHasText(step: WorkflowStep, viewIndex: number): void {
    if (!isUnfinishedStep(step)) return;
    const ErrorType =
      unresolvedPresetReason(step) === undefined
        ? EmptyStepError
        : UnresolvedStepPresetError;
    throw new ErrorType(describeEmptyStep(emptyStepLabel(viewIndex), step));
  }

  private substitutionFailurePhaseLabel(
    error: VarSubstitutionValidationError
  ): string {
    if (error instanceof UnresolvedStepPresetError)
      return UNRESOLVED_STEP_PRESET_PHASE_LABEL;
    if (error instanceof EmptyStepError) return EMPTY_STEP_PHASE_LABEL;
    return error instanceof ScriptStepReferenceError
      ? SCRIPT_STEP_PRESET_PHASE_LABEL
      : VAR_SUBSTITUTION_PHASE_LABEL;
  }

  /**
   * Route a dispatch-phase substitution failure for the attempt the caller
   * has begun, through the same `errorBehavior` policy as a condition script
   * that could not run. Nothing of the attempt has run yet. `continue` fails
   * the step and moves on; any other error than
   * {@link VarSubstitutionValidationError} is rethrown.
   */
  private async routeVarSubstitutionFailure(
    error: unknown,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    authoredStep: WorkflowStep,
    vars: Readonly<Record<string, string>>,
    attemptIndex: number,
    errorRetryCount: number
  ): Promise<PhaseDisposition> {
    if (!(error instanceof VarSubstitutionValidationError)) throw error;
    Log.warn(`[WorkflowExecutor] ${error.message}`);
    const signedStepIndex = this.getSignedStepIndex(target);
    const disposition = await this.handleEvaluationError(
      context,
      target,
      signedStepIndex,
      this.substitutionFailurePhaseLabel(error),
      evaluationErrorResult(error.message),
      this.resolveSubstitutionFailureErrorBehavior(authoredStep, context, vars),
      attemptIndex,
      errorRetryCount,
      false,
      false
    );
    if (
      disposition.outcome === CONDITION_ACTIONS.RETRY &&
      (await this.checkExecutionTimeLimitBeforeRetry())
    ) {
      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
    }
    if (disposition.outcome === WORKFLOW_EXECUTION_OUTCOMES.CONTINUE) {
      await this.failStepForInternalError(
        context,
        target,
        signedStepIndex,
        attemptIndex,
        `${this.substitutionFailurePhaseLabel(error)}: ${error.message}`
      );
    }
    return disposition;
  }

  /**
   * The `errorBehavior` a substitution failure routes through. Each level
   * (step, workflow, settings default) is substituted on its own; a level
   * that cannot be substituted, because the failing field is part of it,
   * falls back to the next. An explicit `null` and the end of the chain mean
   * the built-in default.
   */
  private resolveSubstitutionFailureErrorBehavior(
    step: WorkflowStep,
    context: WorkflowExecutionContext,
    vars: Readonly<Record<string, string>>
  ): ErrorBehavior | undefined {
    const levels = [
      isExecutionStep(step) ? step.errorBehavior : undefined,
      this.getRunStartWorkflow(context).errorBehavior,
      SettingsPropertyResolver.createContext({
        hostCanProvidePty: context.hostCanProvidePty,
      }).defaults.errorBehavior,
    ];
    for (const errorBehavior of levels) {
      if (errorBehavior === null) return undefined;
      if (errorBehavior === undefined) continue;
      try {
        return (
          VarSubstitutor.applyToResolvedProperties({ errorBehavior }, vars)
            .errorBehavior ?? undefined
        );
      } catch (error) {
        if (!(error instanceof VarSubstitutionValidationError)) throw error;
      }
    }
    return undefined;
  }

  /**
   * A step with its dispatch fields substituted when they resolve, for a
   * label only (a disabled step's skip message); otherwise the step as given.
   */
  private substituteStepLabel(
    step: WorkflowStep,
    vars: Readonly<Record<string, string>>,
    viewIndex: number
  ): WorkflowStep {
    try {
      return VarSubstitutor.substituteStepView(
        step,
        vars,
        VAR_SUBSTITUTION_PHASES.DISPATCH,
        viewIndex
      );
    } catch (error) {
      if (!(error instanceof VarSubstitutionValidationError)) throw error;
      return step;
    }
  }

  private async failStepForInternalError(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number,
    attemptIndex: number,
    reason: string,
    failureKind?: typeof FAILURE_KINDS.TIMEOUT
  ): Promise<void> {
    const runtime = this.getRuntime();
    runtime.failAttempt(target, attemptIndex, reason);
    await this.recordAttemptTerminal(
      context,
      target,
      attemptIndex,
      TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED,
      reason
    );

    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      if (context.dashboardProvider && signedStepIndex >= 0) {
        context.dashboardProvider.updateStepStatus(signedStepIndex, {
          state: STEP_STATUS.FAILED,
          message: reason,
        });
      }
      await this.promptQueue.failStep(target.stepIndex, reason, failureKind);
    } else {
      await this.settleFinalStepRuntime(context, {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: target.loopIndex,
        status: STEP_STATUS.FAILED,
        failureKind,
        failureMessage: reason,
        startedAt:
          this.promptQueue.getFinalStepRuntime()?.startedAt ?? Date.now(),
        completedAt: Date.now(),
      });
    }
  }

  private getBufferedCliOutput(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number
  ): CliOutput | undefined {
    if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      return context.getFinalStepBufferedOutput?.(target.loopIndex);
    }

    return signedStepIndex >= 0
      ? context.getBufferedOutput?.(signedStepIndex)
      : undefined;
  }

  private createFinalCliOutput(params: {
    context: WorkflowExecutionContext;
    integration: HarnessIntegration;
    target: ExecutionTarget;
    signedStepIndex: number;
    runIndex: number;
    attemptIndex: number;
    errorMessage?: string;
    rawTextOutput?: boolean;
  }): CliOutput {
    const {
      context,
      integration,
      target,
      signedStepIndex,
      runIndex,
      attemptIndex,
      errorMessage,
      rawTextOutput: rawTextOutputOverride,
    } = params;
    const bufferedOutput = this.getBufferedCliOutput(
      context,
      target,
      signedStepIndex
    );
    const parsedOutput = integration.getLastParsedOutput?.();
    const parsedStructured = parsedOutput
      ? CliOutputFormatter.toDashboardFormat(parsedOutput)
      : undefined;
    const bufferedStructured = bufferedOutput?.structured;
    let structured: DashboardOutput | undefined = parsedStructured;

    if (
      parsedStructured &&
      bufferedStructured?.events &&
      bufferedStructured.events.length > parsedStructured.events.length
    ) {
      structured = {
        ...parsedStructured,
        events: bufferedStructured.events,
      };
    } else if (!parsedStructured && bufferedStructured) {
      structured = bufferedStructured;
    }

    const tokens = this.resolveTokenCounts(parsedOutput);
    const ptyTail = integration.getLastFailureOutput?.();
    const terminalEvent = ptyTail
      ? [
          {
            type: CLI_EVENT_TYPES.TERMINAL_OUTPUT,
            data: {
              text: ptyTail,
              reason: errorMessage ?? "Harness process exited",
            },
          },
        ]
      : [];
    const structuredEvents = [...(structured?.events ?? []), ...terminalEvent];
    this.recordMcpMutationRefusals(context, target, structuredEvents);
    if (structuredEvents.length) {
      structured = {
        ...(structured ?? { metadata: {} }),
        events: structuredEvents,
      };
    }

    return {
      structured,
      elapsed: bufferedOutput?.elapsed ?? 0,
      tokens,
      isStreaming: false,
      cliCommand: context.shouldShowCliCommand
        ? (integration.getLastCliCommand() ?? bufferedOutput?.cliCommand)
        : undefined,
      cliCommandSentToRunningTerminal: context.shouldShowCliCommand
        ? (integration.getLastCliCommandSentToRunningTerminal() ??
          bufferedOutput?.cliCommandSentToRunningTerminal)
        : undefined,
      workingDirectory:
        bufferedOutput?.workingDirectory ??
        context.executionWorkspace.executionRoot,
      timestampMs:
        bufferedOutput?.timestampMs ??
        this.getPromptPhaseStartedAt(target) ??
        Date.now(),
      runIndex,
      attemptIndex,
      rawTextOutput:
        rawTextOutputOverride ??
        bufferedOutput?.rawTextOutput ??
        (integration.rawTextOutput || undefined),
      errorMessage,
    };
  }

  private async evaluateEndCondition(
    prompt: ResolvedEndConditionStep,
    integration: HarnessIntegration,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    runIndex: number,
    attemptIndex: number,
    duration: number,
    promptErrorRetryCounter: { count: number },
    errorRetryCount: number,
    vars?: Record<string, string>,
    errorBehavior?: ErrorBehavior,
    secretNames: readonly string[] = [],
    responseAttemptIndex: number = attemptIndex,
    unresolvedMessage?: string
  ): Promise<PhaseDisposition> {
    Log.trace(
      `[WorkflowExecutor] Evaluating end condition for ${this.describeExecutionTarget(target)}...`
    );

    if (!prompt.endCondition?.script) {
      const missingScriptResult = evaluationErrorResult(
        unresolvedMessage ?? "End condition missing required 'script' property",
        duration
      );
      this.recordEndConditionSummary(
        target,
        createConditionEvaluationSummary(
          prompt.endCondition?.script ?? "",
          missingScriptResult,
          {
            action: this.getErrorConditionAction(
              errorBehavior,
              errorRetryCount
            ),
            expected: prompt.endCondition?.expected,
            compareSource:
              prompt.endCondition?.compareSource ?? DEFAULT_COMPARE_SOURCE,
            operator: prompt.endCondition?.operator ?? DEFAULT_SCRIPT_OPERATOR,
          }
        )
      );
      return this.handleEvaluationError(
        context,
        target,
        signedStepIndex ?? this.getSignedStepIndex(target),
        SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.END_CONDITION],
        missingScriptResult,
        errorBehavior,
        attemptIndex,
        errorRetryCount,
        true,
        // Nothing ran, so there is no script output row to carry the verdict.
        false,
        responseAttemptIndex
      );
    }

    const endCondition = prompt.endCondition;
    const endConditionActionForResult = (
      result: EvaluationResult
    ): ConditionAction =>
      result.errored
        ? this.getErrorConditionAction(errorBehavior, errorRetryCount)
        : this.endConditionHandler.resolveEndConditionAction(
            prompt,
            result,
            target
          );
    const willRetryEndCondition = (result: EvaluationResult): boolean =>
      !result.errored &&
      endConditionActionForResult(result) === CONDITION_ACTIONS.RETRY;
    const erroredActionDetail = this.errorRetryActionDetail(
      errorBehavior,
      errorRetryCount
    );
    const endConditionActionDetail = (
      result: EvaluationResult
    ): string | undefined => {
      if (result.errored) {
        return erroredActionDetail(result);
      }
      if (!willRetryEndCondition(result)) {
        return undefined;
      }

      return `retry ${this.promptQueue.getCurrentRetryCount(target) + 1} of ${formatRetryDenominator(this.promptQueue.getEffectiveMaxRetries(prompt))}`;
    };
    const reportEndCondition = (
      condition: ScriptProperties,
      conditionAttemptIndex: number
    ) =>
      this.scriptExecutionReporter.report({
        context,
        source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
        properties: toReportedConditionProperties(condition),
        phase: EXECUTION_PHASES.END_CONDITION,
        target: this.toOutputExecutionTarget(target),
        signedStepIndex: signedStepIndex ?? this.getSignedStepIndex(target),
        runIndex,
        attemptIndex: conditionAttemptIndex,
        startReason: getAttemptStartReason(conditionAttemptIndex),
        timestampMs: Date.now(),
        onPass: endCondition.onPass ?? CONDITION_ACTIONS.CONTINUE,
        onFail: endCondition.onFail ?? CONDITION_ACTIONS.STOP_WORKFLOW,
        actionForErrored: this.getErrorConditionAction(
          errorBehavior,
          errorRetryCount
        ),
        actionForResult: endConditionActionForResult,
        timeoutMs:
          ConfigurationUtils.secondsToMs(condition.timeoutSec) ??
          ConfigurationUtils.getScriptTimeoutMs(),
        vars,
        secretNames,
        stepStartHead: this.getStepStartHead(target),
        actionDetail: endConditionActionDetail,
      });

    const endReport = await reportEndCondition(endCondition, attemptIndex);
    const evaluationResult = endReport.evaluationResult;

    if (evaluationResult.cancelled) {
      await this.cancelConditionAttempt(context, target, attemptIndex);
      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
    }

    if (evaluationResult.errored) {
      this.recordEndConditionSummary(
        target,
        createConditionEvaluationSummary(
          endCondition.script,
          evaluationResult,
          {
            action: this.getErrorConditionAction(
              errorBehavior,
              errorRetryCount
            ),
            expected: endCondition.expected,
            compareSource: endReport.verdict.compareSource,
            operator: endReport.verdict.operator,
          }
        )
      );
      return this.handleEvaluationError(
        context,
        target,
        signedStepIndex ?? this.getSignedStepIndex(target),
        SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.END_CONDITION],
        evaluationResult,
        errorBehavior,
        attemptIndex,
        errorRetryCount,
        true,
        true,
        responseAttemptIndex
      );
    }

    const retryContext: RetryContext = {
      integration,
      totalSteps: this.promptQueue.getState().steps.length,
      workspaceFolderPath: context.workspaceFolderPath,
      executionWorkspace: context.executionWorkspace,
      currentPromptFilePath: context.currentPromptFilePath,
      runtime: this.promptQueue.getRuntimeStateMachine(),
      attemptTarget: target,
      runIndex,
      attemptIndex,
      vars,
      evaluateCondition: (condition, retryAttemptIndex) =>
        reportEndCondition(condition, retryAttemptIndex),
    };

    const sendRetryPromptCallback = this.createSendRetryPromptCallback(
      integration,
      context,
      target,
      signedStepIndex,
      runIndex,
      promptErrorRetryCounter,
      prompt.prompt
    );

    const result = await this.endConditionHandler.handleEndConditionResult(
      prompt,
      evaluationResult,
      retryContext,
      sendRetryPromptCallback
    );

    if (result.errorResult) {
      // The handler records an errored retry evaluation without an action,
      // because the error action depends on errorBehavior, which only the
      // executor knows.
      this.recordEndConditionSummary(
        target,
        createConditionEvaluationSummary(
          endCondition.script,
          result.errorResult,
          {
            action: this.getErrorConditionAction(
              errorBehavior,
              errorRetryCount
            ),
            expected: endCondition.expected,
            compareSource: endCondition.compareSource ?? DEFAULT_COMPARE_SOURCE,
            operator: endCondition.operator ?? DEFAULT_SCRIPT_OPERATOR,
          }
        )
      );
      return this.handleEvaluationError(
        context,
        target,
        signedStepIndex ?? this.getSignedStepIndex(target),
        SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.END_CONDITION],
        result.errorResult,
        errorBehavior,
        result.errorAttemptIndex ?? attemptIndex,
        errorRetryCount,
        true,
        true,
        responseAttemptIndex
      );
    }

    if (result.retryPromptDisposition) {
      return {
        outcome: WORKFLOW_EXECUTION_OUTCOMES.RETRY,
        retryScope: result.retryPromptDisposition.disposition,
        nextAttemptIndex: result.retryPromptDisposition.nextAttemptIndex,
        nextErrorRetryCount: result.retryPromptDisposition.nextErrorRetryCount,
      };
    }

    if (!result.shouldContinue) {
      if (context.dashboardProvider && signedStepIndex !== undefined) {
        context.dashboardProvider.updateStepStatus(signedStepIndex, {
          state: STEP_STATUS.FAILED,
          message: result.failureReason || END_CONDITION_FAILURE_TEXT.PREFIX,
          duration,
          endConditionResult: evaluationResult,
        });
      }
    }

    return {
      outcome: result.shouldContinue
        ? WORKFLOW_EXECUTION_OUTCOMES.CONTINUE
        : WORKFLOW_EXECUTION_OUTCOMES.STOP,
    };
  }

  /**
   * Waits for the integration to fire `onResponseComplete`.
   *
   * A pause request never intercepts this response. The caller finishes the
   * complete terminal pipeline and then honors PAUSING at the step boundary.
   *
   * There is intentionally no per-prompt timeout here. Complex prompts (large
   * refactors, full audits) can legitimately run for hours. The workflow-level
   * `maxWorkflowExecutionTime` setting guards against runaway workflows, and
   * users can stop manually at any time.
   */
  private async waitForResponseComplete(
    _prompt: PromptStep,
    integration: HarnessIntegration,
    target: ExecutionTarget,
    abortSignal?: AbortSignal
  ): Promise<boolean> {
    const targetKey = getExecutionTargetRunKey(target);
    this.waitingResponseTargets.add(targetKey);
    return new Promise<boolean>((resolve) => {
      let responseHandled = false;
      let abortListener: (() => void) | undefined;

      const finish = (completed: boolean): void => {
        if (responseHandled) {
          return;
        }
        responseHandled = true;
        disposable.dispose();
        if (abortListener) {
          abortSignal?.removeEventListener("abort", abortListener);
        }
        this.waitingResponseTargets.delete(targetKey);
        resolve(completed);
      };

      const disposable = integration.onResponseComplete(() => {
        finish(true);
      });

      if (abortSignal) {
        abortListener = () => finish(false);
        if (abortSignal.aborted) {
          abortListener();
        } else {
          abortSignal.addEventListener("abort", abortListener, { once: true });
        }
      }
    });
  }

  /**
   * Make the harness runner's effort recording durable per attempt. The queue
   * keeps the latest launch in `_runtime`; the timeline keeps one record per
   * attempt, which this knows the identity of and the harness runner does not.
   */
  private withReasoningEffortTimeline(
    persistence: WorkflowWorkingFilePersistence | undefined,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    runIndex: number,
    attemptIndex: number
  ): WorkflowWorkingFilePersistence | undefined {
    if (
      !persistence ||
      !context.historyFilePath ||
      !context.outputHistoryManager
    ) {
      return persistence;
    }
    const historyFilePath = context.historyFilePath;
    const manager = context.outputHistoryManager;
    const record = (payload: {
      sentReasoningEffort?: string;
      effectiveReasoningEffort?: string;
    }) =>
      manager.appendReasoningEffortRecord(
        historyFilePath,
        this.toOutputExecutionTarget(target),
        runIndex,
        attemptIndex,
        payload
      );
    return {
      updateWorkingFile: (skipMerge) =>
        persistence.updateWorkingFile(skipMerge),
      persistSessionId: persistence.persistSessionId?.bind(persistence),
      persistSentReasoningEffort: async (runtimeTarget, level) => {
        await persistence.persistSentReasoningEffort?.(runtimeTarget, level);
        await record(level ? { sentReasoningEffort: level } : {});
      },
      persistEffectiveReasoningEffort: async (runtimeTarget, level) => {
        await persistence.persistEffectiveReasoningEffort?.(
          runtimeTarget,
          level
        );
        await record({ effectiveReasoningEffort: level });
      },
    };
  }

  /**
   * Sends a prompt and manages the full streaming lifecycle: dashboard init,
   * listener setup and teardown, and response-completion waiting.
   *
   * Used by both the main execution loop (`attemptIndex = 0`) and retry
   * callbacks (`attemptIndex = N`).
   *
   * @param onPromptSent Optional async callback invoked after a successful send
   *   but *before* awaiting the response. Use for queue bookkeeping that must
   *   happen in that specific window (e.g. `markStepAsSent`).
   * @returns `{ duration }` on success, `null` if `sendPrompt`
   *   returns false.
   */
  private async executeWithStreaming(
    promptStep: PromptStep,
    integration: HarnessIntegration,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    runIndex: number,
    attemptIndex: number,
    sendOptions: WorkflowContext,
    onPromptSent?: () => Promise<void>,
    attemptStartReason: TimelineAttemptStartReason = TIMELINE_ATTEMPT_START_REASONS.INITIAL,
    beginAttempt: boolean = true
  ): Promise<{ duration: number } | null> {
    const runtime = this.promptQueue.getRuntimeStateMachine();
    if (beginAttempt) {
      runtime.beginAttempt(target, attemptIndex, Date.now());
    } else if (!runtime.getAttempt(target)) {
      runtime.beginAttempt(target, attemptIndex, Date.now());
    }
    const startTime = Date.now();

    // The attempt began at its pre-condition gate, which may have run for
    // minutes; the prompt's own output must be stamped from here so it sorts
    // after the pre-condition output rather than ahead of it.
    const initTimestampMs = runtime.markPromptStarted(target, startTime);
    const rawTextOutput = integration.rawTextOutput || undefined;

    const placeholder = this.emitStreamingPlaceholder(
      context,
      target,
      signedStepIndex,
      promptStep.prompt,
      undefined,
      undefined,
      initTimestampMs,
      runIndex,
      attemptIndex,
      rawTextOutput
    );
    if (context.historyFilePath && context.outputHistoryManager) {
      // Do not let a prompt that may consume prior context proceed until its
      // durable attempt identity and definition revision are committed.
      await context.outputHistoryManager.startStreamingExecutionOutput(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        placeholder,
        context.getDefinitionRevisionContext?.(),
        {
          kind: "ai",
          startReason: attemptStartReason,
          prompt: promptStep.prompt,
          ...(sendOptions.resolvedProperties?.reasoningEffort
            ? {
                reasoningEffort: sendOptions.resolvedProperties.reasoningEffort,
              }
            : {}),
        }
      );
    }

    const responsePromise = this.waitForResponseComplete(
      promptStep,
      integration,
      target,
      context.abortSignal
    );

    let streamingDisposable: { dispose(): void } | undefined;
    let structuredStreamingDisposable: { dispose(): void } | undefined;
    let promptReadyDisposable: { dispose(): void } | undefined;

    const streamingOutput: TargetStreamingOutput = {
      target,
      stepName: getTargetStreamingStepName(
        this.toOutputExecutionTarget(target),
        promptStep.name
      ),
      executionMode: sendOptions.resolvedProperties?.executionMode,
    };

    promptReadyDisposable = integration.onPromptReady((data) => {
      const cliCommand = context.shouldShowCliCommand
        ? data.cliCommand
        : undefined;

      this.emitStreamingPlaceholder(
        context,
        target,
        signedStepIndex,
        promptStep.prompt,
        cliCommand,
        data.cliCommandSentToRunningTerminal,
        initTimestampMs,
        runIndex,
        attemptIndex,
        rawTextOutput
      );
    });

    streamingDisposable = integration.onStreamingChunk((chunk) => {
      context.onTargetStreamingChunk?.({
        ...streamingOutput,
        chunk,
      });
      if (
        target.kind === FINAL_STEP_PHASES.QUEUE &&
        signedStepIndex !== undefined
      ) {
        context.captureChunk?.(signedStepIndex, chunk);
        if (!(
          context.historyFilePath &&
          context.outputHistoryManager?.hasOutputActivityHandler()
        )) {
          context.dashboardProvider?.updateCliStreamingChunk(
            signedStepIndex,
            chunk
          );
        }
      } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        context.captureFinalStepChunk?.(target.loopIndex, chunk);
        if (!(
          context.historyFilePath &&
          context.outputHistoryManager?.hasOutputActivityHandler()
        )) {
          context.dashboardProvider?.updateFinalStepStreamingChunk(
            target.loopIndex,
            chunk
          );
        }
      }

      if (context.historyFilePath && context.outputHistoryManager) {
        void context.outputHistoryManager.appendStreamingChunk(
          context.historyFilePath,
          this.toOutputExecutionTarget(target),
          runIndex,
          attemptIndex,
          chunk
        );
      }
    });

    structuredStreamingDisposable = integration.onStreamingEvents((events) => {
      this.recordMcpMutationRefusals(context, target, events);
      context.onTargetStreamingEvents?.({
        ...streamingOutput,
        events,
      });
      if (
        target.kind === FINAL_STEP_PHASES.QUEUE &&
        signedStepIndex !== undefined
      ) {
        context.captureEvents?.(signedStepIndex, events);
        if (!(
          context.historyFilePath &&
          context.outputHistoryManager?.hasOutputActivityHandler()
        )) {
          context.dashboardProvider?.updateCliStreamingEvents(
            signedStepIndex,
            events,
            attemptIndex,
            runIndex,
            undefined
          );
        }
      } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        context.captureFinalStepEvents?.(target.loopIndex, events);
        if (!(
          context.historyFilePath &&
          context.outputHistoryManager?.hasOutputActivityHandler()
        )) {
          context.dashboardProvider?.updateFinalStepStreamingEvents(
            target.loopIndex,
            events,
            attemptIndex,
            runIndex,
            undefined
          );
        }
      }

      if (context.historyFilePath && context.outputHistoryManager) {
        void context.outputHistoryManager.appendStreamingEvents(
          context.historyFilePath,
          this.toOutputExecutionTarget(target),
          runIndex,
          attemptIndex,
          events
        );
      }
    });

    const contextWindowDisposable = integration.onContextWindowUpdate(
      ({ used, size }) => {
        this.recordLiveUsage(
          context,
          target,
          attemptIndex,
          integration,
          used,
          size
        );
        if (
          target.kind === FINAL_STEP_PHASES.QUEUE &&
          signedStepIndex !== undefined
        ) {
          context.captureContextWindow?.(signedStepIndex, used, size);
          context.dashboardProvider?.updateContextWindow(
            signedStepIndex,
            used,
            size
          );
        } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
          context.captureFinalStepContextWindow?.(target.loopIndex, used, size);
          context.dashboardProvider?.updateFinalStepContextWindow(
            target.loopIndex,
            used,
            size
          );
        }
      }
    );

    const disposeListeners = () => {
      streamingDisposable?.dispose();
      structuredStreamingDisposable?.dispose();
      contextWindowDisposable?.dispose();
      promptReadyDisposable?.dispose();
      // Land the attempt's last reading; never blocks or fails the step.
      void this.liveUsageRecorders.get(context.historyFilePath)?.flush();
    };

    context.beginSessionActivityTargetCapture?.(integration, target);
    const success = await integration.sendPrompt(promptStep, true, {
      ...sendOptions,
      workingFilePersistence: this.withReasoningEffortTimeline(
        sendOptions.workingFilePersistence,
        context,
        target,
        runIndex,
        attemptIndex
      ),
      promptStartedAt: initTimestampMs,
    });
    if (!success) {
      this.waitingResponseTargets.delete(getExecutionTargetRunKey(target));
      disposeListeners();
      return null;
    }

    if (onPromptSent) {
      await onPromptSent();
    }

    const completed = await responsePromise;
    disposeListeners();
    if (!completed) {
      return null;
    }

    const duration = parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
    return { duration };
  }

  /**
   * Builds the retry-prompt callback passed to `EndConditionHandler`.
   *
   * Note: `EndConditionHandler` calls `incrementRetryCount()` on the queue
   * *before* invoking this callback, so `getCurrentRetryCount()` already
   * reflects the current attempt number when the callback fires.
   *
   * A resuming retry continues the session of the attempt it retries. The
   * session resolver cannot find that session by itself: with no `sessionId`
   * it resumes the most recent *earlier* step, never the target's own
   * attempt. So the callback names the session explicitly, and when the
   * attempt recorded none, it sends `originalPromptText` ahead of the retry
   * prompt so a fresh session still has the task.
   */
  private createSendRetryPromptCallback(
    integration: HarnessIntegration,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    runIndex: number,
    promptErrorRetryCounter: { count: number },
    originalPromptText: string
  ): SendRetryPromptCallback {
    return async (
      retryPromptStep: PromptStep,
      currentIndex: number,
      retryAttemptIndex: number,
      promptSource: RetryPromptSource
    ): Promise<SendRetryPromptResult | null> => {
      const state = this.promptQueue.getState();
      const workflowFile = this.getRunStartWorkflow(context);
      const retryVars = this.getRunStartView(context).vars;
      let resolvedProperties = this.resolveDispatchProperties(
        retryPromptStep,
        target,
        context,
        retryVars
      );
      const effectiveRetryPrompt: PromptStep = {
        ...retryPromptStep,
        prompt:
          promptSource === RETRY_PROMPT_SOURCES.AUTHORED_TEMPLATE
            ? await this.resolveRetryPromptFile(
                retryPromptStep.prompt,
                context,
                workflowFile.vars
              )
            : promptSource === RETRY_PROMPT_SOURCES.SETTINGS_DEFAULT
              ? await this.resolveEffectivePrompt(
                  retryPromptStep.prompt,
                  context,
                  workflowFile.vars
                )
              : retryPromptStep.prompt,
      };
      if (!effectiveRetryPrompt.prompt.trim()) {
        throw new Error(
          "Retry prompt is empty after resolving its prompt file"
        );
      }
      this.reportUnresolvedVariables(
        this.getResolvedPropertyVariableFields(resolvedProperties).concat({
          field: "retry prompt text",
          value: effectiveRetryPrompt.prompt,
          fencedCodeProtected: true,
        }),
        retryVars,
        resolvedProperties.harness,
        context,
        target,
        retryPromptStep,
        "retry prompt"
      );
      this.reportIgnoredSecretInterpolations(
        effectiveRetryPrompt.prompt,
        resolvedProperties,
        context
      );

      // Read where `persistSessionId` recorded the attempt's session, by step
      // ID: the index-addressed queue copy can lag behind it.
      const attemptSessionId = this.promptQueue.getRuntimeSessionId(
        this.runtimeTargetFor(target)
      );
      if (resolvedProperties.resumeSession && !attemptSessionId) {
        Log.warn(
          `[WorkflowExecutor] ${this.describeExecutionTarget(target)} recorded no session to resume; sending the retry prompt with the original prompt in a new session`
        );
        effectiveRetryPrompt.prompt = `${await this.resolveEffectivePrompt(
          originalPromptText,
          context,
          retryVars
        )}\n\n${effectiveRetryPrompt.prompt}`;
      }

      const mcpNormalization =
        await McpServerNormalizer.applyFromRegistryWithDiagnostics(
          resolvedProperties,
          context.workspaceFolderPath ??
            context.executionWorkspace.executionRoot,
          effectiveRetryPrompt.prompt
        );
      resolvedProperties = mcpNormalization.properties;
      const retrySecretNames = getEffectiveSecretGrants(
        retryPromptStep,
        resolvedProperties.secrets,
        getProcessMapSecretNames(resolvedProperties)
      );
      const retrySecrets = await this.resolveGrantedSecretValues(
        retrySecretNames,
        context,
        target,
        retryAttemptIndex,
        mcpNormalization.trustedUserScopeSecretNames
      );
      context.secretRedactor?.addResolvedValues(retrySecrets.values);
      resolvedProperties = {
        ...resolvedProperties,
        secrets: retrySecrets.resolvedNames,
        hooks:
          resolvedProperties.hooks === null
            ? null
            : resolvedProperties.hooks?.map((hook) => ({
                ...hook,
                env: expandSecretInterpolations(
                  hook.env,
                  retrySecrets.values,
                  retrySecretNames
                ),
              })),
      };
      context.reportCompatibilityDiagnostics?.(mcpNormalization.diagnostics);
      assertContextResolutionDiagnosticsAllowed(mcpNormalization.diagnostics);

      if (context.historyFilePath && context.outputHistoryManager) {
        await context.outputHistoryManager.recordRetryScheduled(
          context.historyFilePath,
          this.toOutputExecutionTarget(target),
          runIndex,
          retryAttemptIndex,
          retryAttemptIndex - 1,
          effectiveRetryPrompt.prompt,
          context.getDefinitionRevisionContext?.()
        );
      }

      let sendAttemptIndex = retryAttemptIndex;
      let result: { duration: number } | null;
      while (true) {
        const retryAttemptProperties =
          sendAttemptIndex === retryAttemptIndex
            ? resolvedProperties
            : isPhaseRetryPolicy(resolvedProperties.errorBehavior)
              ? {
                  ...resolvedProperties,
                  resumeSession: Boolean(attemptSessionId),
                  sessionId: undefined,
                }
              : resolvedProperties;
        const runningAttemptIndex = sendAttemptIndex;
        result = await this.executeWithStreaming(
          effectiveRetryPrompt,
          integration,
          context,
          target,
          target.kind === FINAL_STEP_PHASES.QUEUE ? signedStepIndex : undefined,
          runIndex,
          sendAttemptIndex,
          {
            promptIndex:
              target.kind === FINAL_STEP_PHASES.QUEUE
                ? target.stepIndex
                : state.steps.length,
            stepTarget: this.liveUsageKeyFor(target),
            runtimeTarget: this.runtimeTargetFor(target),
            // A final-step retry's `currentIndex` is `results.length` — positive,
            // like any queue index — so without this the terminal would fall back
            // to it and disagree with the single signed notation
            // `getActiveStepIndices()` now reports, leaving a running final step's
            // terminal ungated mid-retry.
            terminalStepIndex: signedStepIndex,
            allPrompts: state.steps,
            filePath: context.currentPromptFilePath,
            sourceDefinitionPath: context.sourceDefinitionPath,
            workflowTrustSourcePath: context.workflowTrustSourcePath,
            workflowName: this.promptQueue.getState().workflowName,
            instanceId: context.instanceId,
            workingFilePath: context.workingFilePath,
            mcpToolSkillContext: this.getMcpToolSkillContext(
              context,
              currentIndex,
              workflowFile
            ),
            suppressHeadlessPermissionWarning:
              context.suppressHeadlessPermissionWarning,
            resolvedProperties: retryAttemptProperties,
            workflowFile,
            workingFilePersistence: this.promptQueue,
            preConditionResult: this.promptQueue.getPreConditionSummary(target),
            endConditionResult: this.promptQueue.getEndConditionSummary(target),
            reportCompatibilityDiagnostics:
              context.reportCompatibilityDiagnostics,
            requestHeadlessApproval: context.requestHeadlessApproval,
            reportStatusMessage: (message, severity) =>
              void this.trackStatusMessage(
                context,
                target,
                runningAttemptIndex,
                message,
                severity
              ),
            markNoTurnStarted: () => this.markNoTurnStarted(target),
            analyzeCompatibilityForPrompt:
              context.analyzeCompatibilityForPrompt,
            resolvePriorContextItems: context.resolvePriorContextItems,
            ...(target.kind === FINAL_STEP_PHASES.FINAL_STEP
              ? { finalStepPassesVisible: target.loopIndex }
              : {}),
            releaseConflictingAiSession: context.releaseConflictingAiSession,
            ...(target.kind === FINAL_STEP_PHASES.QUEUE
              ? {
                  groupStartBoundary: this.getParallelGroupStartBoundary(
                    target.stepIndex
                  ),
                }
              : {}),
            ...(retryAttemptProperties.resumeSession
              ? { preflightSession: { sessionId: attemptSessionId } }
              : {}),
            secretEnvironment: retrySecrets.values,
            finalStepSessionId: getExecutionRuntime(workflowFile.finalStep)
              ?.sessionId as string | undefined,
          },
          undefined,
          TIMELINE_ATTEMPT_START_REASONS.RETRY
        );

        if (result) {
          break;
        }

        const failureDisposition = await this.handlePromptSendFailure(
          integration,
          context,
          target,
          signedStepIndex ?? this.getSignedStepIndex(target),
          runIndex,
          sendAttemptIndex,
          promptErrorRetryCounter.count,
          retryAttemptProperties
        );
        if (failureDisposition.outcome !== WORKFLOW_EXECUTION_OUTCOMES.RETRY) {
          return null;
        }
        if (!isPhaseRetryPolicy(resolvedProperties.errorBehavior)) {
          return {
            disposition: RETRY_PROMPT_SEND_DISPOSITIONS.RETRY_WHOLE_STEP,
            nextAttemptIndex: sendAttemptIndex + 1,
            nextErrorRetryCount:
              failureDisposition.nextErrorRetryCount ??
              promptErrorRetryCounter.count + 1,
          };
        }
        promptErrorRetryCounter.count =
          failureDisposition.nextErrorRetryCount ??
          promptErrorRetryCounter.count + 1;
        sendAttemptIndex += 1;
      }

      await this.updateDashboardWithResponse(
        context,
        integration,
        target,
        target.kind === FINAL_STEP_PHASES.QUEUE ? signedStepIndex : undefined,
        result.duration,
        runIndex,
        sendAttemptIndex,
        resolvedProperties.harness
      );

      return {
        attemptIndex: sendAttemptIndex,
      };
    };
  }

  /**
   * `${secret:NAME}` in prompt text is never substituted — prompt bodies are
   * not a resolution boundary. This is reported as an advisory only: it is
   * deliberately excluded from `isContextResolutionDiagnostic`, so it never
   * blocks a step even in `"fail"` mode. Prompts legitimately quote the syntax
   * (plans and instruction files that document it), and hard-failing those was
   * the behavior this replaced.
   */
  private reportIgnoredSecretInterpolations(
    promptText: string,
    resolvedProperties: ResolvedProperties,
    context: WorkflowExecutionContext
  ): void {
    const tokens = findSecretInterpolationsInPrompt(promptText);
    if (tokens.length === 0) {
      return;
    }
    context.reportCompatibilityDiagnostics?.([
      {
        code: PROMPT_DIAGNOSTIC_CODES.SECRET_INTERPOLATION_IGNORED,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId: resolvedProperties.harness,
        capability: "promptInputs",
        state: {
          fidelity: CAPABILITY_FIDELITIES.PARTIAL,
          mechanism: CAPABILITY_MECHANISMS.NONE,
          verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
        },
        message:
          `Secret interpolation is not substituted in prompt text (${tokens.join(
            ", "
          )}); the text is sent to the harness verbatim. ` +
          "Use !NAME to grant an environment variable to the step.",
      },
    ]);
  }

  private getEnvironmentFields(
    prefix: string,
    env: Record<string, string> | undefined
  ): Array<{ field: string; value: string }> {
    return env
      ? Object.entries(env).map(([key, value]) => ({
          field: `${prefix}.${key}`,
          value,
        }))
      : [];
  }

  private getResolvedPropertyVariableFields(
    properties: ResolvedProperties,
    options: { includePreCondition?: boolean } = {}
  ): VariableCheckField[] {
    const fields: VariableCheckField[] = [
      { field: "model", value: properties.model },
      { field: "additionalArgs", value: properties.additionalArgs },
    ];

    properties.hooks?.forEach((hook, index) => {
      fields.push({ field: `hook[${index}].command`, value: hook.command });
      fields.push(...this.getEnvironmentFields(`hook[${index}].env`, hook.env));
    });

    if (options.includePreCondition !== false) {
      fields.push({
        field: "preCondition.script",
        value: properties.preCondition?.script,
      });
      fields.push(
        ...this.getEnvironmentFields(
          "preCondition.env",
          properties.preCondition?.env
        )
      );
    }

    fields.push({
      field: "endCondition.script",
      value: properties.endCondition?.script,
    });
    fields.push(
      ...this.getEnvironmentFields(
        "endCondition.env",
        properties.endCondition?.env
      ),
      {
        field: "endCondition.retryPrompt",
        value: properties.endCondition?.retryPrompt,
        fencedCodeProtected: true,
      },
      {
        field: "endCondition.passRetryPrompt",
        value: properties.endCondition?.passRetryPrompt,
        fencedCodeProtected: true,
      }
    );
    return fields;
  }

  private reportUnresolvedVariables(
    fields: ReadonlyArray<VariableCheckField>,
    vars: Record<string, string>,
    harnessId: HarnessId,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    step: WorkflowStep,
    phase?: string
  ): void {
    const findings = fields.flatMap(({ field, value, fencedCodeProtected }) =>
      value === undefined
        ? []
        : VarSubstitutor.findUnresolvedVariables(
            value,
            vars,
            fencedCodeProtected === true
          ).map((placeholder) => ({ field, placeholder }))
    );
    if (findings.length === 0) {
      return;
    }

    const stepLabel =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? `step ${target.stepIndex + 1}${step.name ? ` ("${step.name}")` : ""}`
        : "final step";
    const phaseLabel = phase ? ` during ${phase}` : "";
    const locations = findings.map(
      ({ field, placeholder }) => `${placeholder} in ${field}`
    );
    context.reportCompatibilityDiagnostics?.([
      {
        code: PROMPT_DIAGNOSTIC_CODES.VARIABLE_SUBSTITUTION_IGNORED,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId,
        capability: "variableSubstitution",
        consumer: this.toOutputExecutionTarget(target),
        state: {
          fidelity: CAPABILITY_FIDELITIES.PARTIAL,
          mechanism: CAPABILITY_MECHANISMS.NONE,
          verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
        },
        message:
          `Unresolved variable placeholders were left literal in ${stepLabel}${phaseLabel}: ` +
          `${locations.join(", ")}. ` +
          "Define the variable in vars or remove the placeholder if it was intended as text.",
        remediation:
          "Define the variable in the workflow vars section or remove the placeholder if it was intended as text.",
      },
    ]);
  }

  private async resolveEffectivePrompt(
    promptText: string,
    context: WorkflowExecutionContext,
    variables: Record<string, string> | undefined
  ): Promise<string> {
    const { promptFileResolver, sourceDefinitionPath } =
      this.getPromptFileResolutionOptions(context);
    return resolvePromptTextWithVariables(
      promptText,
      variables ?? {},
      promptFileResolver,
      sourceDefinitionPath
    );
  }

  private async resolveRetryPromptFile(
    promptText: string,
    context: WorkflowExecutionContext,
    variables: Record<string, string> | undefined
  ): Promise<string> {
    const { promptFileResolver, sourceDefinitionPath } =
      this.getPromptFileResolutionOptions(context);
    return resolvePromptFileTextWithVariables(
      promptText,
      variables ?? {},
      promptFileResolver,
      sourceDefinitionPath
    );
  }

  /**
   * Where an inline child (D13) resolves definition-relative references. An
   * inheriting child maps the parent's authored file from the parent's source
   * checkout, as the parent does. A child with its own worktree branches from
   * the parent's execution checkout (D4b), so it gets the file as the parent
   * maps it into that checkout, and maps it on into its own worktree from
   * there. A file the parent cannot map stays as authored.
   */
  private getPromptFileResolutionOptions(
    context: WorkflowExecutionContext
  ): PromptFileResolutionOptions {
    return buildPromptFileResolutionOptions(
      context,
      () => this.platform.getNamedWorkspaceRoots(),
      getCurrentApprovedExternalRoots(this.platform, context.executionWorkspace)
    );
  }

  private getParallelGroupStartBoundary(stepIndex: number): number {
    return (
      this.promptQueue
        .getState()
        .parallelGroups.find(
          (group) =>
            stepIndex >= group.startIndex && stepIndex <= group.endIndex
        )?.startIndex ?? stepIndex
    );
  }

  private getMcpToolSkillContext(
    context: WorkflowExecutionContext,
    stepIndex: number,
    workflowFile: WorkflowContext["workflowFile"]
  ): WorkflowContext["mcpToolSkillContext"] {
    if (!context.mcpToolSkillContext) return undefined;
    const parallelGroup = workflowFile?.parallelGroups?.find(
      (group) => stepIndex >= group.startIndex && stepIndex <= group.endIndex
    );
    return {
      ...context.mcpToolSkillContext,
      executionRoot: context.executionWorkspace.executionRoot,
      stepIndex,
      ...(parallelGroup ? { parallelGroupId: parallelGroup.id } : {}),
    };
  }

  clearResponseWaitState(): void {
    this.waitingResponseTargets.clear();
  }

  isAwaitingResponse(): boolean {
    return this.waitingResponseTargets.size > 0;
  }

  /**
   * Whether the last `execute()` ended on a pause it confirmed, whatever the
   * run's status has become since (see `pauseConfirmed`).
   */
  endedOnPause(): boolean {
    return this.pauseConfirmed;
  }

  /**
   * A new execution cycle has begun (the startup lifecycle's
   * `beginExecution`), ahead of the runner lock, lease and integration
   * restore that precede `execute()`: it has not ended on any pause yet.
   */
  beginExecution(): void {
    this.pauseConfirmed = false;
  }

  /**
   * Whether this executor is still draining the queue, or a group run it
   * started is still live. While it is, a stop is confirmed by the queue loop
   * or the group's coordinator; once it is not (a paused group returned and
   * `execute()` ended), nothing here will ever confirm one.
   */
  hasLiveExecution(): boolean {
    return (
      this.activeExecution !== undefined ||
      this.activeParallelGroupRun !== undefined ||
      this.promotedParallelGroupRun !== undefined
    );
  }

  private logWorkflowStart(
    context: WorkflowExecutionContext,
    totalSteps: number
  ): void {
    const tag = context.instanceTag ? `${context.instanceTag} ` : "";
    const workflowName = path.basename(
      context.currentPromptFilePath ?? "unknown"
    );
    const nextTarget = this.describeNextExecutionTarget(context);
    Log.info(
      `${tag}Workflow started - ${workflowName}, ${totalSteps} step(s), ${nextTarget}`
    );
  }

  /**
   * Describe the next enabled execution target without creating an integration.
   * A workflow may switch harnesses per step, so its pre-created default
   * integration is not necessarily the harness that will actually run next.
   */
  private describeNextExecutionTarget(
    context: WorkflowExecutionContext
  ): string {
    const state = this.promptQueue.getState();
    const workflowFile = this.promptQueue.getWorkflowFile();
    const nextQueueStep = state.steps
      .slice(state.currentIndex)
      .find(isStepEnabled);
    const nextStep =
      nextQueueStep ??
      (isStepEnabled(workflowFile.finalStep)
        ? workflowFile.finalStep
        : undefined);

    if (!nextStep) {
      return "next target: none";
    }
    if (isScriptStep(nextStep)) {
      return "next target: script";
    }
    if (isSubWorkflowStep(nextStep)) {
      return "next target: workflow";
    }

    // `harness` is a run-start field, so the run-start view alone resolves
    // it; an invalid value fails at dispatch, not in this log line.
    try {
      const harness = this.resolveRunStartHarness(
        nextStep,
        nextQueueStep ? state.steps.indexOf(nextQueueStep) : -1,
        context
      );
      return `next harness: ${harness}`;
    } catch (error) {
      return `next harness: unresolved (${getErrorMessage(error)})`;
    }
  }

  private logWorkflowCompletion(
    context: WorkflowExecutionContext,
    totalSteps: number
  ): void {
    const tag = context.instanceTag ? `${context.instanceTag} ` : "";
    const workflowName = path.basename(
      context.currentPromptFilePath ?? "unknown"
    );
    const completedCount = this.promptQueue.getCompletedCount();
    Log.info(
      `${tag}Workflow complete - ${workflowName}, ${completedCount}/${totalSteps} steps completed`
    );
  }

  private async showDashboard(): Promise<void> {
    try {
      this.dashboardHostActions?.focusDashboard?.();
    } catch (error) {
      Log.error("[WorkflowExecutor] Could not focus dashboard panel:", error);
    }
  }

  private async checkExecutionTimeLimit(totalSteps: number): Promise<boolean> {
    const maxTimeSec =
      ConfigurationUtils.getDynamicQueueConfig().maxWorkflowExecutionTime;
    if (isUnlimited(maxTimeSec)) {
      return false;
    }

    const elapsedMs = this.getRuntime().getActiveExecutionTime();
    const elapsedSec = Math.floor(elapsedMs / 1000);

    if (elapsedSec >= maxTimeSec) {
      const completedCount = this.promptQueue.getCompletedCount();
      const remainingCount = Math.max(
        0,
        totalSteps - this.promptQueue.getTerminalCount()
      );

      const stopReason = buildWorkflowTimeLimitStopReason(
        elapsedSec,
        maxTimeSec,
        { completedCount, totalSteps, remainingCount }
      );
      Log.trace("[WorkflowExecutor] Guardrail stop", stopReason);

      this.promptQueue.getRuntimeStateMachine().fail(stopReason);
      await this.promptQueue.commitRuntimeTransition();
      return true;
    }

    return false;
  }

  private async checkExecutionTimeLimitBeforeRetry(): Promise<boolean> {
    return this.checkExecutionTimeLimit(
      this.promptQueue.getState().steps.length
    );
  }

  private async checkStepLimit(
    workflowMaxSteps: number | undefined,
    totalSteps: number
  ): Promise<boolean> {
    const effectiveMaxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      ConfigurationUtils.getGlobalMaxSteps()
    );
    if (!exceedsLimit(totalSteps, effectiveMaxSteps)) {
      return false;
    }

    const stopReason = buildQueueSizeLimitStopReason(
      totalSteps,
      effectiveMaxSteps,
      getEffectiveMaxStepsSource(workflowMaxSteps)
    );
    Log.trace("[WorkflowExecutor] Guardrail stop", stopReason);
    this.promptQueue.getRuntimeStateMachine().fail(stopReason);
    await this.promptQueue.commitRuntimeTransition();
    return true;
  }

  private updateDashboardForPromptStart(
    context: WorkflowExecutionContext,
    _step: WorkflowStep,
    currentIndex: number,
    resolvedProperties?: ResolvedProperties
  ): void {
    if (!context.dashboardProvider) {
      return;
    }

    context.dashboardProvider.updateStepStatus(
      currentIndex,
      { state: STEP_STATUS.RUNNING },
      {
        harness: resolvedProperties?.harness,
        model: resolvedProperties?.model,
      }
    );
  }

  private async handlePromptSendFailure(
    integration: HarnessIntegration,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number,
    runIndex: number,
    attemptIndex: number,
    errorRetryCount: number,
    resolvedProperties?: ResolvedProperties
  ): Promise<PromptFailureDisposition> {
    const runtime = this.getRuntime();
    if (context.abortSignal?.aborted && !runtime.stopped) {
      const attempt = runtime.getAttempt(target);
      if (attempt) {
        runtime.cancelAttempt(
          target,
          attempt.attemptIndex,
          "Cancelled by parallel group"
        );
      }
      await context.outputHistoryManager?.recordAttemptTerminal?.(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        runIndex,
        attemptIndex,
        "cancelled",
        context.getDefinitionRevisionContext?.(),
        "Cancelled by parallel group",
        resolvedProperties?.harness
      );
      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
    }
    if (runtime.stopped) {
      // Workflow was stopped by the user. Flush whatever partial output is available
      // so the history file is not empty and the user can resume from the stopped state.
      const stoppedOutput = this.createFinalCliOutput({
        context,
        integration,
        target,
        signedStepIndex,
        runIndex,
        attemptIndex,
      });
      const statusTimestampMs = Math.max(
        Date.now(),
        (stoppedOutput.timestampMs ?? Date.now()) + 1
      );

      await this.finalizeAndPersistOutput(
        context,
        target,
        signedStepIndex,
        stoppedOutput,
        integration,
        "stopped-by-user output"
      );
      await context.outputHistoryManager?.recordAttemptTerminal?.(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        runIndex,
        attemptIndex,
        "stopped",
        context.getDefinitionRevisionContext?.(),
        undefined,
        resolvedProperties?.harness
      );

      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        "Stopped by user",
        STATUS_MESSAGE_SEVERITY.WARNING,
        statusTimestampMs
      );

      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.cancelStep(target.stepIndex);
      }

      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
    }

    const failureKind =
      integration.getLastFailureKind() ??
      (integration.wasLastFailureProcessExit()
        ? FAILURE_KINDS.PROCESS_EXIT
        : integration.wasLastFailureHarnessError()
          ? FAILURE_KINDS.HARNESS_ERROR
          : integration.wasLastFailureTimeout()
            ? FAILURE_KINDS.TIMEOUT
            : undefined);
    const failureSource = integration.getLastFailureSource();

    let failureReasonForPolicy: string | undefined;
    if (
      failureKind === FAILURE_KINDS.UNKNOWN ||
      failureKind === FAILURE_KINDS.SESSION_REJECTED
    ) {
      failureReasonForPolicy = integration.getLastFailureReason();
    }

    if (
      failureKind === FAILURE_KINDS.PROCESS_EXIT ||
      failureKind === FAILURE_KINDS.HARNESS_ERROR ||
      failureKind === FAILURE_KINDS.HARNESS_NOT_INSTALLED ||
      failureKind === FAILURE_KINDS.TIMEOUT ||
      failureKind === FAILURE_KINDS.UNKNOWN ||
      failureKind === FAILURE_KINDS.SESSION_REJECTED
    ) {
      return this.handleHarnessFailure(
        integration,
        context,
        target,
        signedStepIndex,
        runIndex,
        attemptIndex,
        errorRetryCount,
        failureKind,
        resolvedProperties,
        failureReasonForPolicy,
        failureSource
      );
    }

    const failureReason = integration.getLastFailureReason();
    // Send FAILED status before markErrored() so the step icon updates
    // before the execution state transitions to ERROR (separate postMessages
    // arrive in the same render cycle this way).
    if (context.dashboardProvider && signedStepIndex >= 0) {
      context.dashboardProvider.updateStepStatus(signedStepIndex, {
        state: STEP_STATUS.FAILED,
        message: failureReason,
      });
    }

    runtime.failAttempt(target, attemptIndex, failureReason);
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      await this.promptQueue.failStep(
        target.stepIndex,
        failureReason,
        failureKind
      );
    }

    // Write a final (non-streaming) error CLI output so the failure is visible
    // in the dashboard and persisted to history. This replaces the initial
    // isStreaming:true output that was set up before sendPrompt was called.
    const errorCliOutput = {
      isStreaming: false,
      elapsed: 0,
      tokens: undefined,
      cliCommand: context.shouldShowCliCommand
        ? integration.getLastCliCommand()
        : undefined,
      cliCommandSentToRunningTerminal: context.shouldShowCliCommand
        ? integration.getLastCliCommandSentToRunningTerminal()
        : undefined,
      workingDirectory: context.executionWorkspace.executionRoot,
      timestampMs: this.getPromptPhaseStartedAt(target) ?? Date.now(),
      attemptIndex,
      runIndex,
      rawTextOutput: integration.rawTextOutput || undefined,
      errorMessage: failureReason,
    };

    await this.finalizeAndPersistOutput(
      context,
      target,
      signedStepIndex,
      errorCliOutput,
      integration,
      "error output"
    );
    await context.outputHistoryManager?.recordAttemptTerminal?.(
      context.historyFilePath,
      this.toOutputExecutionTarget(target),
      runIndex,
      attemptIndex,
      "failed",
      context.getDefinitionRevisionContext?.(),
      failureReason,
      resolvedProperties?.harness
    );

    return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
  }

  private async handleHarnessFailure(
    integration: HarnessIntegration,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    signedStepIndex: number,
    runIndex: number,
    attemptIndex: number,
    errorRetryCount: number,
    failureKind:
      | typeof FAILURE_KINDS.PROCESS_EXIT
      | typeof FAILURE_KINDS.HARNESS_ERROR
      | typeof FAILURE_KINDS.HARNESS_NOT_INSTALLED
      | typeof FAILURE_KINDS.TIMEOUT
      | typeof FAILURE_KINDS.UNKNOWN
      | typeof FAILURE_KINDS.SESSION_REJECTED,
    resolvedProperties?: ResolvedProperties,
    failureReasonOverride?: string,
    failureSource?: import("../types/DashboardConstants").FailureSource
  ): Promise<PromptFailureDisposition> {
    const runtime = this.getRuntime();
    const failureReason =
      failureReasonOverride ?? integration.getLastFailureReason();
    const attemptTimestampMs =
      this.getPromptPhaseStartedAt(target) ?? Date.now();
    const failureObservedAtMs = Date.now();
    const statusTimestampMs = Math.max(Date.now(), attemptTimestampMs + 1);
    const errorBehavior = resolvedProperties?.errorBehavior ?? {
      // Session rejection previously stopped unconditionally; preserve that default.
      onError: CONDITION_ACTIONS.STOP_WORKFLOW,
    };

    const failureLabel =
      failureKind === FAILURE_KINDS.PROCESS_EXIT
        ? "Process exited unexpectedly"
        : failureKind === FAILURE_KINDS.HARNESS_NOT_INSTALLED
          ? "Harness CLI is unavailable"
          : failureKind === FAILURE_KINDS.TIMEOUT
            ? "Harness execution timed out"
            : failureKind === FAILURE_KINDS.SESSION_REJECTED
              ? "Harness rejected the session"
              : failureKind === FAILURE_KINDS.UNKNOWN
                ? "Harness invocation failed"
                : HARNESS_REPORTED_ERROR;

    // A usage limit a `--wait-for-quota` run can wait out takes the stop path
    // below, ahead of `errorBehavior`: retrying while the limit holds would
    // spend the step's retry budget on guaranteed failures, and `onError:
    // continue` would skip the step. `pauseForQuotaFailure` then turns the
    // stop into a pause.
    const quotaPause =
      failureKind === FAILURE_KINDS.HARNESS_ERROR ||
      failureKind === FAILURE_KINDS.PROCESS_EXIT
        ? await this.resolveQuotaWaitPause(
            context,
            resolvedProperties?.harness,
            failureReason
          )
        : undefined;
    const quotaKey = getExecutionTargetRunKey(target);
    if (quotaPause) {
      this.targetQuotaPauses.set(quotaKey, {
        reason: quotaPause,
        target,
        attemptIndex,
        failureLabel,
        failureReason,
        timestampMs: statusTimestampMs,
      });
    } else {
      this.targetQuotaPauses.delete(quotaKey);
    }

    if (!quotaPause && canRetryErrorBehavior(errorBehavior, errorRetryCount)) {
      const nextAttemptIndex = attemptIndex + 1;
      const retryCount = errorRetryCount + 1;
      const maxRetries =
        errorBehavior.maxRetries ?? DEFAULT_ERROR_BEHAVIOR_RETRIES;
      const retryLimit = isUnlimited(maxRetries) ? "unlimited" : maxRetries;

      runtime.failAttempt(target, attemptIndex, failureReason);
      runtime.scheduleErrorRetry(target, nextAttemptIndex);

      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        `${failureLabel}. Retrying attempt ${retryCount}/${retryLimit}. ${failureReason}`,
        STATUS_MESSAGE_SEVERITY.WARNING,
        statusTimestampMs
      );

      const retryDelayMs = ConfigurationUtils.secondsToMs(
        errorBehavior.retryDelaySec
      );
      if ((retryDelayMs ?? 0) > 0) {
        await this.delay(retryDelayMs!);
      }

      return {
        outcome: WORKFLOW_EXECUTION_OUTCOMES.RETRY,
        nextErrorRetryCount: retryCount,
      };
    }

    runtime.failAttempt(target, attemptIndex, failureReason);

    const failureOutputRecord = this.createFinalCliOutput({
      context,
      integration,
      target,
      signedStepIndex,
      runIndex,
      attemptIndex,
      errorMessage: failureReason,
      rawTextOutput:
        failureKind === FAILURE_KINDS.PROCESS_EXIT ? true : undefined,
    });

    const persistFailureOutput = async (): Promise<void> => {
      await this.finalizeAndPersistOutput(
        context,
        target,
        signedStepIndex,
        failureOutputRecord,
        integration,
        `${failureKind} output`
      );
      await context.outputHistoryManager?.recordAttemptTerminal?.(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        runIndex,
        attemptIndex,
        "failed",
        context.getDefinitionRevisionContext?.(),
        failureReason,
        resolvedProperties?.harness
      );

      if (
        target.kind === FINAL_STEP_PHASES.QUEUE &&
        context.dashboardProvider &&
        signedStepIndex >= 0
      ) {
        context.dashboardProvider.updateStepStatus(signedStepIndex, {
          state: STEP_STATUS.FAILED,
          message: failureReason,
        });
      }
    };

    if (!quotaPause && errorBehavior.onError === CONDITION_ACTIONS.CONTINUE) {
      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        `${failureLabel}. Continuing to the next step. ${failureReason}`,
        STATUS_MESSAGE_SEVERITY.WARNING,
        statusTimestampMs
      );

      await persistFailureOutput();

      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await this.promptQueue.failStep(
          target.stepIndex,
          failureReason,
          failureKind,
          failureSource
        );
        return { outcome: WORKFLOW_EXECUTION_OUTCOMES.CONTINUE };
      }

      await this.settleFinalStepRuntime(context, {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: target.loopIndex,
        status: STEP_STATUS.FAILED,
        failureKind,
        failureMessage: failureReason,
        failureSource,
        startedAt:
          this.promptQueue.getFinalStepRuntime()?.startedAt ??
          attemptTimestampMs,
        completedAt: Date.now(),
      });
      return { outcome: WORKFLOW_EXECUTION_OUTCOMES.CONTINUE };
    }

    // Whether the run pauses is decided where the outcome settles
    // (`pauseForQuotaFailure`, or a drain that decides nothing), which posts
    // this message then: as a stop unless the run pauses instead.
    if (!quotaPause) {
      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        `${failureLabel}. Stopping workflow. ${failureReason}`,
        STATUS_MESSAGE_SEVERITY.ERROR,
        statusTimestampMs
      );
    }

    await persistFailureOutput();

    // Only a finite `execution.maxPromptTimeoutSec` is a guardrail; a timeout
    // reported while it is unlimited came from elsewhere and gets no code.
    const promptTimeoutMs = ConfigurationUtils.getMaxPromptExecutionTimeMs();
    if (
      failureKind === FAILURE_KINDS.TIMEOUT &&
      promptTimeoutMs !== undefined
    ) {
      const thresholdSeconds = Math.ceil(promptTimeoutMs / 1000);
      const startedAt = this.getPromptPhaseStartedAt(target);
      const observedSeconds =
        startedAt === undefined
          ? thresholdSeconds
          : Math.floor(Math.max(0, failureObservedAtMs - startedAt) / 1000);
      const stopReason = buildPromptTimeoutStopReason(
        observedSeconds,
        thresholdSeconds
      );
      this.targetRunStopReasons.set(
        getExecutionTargetRunKey(target),
        stopReason
      );
      Log.trace("[WorkflowExecutor] Guardrail stop", stopReason);
    }

    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      await this.promptQueue.failStep(
        target.stepIndex,
        failureReason,
        failureKind,
        failureSource
      );
    } else {
      await this.settleFinalStepRuntime(context, {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: target.loopIndex,
        status: STEP_STATUS.FAILED,
        failureKind,
        failureMessage: failureReason,
        failureSource,
        startedAt:
          this.promptQueue.getFinalStepRuntime()?.startedAt ??
          attemptTimestampMs,
        completedAt: Date.now(),
      });
    }

    return { outcome: WORKFLOW_EXECUTION_OUTCOMES.STOP };
  }

  private async delay(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  private async updateDashboardWithResponse(
    context: WorkflowExecutionContext,
    integration: HarnessIntegration,
    target: ExecutionTarget,
    signedStepIndex: number | undefined,
    duration: number,
    runIndex: number,
    attemptIndex: number = 0,
    harnessId?: HarnessId
  ): Promise<void> {
    const parsedOutput = integration.getLastParsedOutput?.();
    const tokens = this.resolveTokenCounts(parsedOutput);

    const cliCommand = context.shouldShowCliCommand
      ? integration.getLastCliCommand()
      : undefined;
    const cliCommandSentToRunningTerminal = context.shouldShowCliCommand
      ? integration.getLastCliCommandSentToRunningTerminal()
      : undefined;

    const cliOutputObj: CliOutput = {
      ...this.createFinalCliOutput({
        context,
        integration,
        target,
        signedStepIndex: signedStepIndex ?? this.getSignedStepIndex(target),
        runIndex,
        attemptIndex,
      }),
      elapsed: duration,
      tokens,
      isStreaming: false,
      cliCommand,
      cliCommandSentToRunningTerminal,
      workingDirectory: context.executionWorkspace.executionRoot,
      timestampMs: this.getPromptPhaseStartedAt(target) ?? Date.now(),
    };

    await this.finalizeAndPersistOutput(
      context,
      target,
      signedStepIndex,
      cliOutputObj,
      integration,
      "step output"
    );
    for (const warning of parsedOutput?.metadata.warnings ?? []) {
      await this.trackStatusMessage(
        context,
        target,
        attemptIndex,
        warning,
        STATUS_MESSAGE_SEVERITY.WARNING
      );
    }
    if (context.historyFilePath && context.outputHistoryManager) {
      await context.outputHistoryManager.recordAttemptTerminal(
        context.historyFilePath,
        this.toOutputExecutionTarget(target),
        runIndex,
        attemptIndex,
        "completed",
        context.getDefinitionRevisionContext?.(),
        undefined,
        harnessId
      );
    }
  }

  private async finalizeWorkflowExecution(): Promise<void> {
    const finalState = this.getRuntime().status;
    if (finalState === EXECUTION_STATES.RUNNING && this.promptQueue.hasNext()) {
      return;
    }
    const hasExecutableFinalStep = isStepEnabled(
      this.promptQueue.getWorkflowFile().finalStep
    );
    const finalStepRuntime = this.promptQueue.getFinalStepRuntime();
    const finalStepCompleted =
      finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP &&
      finalStepRuntime.status === STEP_STATUS.COMPLETED;
    // A pause on the last executable step has no continuation boundary, so the
    // run completes. An unexecuted finalStep still keeps a drained queue paused.
    const pausedWithQueueDrained =
      finalState === EXECUTION_STATES.PAUSED &&
      !this.promptQueue.hasNext() &&
      (!hasExecutableFinalStep || finalStepCompleted);
    if (
      pausedWithQueueDrained ||
      (finalState !== EXECUTION_STATES.PAUSED &&
        finalState !== EXECUTION_STATES.STOPPED &&
        finalState !== EXECUTION_STATES.CANCELLING &&
        finalState !== EXECUTION_STATES.ERROR)
    ) {
      this.getRuntime().complete();
      await this.promptQueue.commitRuntimeTransition();
    }
  }

  private async setFinalStepRuntime(
    context: WorkflowExecutionContext,
    runtime: FinalStepRuntimeState
  ): Promise<void> {
    await this.promptQueue.setFinalStepRuntime(runtime);
    context.dashboardProvider?.updateFinalStepStatus(
      runtime.status ?? null,
      runtime.loopCount,
      runtime.phase
    );
  }

  private async settleFinalStepRuntime(
    context: WorkflowExecutionContext,
    patch: FinalStepRuntimeState
  ): Promise<void> {
    await this.setFinalStepRuntime(context, {
      ...(this.promptQueue.getFinalStepRuntime() ?? {}),
      ...patch,
    });
  }
}

/**
 * `context` with its own `abortSignal`. Property descriptors are copied, not
 * values, so a getter (`dashboardProvider`) keeps reading the live value.
 */
function withAbortSignal(
  context: WorkflowExecutionContext,
  abortSignal: AbortSignal
): WorkflowExecutionContext {
  return Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors(context),
      abortSignal: {
        value: abortSignal,
        enumerable: true,
        configurable: true,
        writable: true,
      },
    }
  ) as WorkflowExecutionContext;
}
