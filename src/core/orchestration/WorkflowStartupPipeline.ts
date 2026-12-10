import * as path from "path";
import { queueRunAddress } from "../../utils/WorkflowPaths";
import { ChildRunDirectActionError } from "./ChildRunDirectAction";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import { HarnessIntegration, HarnessStatus } from "../HarnessIntegration";
import type { WorkflowExecutionContext } from "../WorkflowExecutor";
import {
  isExecutionStep,
  isPromptStep,
  unfinishedStepsRefusal,
} from "../../types/CtrlYokeTypes";
import type { PromptQueue } from "../PromptQueue";
import type { OutputHistoryManager } from "./OutputHistoryManager";
import type { StatusMessageReporter } from "./StatusMessageReporter";
import type { WorktreeManager, WorktreeInfo } from "./WorktreeManager";
import type { ExecutionLeaseHandle } from "./ExecutionRootLeaseManager";
import type {
  HarnessId,
  PromptFile,
  PromptStep,
  QueueState,
  RunRef,
  WorkingFile,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import type { IDashboardSink } from "../../types/IDashboardSink";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  RUN_CONTINUATION_ACTIONS,
  CONTEXT_RESOLUTION_FAILURE_MODES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  SESSION_KINDS,
  STATUS_MESSAGE_SEVERITY,
  STEP_STATUS,
  WORKTREE_MODES,
  type ExecutionMode,
} from "../../types/DashboardConstants";
import { getPtyProcessManager } from "../harness/PtyProcessManager";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import type { ReplayableAttemptOutput } from "../OutputCaptureBuffer";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  outputTargetKey,
  type OutputTargetKey,
} from "../../utils/OutputTargetKeys";
import type { DefinitionRevisionContext } from "./OutputHistoryManager";
import type { WorkspaceWorktreeResolution } from "../../utils/WorktreeResolution";
import {
  inheritsParentExecutionRoot,
  resolveWorktreeForStart,
} from "../../utils/WorktreeResolution";
import { preflightWorkflowSecrets } from "../../utils/SecretResolver";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { SettingsPropertyResolver } from "../../utils/SettingsPropertyResolver";
import { Log } from "../../utils/Log";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import { RunStartView } from "../../utils/RunStartView";
import { notifyUserFeedback, type UserFeedbackSink } from "../UserFeedbackSink";
import { ExecutionLeaseConflictError } from "./ExecutionRootLeaseManager";
import { RecordedTargetFailureError } from "../RecordedTargetFailureError";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { buildUsageSelectionWarning } from "../harness/shared/usage/UsageSelectionAssist";
import type { HarnessUsageSnapshot } from "../../types/UsageTypes";
import {
  requireWorkspaceRoot,
  type PlatformAdapter,
} from "../../platform/PlatformAdapter";
import type { ResolvedProperties } from "../../types/ExecutionPropertyTypes";
import type { McpToolSkillRunContext } from "../../types/WorkflowContextTypes";
import type { WorkflowAttemptTarget } from "../../types/CtrlYokeTypes";

export type WorkflowStartupContextPort = Omit<
  WorkflowExecutionContext,
  | "dashboardProvider"
  | "getIntegrationForPrompt"
  | "historyFilePath"
  | "workingFilePath"
  | "targetRunIndices"
> & {
  readonly getDashboardProvider: () => IDashboardSink | undefined;
  readonly createIntegrationForMode: (
    harnessOverride?: HarnessId,
    target?: WorkflowAttemptTarget,
    resolvedProperties?: ResolvedProperties,
    resumeAiSessionId?: string
  ) => HarnessIntegration;
  readonly getSequentialIntegrationKey: (
    properties: ResolvedProperties
  ) => string;
  readonly registerTargetIntegration: (
    target: WorkflowAttemptTarget,
    integration: HarnessIntegration
  ) => void;
  readonly isTargetInParallelGroup: (target: WorkflowAttemptTarget) => boolean;
  readonly getHarnessReadinessError: (
    harnessId: HarnessId
  ) => Promise<string | undefined>;
  readonly getSecretRedactor: () => WorkflowExecutionContext["secretRedactor"];
  readonly getMcpToolSkillContext: () =>
    Partial<McpToolSkillRunContext> | undefined;
  readonly createPriorContextResolver: (
    historyFilePath: string
  ) => WorkflowExecutionContext["resolvePriorContextItems"];
  readonly platform: PlatformAdapter;
  readonly isCli: boolean;
};

export type WorkflowStartupQueuePort = Pick<
  PromptQueue,
  | "getState"
  | "getWorkflowFile"
  | "getCompletedOrSkippedCount"
  | "restart"
  | "restoreCompletedOrSkippedSteps"
  | "promoteToNewRun"
  | "promoteChildRun"
  | "getPendingChildRunLaunch"
  | "updateWorktreeNotice"
  | "finalizeFailedInFlightPrompt"
  | "commitRuntimeTransition"
  | "getProgress"
  | "getRuntimeStateMachine"
  | "getFinalStepRuntime"
  | "hasNext"
  | "prepareFinalStepContinuation"
>;

export type WorkflowStartupHistoryPort = Pick<
  OutputHistoryManager,
  | "initializeRunAt"
  | "getHistoryFilePath"
  | "loadHistory"
  | "finalizeRun"
  | "findNextRunIndexByTarget"
>;

export type WorkflowStartupWorktreeManagerPort = Pick<
  WorktreeManager,
  "releaseRuntimeTrust"
>;

/** How a managed worktree's artifacts were left, for its settlement. */
export interface ManagedWorktreeCleanup {
  readonly artifactsClean: boolean;
  readonly cleanupMessage?: string;
}

export type WorkflowStartupStatusPort = Pick<
  StatusMessageReporter,
  "resetDedupeState" | "report"
>;

export interface WorkflowStartupExecutionPort {
  readonly currentPromptFile: () =>
    { filePath: string; promptFile: PromptFile } | undefined;
  readonly getAuthoritativeExecutionState: () => QueueState["status"];
  /** `WorkflowStateMachine.stopRequestCount` — see `stopRequestedSinceStart`. */
  readonly getStopRequestCount: () => number;
  readonly closeRetainedTerminalsForFreshRun: () => Promise<void>;
  readonly syncCurrentPromptFileFromQueue: (filePath?: string) => void;
  readonly setExecutionRunRef: (runRef: RunRef | undefined) => void;
  /** Hand the run-start view to the execution about to start. */
  readonly setRunStartView?: (view: RunStartView) => void;
  readonly clearOutputBuffers: () => void;
  readonly prepareExecutionWorktree: (historyFilePath: string) => Promise<void>;
  /**
   * The cycle is RUNNING inside its startup guard, the first point at which
   * a stop or pause acts on it (`SubWorkflowInstance.onDidStartExecutionCycle`).
   */
  readonly onExecutionCycleStarted?: () => void;
  readonly createIntegrationForMode: (
    modeOverride?: HarnessId
  ) => HarnessIntegration;
  readonly startWorkflowExecution: (
    integration: HarnessIntegration,
    historyFilePath: string,
    workingFilePath: string | undefined,
    targetRunIndices: Map<string, number>
  ) => Promise<void>;
  readonly reportMissingAssetWarning: (
    missingDirectories: readonly string[]
  ) => void;
  readonly getMissingAssetDirectories: () => readonly string[];
  readonly getMissingAssetDedupeKey: (
    missingDirectories: readonly string[]
  ) => string;
  readonly getDefinitionRevisionContext: () => DefinitionRevisionContext;
  readonly getLaunchContext?: () =>
    import("../../types/SubWorkflowTypes").ChildRunLaunchContext | undefined;
  /**
   * The RunRef a child launch reserved its lineage's runner lock under, if
   * any; returned once, for the promotion that consumes it.
   */
  readonly takeReservedRunRef?: () => RunRef | undefined;
  readonly getInheritedParentExecution?: () => boolean;
  readonly getResolvedHistoryFilePath: () => string;
  readonly getActiveHistoryFilePath: () => string;
  readonly setActiveHistoryFilePath: (filePath: string) => void;
  readonly startPending: () => boolean;
  readonly reportCompatibilityDiagnostics?: (
    diagnostics: readonly CompatibilityDiagnostic[]
  ) => void;
  readonly cacheHistoricalStepOutput?: (
    stepIndex: number,
    outputs: readonly ReplayableAttemptOutput[],
    retry?: { currentRetry: number; maxRetries: number }
  ) => void;
  readonly getStepBufferSize?: () => number;
  readonly computeTargetRunIndices?: (
    historyFilePath: string,
    isContinuation: boolean
  ) => Promise<Map<string, number>>;
  readonly warnBeforeWorkflowStart?: (
    queueState: QueueState,
    workflow: PromptFile,
    modeOverride: HarnessId | undefined,
    restartFromBeginning: boolean
  ) => void;
  readonly describeExecutionFailure?: (error: unknown) => Promise<string>;
  readonly context?: WorkflowStartupContextPort;
  readonly lifecycle?: WorkflowStartupLifecyclePort;
}

export interface WorkflowStartupLifecyclePort {
  readonly isStartPending: () => boolean;
  readonly beginExecution: (historyFilePath: string) => void;
  readonly getRunIdentity: () => {
    readonly workflowKey: WorkflowKey | undefined;
    readonly runRef: RunRef | undefined;
    readonly lockWorkspaceRoot: string | undefined;
  };
  readonly acquireExecutionLease: (
    workflowKey: WorkflowKey,
    runRef: RunRef,
    lockWorkspaceRoot: string,
    workingFilePath: string | undefined
  ) => Promise<void>;
  readonly ownsExecutionReservation: () => boolean;
  readonly startRunnerLockHeartbeat: (
    lockWorkspaceRoot: string,
    workflowKey: WorkflowKey
  ) => void;
  readonly restoreRetainedIntegrations: () => Promise<void>;
  readonly executeWorkflow: (
    integration: HarnessIntegration,
    context: WorkflowExecutionContext
  ) => Promise<void>;
  readonly settleExecution: (options: {
    readonly historyFilePath: string;
    readonly workingFilePath: string | undefined;
  }) => Promise<void>;
}

export interface WorkflowStartupWorktreePort {
  readonly getResolution: () => WorkspaceWorktreeResolution;
  readonly setResolution: (resolution: WorkspaceWorktreeResolution) => void;
  readonly getActiveWorktree: () => WorktreeInfo | undefined;
  readonly clearActiveWorktree: () => void;
  readonly getExecutionLease: () => ExecutionLeaseHandle | undefined;
  readonly clearExecutionLease: () => void;
  readonly manager: WorkflowStartupWorktreeManagerPort;
  /**
   * Settle the active managed worktree the way every settlement does: merge
   * and keep come from its worktree config, and a stop ends the wait for a
   * sibling's settlement or merge (D4d).
   */
  readonly settleManagedWorktree: (
    worktree: WorktreeInfo,
    cleanup: ManagedWorktreeCleanup,
    settlement?: { readonly merge?: boolean; readonly keep?: boolean }
  ) => Promise<unknown>;
  readonly ensureRunnerLock: (
    workingFilePath: string | undefined
  ) => Promise<void>;
  readonly releaseRunnerLock: () => Promise<void>;
}

export interface WorkflowStartupPipelinePort {
  readonly id: string;
  readonly platform: PlatformAdapter;
  readonly workspaceFolderPath: string | undefined;
  readonly dashboardSink: IDashboardSink | undefined;
  readonly userFeedbackSink: UserFeedbackSink | undefined;
  readonly queue: WorkflowStartupQueuePort;
  readonly history: WorkflowStartupHistoryPort;
  readonly execution: WorkflowStartupExecutionPort;
  readonly worktree: WorkflowStartupWorktreePort;
  readonly status: WorkflowStartupStatusPort;
  readonly failRuntime: () => void;
  readonly getDetectorIntegration: (
    harnessOverride?: HarnessId
  ) => HarnessIntegration;
  readonly analyzeWorkflowCompatibility: (
    workflow: PromptFile
  ) => Promise<CompatibilityDiagnostic[]>;
  readonly approveSecretGrants?: (
    workflow: PromptFile,
    workspaceRoot: string
  ) => Promise<void>;
  readonly getHarnessUsageSnapshots?: () => readonly HarnessUsageSnapshot[];
  readonly onPrepared?: () => Promise<void>;
  readonly hostCanProvidePty: boolean;
}

export interface WorkflowContinuationClassification {
  readonly prevQueueState: QueueState;
  readonly prevExecutionState: QueueState["status"];
  readonly prevSettledStepCount: number;
  readonly isAppendContinuation: boolean;
  readonly isIdleContinuation: boolean;
}

/** Owns the ordered preflight and startup phases for one execution call. */
export class WorkflowStartupPipeline {
  private historyFilePath: string;
  private promotedRunAddress: RunAddress | undefined;
  private worktreeNotice: string | undefined;
  private missingSecretNames: string[] = [];
  private compatibilityDiagnostics: CompatibilityDiagnostic[] = [];
  private runStartView: RunStartView | undefined;
  private readonly lineageRepository = new WorkflowLineageRepository();
  /**
   * Stop-request count when this startup began. One pipeline serves exactly
   * one execution call, so the constructor is that call's start.
   */
  private readonly stopRequestBaseline: number;

  constructor(private readonly port: WorkflowStartupPipelinePort) {
    this.historyFilePath = "";
    this.stopRequestBaseline = port.execution.getStopRequestCount();
  }

  /**
   * Whether the user asked to stop after this startup began, i.e. while it
   * was still preflighting or running worktree setup and nothing had been
   * dispatched. Comparing the authoritative state against STOPPED cannot
   * answer this: continuing a STOPPED run (Continue, or an appended prompt)
   * is still STOPPED until the executor flips it to RUNNING at dispatch, so
   * that check refused every continuation from a stopped run.
   */
  private stopRequestedSinceStart(): boolean {
    return (
      this.port.execution.getStopRequestCount() !== this.stopRequestBaseline
    );
  }

  /**
   * An enabled, still-pending step with no text can never run, so a start,
   * continue or re-run is refused up front, before a run is promoted or
   * anything is written, and names the steps. Thrown (after telling the user)
   * rather than failing the run: nothing started, so the state stays as it was.
   */
  private refuseUnfinishedSteps(): void {
    const message = unfinishedStepsRefusal(
      this.port.queue.getState().steps,
      this.port.queue.getWorkflowFile()?.finalStep
    );
    if (!message) return;
    notifyUserFeedback(
      this.port.userFeedbackSink,
      "error",
      `ctrlyoke: ${message}`
    );
    throw new Error(message);
  }

  async execute(
    modeOverride?: HarnessId,
    continueFromCurrent: boolean = false,
    preinitializedHistoryFilePath: string = "",
    prePromotedFreshStart: boolean = false
  ): Promise<void> {
    const currentPromptFile = this.port.execution.currentPromptFile();
    if (!currentPromptFile) {
      const queueState = this.port.queue.getState();
      Log.debug(
        `[inst:${this.port.id.slice(0, 8)}] executeLoadedPromptFile: currentPromptFile is null — ` +
          `workingFilePath=${queueState.workingFilePath ?? "(none)"}, ` +
          `prompts=${queueState.steps.length}, status=${this.port.execution.getAuthoritativeExecutionState()}`
      );
      notifyUserFeedback(
        this.port.userFeedbackSink,
        "warning",
        "No prompt file loaded. Use 'Change' button to select a file first."
      );
      return;
    }

    this.historyFilePath = preinitializedHistoryFilePath;
    this.promotedRunAddress = undefined;
    this.worktreeNotice = undefined;
    this.missingSecretNames = [];
    this.compatibilityDiagnostics = [];

    const classification = this.classifyContinuation(
      continueFromCurrent,
      currentPromptFile.promptFile
    );
    const { filePath } = currentPromptFile;
    const fileName = path.basename(filePath);

    if (
      !continueFromCurrent &&
      !classification.isAppendContinuation &&
      !classification.isIdleContinuation
    ) {
      const missingAssetDirectories =
        this.port.execution.getMissingAssetDirectories();
      const missingAssetDedupeKey =
        missingAssetDirectories.length > 0
          ? this.port.execution.getMissingAssetDedupeKey(
              missingAssetDirectories
            )
          : undefined;
      this.port.status.resetDedupeState(
        missingAssetDedupeKey ? [missingAssetDedupeKey] : []
      );
    }

    if (
      this.port.queue.getState().childRun &&
      !continueFromCurrent &&
      !classification.isAppendContinuation &&
      !classification.isIdleContinuation &&
      !prePromotedFreshStart
    ) {
      // A published child run is re-run only by its parent step, which
      // publishes a new attempt beside it; restarting it in place would
      // overwrite the attempt its parent recorded.
      throw new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.RERUN);
    }

    this.refuseUnfinishedSteps();

    try {
      Log.info(
        `[executeLoadedPromptFile] ctrlyoke: Executing loaded prompt file: ${filePath}`
      );

      // A window with no folder open has nowhere to keep run state; refuse
      // before anything is written.
      requireWorkspaceRoot(this.port.platform);
      // Resolved once, before any preflight or side effect; the executor and
      // parallel preflight consume this view instead of re-resolving.
      const runStart = RunStartView.resolve(
        this.port.queue.getWorkflowFile(),
        ConfigurationUtils.getDefaultWorktree()
      );
      this.runStartView = runStart;
      await this.preflightSecrets();
      await this.resolveWorktree(
        continueFromCurrent ||
          classification.isAppendContinuation ||
          classification.isIdleContinuation,
        runStart.workflow,
        runStart.defaultWorktree
      );
      if (!(await this.preflightCompatibility(runStart.workflow))) {
        return;
      }
      if (
        !(await this.ensureHarnessReadiness(
          modeOverride,
          fileName,
          runStart.workflow
        ))
      ) {
        return;
      }

      const startup = await this.promoteRunAndInitializeHistory(
        modeOverride,
        continueFromCurrent,
        prePromotedFreshStart,
        classification
      );
      await this.prepareWorktreeAndDispatch(
        modeOverride,
        continueFromCurrent,
        fileName,
        startup
      );
    } catch (error) {
      // Stop kills a running worktree setup, which then throws out of
      // prepareExecutionWorktree as a setup failure. The run is already
      // STOPPED; failing it would turn the user's Stop into an error.
      if (this.stopRequestedSinceStart()) {
        Log.info(
          `[inst:${this.port.id.slice(0, 8)}] Startup ended by stop: ${getErrorMessage(error)}`
        );
        await this.releaseReservationsAfterSetupStop();
        return;
      }
      await this.finalizeFailure(error);
    }
  }

  async startWorkflowExecution(
    integration?: HarnessIntegration,
    historyFilePath: string = this.port.execution.getResolvedHistoryFilePath(),
    workingFilePath?: string,
    targetRunIndices?: Map<string, number>
  ): Promise<void> {
    const lifecycle = this.port.execution.lifecycle;
    const contextPort = this.port.execution.context;
    if (!lifecycle || !contextPort) {
      throw new Error("Workflow startup lifecycle is not configured");
    }
    if (lifecycle.isStartPending()) {
      Log.debug(
        `[inst:${this.port.id.slice(0, 8)}] Workflow start already pending, skipping duplicate start request`
      );
      return;
    }

    lifecycle.beginExecution(historyFilePath);
    const { workflowKey, runRef, lockWorkspaceRoot } =
      lifecycle.getRunIdentity();
    let activeIntegration: HarnessIntegration | undefined;

    try {
      await this.port.worktree.ensureRunnerLock(workingFilePath);
      if (workflowKey && runRef && lockWorkspaceRoot) {
        await lifecycle.acquireExecutionLease(
          workflowKey,
          runRef,
          lockWorkspaceRoot,
          workingFilePath
        );
      }
      if (
        lifecycle.ownsExecutionReservation() &&
        lockWorkspaceRoot &&
        workflowKey
      ) {
        lifecycle.startRunnerLockHeartbeat(lockWorkspaceRoot, workflowKey);
      }

      await lifecycle.restoreRetainedIntegrations();
      activeIntegration =
        integration ?? contextPort.createIntegrationForMode(undefined);
      contextPort.registerTargetIntegration(
        {
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex: this.port.queue.getState().currentIndex,
        },
        activeIntegration
      );

      Log.debug(
        `[inst:${this.port.id.slice(0, 8)}] startWorkflowExecution: historyFilePath="${historyFilePath}"`
      );
      if (!historyFilePath && workflowKey && runRef) {
        Log.error(
          `[inst:${this.port.id.slice(0, 8)}] startWorkflowExecution: no history file for promoted run ` +
            `${workflowKey}/${runRef} — timeline and manifest writes will be skipped for this execution`
        );
      }

      await lifecycle.executeWorkflow(
        activeIntegration,
        this.buildWorkflowExecutionContext(
          activeIntegration,
          historyFilePath,
          workingFilePath,
          targetRunIndices
        )
      );
    } finally {
      await lifecycle.settleExecution({ historyFilePath, workingFilePath });
    }
  }

  buildWorkflowExecutionContext(
    activeIntegration: HarnessIntegration,
    historyFilePath: string,
    workingFilePath: string | undefined,
    targetRunIndices?: Map<string, number>,
    targetKeyedExecution: boolean = false
  ): WorkflowExecutionContext {
    const contextPort = this.port.execution.context;
    if (!contextPort) {
      throw new Error("Workflow execution context is not configured");
    }
    let currentIntegration = activeIntegration;
    let activeIntegrationKey: string | undefined;
    const {
      getDashboardProvider,
      createIntegrationForMode,
      getSequentialIntegrationKey,
      registerTargetIntegration,
      isTargetInParallelGroup,
      platform,
      isCli,
      ...baseContext
    } = contextPort;
    const self = this;

    return {
      ...baseContext,
      get dashboardProvider() {
        return getDashboardProvider();
      },
      historyFilePath,
      workingFilePath: workingFilePath || undefined,
      mcpToolSkillContext: {
        mcpServerPath: path.join(
          platform.getExtensionPath(),
          "out",
          "mcp-server.js"
        ),
        workspaceRoot: contextPort.executionWorkspace.stateRoot,
        executionRoot: contextPort.executionWorkspace.executionRoot,
        workingFilePath: workingFilePath || undefined,
        ...contextPort.getMcpToolSkillContext(),
      },
      secretRedactor: contextPort.getSecretRedactor(),
      resolvePriorContextItems:
        contextPort.createPriorContextResolver(historyFilePath),
      shouldShowCliCommand: isCli || contextPort.shouldShowCliCommand,
      targetRunIndices,
      targetKeyedExecution,
      getIntegrationForPrompt: (
        prompt: PromptStep,
        resolvedProperties: ResolvedProperties,
        target?: WorkflowAttemptTarget,
        resumeAiSessionId?: string
      ) => {
        const targetIsGrouped = target
          ? isTargetInParallelGroup(target)
          : false;
        if (target && (targetKeyedExecution || targetIsGrouped)) {
          const targetIntegration = createIntegrationForMode(
            resolvedProperties.harness,
            target,
            resolvedProperties
          );
          registerTargetIntegration(target, targetIntegration);
          return targetIntegration;
        }

        const integrationKey = getSequentialIntegrationKey(resolvedProperties);
        const requiresFreshIntegration = !resolvedProperties.resumeSession;
        // The same spawn identity can name several retained conversations; a
        // prompt resuming one the current integration does not hold must be
        // routed to the terminal that does.
        const resumesAnotherConversation =
          resumeAiSessionId !== undefined &&
          !currentIntegration.ownsLiveAiSession(resumeAiSessionId);
        if (
          requiresFreshIntegration ||
          activeIntegrationKey !== integrationKey ||
          resumesAnotherConversation
        ) {
          Log.info(
            `[inst:${self.port.id.slice(0, 8)}] Prompt ${prompt.name || "unnamed"} selecting spawn identity ${resolvedProperties.harness}::${integrationKey.slice(-16)}; retaining incompatible terminals`
          );
          currentIntegration = createIntegrationForMode(
            resolvedProperties.harness,
            undefined,
            resolvedProperties,
            resumeAiSessionId
          );
          activeIntegrationKey = integrationKey;
        }
        if (target) {
          registerTargetIntegration(target, currentIntegration);
        }
        return currentIntegration;
      },
    };
  }

  classifyContinuation(
    continueFromCurrent: boolean,
    promptFile: PromptFile
  ): WorkflowContinuationClassification {
    const prevQueueState = this.port.queue.getState();
    const prevExecutionState =
      this.port.execution.getAuthoritativeExecutionState();
    const prevSettledStepCount =
      prevExecutionState === EXECUTION_STATES.COMPLETED
        ? prevQueueState.currentIndex
        : 0;
    const prevCompletedOrSkippedCount =
      prevExecutionState === EXECUTION_STATES.COMPLETED
        ? this.port.queue.getCompletedOrSkippedCount()
        : 0;
    const filePromptCount = promptFile.steps?.length ?? 0;
    const pendingCount = prevQueueState.results.filter(
      (result) => result.status === STEP_STATUS.PENDING
    ).length;
    const isAppendContinuation =
      !continueFromCurrent &&
      prevCompletedOrSkippedCount > 0 &&
      pendingCount > 0;
    // An idle continuation resumes an existing run that was stopped and then
    // repositioned, so it requires a promoted RunRef to continue into: the
    // branch it selects below reuses that run's history file and explicitly
    // rejects a queue without one. A *draft* also sits IDLE at a nonzero index
    // once its start position has been set, and without this guard it took that
    // branch and threw "Idle continuation requires an explicit promoted run" —
    // the draft must promote first, carrying its start position into run 1.
    const isIdleContinuation =
      !continueFromCurrent &&
      !isAppendContinuation &&
      prevExecutionState === EXECUTION_STATES.IDLE &&
      prevQueueState.currentIndex > 0 &&
      queueRunAddress(prevQueueState) !== undefined;

    Log.debug(
      `[executeLoadedPromptFile] continueFromCurrent=${continueFromCurrent}, ` +
        `prevQueueStatus=${prevExecutionState}, prevSettledStepCount=${prevSettledStepCount}, ` +
        `prevCompletedOrSkippedCount=${prevCompletedOrSkippedCount}, ` +
        `pendingCount=${pendingCount}, filePromptCount=${filePromptCount}, ` +
        `isAppendContinuation=${isAppendContinuation}, isIdleContinuation=${isIdleContinuation}`
    );

    return {
      prevQueueState,
      prevExecutionState,
      prevSettledStepCount,
      isAppendContinuation,
      isIdleContinuation,
    };
  }

  async preflightSecrets(): Promise<void> {
    const workflow = this.port.queue.getWorkflowFile();
    const workspaceRoot = requireWorkspaceRoot(this.port.platform);
    await this.port.approveSecretGrants?.(workflow, workspaceRoot);
    this.missingSecretNames = await preflightWorkflowSecrets(
      workflow,
      this.port.platform,
      workspaceRoot,
      process.env,
      {
        failOnMissing:
          ConfigurationUtils.getContextResolutionFailureMode() ===
          CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      }
    );
  }

  async resolveWorktree(
    isContinuation: boolean = false,
    workflow = this.port.queue.getWorkflowFile(),
    defaultWorktree = ConfigurationUtils.getDefaultWorktree()
  ): Promise<void> {
    if (
      inheritsParentExecutionRoot(
        workflow,
        Boolean(this.port.execution.getInheritedParentExecution?.())
      )
    ) {
      const resolution = await resolveWorktreeForStart(
        false,
        false,
        this.port.platform.getNamedWorkspaceRoots(),
        undefined,
        isContinuation
      );
      this.port.worktree.setResolution(resolution);
      this.worktreeNotice = resolution.notice;
      return;
    }
    const resolution = await resolveWorktreeForStart(
      workflow.worktree,
      defaultWorktree,
      this.port.platform.getNamedWorkspaceRoots(),
      (workflow as WorkingFile)._runtime?.worktree,
      isContinuation
    );
    this.port.worktree.setResolution(resolution);
    this.worktreeNotice = resolution.notice;
  }

  async preflightCompatibility(
    workflow = this.port.queue.getWorkflowFile()
  ): Promise<boolean> {
    const compatibilityView = VarSubstitutor.substituteWorkflowView(
      workflow,
      workflow.vars ?? {},
      "dispatch"
    );
    this.compatibilityDiagnostics =
      await this.port.analyzeWorkflowCompatibility({
        ...compatibilityView,
        steps: compatibilityView.steps ?? this.port.queue.getState().steps,
      });
    const compatibilityErrors = this.compatibilityDiagnostics.filter(
      (diagnostic) =>
        diagnostic.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
    if (compatibilityErrors.length === 0) {
      return true;
    }

    this.port.execution.reportCompatibilityDiagnostics?.(
      this.compatibilityDiagnostics
    );
    Log.error(
      "[executeLoadedPromptFile] ctrlyoke: Compatibility preflight failed:",
      compatibilityErrors.map((diagnostic) => diagnostic.message).join(" ")
    );
    this.port.failRuntime();
    await this.port.queue.commitRuntimeTransition();
    return false;
  }

  async ensureHarnessReadiness(
    modeOverride: HarnessId | undefined,
    fileName: string,
    workflow = this.port.execution.currentPromptFile()?.promptFile
  ): Promise<boolean> {
    const currentPromptFile = this.port.execution.currentPromptFile();
    const preflightHarness = SettingsPropertyResolver.resolveHarnessValue(
      modeOverride,
      workflow?.harness ?? currentPromptFile?.promptFile?.harness
    );
    const detectedIntegration =
      this.port.getDetectorIntegration(preflightHarness);
    let detailedStatus = detectedIntegration.getDetailedStatus();

    if (detailedStatus.initializationStatus === HarnessStatus.Initializing) {
      Log.info(
        `[executeLoadedPromptFile] ctrlyoke: Harness not ready (${detailedStatus.initializationStatus}), waiting for status change…`
      );
      await new Promise<void>((resolve) => {
        let settled = false;
        const settle = () => {
          if (!settled) {
            settled = true;
            subscription.dispose();
            clearTimeout(timer);
            resolve();
          }
        };
        const subscription = detectedIntegration.onDidChangeStatus(settle);
        const timer = setTimeout(settle, 35_000);
      });
      detailedStatus = detectedIntegration.getDetailedStatus();
    }

    if (detailedStatus.initializationStatus === HarnessStatus.Ready) {
      return true;
    }

    const errorMessage = detailedStatus.message || "Harness is unavailable";
    Log.error(
      `[executeLoadedPromptFile] ctrlyoke: Harness not ready: ${errorMessage}`
    );
    const preflightStepCount = this.port.queue.getState().steps.length;
    if (this.port.dashboardSink && preflightStepCount > 0) {
      this.announceExecutionStarted(
        this.port.dashboardSink,
        fileName,
        preflightStepCount
      );
      this.port.dashboardSink.updateCliOutput(0, {
        elapsed: 0,
        errorMessage,
      });
    }
    this.port.failRuntime();
    await this.port.queue.commitRuntimeTransition();
    if (this.historyFilePath) {
      await this.port.history.finalizeRun(
        this.historyFilePath,
        EXECUTION_STATES.ERROR,
        preflightStepCount,
        this.port.queue.getState().totalExecutionTime
      );
    }
    return false;
  }

  async promoteRunAndInitializeHistory(
    modeOverride: HarnessId | undefined,
    continueFromCurrent: boolean,
    prePromotedFreshStart: boolean,
    classification: WorkflowContinuationClassification
  ): Promise<{
    readonly currentQueueState: QueueState;
    readonly totalSteps: number;
    readonly currentStep: QueueState["steps"][number] | undefined;
    readonly executionMode: ExecutionMode | undefined;
    readonly workingFilePath: string;
    readonly isAppendContinuation: boolean;
    readonly isIdleContinuation: boolean;
    readonly prevSettledStepCount: number;
  }> {
    const executionState = this.port.execution.getAuthoritativeExecutionState();
    const isRestartFromBeginning =
      !continueFromCurrent &&
      !classification.isAppendContinuation &&
      (executionState === EXECUTION_STATES.COMPLETED ||
        executionState === EXECUTION_STATES.PAUSED ||
        executionState === EXECUTION_STATES.STOPPED ||
        executionState === EXECUTION_STATES.ERROR);

    this.port.execution.warnBeforeWorkflowStart?.(
      classification.prevQueueState,
      this.port.queue.getWorkflowFile(),
      modeOverride,
      isRestartFromBeginning
    );
    if (isRestartFromBeginning) {
      await this.port.execution.closeRetainedTerminalsForFreshRun();
    }

    if (!continueFromCurrent && !classification.isAppendContinuation) {
      if (isRestartFromBeginning) {
        Log.info(
          `[executeLoadedPromptFile] ctrlyoke: Queue in ${executionState} state, restarting from beginning`
        );
        await this.port.queue.restart();
      }
    } else if (classification.isAppendContinuation) {
      Log.info(
        "[executeLoadedPromptFile] ctrlyoke: Append continuation — skipping restart and preserving settled steps"
      );
      if (executionState === EXECUTION_STATES.IDLE) {
        await this.port.queue.restoreCompletedOrSkippedSteps(
          classification.prevQueueState.results
        );
      }
    } else {
      Log.info(
        "[executeLoadedPromptFile] ctrlyoke: Continuing from current position (append mode), preserving history"
      );
    }

    let currentQueueState = this.port.queue.getState();
    let workingFilePath = currentQueueState.workingFilePath ?? "";
    const workflowKey = currentQueueState.workflowKey;
    // A child run has no lineage of its own (Q1): it is addressed by its
    // path under the root run.
    const runAddress = queueRunAddress(currentQueueState);
    const hasIdentity = workflowKey !== undefined || runAddress !== undefined;
    const freshStart =
      !continueFromCurrent &&
      !classification.isAppendContinuation &&
      !classification.isIdleContinuation &&
      !prePromotedFreshStart;

    if (freshStart && this.port.queue.getPendingChildRunLaunch()) {
      workingFilePath = await this.promoteFreshChildRun();
    } else if (freshStart && workflowKey) {
      workingFilePath = await this.promoteFreshRun(
        workflowKey,
        workingFilePath
      );
    } else if (classification.isAppendContinuation && hasIdentity) {
      if (!runAddress) {
        throw new Error(
          "Append continuation requires an explicit promoted run"
        );
      }
      this.historyFilePath = this.port.history.getHistoryFilePath(runAddress);
      Log.debug(
        `[WorkflowInstance] [APPEND-DEBUG] Reusing explicit history file for append continuation: ${this.historyFilePath}`
      );
      await this.cacheHistoricalStepOutputs(
        classification.prevSettledStepCount
      );
      // Steps appended to a run that already ran its final step continue it
      // exactly as Continue does (`WorkflowInstance`): the final step goes
      // back to the QUEUE phase and the next pass gets a new number. Without
      // this the finished pass's FINAL_STEP phase outlived the restart, so
      // every client loading the run mid-step drew no running row (see
      // `isStepExecuting`), the executing step was left editable, and the
      // drained queue re-ran the finished pass under its old number.
      await this.prepareFinalStepContinuation(this.historyFilePath);
    } else if (continueFromCurrent && hasIdentity) {
      if (!runAddress) {
        throw new Error("Continuation requires an explicit promoted run");
      }
      this.historyFilePath =
        this.historyFilePath ||
        this.port.history.getHistoryFilePath(runAddress);
      Log.debug(
        `[WorkflowInstance] [APPEND-DEBUG] Manual resume: Reusing existing history file: ${this.historyFilePath}`
      );
    } else if (classification.isIdleContinuation && hasIdentity) {
      if (!runAddress) {
        throw new Error("Idle continuation requires an explicit promoted run");
      }
      this.historyFilePath = this.port.history.getHistoryFilePath(runAddress);
      Log.debug(
        `[WorkflowInstance] [APPEND-DEBUG] Idle continuation (stop+skip): Reusing existing history file: ${this.historyFilePath}`
      );
    }

    await this.port.onPrepared?.();
    await this.port.worktree.ensureRunnerLock(workingFilePath);
    const lifecycle = this.port.execution.lifecycle;
    if (lifecycle) {
      const { workflowKey, lockWorkspaceRoot } = lifecycle.getRunIdentity();
      if (
        lifecycle.ownsExecutionReservation() &&
        lockWorkspaceRoot &&
        workflowKey
      ) {
        lifecycle.startRunnerLockHeartbeat(lockWorkspaceRoot, workflowKey);
      }
    }

    // Publication may adopt a newer joined definition from the root wrapper.
    currentQueueState = this.port.queue.getState();
    const totalSteps = currentQueueState.steps.length;
    const currentStep = currentQueueState.steps[currentQueueState.currentIndex];
    const executionMode = currentStep
      ? this.resolveAnnouncedExecutionMode(currentStep)
      : undefined;
    return {
      currentQueueState,
      totalSteps,
      currentStep,
      executionMode,
      workingFilePath,
      isAppendContinuation: classification.isAppendContinuation,
      isIdleContinuation: classification.isIdleContinuation,
      prevSettledStepCount: classification.prevSettledStepCount,
    };
  }

  /**
   * The first step's execution mode for the start announcement, substituted
   * the way dispatch substitutes it. A value that fails its policy is not
   * announced; dispatch reports the failure.
   */
  private resolveAnnouncedExecutionMode(
    step: QueueState["steps"][number]
  ): ExecutionMode | undefined {
    if (!isExecutionStep(step)) return undefined;
    const workflow = this.port.queue.getWorkflowFile();
    const vars = this.runStartView?.vars ?? workflow.vars ?? {};
    const stepIndex = this.port.queue.getState().currentIndex;
    try {
      return VarSubstitutor.applyToResolvedProperties(
        {
          executionMode: SettingsPropertyResolver.resolveExecutionMode(
            VarSubstitutor.substituteStepView(
              step,
              vars,
              "dispatch",
              stepIndex
            ),
            workflow,
            { hostCanProvidePty: this.port.hostCanProvidePty }
          ),
        },
        vars
      ).executionMode;
    } catch {
      return undefined;
    }
  }

  async prepareWorktreeAndDispatch(
    modeOverride: HarnessId | undefined,
    continueFromCurrent: boolean,
    fileName: string,
    startup: {
      readonly currentQueueState: QueueState;
      readonly totalSteps: number;
      readonly currentStep: QueueState["steps"][number] | undefined;
      readonly executionMode: ExecutionMode | undefined;
      readonly workingFilePath: string;
      readonly isAppendContinuation: boolean;
      readonly isIdleContinuation: boolean;
      readonly prevSettledStepCount: number;
    }
  ): Promise<void> {
    if (
      this.port.dashboardSink &&
      startup.totalSteps > 0 &&
      !continueFromCurrent &&
      !startup.isAppendContinuation &&
      !startup.isIdleContinuation
    ) {
      // A fresh start normally begins at step 0, and the client resets every
      // step to pending on that message. A draft whose start position was moved
      // before its first run is the exception: it promotes with its prefix
      // already marked skipped, so the reset has to stop at the start index or
      // the dashboard silently repaints those steps as pending for the whole
      // run — `preserveStepCount` is exactly that boundary.
      const skippedPrefix = startup.currentQueueState.currentIndex;
      Log.debug(
        `[executeLoadedPromptFile] Sending EXECUTION_STARTED fresh start, totalSteps=${startup.totalSteps}, skippedPrefix=${skippedPrefix}`
      );
      this.port.execution.clearOutputBuffers();
      this.announceExecutionStarted(
        this.port.dashboardSink,
        fileName,
        startup.totalSteps,
        skippedPrefix > 0 ? true : undefined,
        skippedPrefix > 0 ? skippedPrefix : undefined,
        undefined,
        startup.executionMode
      );
    }

    // A continuation's settled-step boundary; undefined for a fresh start.
    const continuationPreserveStepCount =
      continueFromCurrent || startup.isIdleContinuation
        ? startup.currentQueueState.currentIndex
        : startup.isAppendContinuation
          ? startup.prevSettledStepCount
          : undefined;
    const announceContinuation = (reusesRunningTerminal: boolean) => {
      if (
        !this.port.dashboardSink ||
        startup.totalSteps === 0 ||
        continuationPreserveStepCount === undefined
      ) {
        return;
      }
      Log.debug(
        `[executeLoadedPromptFile] Sending EXECUTION_STARTED isContinuation=true, preserveStepCount=${continuationPreserveStepCount}, totalSteps=${startup.totalSteps}, reusesRunningTerminal=${reusesRunningTerminal}`
      );
      this.announceExecutionStarted(
        this.port.dashboardSink,
        fileName,
        startup.totalSteps,
        true,
        continuationPreserveStepCount,
        reusesRunningTerminal ? true : undefined,
        startup.executionMode
      );
    };

    // Without these checks a stop during startup is silently undone: the
    // executor's startExecution() turns STOPPED back into RUNNING and the
    // step the user just stopped runs anyway once setup finishes.
    if (this.stopRequestedSinceStart()) {
      await this.releaseReservationsAfterSetupStop();
      return;
    }

    // Announce the run and make it RUNNING *before* worktree setup, so the
    // click visibly took effect and the header offers Stop for the whole
    // setup. RUNNING is also what registers a parked (retired) instance as
    // the executing one, which is how Stop/Pause resolve it by address. The
    // executor's own startExecution() is then a no-op. Whether a
    // continuation reuses a live terminal is only known once the
    // integration exists (after setup); see the re-announce below.
    announceContinuation(false);
    const runtime = this.port.queue.getRuntimeStateMachine();
    if (runtime.startExecution()) {
      await this.port.queue.commitRuntimeTransition();
    }
    this.port.execution.onExecutionCycleStarted?.();

    await this.port.execution.prepareExecutionWorktree(this.historyFilePath);
    if (this.stopRequestedSinceStart()) {
      await this.releaseReservationsAfterSetupStop();
      return;
    }
    // Paused during setup: no step has started, so the pause takes effect at
    // this boundary. The run keeps its lock and worktree like any paused run
    // and Resume dispatches through the paused-run resume path.
    if (runtime.status === EXECUTION_STATES.PAUSING) {
      runtime.confirmPaused();
      await this.port.queue.commitRuntimeTransition();
      Log.info(
        `[inst:${this.port.id.slice(0, 8)}] Paused during startup setup; the current step stays pending`
      );
      return;
    }
    const integration =
      this.port.execution.createIntegrationForMode(modeOverride);

    // Terminal reuse keeps the existing PTY, which the client only resumes
    // when told. A reused terminal means the worktree was already provisioned,
    // so no setup output was published for this re-announce to disturb.
    if (integration.canReuseRunningTerminal()) {
      announceContinuation(true);
    }

    this.port.execution.reportCompatibilityDiagnostics?.(
      this.compatibilityDiagnostics
    );
    this.port.execution.reportMissingAssetWarning(
      this.port.execution.getMissingAssetDirectories()
    );

    if (this.missingSecretNames.length > 0) {
      const missingSecretNotice = `Context resolution warning: declared secrets are not available: ${this.missingSecretNames.join(
        ", "
      )}.`;
      this.port.status.report(
        {
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex: startup.currentQueueState.currentIndex,
        },
        missingSecretNotice,
        STATUS_MESSAGE_SEVERITY.WARNING,
        { timestampMs: Date.now() }
      );
    }

    if (this.worktreeNotice && this.historyFilePath) {
      await this.port.queue.updateWorktreeNotice(this.worktreeNotice);
      this.port.status.report(
        {
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex: startup.currentQueueState.currentIndex,
        },
        this.worktreeNotice,
        STATUS_MESSAGE_SEVERITY.WARNING,
        { timestampMs: Date.now() }
      );
    }

    if (startup.totalSteps > 0) {
      integration.setWorkflowProgress(
        startup.currentQueueState.currentIndex + 1,
        startup.totalSteps
      );
    }
    const targetRunIndices = this.port.execution.computeTargetRunIndices
      ? await this.port.execution.computeTargetRunIndices(
          this.historyFilePath,
          continueFromCurrent ||
            startup.isAppendContinuation ||
            startup.isIdleContinuation
        )
      : await this.computeTargetRunIndices(
          this.historyFilePath,
          continueFromCurrent ||
            startup.isAppendContinuation ||
            startup.isIdleContinuation
        );
    Log.debug(
      `[WorkflowInstance] [APPEND-DEBUG] Starting workflow execution with historyFilePath: "${this.historyFilePath}" (empty=${!this.historyFilePath})`
    );
    if (this.runStartView)
      this.port.execution.setRunStartView?.(this.runStartView);
    await this.port.execution.startWorkflowExecution(
      integration,
      this.historyFilePath,
      startup.workingFilePath || undefined,
      targetRunIndices
    );
  }

  async computeTargetRunIndices(
    historyFilePath: string,
    isContinuation: boolean
  ): Promise<Map<string, number>> {
    if (!historyFilePath || !isContinuation) {
      return new Map();
    }
    const rerunTargets: OutputExecutionTarget[] = [];
    const state = this.port.queue.getState();
    for (
      let stepIndex = state.currentIndex;
      stepIndex < state.steps.length;
      stepIndex++
    ) {
      rerunTargets.push({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex });
    }
    const finalStepRuntime = this.port.queue.getFinalStepRuntime();
    if (
      finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP &&
      !this.port.queue.hasNext()
    ) {
      rerunTargets.push({
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: finalStepRuntime.loopCount,
      });
    }
    if (rerunTargets.length === 0) {
      return new Map();
    }
    return this.port.history.findNextRunIndexByTarget(
      historyFilePath,
      new Set(
        rerunTargets.map((target) => this.getExecutionTargetRunKey(target))
      )
    );
  }

  async prepareFinalStepContinuation(historyFilePath: string): Promise<void> {
    const runtime = this.port.queue.getFinalStepRuntime();
    if (
      !runtime ||
      runtime.phase !== FINAL_STEP_PHASES.FINAL_STEP ||
      (runtime.status !== STEP_STATUS.COMPLETED &&
        runtime.status !== STEP_STATUS.SKIPPED)
    ) {
      return;
    }
    const history = await this.port.history.loadHistory(historyFilePath);
    let maxLoopIndex = runtime.loopCount;
    for (const entry of history.orderedEntries) {
      if (
        entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
        entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
      ) {
        maxLoopIndex = Math.max(maxLoopIndex, entry.target.loopIndex);
      }
    }
    await this.port.queue.prepareFinalStepContinuation(maxLoopIndex + 1);
    this.port.execution.syncCurrentPromptFileFromQueue();
  }

  warnBeforeWorkflowStart(
    queueState: QueueState,
    workflow: PromptFile,
    modeOverride: HarnessId | undefined,
    restartFromBeginning: boolean
  ): void {
    const settings = ConfigurationUtils.getHarnessUsageSettings();
    if (!settings.enabled || !this.port.getHarnessUsageSnapshots) {
      return;
    }
    const startIndex = restartFromBeginning ? 0 : queueState.currentIndex;
    const queuedAttempts = queueState.steps
      .slice(startIndex)
      .filter((step, offset): step is PromptStep => {
        if (step.enabled === false || !isPromptStep(step)) return false;
        const absoluteIndex = startIndex + offset;
        if (restartFromBeginning) return true;
        const status = queueState.results[absoluteIndex]?.status;
        return (
          status !== STEP_STATUS.COMPLETED &&
          status !== STEP_STATUS.CANCELLED &&
          status !== STEP_STATUS.FAILED &&
          status !== STEP_STATUS.SKIPPED
        );
      })
      .map((step) => ({
        harnessId: SettingsPropertyResolver.resolveHarnessValue(
          step.harness,
          modeOverride ?? workflow.harness
        ),
      }));
    const finalStepRuntime = this.port.queue.getFinalStepRuntime();
    const finalStep = workflow.finalStep;
    const finalStepStillQueued =
      finalStep !== undefined &&
      finalStep.enabled !== false &&
      isPromptStep(finalStep) &&
      (restartFromBeginning ||
        !finalStepRuntime ||
        finalStepRuntime.phase === FINAL_STEP_PHASES.QUEUE ||
        (finalStepRuntime.status !== STEP_STATUS.COMPLETED &&
          finalStepRuntime.status !== STEP_STATUS.SKIPPED));
    if (finalStepStillQueued && finalStep) {
      queuedAttempts.push({
        harnessId: SettingsPropertyResolver.resolveHarnessValue(
          finalStep.harness,
          modeOverride ?? workflow.harness
        ),
      });
    }
    const warning = buildUsageSelectionWarning({
      usageTrackingEnabled: settings.enabled,
      queuedAttempts,
      snapshots: this.port.getHarnessUsageSnapshots(),
      warningPercentUsed: settings.warningPercentUsed,
    });
    if (warning) {
      notifyUserFeedback(
        this.port.userFeedbackSink,
        "warning",
        warning.message
      );
    }
  }

  async describeExecutionFailure(error: unknown): Promise<string> {
    if (error instanceof ExecutionLeaseConflictError) {
      return this.describeLeaseConflict(error);
    }
    return getErrorMessage(error);
  }

  async describeLeaseConflict(
    error: ExecutionLeaseConflictError
  ): Promise<string> {
    const owner = error.conflict.lease;
    const ageSeconds = Math.max(0, Math.floor(error.conflict.ageMs / 1000));
    const ageLabel =
      ageSeconds < 60 ? `${ageSeconds}s` : `${Math.floor(ageSeconds / 60)}m`;
    const ownerDescriptor = await this.lineageRepository
      .tryReadDescriptor(owner.stateRoot, owner.workflowKey as WorkflowKey)
      .catch(() => undefined);
    const ownerName =
      ownerDescriptor?.workflowName?.trim() || owner.workflowKey;
    const config = this.port.worktree.getResolution().config;
    const target =
      config?.mode === WORKTREE_MODES.NAMED
        ? `named worktree "${config.branch}"`
        : owner.mode === "exclusive-worktree"
          ? "this worktree"
          : "this execution directory";
    return (
      `Can't start — "${ownerName}" is still holding the lease on ${target} ` +
      `(started ${ageLabel} ago). Close its live harness session or wait ` +
      `for it to finish, then run this workflow again.`
    );
  }

  /**
   * Send EXECUTION_STARTED. On a fresh start (not a continuation, not reusing
   * a live terminal) every client drops the workflow's AI terminal tabs, so
   * the extension forgets them too — otherwise a client that reconnects later
   * would have the previous run's terminals replayed back to it.
   */
  private announceExecutionStarted(
    sink: IDashboardSink,
    fileName: string,
    totalSteps: number,
    isContinuation?: boolean,
    preserveStepCount?: number,
    reusesRunningTerminal?: boolean,
    executionMode?: ExecutionMode
  ): void {
    if (!isContinuation && !reusesRunningTerminal) {
      getPtyProcessManager()?.forgetWorkflowTabs(
        this.port.id,
        SESSION_KINDS.AI_CLI
      );
    }
    sink.updateExecutionStarted(
      this.port.id,
      fileName,
      totalSteps,
      isContinuation,
      preserveStepCount,
      reusesRunningTerminal,
      executionMode
    );
  }

  /**
   * Publish a loaded child run launch as the next attempt under its parent
   * run. Its timeline is written in the staging directory before the publish,
   * so there is nothing to initialize here, and no lineage to prune.
   */
  private async promoteFreshChildRun(): Promise<string> {
    const runWorkspaceRoot =
      this.port.workspaceFolderPath ?? requireWorkspaceRoot(this.port.platform);
    const promoted = await this.port.queue.promoteChildRun(
      runWorkspaceRoot,
      Date.now(),
      this.port.execution.getLaunchContext?.()
    );
    this.promotedRunAddress = promoted.address;
    this.port.execution.syncCurrentPromptFileFromQueue(
      promoted.workingFilePath
    );
    this.historyFilePath = this.port.history.getHistoryFilePath(
      promoted.address
    );
    return promoted.workingFilePath;
  }

  private async promoteFreshRun(
    workflowKey: WorkflowKey,
    workingFilePath: string
  ): Promise<string> {
    const runWorkspaceRoot =
      this.port.workspaceFolderPath ?? requireWorkspaceRoot(this.port.platform);
    const startedAt = Date.now();
    const promoted = await this.port.queue.promoteToNewRun(
      runWorkspaceRoot,
      startedAt,
      this.port.execution.getLaunchContext?.(),
      this.port.execution.takeReservedRunRef?.()
    );
    if (!promoted) return workingFilePath;

    this.promotedRunAddress = { workflowKey, runRef: promoted.runRef };
    this.port.execution.syncCurrentPromptFileFromQueue(
      promoted.workingFilePath
    );
    this.port.execution.setExecutionRunRef(promoted.runRef);
    const historyInit = await this.port.history.initializeRunAt(
      workflowKey,
      promoted.runRef,
      promoted.runDir,
      promoted.runId,
      startedAt,
      [],
      this.port.execution.getDefinitionRevisionContext().definition,
      this.port.execution.getLaunchContext?.()
    );
    if (!historyInit.filePath) {
      throw new Error(
        `Failed to initialize timeline for promoted run ${workflowKey}/${promoted.runRef}`
      );
    }
    this.historyFilePath = this.port.history.getHistoryFilePath(
      workflowKey,
      promoted.runRef
    );
    return promoted.workingFilePath;
  }

  private getExecutionTargetRunKey(
    target: OutputExecutionTarget
  ): OutputTargetKey {
    return outputTargetKey(target);
  }

  private async cacheHistoricalStepOutputs(
    prevSettledStepCount: number
  ): Promise<void> {
    if (!this.historyFilePath) return;
    try {
      const history = await this.port.history.loadHistory(this.historyFilePath);
      const cliEntriesByStep = new Map<
        number,
        Array<ReplayableAttemptOutput & { attemptIndex: number }>
      >();
      for (const entry of history.orderedEntries) {
        if (
          entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
          entry.target.kind === FINAL_STEP_PHASES.QUEUE
        ) {
          const stepIndex = entry.target.stepIndex;
          const entries = cliEntriesByStep.get(stepIndex) ?? [];
          entries.push({
            output: entry.cliOutput,
            prompt: entry.prompt,
            attemptIndex: entry.attemptIndex,
          });
          cliEntriesByStep.set(stepIndex, entries);
        }
      }
      for (let i = 0; i < prevSettledStepCount; i++) {
        const entries = cliEntriesByStep.get(i);
        if (!entries || entries.length === 0) continue;
        const maxAttemptIndex = Math.max(
          ...entries.map((entry) => entry.attemptIndex)
        );
        this.port.execution.cacheHistoricalStepOutput?.(
          i,
          entries.map(({ output, prompt }) => ({ output, prompt })),
          maxAttemptIndex > 0
            ? { currentRetry: maxAttemptIndex, maxRetries: maxAttemptIndex }
            : undefined
        );
      }
      Log.debug(
        `[inst:${this.port.id.slice(0, 8)}] Cached ${this.port.execution.getStepBufferSize?.() ?? 0} historical step(s) for replay on workflow switch`
      );
    } catch (error) {
      Log.warn(
        `[inst:${this.port.id.slice(0, 8)}] Failed to cache historical step outputs for replay: ${error}`
      );
    }
  }

  public finalizeFailedStepBeforeStatusFlip(
    failureMessage: string
  ): number | undefined {
    const failedStepIndex =
      this.port.queue.finalizeFailedInFlightPrompt(failureMessage);
    if (failedStepIndex !== undefined) {
      this.port.dashboardSink?.updateStepStatus(failedStepIndex, {
        state: STEP_STATUS.FAILED,
        message: failureMessage,
      });
    }
    return failedStepIndex;
  }

  public async settleProvisionedWorktreeAfterEarlyFailure(): Promise<void> {
    if (
      this.port.execution.startPending?.() ||
      this.port.worktree.getActiveWorktree()?.mode !== WORKTREE_MODES.MANAGED
    ) {
      return;
    }
    const worktree = this.port.worktree.getActiveWorktree();
    if (!worktree) return;
    this.port.worktree.manager.releaseRuntimeTrust(worktree);
    await this.port.worktree
      .settleManagedWorktree(worktree, { artifactsClean: true })
      .catch((settlementError) =>
        Log.error(
          `[inst:${this.port.id.slice(0, 8)}] Failed to settle managed worktree after early execution error:`,
          settlementError
        )
      );
    this.port.worktree.clearExecutionLease();
    this.port.worktree.clearActiveWorktree();
  }

  public async releaseLineageLockAfterEarlyFailure(): Promise<void> {
    if (this.port.execution.startPending?.()) return;
    await this.port.worktree
      .releaseRunnerLock()
      .catch((lockError) =>
        Log.warn(
          "[executeLoadedPromptFile] Failed to release runner lock after setup failure:",
          lockError
        )
      );
  }

  private async releaseReservationsAfterSetupStop(): Promise<void> {
    const worktree = this.port.worktree.getActiveWorktree();
    if (worktree) {
      this.port.worktree.manager.releaseRuntimeTrust(worktree);
      if (worktree.mode === WORKTREE_MODES.MANAGED) {
        await this.port.worktree
          .settleManagedWorktree(
            worktree,
            { artifactsClean: true },
            { merge: false }
          )
          .catch((error) =>
            Log.warn(
              `[inst:${this.port.id.slice(0, 8)}] Failed to settle worktree after stop during setup:`,
              error
            )
          );
      } else {
        await this.port.worktree
          .getExecutionLease()
          ?.release()
          .catch((error) =>
            Log.warn(
              `[inst:${this.port.id.slice(0, 8)}] Failed to release worktree lease after stop during setup:`,
              error
            )
          );
      }
      this.port.worktree.clearExecutionLease();
      this.port.worktree.clearActiveWorktree();
    }
    await this.port.worktree
      .releaseRunnerLock()
      .catch((error) =>
        Log.warn(
          `[inst:${this.port.id.slice(0, 8)}] Failed to release runner lock after stop during setup:`,
          error
        )
      );
  }

  public async finalizePromotedRunAfterEarlyFailure(): Promise<string> {
    const runToFinalize =
      this.historyFilePath ||
      (this.promotedRunAddress
        ? this.port.history.getHistoryFilePath(this.promotedRunAddress)
        : "");
    if (!runToFinalize) return "";
    await this.port.history
      .finalizeRun(
        runToFinalize,
        EXECUTION_STATES.ERROR,
        this.port.queue.getProgress().total,
        this.port.queue.getState().totalExecutionTime
      )
      .catch((err) =>
        Log.warn(
          "[executeLoadedPromptFile] Failed to finalize history run on early error:",
          err
        )
      );
    return runToFinalize;
  }

  private async finalizeFailure(error: unknown): Promise<void> {
    const failureMessage = getErrorMessage(error);
    // The executor already failed the step and advanced past it; finalizing
    // the "in-flight" step here would fail the next, never-started one too.
    const failureTarget: WorkflowAttemptTarget =
      error instanceof RecordedTargetFailureError
        ? error.target
        : {
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex:
              this.finalizeFailedStepBeforeStatusFlip(failureMessage) ??
              this.port.queue.getState().currentIndex,
          };
    const cause =
      error instanceof RecordedTargetFailureError ? error.cause : error;
    this.port.failRuntime();
    await this.port.queue.commitRuntimeTransition();
    await this.settleProvisionedWorktreeAfterEarlyFailure();
    await this.releaseLineageLockAfterEarlyFailure();
    const runToFinalize = await this.finalizePromotedRunAfterEarlyFailure();
    await this.notifyExecutionFailure(failureTarget, cause, runToFinalize);
  }

  /**
   * Fail a paused run whose resume setup (runner lock, worktree, execution
   * workspace) threw after the runtime had already flipped PAUSED → RUNNING.
   * Without this the run stays RUNNING with nothing dispatched — a hang only
   * Stop clears. ERROR is the same state a failed start lands in, so Resume
   * retries the setup once its cause (e.g. an unmounted drive) is fixed.
   * The caller owns releasing whatever the setup acquired; a paused run's
   * worktree is deliberately not settled here.
   */
  public async failResumeSetup(error: unknown): Promise<void> {
    Log.debug(
      `[inst:${this.port.id.slice(0, 8)}] Resume setup failed; failing the run`
    );
    this.port.failRuntime();
    await this.port.queue.commitRuntimeTransition();
    await this.notifyExecutionFailure(
      {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: this.port.queue.getState().currentIndex,
      },
      error,
      ""
    );
  }

  private async notifyExecutionFailure(
    failureTarget: WorkflowAttemptTarget,
    cause: unknown,
    runToFinalize: string
  ): Promise<void> {
    const executionFailureMessage = this.port.execution.describeExecutionFailure
      ? await this.port.execution.describeExecutionFailure(cause)
      : await this.describeExecutionFailure(cause);
    notifyUserFeedback(
      this.port.userFeedbackSink,
      "error",
      `ctrlyoke: Execution failed: ${executionFailureMessage}`,
      undefined,
      cause
    );
    const reportExecutionFailure = () =>
      this.port.status.report(
        failureTarget,
        `Execution failed: ${executionFailureMessage}`,
        STATUS_MESSAGE_SEVERITY.ERROR,
        { timestampMs: Date.now() }
      );
    const resolvedHistoryFilePath =
      this.port.execution.getResolvedHistoryFilePath();
    if (runToFinalize && runToFinalize !== resolvedHistoryFilePath) {
      const previousActiveHistoryFilePath =
        this.port.execution.getActiveHistoryFilePath();
      this.port.execution.setActiveHistoryFilePath(runToFinalize);
      reportExecutionFailure();
      this.port.execution.setActiveHistoryFilePath(
        previousActiveHistoryFilePath
      );
    } else {
      reportExecutionFailure();
    }
  }
}
