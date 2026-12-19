import {
  adoptLinkedSteps,
  freezeLinkedStep,
  linkScopeAfterPatch,
} from "../types/StepPresetLinks";
import { reexpandLinkedStepsForPresetChange } from "../types/LinkedStepWrites";
import { extractWorkflowName } from "../utils/WorkflowName";
import { cliVarNamesOf, getWorkflowStepText } from "../types/CtrlYokeTypes";
import { carryResolvedWorkflow } from "./ResolvedWorkflowSnapshot";
import { TypedEmitter } from "../utils/TypedEmitter";
import { isDeepStrictEqual } from "util";
import { isUnlimited } from "../utils/LimitUtils";
import {
  PromptStep,
  PromptFile,
  FinalStepRuntimeState,
  QueueState,
  WorkflowRuntimeState,
  PromptResult,
  ConditionEvaluationSummary,
  WorkflowAttemptTarget,
  StepExecutionOutcome,
  EXECUTION_STATES,
  WorkflowStep,
  isScriptStep,
  isSubWorkflowStep,
  isExecutionStep,
  getExecutionRuntime,
  PromptRuntimeMetadata,
  ActiveParallelGroupRuntime,
  ParallelGroupDefinition,
  WorkflowTokenTotals,
  WorkingFileRuntime,
  type WorkingFileWorktreeRuntimePatch,
  type RunRef,
  type WorkflowKey,
  type WorkflowLineageCreationOptions,
  type StepPreset,
} from "../types/CtrlYokeTypes";
import type { SubWorkflowRuntimeMetadata } from "../types/CtrlYokeTypes";
import { mergePresetsPatch } from "../utils/PresetsPatch";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
} from "../types/PresetsPatch";
import type {
  ChildRunLaunchContext,
  ChildRunAddress,
  ChildRunLaunchTarget,
} from "../types/SubWorkflowTypes";
import {
  ACTIVE_EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PROMPT_TERMINAL_STATUS,
  isTerminalStepStatus,
  PARALLEL_GROUP_ADMISSION,
  STEP_CLAIM_OUTCOMES,
  type ParallelGroupAdmission,
  type PromptTerminalStatus,
  type ExecutionState,
  STEP_STATUS,
  STEP_TYPES,
  stepStatusForCompletedRuntime,
} from "../types/DashboardConstants";

/**
 * Internal state shape: the queue's own topology fields only.
 * Runtime execution fields (status, stopped, startTime, pausedTime, totalPausedDuration)
 * are owned by WorkflowStateMachine and projected onto QueueState by getState().
 */
type InternalQueueState = Omit<QueueState, keyof WorkflowRuntimeState>;
import type { WorkingFile } from "../types/CtrlYokeTypes";
import type { RunSettingsSnapshot } from "../types/RunSettingsSnapshot";
import type {
  RuntimeStepTarget,
  WorkflowWorkingFilePersistence,
} from "../types/WorkflowContextTypes";
import {
  QUEUE_POSITION,
  resolveQueueInsertIndex,
  type QueuePosition,
} from "../types/DashboardConstants";
import {
  PARALLEL_GROUP_INSERT_POSITIONS,
  assertNoParallelSiblingReferences,
  appendParallelGroupMember,
  deleteParallelGroupSteps,
  insertParallelGroupTopology,
  insertParallelGroupSteps,
  normalizeParallelGroupTopology,
  reorderParallelGroupPendingSteps,
  type ParallelGroupTopology,
  type PendingParallelGroupRange,
  promoteStepToParallelGroup,
  replaceParallelGroupStep,
  resolveParallelGroupInsertIndex,
  snapParallelGroupIndex,
} from "./ParallelGroupTopology";
import {
  adoptDiskRootKeys,
  ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION,
} from "./RootDefinitionAdoption";
import { Log } from "../utils/Log";
import {
  isActiveLock,
  lockCovers,
  readWorkflowLockInspection,
} from "../utils/WorkflowLockInspector";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import {
  resolveRetryBudget,
  type RetryPromptSource,
} from "../utils/RetryBudget";

export interface SequentialStepSettlement {
  readonly promotedGroup?: ParallelGroupDefinition;
}

export interface ParallelGroupReconcileResult {
  readonly joined: boolean;
  readonly group?: ParallelGroupDefinition;
}
import { SettingsPropertyResolver } from "../utils/SettingsPropertyResolver";
import { reportPromptCompleted } from "../utils/TelemetryEvents";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { hasRecordedChildRun } from "../utils/ChildRunIdentity";
import { WorkingFileManager } from "./WorkingFileManager";
import { isNewerRunFile } from "../utils/PersistedSchemaGuard";
import type {
  DiskStepMergeOptions,
  IWorkingFileQueueAccess,
  RunDefinitionRejection,
  WorkingFilePropertiesResult,
} from "./WorkingFileManager";
import { WorkflowStateMachine } from "./WorkflowStateMachine";
import { assertUndoRedoPreservesExecutedSteps } from "./UndoRedoStepGuard";
import {
  assertBulkWorkflowStepUpdateAllowed,
  stripStepRuntime,
  stripViewOnlyWorkflowStepFields,
  mergeWorkflowStepUpdate,
} from "./WorkflowStepSanitizer";
import {
  RunContinuationService,
  type RunStepClaimResult,
} from "./orchestration/RunContinuationService";
import {
  assertStartedStepPositionsPreserved,
  assertStepMutable,
  ensureStepIds,
  findStepById,
  findStepIndexById,
  resetStepRuntimeForRewind,
  STEP_MUTATION_ERROR_MESSAGES,
} from "./StepIdentity";
import {
  advanceFinalStepRuntimeForContinuation,
  hasInFlightStep as isStepInFlight,
  hasStarted,
  getProtectedTerminalFailure,
  getCancelledContinuationRewind,
  getTerminalFailureRetry,
  reorderMovesProtectedFailure,
  type ProtectedTerminalFailure,
  type TerminalFailureState,
  terminalFailureMutationMessage,
} from "../utils/StepStatusDerivation";
import { settleInterruptedRun } from "../utils/InterruptedRunSettlement";
import {
  describeShiftedStepReferences,
  describeStepInsertion,
  describeStepRemoval,
  findShiftedStepReferences,
  STEP_REFERENCE_CHANGES,
  withWarning,
} from "./StepReferenceShifts";

function createPendingResult(step: WorkflowStep): PromptResult {
  return {
    prompt: getWorkflowStepText(step),
    status: STEP_STATUS.PENDING,
    timestamp: new Date(),
  };
}

/** Where a parallel-group member landed, plus any shifted-reference warning. */
export interface ParallelGroupMemberInsertion {
  stepIndex: number;
  stepId?: string;
  warning?: string;
}

function resolvePromptRetryBudget(endCondition?: PromptStep["endCondition"]) {
  return resolveRetryBudget(endCondition, {
    maxRetries: ConfigurationUtils.getDefaultMaxRetries(),
    retryPrompt: ConfigurationUtils.getDefaultRetryPrompt(),
    passRetryPrompt: ConfigurationUtils.getDefaultPassRetryPrompt(),
  });
}

export class PromptQueue implements WorkflowWorkingFilePersistence {
  private state: InternalQueueState;
  private workflowFile?: PromptFile; // Store complete workflow file with workflow-level properties
  private workingFileWorkspaceRoot?: string;
  /**
   * A joined child's own timeline revision (design §5.5), adopted from its
   * `run.json` each time its join is read; `undefined` for every other run,
   * whose timeline revision is `definitionRevision`.
   */
  private childTimelineRevision?: number;
  private finalStepRuntime?: FinalStepRuntimeState;
  /** Set between a child run launch's load and its publish (`promoteChildRun`). */
  private pendingChildRunLaunch?: ChildRunLaunchTarget;
  private onStateChanged = new TypedEmitter<QueueState>();
  private readonly workingFileManager: WorkingFileManager;
  private readonly stateMachine: WorkflowStateMachine;
  private readonly runtimeArchive = new Map<string, PromptRuntimeMetadata>();
  private activeParallelGroupRuntime?: ActiveParallelGroupRuntime;
  private readonly onDiskStepsMergedEmitter = new TypedEmitter<
    readonly WorkflowStep[]
  >();
  private readonly onDiskDefinitionRejectedEmitter =
    new TypedEmitter<RunDefinitionRejection>();
  private readonly onDiskRootPropertiesMergedEmitter = new TypedEmitter<
    readonly string[]
  >();

  // Public event for state changes
  public readonly onDidChangeState = this.onStateChanged.event;
  /** Fired with the root keys a disk merge adopted from a newer definition. */
  public readonly onDidMergeDiskRootProperties =
    this.onDiskRootPropertiesMergedEmitter.event;
  /** Fired when a working-file merge discovers new queue members. */
  public readonly onDidMergeDiskSteps = this.onDiskStepsMergedEmitter.event;
  /** Fired when a definition change made outside ctrlyoke was rejected. */
  public readonly onDidRejectDiskDefinition =
    this.onDiskDefinitionRejectedEmitter.event;

  private adoptRootOnConflict = false;
  /**
   * The root keys a disk merge never adopts: a joined child's own locked set
   * (its join is read through `readJoinedChild`), otherwise a running
   * top-level run's.
   */
  private lockedRootKeys: ReadonlySet<string> =
    ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION;

  constructor(stateMachine: WorkflowStateMachine = new WorkflowStateMachine()) {
    this.stateMachine = stateMachine;
    this.state = {
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
    };

    // Create WorkingFileManager with adapter that provides access to queue state
    const queueAccess: IWorkingFileQueueAccess = {
      getWorkingFilePath: () => this.state.workingFilePath,
      getSteps: () => this.state.steps,
      getCurrentIndex: () => this.state.currentIndex,
      getStatus: () => this.stateMachine.status,
      getRuntimeState: () => this.stateMachine.getSnapshot(),
      getTokenTotals: () => this.state.tokenTotals,
      getWorkflowName: () => this.state.workflowName,
      getWorkflowVars: () => this.workflowFile?.vars,
      getCliVarNames: () =>
        this.workflowFile ? cliVarNamesOf(this.workflowFile) : undefined,
      getParallelGroups: () => this.state.parallelGroups,
      getActiveParallelGroupRuntime: () =>
        this.activeParallelGroupRuntime
          ? { ...this.activeParallelGroupRuntime }
          : undefined,
      mergeDiskSteps: (
        diskSteps: WorkflowStep[],
        parallelGroups?: import("../types/CtrlYokeTypes").ParallelGroupDefinition[],
        options?: DiskStepMergeOptions
      ) => this.mergeDiskSteps(diskSteps, parallelGroups, options),
      onDiskStepsMerged: (steps) => this.onDiskStepsMergedEmitter.fire(steps),
      onDiskDefinitionRejected: (rejection) =>
        this.onDiskDefinitionRejectedEmitter.fire(rejection),
      emitStateChange: () => this.emitStateChange(),
      getFinalStepRuntime: () => this.getFinalStepRuntime(),
      getFinalStepExecutionMetadata: () =>
        this.workflowFile?.finalStep?._runtime,
      getPendingRewind: () => this.state.pendingRewind,
      setPendingRewind: (pendingRewind) =>
        this.setPendingRewindFromDisk(pendingRewind),
      adoptDiskRuntime: (workingFile) => this.adoptDiskRuntime(workingFile),
      adoptDiskDefinition: (workingFile) => {
        if (!this.adoptRootOnConflict) return;
        this.workflowFile = {
          ...workingFile,
          steps: [...this.state.steps],
          parallelGroups: this.state.parallelGroups,
          ...this.adoptDiskFinalStepDefinition(workingFile.finalStep),
        };
      },
      updateWorkflowProperty: (key: string, value: unknown) =>
        this.updateWorkflowProperty(key, value),
      getDefinitionRevision: () => this.state.definitionRevision,
      setDefinitionRevision: (revision: number) => {
        this.state.definitionRevision = revision;
      },
      getStateRoot: () => this.workingFileWorkspaceRoot,
      setTimelineRevision: (revision) => {
        this.childTimelineRevision = revision;
      },
      setLockedRootKeys: (keys) => {
        this.lockedRootKeys = keys ?? ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION;
      },
    };
    this.workingFileManager = this.createWorkingFileManager(queueAccess);
  }

  protected createWorkingFileManager(
    access: IWorkingFileQueueAccess
  ): WorkingFileManager {
    return new WorkingFileManager(access);
  }

  /**
   * Extract workflow name from file path
   * Strips ctrlyoke-specific extensions (.ctrlyoke.json, .ctrlyoke.yaml, .ctrlyoke.yml, .prompt.md)
   *
   * @param filePath - Full file path
   * @returns Workflow name without extensions
   *
   * @example
   * PromptQueue.extractWorkflowName("/path/to/my-workflow.ctrlyoke.yaml") // "my-workflow"
   * PromptQueue.extractWorkflowName("C:\\Users\\dev\\feature.ctrlyoke.json") // "feature"
   * PromptQueue.extractWorkflowName("/path/prompt.prompt.md") // "prompt"
   */
  static extractWorkflowName(filePath: string): string {
    return extractWorkflowName(filePath);
  }

  /**
   * Update the workflow name in queue state and persist to working file.
   * Used when the name is derived after the working file is eagerly created
   * (e.g., first prompt text used to name an ephemeral workflow).
   */
  setWorkflowName(name: string): void {
    this.state.workflowName = name;
    this.emitStateChange();
  }

  /**
   * Clear the queue completely (reset to empty state)
   * Used when user clicks "New Workflow" button
   */
  clearQueue(): void {
    this.state = {
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
      // Clear working file path and workflow name
      workingFilePath: undefined,
      workflowName: undefined,
    };
    this.pendingChildRunLaunch = undefined;

    this.workflowFile = undefined; // Clear workflow file reference
    this.finalStepRuntime = undefined;
    this.activeParallelGroupRuntime = undefined;
    this.stateMachine.restore({
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      totalPausedDuration: 0,
    });

    this.emitStateChange();
    Log.info("[PromptQueue] Queue cleared - ready for new workflow");
  }

  public getRuntimeStateMachine(): WorkflowStateMachine {
    return this.stateMachine;
  }

  public async commitRuntimeTransition(
    options: {
      persist?: boolean;
      emitStateChange?: boolean;
      skipMerge?: boolean;
    } = {}
  ): Promise<void> {
    const {
      persist = true,
      emitStateChange = true,
      skipMerge = false,
    } = options;

    if (emitStateChange) {
      this.emitStateChange();
    }

    if (persist) {
      await this.updateWorkingFile(skipMerge);
    }
  }

  /** Return the durable projection for the currently executing parallel group. */
  public getActiveParallelGroupRuntime():
    ActiveParallelGroupRuntime | undefined {
    return this.activeParallelGroupRuntime
      ? { ...this.activeParallelGroupRuntime }
      : undefined;
  }

  /**
   * Persist a parallel group's admission state through the working-file
   * operation queue. Runtime coordination must not mutate queue state outside
   * this serialized read-modify-write path.
   */
  public async setActiveParallelGroupAdmission(
    groupId: string,
    admission: ParallelGroupAdmission
  ): Promise<void> {
    await this.workingFileManager.runInQueue(async () => {
      const next = { groupId, admission };
      if (isDeepStrictEqual(this.activeParallelGroupRuntime, next)) {
        return;
      }
      this.activeParallelGroupRuntime = next;
      this.emitStateChange();
      await this.workingFileManager.updateWorkingFileDirect();
    });
  }

  public markInFlightPromptCancelled(): void {
    const currentIndex = this.state.currentIndex;
    this.state.results.forEach((result, index) => {
      if (
        result.status === STEP_STATUS.SENT ||
        (result.status === STEP_STATUS.PENDING && index === currentIndex)
      ) {
        result.status = STEP_STATUS.CANCELLED;
      }
    });
  }

  public finalizeCancelledPromptAfterStop(): boolean {
    const index = this.state.currentIndex;
    if (!this.state.steps[index]) {
      return false;
    }
    if (
      this.state.parallelGroups.some(
        (group) => index >= group.startIndex && index <= group.endIndex
      )
    ) {
      return false;
    }

    void this.cancelStep(index);
    this.state.currentIndex++;
    this.emitStateChange();
    return true;
  }

  /**
   * Fail the in-flight step and advance past it.
   *
   * Returns the index of the step that was failed, or `undefined` when there
   * was nothing to finalize. Callers must use that index to report the failure
   * to the dashboard: this path bypasses the attempt state machine, so no
   * `WORKFLOW_ATTEMPT_COMMANDS.FAIL` transition fires and nothing else emits a
   * `STEP_STATUS_CHANGED` for it. Advancing `currentIndex` here means the
   * dashboard's `currentStep` points at the *next* step by the time the
   * workflow flips to ERROR, so without that report the webview cannot tell
   * which of the two actually failed and paints the error icon one row low.
   */
  public finalizeFailedInFlightPrompt(error?: string): number | undefined {
    if (!this.hasNext()) {
      return undefined;
    }

    const index = this.state.currentIndex;
    if (!this.canFinalizeStep(index)) {
      return undefined;
    }

    void this.failStep(index, error);
    this.state.currentIndex++;
    this.emitStateChange();
    return index;
  }

  /**
   * Clear only the working file path reference without affecting prompts or other state.
   * Used when the working file has been deleted externally (e.g., removed from history)
   * so that ensureEphemeralWorkingFile() will create a fresh one on the next write.
   */
  clearWorkingFilePath(): void {
    this.state.workingFilePath = undefined;
    this.emitStateChange();
  }

  /** Reattach this queue to its restored working file without replacing state. */
  reattachWorkingFilePath(workingFilePath: string): void {
    this.state.workingFilePath = workingFilePath;
    this.emitStateChange();
  }

  /**
   * Load prompts into the queue
   * @param promptFile Complete workflow file with prompts and workflow-level properties
   * @param workingFilePath Optional path to working file (source of truth)
   */
  loadPrompts(promptFile: PromptFile, workingFilePath?: string): void {
    const topology = normalizeParallelGroupTopology({
      steps: promptFile.steps || [],
      parallelGroups: promptFile.parallelGroups,
    });
    const prompts = ensureStepIds(topology.steps);

    this.state = {
      currentIndex: 0,
      steps: [...prompts],
      parallelGroups: topology.parallelGroups,
      results: prompts.map(createPendingResult),
      completedIndices: new Set<string>(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      workingFilePath,
      workflowName: this.state.workflowName, // Preserve workflow name across reloads
      // Preserve lineage identity across reloads. createWorkingFile() sets these just
      // before loadPrompts() is called (PromptFileLoader.loadParsedPromptFile); without
      // preserving them here, a freshly loaded prompt file's first execution could never
      // satisfy executeLoadedPromptFile's fresh-start guard (`... && workflowKey`) and
      // would silently keep writing to the draft forever instead of promoting a run.
      workflowKey: this.state.workflowKey,
      runRef: this.state.runRef,
      ...(this.state.childRun ? { childRun: this.state.childRun } : {}),
      definitionRevision: this.state.definitionRevision, // Preserve across reloads (restoreFromWorkingFile sets the authoritative value)
      pendingRewind: this.state.pendingRewind,
      tokenTotals: undefined,
    };
    this.activeParallelGroupRuntime = undefined;

    // Store complete workflow file for property resolution
    this.workflowFile = {
      ...promptFile,
      steps: [...prompts],
      parallelGroups: topology.parallelGroups,
    };
    this.finalStepRuntime = undefined;
    this.stateMachine.restore({
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      totalPausedDuration: 0,
    });

    this.emitStateChange();
    Log.info(`[PromptQueue] Loaded ${prompts.length} prompts into queue`);
  }

  /**
   * Load a joined child run's view (`ChildRunStore.readJoined`) into this
   * queue as an in-memory session: steps with their `_runtime`, the current
   * index, results and execution state, so the queue's own guards (undo/redo's
   * executed-step check, in-flight refusals) run against the child's runtime.
   * It reads and writes no file; a session queue has no working file path.
   */
  loadJoinedRun(joined: WorkingFile): void {
    this.loadPrompts(structuredClone(joined));
    this.adoptDiskRuntime(joined);
    this.state.definitionRevision = joined.definitionRevision ?? 1;
  }

  /**
   * Restore queue state from a working file (including runtime state)
   * This is used when resuming a previous session from run storage.
   * @param workingFilePath Path to the working file
   */
  async restoreFromWorkingFile(
    workingFilePath: string,
    preventRunningAutoStart: boolean = false,
    workspaceRoot?: string
  ): Promise<void> {
    try {
      // Read the working file
      const workingFile = await this.readWorkingFile(workingFilePath);

      const runtime = workingFile._runtime;

      const topology = normalizeParallelGroupTopology({
        steps: workingFile.steps ?? [],
        parallelGroups: workingFile.parallelGroups,
      });
      const prompts = ensureStepIds(topology.steps);
      const recoveredIdsAdded = prompts.some(
        (prompt, index) => prompt !== topology.steps[index]
      );

      // Determine execution state
      // When loading a persisted working file for display, NEVER restore as active
      // unless the caller explicitly wants to continue execution. Loading a dashboard
      // view must not start or imply an active VS Code runner after a restart/crash.
      // Force to STOPPED — preserves per-prompt progress so the user can see how far the
      // workflow got and resume from the current prompt. PAUSED is semantically wrong here
      // (it implies the user intentionally paused); STOPPED signals "aborted, position kept".
      let executionState = runtime?.executionState || EXECUTION_STATES.IDLE;
      let forcedToStopped = false;
      const restoreRoot = workspaceRoot ?? this.workingFileWorkspaceRoot;
      const runAddress = restoreRoot
        ? WorkflowPaths.parseRunAddressFromWorkingFile(
            restoreRoot,
            workingFilePath
          )
        : undefined;
      const lockInspection =
        preventRunningAutoStart && runAddress
          ? await readWorkflowLockInspection(
              restoreRoot!,
              runAddress.workflowKey
            )
          : undefined;
      const heldByLiveRunner =
        !!runAddress &&
        !!lockInspection &&
        isActiveLock(lockInspection) &&
        lockCovers(lockInspection.lock, runAddress);
      if (
        preventRunningAutoStart &&
        !heldByLiveRunner &&
        (executionState === EXECUTION_STATES.RUNNING ||
          executionState === EXECUTION_STATES.PAUSING ||
          executionState === EXECUTION_STATES.CANCELLING)
      ) {
        executionState = EXECUTION_STATES.STOPPED;
        forcedToStopped = true;
        // The owner that left this run active is gone, so its in-flight step
        // claim can never be released. Settle it in the same write, or the
        // stopped run refuses every continue with `alreadyClaimed` — and the
        // startup normalization that would have settled it skips a run that
        // is no longer active.
        settleInterruptedRun({ ...workingFile, steps: prompts });
        Log.info(
          "[PromptQueue] Working file load: forced active state to STOPPED to prevent auto-start"
        );
      }
      this.finalStepRuntime = runtime?.finalStep;
      const pendingRewind = runtime?.pendingRewind
        ? {
            ...runtime.pendingRewind,
            fromStepIndex: snapParallelGroupIndex(
              topology,
              runtime.pendingRewind.fromStepIndex
            ),
          }
        : undefined;

      // Build completedIndices from per-prompt runtime (source of truth).
      // A startedAt-only member is still tracked per-step; in particular, a
      // parallel member may be started beyond currentIndex. Fall back to the
      // currentIndex boundary only for genuinely old files with no step runtime.
      const hasPerPromptTracking = prompts.some(
        (p) =>
          p._runtime?.startedAt !== undefined ||
          p._runtime?.completedAt !== undefined
      );

      const completedIndices = new Set<string>();
      if (hasPerPromptTracking) {
        // New format: use per-prompt completedAt
        prompts.forEach((p, i) => {
          if (p._runtime?.completedAt !== undefined) {
            completedIndices.add(String(i));
          }
        });
      } else if (runtime?.currentIndex && runtime.currentIndex > 0) {
        // Old format: treat prompts before currentIndex as completed
        Log.info(
          "[PromptQueue] Old working file format detected: using currentIndex for completion boundary"
        );
        for (let i = 0; i < runtime.currentIndex; i++) {
          completedIndices.add(String(i));
          // Self-heal old files with a terminal marker. Do not invent
          // startedAt here: it means the executor claimed the step, not that
          // runtime metadata was first upgraded.
          if (prompts[i]) {
            prompts[i]._runtime = {
              ...prompts[i]._runtime,
              completedAt: workingFile.startedAt
                ? workingFile.startedAt + 1
                : Date.now(),
            };
          }
        }
      }

      // A child run's file is addressed by its path under the root run; it
      // has no lineage of its own (Q1), so key and ref stay undefined.
      const treeAddress =
        WorkflowPaths.parseTreeWorkingFileAddressFromPath(workingFilePath);
      if (
        treeAddress?.childPath?.length &&
        !(workspaceRoot ?? this.workingFileWorkspaceRoot)
      ) {
        throw new Error("Workspace root is required to restore a child run");
      }
      const address =
        (workspaceRoot ?? this.workingFileWorkspaceRoot)
          ? WorkflowPaths.parseRunAddressFromWorkingFile(
              (workspaceRoot ?? this.workingFileWorkspaceRoot)!,
              workingFilePath
            )
          : undefined;
      const childRun = address?.child ? address : undefined;
      const lineageAddress = childRun ? undefined : treeAddress;
      this.pendingChildRunLaunch = undefined;

      const currentIndex =
        pendingRewind?.fromStepIndex ?? runtime?.currentIndex ?? 0;
      const persistedActiveParallelGroup = runtime?.activeParallelGroup;
      const recoveredActiveParallelGroup =
        !preventRunningAutoStart &&
        executionState === EXECUTION_STATES.RUNNING &&
        persistedActiveParallelGroup
          ? (() => {
              const group = topology.parallelGroups.find(
                (candidate) =>
                  candidate.id === persistedActiveParallelGroup.groupId
              );
              const hasUnsettledMember = group
                ? prompts
                    .slice(group.startIndex, group.endIndex + 1)
                    .some((step) => step._runtime?.completedAt === undefined)
                : false;
              return group &&
                currentIndex >= group.startIndex &&
                currentIndex <= group.endIndex &&
                hasUnsettledMember
                ? {
                    groupId: group.id,
                    admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
                  }
                : undefined;
            })()
          : undefined;
      const activeParallelGroupChanged = !isDeepStrictEqual(
        persistedActiveParallelGroup,
        recoveredActiveParallelGroup
      );
      this.activeParallelGroupRuntime = recoveredActiveParallelGroup;

      // Restore prompts and basic state
      // CRITICAL: Preserve _runtime metadata during load (Phase 4: Per-Prompt Session Management)
      // Each prompt's _runtime contains: harness, model, agent, sessionId, startedAt, completedAt
      this.state = {
        currentIndex,
        steps: prompts.map((prompt) => ({
          ...prompt,
          // Backward compatibility: _runtime is optional, old files won't have it
          // The spread operator preserves _runtime if it exists
        })),
        parallelGroups: topology.parallelGroups,
        results: [],
        completedIndices,
        totalExecutionTime: 0,
        queueExtensions: 0,
        workingFilePath,
        workflowKey: lineageAddress?.workflowKey,
        runRef: lineageAddress?.runRef,
        ...(childRun ? { childRun } : {}),
        definitionRevision: workingFile.definitionRevision ?? 1,
        pendingRewind,
        tokenTotals: runtime?.tokenTotals,
      };

      // Store complete workflow file for property resolution
      this.workflowFile = {
        ...workingFile,
        steps: [...prompts],
        parallelGroups: topology.parallelGroups,
      };
      this.restoreStateMachineFromRuntime(executionState, runtime);

      // Rebuild results array with proper status based on completion state
      this.state.results = prompts.map((prompt, index) => {
        return {
          prompt: getWorkflowStepText(prompt),
          status: this.getResultStatusFromRuntime(
            prompt,
            index,
            this.state.currentIndex
          ),
          timestamp: new Date(),
        };
      });

      this.emitStateChange();

      // Persist forced STOPPED state to disk immediately so subsequent
      // RecentWorkflowCatalog reads see the correct state, not "running".
      if (
        !isNewerRunFile(workingFile) &&
        !heldByLiveRunner &&
        (recoveredIdsAdded || forcedToStopped || activeParallelGroupChanged)
      ) {
        await this.updateWorkingFile(recoveredIdsAdded).catch((err) =>
          Log.warn(
            "[PromptQueue] Working file load: failed to persist STOPPED state to disk:",
            err
          )
        );
      }

      // Log runtime metadata restoration (Phase 4: Session Management)
      const promptsWithRuntime = this.state.steps.filter(
        (p) => p._runtime
      ).length;
      Log.info(
        `[PromptQueue] Restored queue from working file: ${prompts.length} prompts, ` +
          `currentIndex=${this.state.currentIndex}, ` +
          `completed=${this.state.completedIndices.size}, ` +
          `status=${executionState}, ` +
          `_runtime: ${promptsWithRuntime}/${prompts.length} prompts`
      );
    } catch (error) {
      Log.error(
        "[PromptQueue] Failed to restore from working file:",
        error as Error
      );
      throw error;
    }
  }

  /**
   * Restart queue from the beginning
   * Resets index, results, and tracking state while keeping prompts loaded
   * Updates working file to clear completedPrompts array
   */
  async restart(): Promise<void> {
    this.stateMachine.reset();
    this.state.currentIndex = 0;

    // Reset all results to pending
    this.state.results = this.state.steps.map((step) => ({
      prompt: getWorkflowStepText(step),
      status: STEP_STATUS.PENDING,
      timestamp: new Date(),
    }));

    // Reset tracking state
    this.state.completedIndices = new Set<string>();
    this.state.totalExecutionTime = 0;
    this.state.queueExtensions = 0;
    this.finalStepRuntime = undefined;
    this.activeParallelGroupRuntime = undefined;

    // Clear per-prompt _runtime data (sessionId, harness, model, etc.)
    // Stale session IDs from a previous run would cause log discovery and session
    // resumption to find the wrong session when re-running the same workflow.
    this.state.steps = this.state.steps.map(resetStepRuntimeForRewind);
    if (this.workflowFile?.finalStep) {
      this.workflowFile = {
        ...this.workflowFile,
        finalStep: resetStepRuntimeForRewind(this.workflowFile.finalStep),
      };
    }

    this.emitStateChange();
    Log.info("[PromptQueue] Queue restarted from beginning");

    // Update working file immediately to clear completedPrompts array
    // This prevents race condition where MCP appends during first prompt
    // would reload stale completedPrompts from disk
    await this.updateWorkingFile();
  }

  /**
   * Move the start position of a lineage that has never executed.
   *
   * A draft is the pre-execution definition, so its start position is draft
   * state rather than a run: the steps before `toIndex` are marked SKIPPED and
   * `currentIndex` moves to `toIndex`, and the lineage's first execution
   * promotes both into run 1 verbatim (`WorkingFileManager.promoteToNewRun`
   * copies the queue's steps and current index). A promoted run has no business
   * here — it rewinds in place through `beginPendingRewind` instead, which is
   * why this refuses to touch a queue that is bound to a RunRef.
   *
   * Every call rewrites the *whole* step list rather than layering marks onto
   * the previous one, so repositioning is idempotent and fully reversible:
   * `toIndex: 0` clears the prefix and restores a pristine draft. That is what
   * lets a user still choosing a start position change their mind freely —
   * seeding a run per adjustment left one dead run behind on every click.
   *
   * The skip marks are written directly instead of through `skipStep`: nothing
   * has executed, so this must not reach the harness-usage reporter or reset
   * attempt counters the way a genuine mid-run skip does.
   */
  public async setStartPosition(toIndex: number): Promise<void> {
    if (WorkflowPaths.queueRunAddress(this.state) !== undefined) {
      throw new Error(
        "Only a draft's start position can be set in place; a promoted run rewinds instead"
      );
    }
    if (this.isExecutionActive) {
      throw new Error(
        `Cannot set start position while in state ${this.stateMachine.status}`
      );
    }
    if (
      !Number.isInteger(toIndex) ||
      toIndex < 0 ||
      toIndex >= this.state.steps.length
    ) {
      throw new Error(
        "Start position must leave at least one suffix step to run"
      );
    }
    // A parallel group is admitted as a unit, so starting inside one is not a
    // representable position — snap to the group's first member, exactly as a
    // run's rewind boundary does.
    const topology = normalizeParallelGroupTopology({
      steps: this.state.steps,
      parallelGroups: this.state.parallelGroups,
    });
    const boundary = snapParallelGroupIndex(topology, toIndex);
    const markedAt = Date.now();
    this.state.steps = topology.steps.map((step, index) => {
      const cleared = resetStepRuntimeForRewind(step);
      return index < boundary
        ? {
            ...cleared,
            _runtime: {
              ...cleared._runtime,
              startedAt: markedAt,
              completedAt: markedAt,
              terminalStatus: PROMPT_TERMINAL_STATUS.SKIPPED,
            },
          }
        : cleared;
    });
    this.state.parallelGroups = topology.parallelGroups;
    this.state.currentIndex = boundary;
    this.state.completedIndices = new Set<string>(
      Array.from({ length: boundary }, (_, index) => String(index))
    );
    this.state.results = this.state.steps.map((step, index) => ({
      prompt: getWorkflowStepText(step),
      status: this.getResultStatusFromRuntime(step, index, boundary),
      timestamp: new Date(),
    }));
    if (this.workflowFile) {
      this.workflowFile = {
        ...this.workflowFile,
        steps: [...this.state.steps],
        parallelGroups: this.state.parallelGroups,
      };
    }

    this.emitStateChange();
    Log.info(`[PromptQueue] Draft start position set to step ${boundary}`);

    // skipMerge: this rewrites every step's runtime deliberately, so a disk
    // merge would only risk reviving the marks it just cleared.
    await this.updateWorkingFile(true);
  }

  /** Restore the settled prefix of an append continuation without erasing skips. */
  async restoreCompletedOrSkippedSteps(
    previousResults: QueueState["results"]
  ): Promise<void> {
    const limit = Math.min(previousResults.length, this.state.steps.length);
    let restoredCount = 0;
    while (restoredCount < limit) {
      const status = previousResults[restoredCount].status;
      if (status !== STEP_STATUS.COMPLETED && status !== STEP_STATUS.SKIPPED) {
        break;
      }
      this.state.results[restoredCount].status = status;
      restoredCount++;
    }
    this.state.currentIndex = restoredCount;
    this.emitStateChange();
    Log.info(
      `[PromptQueue] Restored ${restoredCount} completed or skipped step(s) for append continuation`
    );
  }

  /**
   * Get current queue state
   */
  getState(): QueueState {
    return {
      ...this.state,
      totalExecutionTime: this.stateMachine.getActiveExecutionTime(),
      ...this.stateMachine.getSnapshot(),
    };
  }

  /** Accept the latest aggregate projected by OutputHistoryManager. */
  public setTokenTotals(tokenTotals: WorkflowTokenTotals | undefined): void {
    this.state.tokenTotals = tokenTotals;
    this.emitStateChange();
  }

  /** Record the latest pre-condition evaluation for a queue step. */
  public recordPreConditionSummary(
    stepIndex: number,
    summary: ConditionEvaluationSummary
  ): void {
    const result = this.state.results[stepIndex];
    if (!result) {
      return;
    }
    result.preCondition = { ...summary };
  }

  /** Record the latest end-condition evaluation for a queue step. */
  public recordEndConditionSummary(
    stepIndex: number,
    summary: ConditionEvaluationSummary
  ): void {
    const result = this.state.results[stepIndex];
    if (!result) {
      return;
    }
    result.endCondition = { ...summary };
    result.endConditionResult = summary.passed;
    result.scriptOutput = summary.stdout;
  }

  /** Record the latest pre-condition evaluation for the active final-step pass. */
  public recordFinalStepPreConditionSummary(
    summary: ConditionEvaluationSummary
  ): void {
    this.finalStepRuntime = {
      ...(this.finalStepRuntime ?? {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: 0,
      }),
      preCondition: { ...summary },
    };
  }

  /** Record the latest end-condition evaluation for the active final-step pass. */
  public recordFinalStepEndConditionSummary(
    summary: ConditionEvaluationSummary
  ): void {
    this.finalStepRuntime = {
      ...(this.finalStepRuntime ?? {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: 0,
      }),
      endCondition: { ...summary },
    };
  }

  /** Read the latest pre-condition evaluation for a workflow attempt target. */
  public getPreConditionSummary(
    target: WorkflowAttemptTarget
  ): ConditionEvaluationSummary | undefined {
    const summary =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? this.state.results[target.stepIndex]?.preCondition
        : this.finalStepRuntime?.preCondition;
    return summary ? { ...summary } : undefined;
  }

  /** Read the latest end-condition evaluation for a workflow attempt target. */
  public getEndConditionSummary(
    target: WorkflowAttemptTarget
  ): ConditionEvaluationSummary | undefined {
    const summary =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? this.state.results[target.stepIndex]?.endCondition
        : this.finalStepRuntime?.endCondition;
    return summary ? { ...summary } : undefined;
  }

  /**
   * Check if queue has more prompts to execute
   */
  hasNext(): boolean {
    return this.state.currentIndex < this.state.steps.length;
  }

  /**
   * Rewind a settled ERROR run to its terminal queue failure for continuation.
   * A failed parallel group rewinds to the group's start and resets every
   * member that did not succeed; the members that did keep their settlement,
   * so the executor re-enters the group and dispatches only the reset ones.
   */
  public async rewindTerminalFailureForContinuation(): Promise<boolean> {
    return this.rewindTerminalFailure(this.stateMachine.status);
  }

  /**
   * The same rewind for a run about to pause on a usage-limit failure
   * (`--wait-for-quota`): the failed step is still committed as the terminal
   * failure but the run is not `ERROR`, so the plan is read as if it were.
   * Resuming the pause then re-runs exactly what `continue` would.
   */
  public async rewindTerminalFailureForQuotaPause(): Promise<boolean> {
    return this.rewindTerminalFailure(EXECUTION_STATES.ERROR);
  }

  private async rewindTerminalFailure(
    executionState: ExecutionState
  ): Promise<boolean> {
    const retry = getTerminalFailureRetry(
      this.getTerminalFailureState(executionState)
    );
    if (
      !retry ||
      !retry.resetIndices.every(
        (index) => this.state.results[index] && this.state.steps[index]
      )
    ) {
      return false;
    }
    this.state.currentIndex = retry.headIndex;
    for (const index of retry.resetIndices) {
      this.resetStepForRetry(index);
    }
    this.emitStateChange();
    await this.updateWorkingFile();
    return true;
  }

  /**
   * Return a stopped run's cancelled sequential step to pending, so continuing
   * the run re-executes the step its stop interrupted.
   *
   * By default only a workflow step with a recorded child is rewound: it
   * re-executes to reattach to that child run (D6). A cancelled prompt or
   * script step stays settled and continuation resumes after it, but a
   * stopped child is still mid-run, and skipping its parent step would orphan
   * the rest of the child's work. `anyStepKind` is for that child itself when
   * D6 continues it: its interrupted step is the work the parent step is
   * waiting on, so it re-runs whatever its kind. A finalStep pass needs no
   * rewind; a stopped pass is re-entered at the same `loopIndex`.
   *
   * A parallel group is re-entered when the run stopped at its join (the
   * step before `currentIndex` is its last member) or inside it (a host
   * restart settles every in-flight member CANCELLED and leaves the head
   * within the group). Either way the decision is read from persisted state
   * alone: the group's cancelled members that the rule above re-runs return
   * to pending — every cancelled member under `anyStepKind`, otherwise only
   * workflow members with a recorded child — and the run re-enters the group
   * at its start, whose settled members are recovered as they are.
   */
  public async rewindCancelledStepForContinuation(
    options: { anyStepKind?: boolean } = {}
  ): Promise<boolean> {
    if (this.stateMachine.status !== EXECUTION_STATES.STOPPED) {
      return false;
    }
    const rewind = getCancelledContinuationRewind(this.state, (candidate) =>
      options.anyStepKind
        ? this.state.results[candidate]?.status === STEP_STATUS.CANCELLED
        : this.isCancelledChildRunStep(candidate)
    );
    if (!rewind) return false;
    this.state.currentIndex = rewind.headIndex;
    for (const member of rewind.resetIndices) {
      this.resetStepForRetry(member, false);
    }
    this.emitStateChange();
    await this.updateWorkingFile();
    return true;
  }

  /**
   * Whether the queue step at `index` is a workflow step whose recorded child
   * run was cancelled: the persisted shape a top-level continue reattaches
   * through D6 instead of moving past it.
   */
  public isCancelledChildRunStep(index: number): boolean {
    const step = this.state.steps[index];
    return (
      step !== undefined &&
      isSubWorkflowStep(step) &&
      hasRecordedChildRun(step._runtime) &&
      this.state.results[index]?.status === STEP_STATUS.CANCELLED
    );
  }

  /**
   * Return one settled step to pending for a retry, keeping its identity and
   * attempt history. Its next dispatch records a new attempt.
   */
  private resetStepForRetry(index: number, markRewoundFailure = true): void {
    this.state.completedIndices.delete(String(index));
    const result = this.state.results[index];
    if (result) {
      result.status = STEP_STATUS.PENDING;
      result.timestamp = new Date();
      delete result.error;
      delete result.failureKind;
    }
    const step = this.state.steps[index];
    if (step?._runtime) {
      // A step with recorded attempts keeps them attached to its position.
      const hadAttempts = hasStarted(step);
      const {
        startedAt: _startedAt,
        completedAt: _completedAt,
        terminalStatus: _terminalStatus,
        failureMessage: _failureMessage,
        failureKind: _failureKind,
        terminalFailure: _terminalFailure,
        ...remainingRuntime
      } = step._runtime;
      step._runtime = remainingRuntime;
      if (hadAttempts && markRewoundFailure) {
        step._runtime.rewoundFailure = true;
      }
    }
  }

  private getTerminalFailureState(
    executionState: ExecutionState = this.stateMachine.status
  ): TerminalFailureState {
    return {
      executionState,
      currentIndex: this.state.currentIndex,
      steps: this.state.steps,
      resultStatus: this.state.results[this.state.currentIndex - 1]?.status,
      parallelGroups: this.state.parallelGroups,
    };
  }

  private getProtectedTerminalFailure(): ProtectedTerminalFailure {
    return getProtectedTerminalFailure(this.getTerminalFailureState());
  }

  /** Rewind the terminal failure first when a mutation targets a step it retries. */
  private async rewindFailureTargetedBy(
    indices: readonly number[]
  ): Promise<void> {
    const retry = getTerminalFailureRetry(this.getTerminalFailureState());
    if (retry && indices.some((index) => retry.resetIndices.includes(index))) {
      await this.rewindTerminalFailureForContinuation();
    }
  }

  private assertInsertKeepsProtectedFailure(insertIndex: number): void {
    const protectedFailure = this.getProtectedTerminalFailure();
    if (protectedFailure.indices.includes(insertIndex)) {
      throw new Error(
        terminalFailureMutationMessage(
          "reorder",
          protectedFailure.inParallelGroup
        )
      );
    }
  }

  async markStepAsSent(stepIndex: number): Promise<void> {
    const currentResult = this.state.results[stepIndex];
    // A CLI send resolves only when the response does, so a step the user
    // stopped mid-response is already cancelled by the time this runs.
    if (!currentResult || currentResult.status === STEP_STATUS.CANCELLED) {
      return;
    }

    currentResult.status = STEP_STATUS.SENT;
    currentResult.timestamp = new Date();
    this.emitStateChange();
  }

  async skipStep(
    stepIndex: number,
    terminalStatus: PromptTerminalStatus = PROMPT_TERMINAL_STATUS.SKIPPED
  ): Promise<void> {
    const currentResult = this.state.results[stepIndex];
    if (!currentResult) {
      return;
    }

    this.skipStepState(stepIndex, terminalStatus);
    this.emitStateChange();
  }

  async failStep(
    stepIndex: number,
    reason?: string,
    failureKind?: PromptRuntimeMetadata["failureKind"],
    failureSource?: PromptRuntimeMetadata["failureSource"]
  ): Promise<void> {
    if (!this.canFinalizeStep(stepIndex)) {
      return;
    }

    this.failStepState(stepIndex, reason, true, failureKind, failureSource);
    this.emitStateChange();
  }

  async cancelStep(stepIndex: number): Promise<void> {
    const currentResult = this.state.results[stepIndex];
    if (
      !currentResult ||
      (currentResult.status !== STEP_STATUS.CANCELLED &&
        !this.canFinalizeStep(stepIndex))
    ) {
      return;
    }

    this.cancelStepState(stepIndex);
    this.emitStateChange();
  }

  async persistStepOutcome(outcome: StepExecutionOutcome): Promise<void> {
    if (outcome.target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return;
    }

    this.applyStepOutcome(outcome);
    this.emitStateChange();
    await this.updateWorkingFile();
  }

  async commitStepOutcomeAndAdvance(
    outcome: StepExecutionOutcome
  ): Promise<SequentialStepSettlement> {
    const target = outcome.target;
    if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return {};
    }

    let settlement: SequentialStepSettlement = {};
    await this.workingFileManager.runInQueueWithWorkingFileLock(async () => {
      await this.mergeDiskStepsWhileLocked();

      const promotedGroup = this.state.parallelGroups.find(
        (group) =>
          target.stepIndex >= group.startIndex &&
          target.stepIndex <= group.endIndex
      );

      this.applyStepOutcome(outcome);
      if (promotedGroup) {
        settlement = { promotedGroup };
      } else {
        this.state.currentIndex = Math.max(
          this.state.currentIndex,
          target.stepIndex + 1
        );
      }
      this.emitStateChange();
      await this.workingFileManager.updateWorkingFileDirect(true, true);
    });
    return settlement;
  }

  /**
   * Merge steps another process appended to the run file, under the
   * working-file lock. The final-step loop calls this before deciding whether
   * the pass appended work, so the decision never depends on the file watcher
   * (which polls at 1 s for run files outside the workspace) having merged
   * the append yet. Queue steps get the same guarantee from
   * `commitStepOutcomeAndAdvance()`.
   */
  public async mergeDiskStepsUnderLock(): Promise<void> {
    await this.workingFileManager.runInQueueWithWorkingFileLock(() =>
      this.mergeDiskStepsWhileLocked()
    );
  }

  /** Caller must hold the working-file lock via `runInQueueWithWorkingFileLock`. */
  private async mergeDiskStepsWhileLocked(): Promise<void> {
    const workingFilePath = this.state.workingFilePath;
    if (!workingFilePath) {
      return;
    }
    const workingFile = await this.readWorkingFile(workingFilePath);
    const newStepsFromDisk = this.mergeDiskDefinition(workingFile);
    if (newStepsFromDisk.length > 0) {
      this.onDiskStepsMergedEmitter.fire(newStepsFromDisk);
      this.emitStateChange();
    }
  }

  /**
   * Merge the latest definition and atomically reconcile or close a live
   * group. The caller supplies the run's ID-keyed reconciliation so this
   * queue remains independent from the executor's worker pool.
   */
  public async reconcileAndCloseParallelGroup(
    groupId: string,
    outcomes: readonly StepExecutionOutcome[],
    isKnownMember: (stepId: string) => boolean,
    reconcileMembers: (stepIds: readonly string[]) => readonly string[]
  ): Promise<ParallelGroupReconcileResult> {
    let result: ParallelGroupReconcileResult = { joined: false };
    await this.workingFileManager.runInQueueWithWorkingFileLock(async () => {
      const workingFilePath = this.state.workingFilePath;
      if (workingFilePath) {
        const workingFile = await this.readWorkingFile(workingFilePath);
        const newStepsFromDisk = this.mergeDiskDefinition(workingFile);
        if (newStepsFromDisk.length > 0) {
          this.emitStateChange();
        }
      }

      const joinGroup = this.state.parallelGroups.find(
        (group) => group.id === groupId
      );
      if (!joinGroup) {
        throw new Error(
          `Cannot join parallel group ${groupId}: group is missing from the current definition`
        );
      }

      if (workingFilePath) {
        const survivingIds = this.state.steps
          .slice(joinGroup.startIndex, joinGroup.endIndex + 1)
          .map((step) => step._runtime?.stepId)
          .filter(
            (stepId): stepId is string =>
              stepId !== undefined && !isKnownMember(stepId)
          );
        if (survivingIds.length > 0) {
          const admitted = reconcileMembers(survivingIds);
          if (admitted.length > 0) {
            result = { joined: false, group: joinGroup };
            return;
          }
        }
      }

      this.activeParallelGroupRuntime = {
        groupId,
        admission: PARALLEL_GROUP_ADMISSION.CLOSING,
      };
      this.emitStateChange();
      this.applyParallelGroupJoin(joinGroup, outcomes);
      await this.workingFileManager.updateWorkingFileDirect(true, true);
      result = { joined: true, group: joinGroup };
    });
    return result;
  }

  async commitParallelGroupJoin(
    group: ParallelGroupDefinition,
    outcomes: readonly StepExecutionOutcome[]
  ): Promise<void> {
    await this.workingFileManager.runInQueue(async () => {
      this.applyParallelGroupJoin(group, outcomes);
      this.emitStateChange();
      await this.workingFileManager.updateWorkingFileDirect();
    });
  }

  private applyParallelGroupJoin(
    group: ParallelGroupDefinition,
    outcomes: readonly StepExecutionOutcome[]
  ): void {
    for (const outcome of outcomes) {
      if (outcome.target.kind !== FINAL_STEP_PHASES.QUEUE) {
        continue;
      }

      if (
        outcome.target.stepIndex < group.startIndex ||
        outcome.target.stepIndex > group.endIndex
      ) {
        continue;
      }

      this.applyStepOutcome(outcome);
    }

    this.state.currentIndex = Math.max(
      this.state.currentIndex,
      group.endIndex + 1
    );
    if (this.activeParallelGroupRuntime?.groupId === group.id) {
      this.activeParallelGroupRuntime = undefined;
    }
  }

  /**
   * Get execution progress
   */
  getProgress(): { current: number; total: number; percentage: number } {
    const total = this.state.steps.length;
    const current = this.state.currentIndex;
    const percentage = total > 0 ? Math.round((current / total) * 100) : 0;

    return { current, total, percentage };
  }

  getCurrentParallelGroup(): ParallelGroupDefinition | undefined {
    const { currentIndex } = this.state;
    return this.state.parallelGroups.find(
      (group) =>
        currentIndex >= group.startIndex && currentIndex <= group.endIndex
    );
  }

  /**
   * Get completed prompts count
   */
  getCompletedCount(): number {
    return this.state.results.filter(
      (result) => result.status === STEP_STATUS.COMPLETED
    ).length;
  }

  /** Get the number of steps with any terminal result. */
  getTerminalCount(): number {
    return this.state.results.filter((result) =>
      isTerminalStepStatus(result.status)
    ).length;
  }

  /** Get the number of steps that Resume will not run again. */
  getCompletedOrSkippedCount(): number {
    return this.state.results.filter(
      (result) =>
        result.status === STEP_STATUS.COMPLETED ||
        result.status === STEP_STATUS.SKIPPED ||
        result.status === STEP_STATUS.NO_TURN_STARTED
    ).length;
  }

  /**
   * Get the complete workflow file with workflow-level properties.
   * Used by SettingsPropertyResolver to apply three-tier property precedence.
   *
   * @returns Complete PromptFile with workflow-level properties, or empty object if not loaded
   */
  getWorkflowFile(): PromptFile {
    // Return the stored workflow file, or an empty topology if not available.
    return (
      this.workflowFile || {
        steps: this.state.steps,
        parallelGroups: this.state.parallelGroups,
      }
    );
  }

  /**
   * Update workflow-level property in the cached workflow file.
   * Ensures property resolution uses the latest values during execution.
   */
  updateWorkflowProperty(property: string, value: unknown): void {
    if (!this.workflowFile) {
      this.workflowFile = {
        steps: this.state.steps,
        parallelGroups: this.state.parallelGroups,
      };
    }

    if (value === undefined) {
      delete (this.workflowFile as any)[property];
      return;
    }

    (this.workflowFile as any)[property] = value;
  }

  /**
   * Check if current prompt can be retried
   */
  canRetry(
    prompt: PromptStep,
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): boolean {
    const { maxRetries, canRetry } = resolvePromptRetryBudget(
      prompt.endCondition
    );
    if (!canRetry) {
      return false;
    }

    // -1 means unlimited retries
    if (isUnlimited(maxRetries)) {
      return true;
    }

    return this.getRetryCount(target) < maxRetries;
  }

  /**
   * Check if the current prompt can be retried after a passing condition.
   * Pass retries intentionally do not require a configured template because
   * the handler falls back to the prompt's own text.
   */
  canPassRetry(
    prompt: PromptStep,
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): boolean {
    const { maxRetries } = resolvePromptRetryBudget(prompt.endCondition);

    // -1 means unlimited retries
    if (isUnlimited(maxRetries)) {
      return true;
    }

    return this.getRetryCount(target) < maxRetries;
  }

  /**
   * Get effective maxRetries for current prompt (including defaults)
   */
  getEffectiveMaxRetries(prompt: PromptStep): number {
    return resolvePromptRetryBudget(prompt.endCondition).maxRetries;
  }

  /** Return retries that can actually run after an end-condition failure. */
  getEffectiveFailureRetryBudget(prompt: PromptStep): number {
    return resolvePromptRetryBudget(prompt.endCondition).permittedRetries;
  }

  /**
   * Get effective retry prompt for current prompt (including defaults)
   */
  getEffectiveRetryPrompt(prompt: PromptStep): string | undefined {
    return resolvePromptRetryBudget(prompt.endCondition).retryPrompt;
  }

  getEffectiveRetryPromptSource(prompt: PromptStep): RetryPromptSource {
    return resolvePromptRetryBudget(prompt.endCondition).retryPromptSource;
  }

  /**
   * Get effective pass-retry prompt for current prompt (including settings defaults)
   */
  getEffectivePassRetryPrompt(prompt: PromptStep): string | undefined {
    return resolvePromptRetryBudget(prompt.endCondition).passRetryPrompt;
  }

  getEffectivePassRetryPromptSource(prompt: PromptStep): RetryPromptSource {
    return resolvePromptRetryBudget(prompt.endCondition).passRetryPromptSource;
  }

  /**
   * Increment retry count for current prompt
   */
  incrementRetryCount(
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): number {
    const retryCount = this.stateMachine.incrementRetryCount(target);

    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      const currentResult = this.state.results[target.stepIndex];
      if (currentResult) {
        currentResult.retryCount = retryCount;
        this.emitStateChange();
      }
    }
    return retryCount;
  }

  /**
   * Reset retry count (call when moving to next prompt or on success)
   */
  resetRetryCount(
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): void {
    this.stateMachine.resetRetryCount(target);
  }

  /**
   * Get current retry count
   */
  getCurrentRetryCount(
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): number {
    return this.getRetryCount(target);
  }

  getRetryCount(
    target: WorkflowAttemptTarget = this.getCurrentQueueTarget()
  ): number {
    return this.stateMachine.getRetryCount(target);
  }

  /**
   * Mark a prompt as completed.
   * Sets completedAt on the prompt's own _runtime (source of truth) and
   * updates the in-memory fast-lookup index keyed by prompt index.
   */
  markPromptCompleted(
    index: number,
    terminalStatus?: PromptRuntimeMetadata["terminalStatus"],
    metadata?: Partial<PromptRuntimeMetadata>
  ): void {
    const prompt = this.state.steps[index];
    if (!prompt) {
      this.state.completedIndices.add(String(index));
      return;
    }
    const now = Date.now();
    const startedAt = prompt._runtime?.startedAt ?? metadata?.startedAt ?? now;
    const outcome: PromptTerminalStatus =
      terminalStatus ??
      metadata?.terminalStatus ??
      PROMPT_TERMINAL_STATUS.COMPLETED;
    // Every step kind records its terminal lifecycle. A workflow step that
    // kept only `startedAt` reloaded as PENDING behind an advanced head.
    prompt._runtime = {
      ...prompt._runtime,
      ...metadata,
      startedAt,
      completedAt: now,
      terminalStatus: outcome,
    };
    if (isExecutionStep(prompt)) {
      const workflowFile = this.getWorkflowFile();
      const isScript = isScriptStep(prompt);
      reportPromptCompleted({
        harness: SettingsPropertyResolver.resolveHarnessValue(
          prompt._runtime?.harness ?? (isScript ? undefined : prompt.harness),
          workflowFile.harness
        ),
        executionMode: SettingsPropertyResolver.resolveExecutionMode(
          {
            executionMode:
              prompt._runtime?.executionMode ??
              (isScript ? undefined : prompt.executionMode),
          },
          workflowFile
        ),
        promptIndex: index,
        durationMs: now - startedAt,
        outcome,
        failureKind:
          outcome === PROMPT_TERMINAL_STATUS.FAILED
            ? prompt._runtime?.failureKind
            : undefined,
        endConditionUsed:
          !isScript &&
          prompt.endCondition != null &&
          outcome !== PROMPT_TERMINAL_STATUS.NO_TURN_STARTED,
        resumeSession: Boolean(
          prompt._runtime?.resumeSession ??
          (isScript ? false : prompt.resumeSession)
        ),
        reuseRunningTerminal:
          ConfigurationUtils.isReuseRunningTerminalEnabled(),
      });
    }
    // Update in-memory fast-lookup cache (key = prompt index as string)
    this.state.completedIndices.add(String(index));
  }

  private getCurrentQueueTarget(): WorkflowAttemptTarget {
    return {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: this.state.currentIndex,
    };
  }

  private canFinalizeStep(stepIndex: number): boolean {
    const currentResult = this.state.results[stepIndex];
    return (
      currentResult?.status === STEP_STATUS.SENT ||
      currentResult?.status === STEP_STATUS.RUNNING ||
      currentResult?.status === STEP_STATUS.PENDING
    );
  }

  private completeStepState(
    stepIndex: number,
    metadata?: Partial<PromptRuntimeMetadata>
  ): void {
    const currentResult = this.state.results[stepIndex];
    if (!currentResult) {
      return;
    }

    currentResult.status = STEP_STATUS.COMPLETED;
    currentResult.timestamp = new Date();
    if (metadata?.retryCount !== undefined) {
      currentResult.retryCount = metadata.retryCount;
    }

    this.markPromptCompleted(
      stepIndex,
      PROMPT_TERMINAL_STATUS.COMPLETED,
      metadata
    );
    this.stateMachine.resetRetryCount({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex,
    });
  }

  private skipStepState(
    stepIndex: number,
    terminalStatus: PromptTerminalStatus
  ): void {
    const currentResult = this.state.results[stepIndex];
    if (!currentResult) {
      return;
    }

    currentResult.status = terminalStatus;
    currentResult.timestamp = new Date();
    this.markPromptCompleted(stepIndex, terminalStatus);
    this.stateMachine.resetRetryCount({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex,
    });
  }

  private failStepState(
    stepIndex: number,
    error?: string,
    terminalFailure: boolean = true,
    failureKind?: PromptRuntimeMetadata["failureKind"],
    failureSource?: PromptRuntimeMetadata["failureSource"]
  ): void {
    const currentResult = this.state.results[stepIndex];
    if (!currentResult) {
      return;
    }

    currentResult.status = STEP_STATUS.FAILED;
    if (error) {
      currentResult.error = error;
    }
    if (failureKind) {
      currentResult.failureKind = failureKind;
    }
    currentResult.timestamp = new Date();
    this.markPromptCompleted(stepIndex, PROMPT_TERMINAL_STATUS.FAILED, {
      ...(error ? { failureMessage: error } : {}),
      ...(failureKind ? { failureKind } : {}),
      ...(failureSource ? { failureSource } : {}),
      terminalFailure,
    });
    this.stateMachine.resetRetryCount({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex,
    });
  }

  private cancelStepState(stepIndex: number): void {
    const currentResult = this.state.results[stepIndex];
    if (!currentResult) {
      return;
    }

    currentResult.status = STEP_STATUS.CANCELLED;
    currentResult.timestamp = new Date();
    this.markPromptCompleted(stepIndex, PROMPT_TERMINAL_STATUS.CANCELLED);
    this.stateMachine.resetRetryCount({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex,
    });
  }

  private applyStepOutcome(outcome: StepExecutionOutcome): void {
    if (outcome.target.kind !== FINAL_STEP_PHASES.QUEUE) {
      return;
    }

    switch (outcome.status) {
      case PROMPT_TERMINAL_STATUS.COMPLETED:
        this.completeStepState(outcome.target.stepIndex);
        break;
      case PROMPT_TERMINAL_STATUS.SKIPPED:
        this.skipStepState(
          outcome.target.stepIndex,
          PROMPT_TERMINAL_STATUS.SKIPPED
        );
        break;
      case PROMPT_TERMINAL_STATUS.NO_TURN_STARTED:
        this.skipStepState(
          outcome.target.stepIndex,
          PROMPT_TERMINAL_STATUS.NO_TURN_STARTED
        );
        break;
      case PROMPT_TERMINAL_STATUS.FAILED:
        this.failStepState(
          outcome.target.stepIndex,
          outcome.failureReason,
          outcome.terminalFailure
        );
        break;
      case PROMPT_TERMINAL_STATUS.CANCELLED:
        this.cancelStepState(outcome.target.stepIndex);
        break;
    }
  }

  /**
   * Reload prompt file and merge new prompts into queue
   * @param filePath Path to the .ctrlyoke.json file
   * @param parser PromptFileParser instance for reloading
   * @param maxSteps Maximum allowed step count (-1 = unlimited)
   * @returns Number of new prompts added, or -1 if reload failed
   */
  /**
   * Persist partial runtime metadata updates for a workflow step. Queue steps
   * use their zero-based index; `steps.length` addresses the finalStep.
   * Merges durable execution metadata into the step's `_runtime` and flushes to
   * the working file. Response and script output are timeline-only.
   *
   * @param promptIndex 0-based queue index, or steps.length for finalStep
   * @param updates Partial metadata to merge into existing _runtime
   */
  async persistRuntimeMetadata(
    promptIndex: number,
    updates: Partial<PromptRuntimeMetadata & SubWorkflowRuntimeMetadata>
  ): Promise<void> {
    const step = this.getRuntimeStep(promptIndex);
    if (!step) {
      return;
    }

    step._runtime = { ...step._runtime, ...updates };

    await this.updateWorkingFile();
  }

  /**
   * Claim a queue step by its stable identity immediately before dispatch.
   * Promoted runs use the same lock-held transaction as external mutations;
   * draft/unit-test queues use the equivalent in-memory transition.
   */
  public async claimStepById(
    stepId: string,
    startedAt: number = Date.now(),
    workspaceRoot: string | undefined = this.workingFileWorkspaceRoot
  ): Promise<RunStepClaimResult> {
    let result: RunStepClaimResult | undefined;

    await this.workingFileManager.runInQueue(async () => {
      const state = this.state;
      // A child run claims in its own `run.json` (its address), never the root's.
      const runAddress = WorkflowPaths.queueRunAddress(state);
      if (!workspaceRoot || !runAddress || !state.workingFilePath) {
        const stepIndex = findStepIndexById(state.steps, stepId);
        if (stepIndex < 0) {
          result = {
            status: STEP_CLAIM_OUTCOMES.MISSING,
            definitionRevision: state.definitionRevision,
          };
          return;
        }

        const step = state.steps[stepIndex];
        if (step._runtime?.completedAt !== undefined) {
          result = {
            status: STEP_CLAIM_OUTCOMES.TERMINAL,
            definitionRevision: state.definitionRevision,
            step,
            stepIndex,
          };
          return;
        }
        if (step._runtime?.startedAt !== undefined) {
          result = {
            status: STEP_CLAIM_OUTCOMES.ALREADY_CLAIMED,
            definitionRevision: state.definitionRevision,
            step,
            stepIndex,
          };
          return;
        }

        // A linked step freezes as its first attempt starts (decision 8).
        const frozen = freezeLinkedStep(step);
        const claimedStep: WorkflowStep = {
          ...frozen,
          _runtime: {
            ...frozen._runtime,
            startedAt,
            rewoundFailure: undefined,
          },
        };
        state.steps[stepIndex] = claimedStep;
        if (this.workflowFile?.steps) {
          this.workflowFile.steps[stepIndex] = claimedStep;
        }
        result = {
          status: STEP_CLAIM_OUTCOMES.CLAIMED,
          definitionRevision: state.definitionRevision,
          step: claimedStep,
          stepIndex,
        };
        this.emitStateChange();
        return;
      }

      // The claim transaction refuses a definition changed outside ctrlyoke;
      // the live queue rejects that change instead, so put it back first.
      await this.workingFileManager.restoreRejectedDefinition();
      result = await RunContinuationService.claimStepAtRun(
        workspaceRoot,
        runAddress,
        stepId,
        startedAt
      );

      // The transaction read the current disk definition under the mutation
      // lock. Reuse the queue's existing merge contract to adopt that order,
      // then apply the claimed runtime object returned by the transaction.
      const workingFile = result.workingFile;
      if (!workingFile) {
        throw new Error("Persisted step claim did not return its working file");
      }
      const newStepsFromDisk = this.mergeDiskDefinition(workingFile);
      state.definitionRevision = Math.max(
        state.definitionRevision ?? 1,
        result.definitionRevision
      );
      if (
        result.status === STEP_CLAIM_OUTCOMES.CLAIMED &&
        result.stepIndex !== undefined &&
        result.step !== undefined
      ) {
        state.steps[result.stepIndex] = result.step;
        if (this.workflowFile?.steps) {
          this.workflowFile.steps[result.stepIndex] = result.step;
        }
      }
      if (newStepsFromDisk.length > 0) {
        this.onDiskStepsMergedEmitter.fire(newStepsFromDisk);
      }
      this.emitStateChange();
    });

    if (!result) {
      throw new Error("Step claim did not produce an outcome");
    }
    return result;
  }

  /**
   * Persist a harness session ID as soon as startup/log discovery resolves it.
   * `promptIndex === steps.length` addresses the workflow finalStep.
   */
  async persistSessionId(
    target: number | RuntimeStepTarget,
    sessionId: string
  ): Promise<void> {
    const step =
      typeof target === "number"
        ? this.getRuntimeStep(target)
        : this.getRuntimeStepByTarget(target);
    // A session belongs to the prompt/script that launched the harness. A
    // stale queue index (notably during parallel retries) must not attach it
    // to a sub-workflow wrapper, whose runtime records child-run linkage.
    if (
      !step ||
      step.type === STEP_TYPES.WORKFLOW ||
      getExecutionRuntime(step)?.sessionId === sessionId
    ) {
      return;
    }
    step._runtime = { ...step._runtime, sessionId };
    await this.updateWorkingFile();
  }

  /** Record what this launch sends and clear any report from a rejected launch. */
  async persistSentReasoningEffort(
    target: RuntimeStepTarget,
    level: string | undefined
  ): Promise<void> {
    const step = this.getRuntimeStepByTarget(target);
    if (!step || step.type === STEP_TYPES.WORKFLOW) {
      return;
    }
    // Update in place: the prompt object the harness integration holds shares
    // this `_runtime`, and writes the session ID into it when the turn ends.
    // Replacing the object here would detach that write from the queue.
    step._runtime = Object.assign(step._runtime ?? {}, {
      reasoningEffortPlanRecorded: true,
      sentReasoningEffort: level,
      effectiveReasoningEffort: undefined,
    });
    await this.updateWorkingFile();
  }

  /** Record the effort a harness reported it runs at, in the step's `_runtime`. */
  async persistEffectiveReasoningEffort(
    target: RuntimeStepTarget,
    level: string
  ): Promise<void> {
    const step = this.getRuntimeStepByTarget(target);
    if (
      !step ||
      step.type === STEP_TYPES.WORKFLOW ||
      getExecutionRuntime(step)?.effectiveReasoningEffort === level
    ) {
      return;
    }
    // In place, for the same reason as persistSentReasoningEffort.
    step._runtime = Object.assign(step._runtime ?? {}, {
      effectiveReasoningEffort: level,
    });
    await this.updateWorkingFile();
  }

  /**
   * The harness session ID recorded for a target, read from the same runtime
   * object {@link persistSessionId} writes, so it is current while the
   * attempt that discovered it is still settling.
   */
  public getRuntimeSessionId(
    target: RuntimeStepTarget | undefined
  ): string | undefined {
    const sessionId = target
      ? getExecutionRuntime(this.getRuntimeStepByTarget(target))?.sessionId
      : undefined;
    return typeof sessionId === "string" && sessionId ? sessionId : undefined;
  }

  /** The `_runtime` of a queue step, or of the finalStep at `steps.length`. */
  public getRuntimeStepRuntime(
    promptIndex: number
  ): WorkflowStep["_runtime"] | undefined {
    return this.getRuntimeStep(promptIndex)?._runtime;
  }

  private getRuntimeStep(promptIndex: number): WorkflowStep | undefined {
    return (
      this.state.steps[promptIndex] ??
      (promptIndex === this.state.steps.length
        ? this.workflowFile?.finalStep
        : undefined)
    );
  }

  private getRuntimeStepByTarget(
    target: RuntimeStepTarget
  ): WorkflowStep | undefined {
    if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      return this.workflowFile?.finalStep;
    }
    const stepIndex = findStepIndexById(this.state.steps, target.stepId);
    return stepIndex >= 0 ? this.state.steps[stepIndex] : undefined;
  }

  /**
   * Merge prompts from disk into the in-memory queue.
   * Adopts disk ordering as source of truth and preserves runtime metadata only
   * for the completed prefix whose boundary both copies agree on.
   *
   * @param diskSteps Steps read from the working file on disk
   * @returns Array of newly-discovered steps (empty if none)
   */
  private mergeDiskSteps(
    diskSteps: WorkflowStep[],
    parallelGroups: import("../types/CtrlYokeTypes").ParallelGroupDefinition[] = [],
    options: DiskStepMergeOptions = {}
  ): WorkflowStep[] {
    const diskTopology = normalizeParallelGroupTopology({
      steps: diskSteps,
      parallelGroups,
    });
    // Every queue created by the current runtime already has IDs. The helper
    // also repairs test/legacy state where a runtime update replaced the
    // metadata object, and supplies the explicit index fallback needed to read
    // older working files that predate stepId.
    const memorySteps = ensureStepIds(this.state.steps);
    const identifiedDiskSteps = ensureStepIds(diskTopology.steps, memorySteps);
    const memoryById = new Map<
      string,
      { step: WorkflowStep; result?: PromptResult; index: number }
    >();
    for (const [index, step] of memorySteps.entries()) {
      const stepId = step._runtime?.stepId;
      if (stepId !== undefined) {
        memoryById.set(stepId, {
          step,
          result: this.state.results[index],
          index,
        });
      }
    }

    const sameDefinition = (left: WorkflowStep, right: WorkflowStep) =>
      isDeepStrictEqual(
        stripStepRuntime([left])[0],
        stripStepRuntime([right])[0]
      );

    // A missing disk ID is the only case where identity is inferred by index.
    // If memory also lacks an ID, keep the old structural sanity check so an
    // inserted or shifted legacy step cannot inherit a sibling's runtime. A
    // current queue with IDs can safely backfill an older disk snapshot by
    // position; there is no content-hash relocation in either path.
    const memoryMatchFor = (
      diskStep: WorkflowStep,
      index: number
    ):
      | { step: WorkflowStep; result?: PromptResult; index: number }
      | undefined => {
      const memoryMatch = memoryById.get(diskStep._runtime?.stepId ?? "");
      if (!memoryMatch) {
        return undefined;
      }
      const diskHadId = diskSteps[index]?._runtime?.stepId !== undefined;
      const memoryHadId =
        this.state.steps[memoryMatch.index]?._runtime?.stepId !== undefined;
      if (
        !diskHadId &&
        !memoryHadId &&
        !sameDefinition(diskStep, memoryMatch.step)
      ) {
        return undefined;
      }
      return memoryMatch;
    };

    // Disk owns order and topology. Memory contributes runtime metadata for
    // every matching step. It is also authoritative for a pending reset that
    // intentionally retains only stepId (for example, a restart after a
    // completed run); allowing stale terminal disk runtime to win would make
    // the next execution skip that step again.
    const mergedSteps = identifiedDiskSteps.map((diskStep, index) => {
      const memoryMatch = memoryMatchFor(diskStep, index);
      if (!memoryMatch) {
        return diskStep;
      }
      const memoryRuntime = memoryMatch.step._runtime;
      const diskRuntime = diskStep._runtime;
      const runtime = options.authoritativeRuntime
        ? diskRuntime
        : (memoryRuntime ?? diskRuntime);
      return runtime ? { ...diskStep, _runtime: runtime } : diskStep;
    });

    // Keep the existing array/count contract, but define novelty by identity
    // instead of position or prompt text. This means duplicate prompt text can
    // never alias a different step's session.
    const newStepsFromDisk = identifiedDiskSteps.filter(
      (diskStep, index) => memoryMatchFor(diskStep, index) === undefined
    );

    // Results use exactly the same identity lookup as runtime metadata. A
    // started sibling therefore keeps condition summaries after a reorder or
    // removal of unrelated pending work.
    const newResults: PromptResult[] = identifiedDiskSteps.map(
      (step, index) => {
        const memoryMatch = memoryMatchFor(step, index);
        if (memoryMatch?.result && !options.authoritativeRuntime) {
          return {
            ...memoryMatch.result,
            prompt: getWorkflowStepText(step),
          };
        }
        const content = getWorkflowStepText(step);
        return {
          prompt: content,
          status: STEP_STATUS.PENDING,
          timestamp: new Date(),
        };
      }
    );

    const identifiedSteps = ensureStepIds(mergedSteps, memorySteps);
    this.state.steps = identifiedSteps;
    this.state.parallelGroups = diskTopology.parallelGroups;
    if (this.workflowFile) {
      this.workflowFile = {
        ...this.workflowFile,
        steps: [...identifiedSteps],
        parallelGroups: diskTopology.parallelGroups,
        ...this.adoptDiskFinalStepDefinition(options.diskFinalStep),
      };
    }
    this.state.results = newResults;
    this.adoptDiskParallelGroupPromotion(options.diskActiveParallelGroup);
    return newStepsFromDisk;
  }

  /**
   * The disk `finalStep` definition with memory's `_runtime` (the queue owns
   * a final step's execution metadata, as it owns each step's). The definition
   * is disk-authoritative like every step's: a child's follow-up committed into
   * a final-step wrapper's body must reach the next pass's launch, which reads
   * the in-memory final step. A disk file without a final step changes nothing.
   */
  private adoptDiskFinalStepDefinition(
    diskFinalStep: WorkflowStep | undefined
  ): Pick<PromptFile, "finalStep"> {
    if (!diskFinalStep) return {};
    const { _runtime: _diskRuntime, ...definition } = diskFinalStep;
    void _diskRuntime;
    const memoryRuntime = this.workflowFile?.finalStep?._runtime;
    return {
      finalStep: (memoryRuntime
        ? { ...definition, _runtime: memoryRuntime }
        : definition) as WorkflowStep,
    };
  }

  /**
   * Adopt the admission an out-of-process `parallelWithCurrent` promotion
   * wrote (`RunContinuationService.appendStepsToActiveParallelGroup`). That
   * transaction turns the running sequential step into the anchor of a new
   * group and marks the group ACCEPTING, but this queue only learns of it
   * through a disk merge. Without adopting it, the executor cannot tell the
   * merged member belongs to a live promotion, and the queue's next write
   * would erase the admission from disk.
   *
   * Adopted only when memory tracks no group and the named group is anchored
   * at the step executing right now, so a stale disk value can never revive
   * a group that has already joined (its `currentIndex` has moved past it).
   */
  private adoptDiskParallelGroupPromotion(
    diskRuntime: ActiveParallelGroupRuntime | undefined
  ): void {
    if (
      this.activeParallelGroupRuntime ||
      diskRuntime?.admission !== PARALLEL_GROUP_ADMISSION.ACCEPTING ||
      this.stateMachine.status !== EXECUTION_STATES.RUNNING
    ) {
      return;
    }
    const currentIndex = this.state.currentIndex;
    const group = this.state.parallelGroups.find(
      (candidate) => candidate.id === diskRuntime.groupId
    );
    const anchor = this.state.steps[currentIndex];
    if (
      group?.startIndex !== currentIndex ||
      anchor?._runtime?.startedAt === undefined ||
      anchor._runtime.completedAt !== undefined
    ) {
      return;
    }
    this.activeParallelGroupRuntime = { ...diskRuntime };
  }

  private setPendingRewindFromDisk(
    pendingRewind: WorkingFileRuntime["pendingRewind"]
  ): void {
    this.state.pendingRewind = pendingRewind
      ? {
          ...pendingRewind,
          fromStepIndex: snapParallelGroupIndex(
            {
              steps: this.state.steps,
              parallelGroups: this.state.parallelGroups,
            },
            pendingRewind.fromStepIndex
          ),
        }
      : undefined;
  }

  private restoreStateMachineFromRuntime(
    executionState: ExecutionState,
    runtime: WorkingFileRuntime | undefined
  ): void {
    this.stateMachine.restore({
      status: executionState,
      stopped: executionState === EXECUTION_STATES.STOPPED,
      startTime: runtime?.startTime,
      pausedTime: runtime?.pausedTime,
      totalPausedDuration: runtime?.totalPausedDuration ?? 0,
      executionEndTime: runtime?.executionEndTime,
      stopReason: runtime?.stopReason,
      pauseReason: runtime?.pauseReason,
    });
  }

  private adoptDiskRuntime(workingFile: WorkingFile): void {
    const runtime = workingFile._runtime;
    const executionState = runtime?.executionState ?? EXECUTION_STATES.IDLE;
    const currentIndex =
      this.state.pendingRewind?.fromStepIndex ?? runtime?.currentIndex ?? 0;
    this.state.currentIndex = currentIndex;
    this.state.completedIndices = new Set(
      this.state.steps.flatMap((step, index) =>
        step._runtime?.completedAt !== undefined ? [String(index)] : []
      )
    );
    if (
      this.state.completedIndices.size === 0 &&
      runtime?.currentIndex !== undefined &&
      runtime.currentIndex > 0 &&
      !this.state.steps.some(
        (step) =>
          step._runtime?.startedAt !== undefined ||
          step._runtime?.completedAt !== undefined
      )
    ) {
      this.state.completedIndices = new Set(
        Array.from({ length: runtime.currentIndex }, (_, index) =>
          String(index)
        )
      );
    }
    this.state.tokenTotals = runtime?.tokenTotals;
    this.finalStepRuntime = runtime?.finalStep;
    this.activeParallelGroupRuntime = runtime?.activeParallelGroup;
    this.restoreStateMachineFromRuntime(executionState, runtime);
    this.state.results = this.state.steps.map((step, index) => ({
      prompt: getWorkflowStepText(step),
      status: this.getResultStatusFromRuntime(step, index, currentIndex),
      timestamp: new Date(),
    }));
  }

  /**
   * Merge steps from working file disk into current queue (for MCP appends during execution)
   * This preserves execution state (currentIndex, status, results) while adding new steps
   * @returns Number of new steps merged (-1 if error)
   */
  public async mergeStepsFromDisk(): Promise<number> {
    if (!this.state.workingFilePath) {
      Log.warn("[PromptQueue] mergeStepsFromDisk: No working file path set");
      return -1;
    }

    try {
      // Read working file from disk
      const workingFile = await this.readWorkingFile(
        this.state.workingFilePath
      );
      Log.trace(
        `[PromptQueue] mergeStepsFromDisk: Disk has ${workingFile.steps?.length ?? 0} steps, memory has ${this.state.steps.length} steps`
      );

      const newStepsFromDisk = this.mergeDiskDefinition(workingFile);

      if (newStepsFromDisk.length === 0) {
        Log.trace("[PromptQueue] mergeStepsFromDisk: No new steps found");
        return 0;
      }

      Log.info(
        `[PromptQueue] mergeStepsFromDisk: Found ${newStepsFromDisk.length} new steps from disk (MCP append), merging into queue`
      );

      this.onDiskStepsMergedEmitter.fire(newStepsFromDisk);

      // Update queue extension tracking
      this.state.queueExtensions++;
      this.state.lastReloadTime = Date.now();

      // Emit state change so dashboard updates
      this.emitStateChange();

      return newStepsFromDisk.length;
    } catch (error) {
      Log.error(
        "[PromptQueue] mergeStepsFromDisk: Failed to read working file",
        error as Error
      );
      return -1;
    }
  }

  /** Adopt the current working-file definition and revision into this queue. */
  public async resyncFromDisk(): Promise<void> {
    await this.workingFileManager.resyncQueueFromDisk();
  }

  /**
   * Append prompts to the current queue without clearing state
   * This method now uses working file operations for persistence
   * @param prompts - Prompts to append
   * @param source - Description of append source (e.g., filename or "MCP")
   * @param position - Where to insert prompts:
   *   - QUEUE_POSITION.NEXT: After current prompt (paused/running)
   *   - QUEUE_POSITION.BEFORE_CURRENT: Before current prompt (stopped/idle)
   *   - QUEUE_POSITION.END: At end of queue (default)
   * @param presetsPatch Presets the steps refer to, written in the same checked
   *   save as the steps (one undo); a conflicting name refuses the append.
   * @throws Error if queue is in invalid state for appending
   */
  public async appendSteps(
    steps: WorkflowStep[],
    source: string = "User append",
    position: QueuePosition = QUEUE_POSITION.END,
    parallelGroups: import("../types/CtrlYokeTypes").ParallelGroupDefinition[] = [],
    presetsPatch?: PresetsPatch
  ): Promise<string | undefined> {
    if (!this.canAppend()) {
      throw new Error("Cannot append: Queue is in cancelled or error state");
    }

    // Serialize state mutations + file write through WorkingFileManager's operation queue
    let warning: string | undefined;
    await this.workingFileManager.runInQueue(async () => {
      // Resolved before anything mutates: a conflicting name refuses the whole
      // append with nothing written.
      const mergedPresets = mergePresetsPatch(this.workflowFile, presetsPatch);
      const previousSteps = this.state.steps;
      const requestedIndex = resolveQueueInsertIndex(
        position,
        this.state.currentIndex,
        this.state.steps.length,
        this.state.parallelGroups
      );
      // A linked step keeps its link only where this workflow (with the
      // write's patch) gives its preset the same content.
      const identifiedSteps = ensureStepIds([
        ...this.state.steps,
        ...stripStepRuntime(
          adoptLinkedSteps(
            steps,
            linkScopeAfterPatch(this.workflowFile, mergedPresets)
          )
        ),
      ]).slice(this.state.steps.length);
      const placement = resolveParallelGroupInsertIndex(
        {
          steps: this.state.steps,
          parallelGroups: this.state.parallelGroups,
        },
        requestedIndex,
        PARALLEL_GROUP_INSERT_POSITIONS.AFTER
      );
      const insertIndex = placement.insertedIndex;
      this.assertInsertKeepsProtectedFailure(insertIndex);

      // Insert steps at the specified position
      const identifiedTopology = insertParallelGroupTopology(
        {
          steps: this.state.steps,
          parallelGroups: this.state.parallelGroups,
        },
        requestedIndex,
        { steps: identifiedSteps, parallelGroups }
      );
      const shiftedReferences = findShiftedStepReferences(
        previousSteps,
        identifiedTopology.steps,
        {
          finalStep: this.workflowFile?.finalStep,
          workflowDefaults: this.workflowFile,
        }
      );
      warning = describeShiftedStepReferences(
        describeStepInsertion(steps.length),
        shiftedReferences
      );

      assertNoParallelSiblingReferences(
        {
          steps: identifiedTopology.steps,
          parallelGroups: identifiedTopology.parallelGroups,
        },
        this.workflowFile
      );
      assertStartedStepPositionsPreserved(
        previousSteps,
        identifiedTopology.steps,
        "insert"
      );
      this.state.steps = identifiedTopology.steps;
      this.state.parallelGroups = identifiedTopology.parallelGroups;

      // Create new results for the inserted steps
      const newResults: PromptResult[] = steps.map((step) => ({
        prompt: getWorkflowStepText(step),
        status: STEP_STATUS.PENDING,
        timestamp: new Date(),
      }));

      // Insert results at the same position
      this.state.results.splice(insertIndex, 0, ...newResults);

      Log.info(
        `[PromptQueue] appendSteps: preserving runtime ownership (current: ${this.stateMachine.status}, completed count: ${this.state.completedIndices.size})`
      );

      const baseDefinitionRevision = this.bumpDefinitionRevision();
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      this.emitStateChange();

      // This is an intentional local definition mutation. The in-memory queue
      // already contains the append, so do not reconcile against the stale
      // pre-append disk snapshot and let disk-authoritative merge replace it.
      await this.persistDefinitionMutation(
        baseDefinitionRevision,
        mergedPresets
      );
      Log.info(
        `[PromptQueue] Working file updated. Appended ${steps.length} steps from: ${source} at position: ${position}`
      );
    });
    return warning;
  }

  /** Append a new pending member to an existing parallel group. */
  public async appendParallelGroupMember(
    group: string | number,
    step: WorkflowStep
  ): Promise<ParallelGroupMemberInsertion> {
    return this.applyParallelGroupMemberInsertion(
      "append parallel group member",
      step,
      (topology) => topology.steps.length,
      (topology, identifiedStep) =>
        appendParallelGroupMember(topology, group, identifiedStep),
      undefined
    );
  }

  /** Promote an existing queue step and a new sibling into a parallel group. */
  public async promoteStepToParallelGroup(
    stepIndex: number,
    step: WorkflowStep,
    options?: { failFast?: boolean }
  ): Promise<ParallelGroupMemberInsertion> {
    if (stepIndex < 0 || stepIndex >= this.state.steps.length) {
      throw new Error(`Invalid prompt index: ${stepIndex}`);
    }
    return this.applyParallelGroupMemberInsertion(
      "promote step to parallel group",
      step,
      () => stepIndex + 1,
      (topology, identifiedStep) =>
        promoteStepToParallelGroup(
          topology,
          stepIndex,
          identifiedStep,
          options
        ),
      (topology) =>
        topology.parallelGroups.find(
          (candidate) =>
            stepIndex >= candidate.startIndex && stepIndex <= candidate.endIndex
        )?.id
    );
  }

  /**
   * Shared read-modify-write for the two parallel-group member insertions.
   *
   * Runs inside the working-file operation queue and persists with
   * `updateWorkingFileDirect`, exactly like `insertStepAfterIndex`: the whole
   * transform must be atomic against a concurrent MCP append, and the
   * disk-authoritative merge would otherwise rebuild the queue from the
   * pre-insert snapshot and drop the member that was just added.
   */
  private async applyParallelGroupMemberInsertion(
    operation: string,
    step: WorkflowStep,
    resolveGuardIndex: (topology: ParallelGroupTopology) => number,
    transform: (
      topology: ParallelGroupTopology,
      identifiedStep: WorkflowStep
    ) => ParallelGroupTopology,
    getActiveGroupId?: (topology: ParallelGroupTopology) => string | undefined
  ): Promise<ParallelGroupMemberInsertion> {
    if (!this.canAppend()) {
      throw new Error(
        `Cannot ${operation}: Queue is in cancelled or error state`
      );
    }

    let insertion: ParallelGroupMemberInsertion | undefined;
    await this.workingFileManager.runInQueue(async () => {
      const previousSteps = this.state.steps;
      const topology = normalizeParallelGroupTopology({
        steps: this.state.steps,
        parallelGroups: this.state.parallelGroups,
      });
      const identifiedStep = ensureStepIds([...topology.steps, step]).at(-1)!;
      const guardIndex = resolveGuardIndex(topology);
      this.assertPendingRewindSuffixIndex(guardIndex, operation);
      this.assertEditableDuringExecution(guardIndex, operation);
      assertStepMutable(identifiedStep, operation);

      const nextTopology = transform(topology, identifiedStep);
      const shiftedReferences = findShiftedStepReferences(
        previousSteps,
        nextTopology.steps,
        {
          finalStep: this.workflowFile?.finalStep,
          workflowDefaults: this.workflowFile,
        }
      );

      assertNoParallelSiblingReferences(
        {
          steps: nextTopology.steps,
          parallelGroups: nextTopology.parallelGroups,
        },
        this.workflowFile
      );
      assertStartedStepPositionsPreserved(
        previousSteps,
        nextTopology.steps,
        operation
      );
      const insertIndex = nextTopology.steps.indexOf(identifiedStep);
      if (insertIndex < 0) {
        throw new Error(
          `Parallel group member was not inserted (${operation})`
        );
      }

      const activeGroupId = getActiveGroupId?.(nextTopology);
      if (
        activeGroupId &&
        this.state.currentIndex === guardIndex - 1 &&
        this.stateMachine.status === EXECUTION_STATES.RUNNING
      ) {
        this.activeParallelGroupRuntime = {
          groupId: activeGroupId,
          admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
        };
      }

      this.state.steps = nextTopology.steps;
      this.state.parallelGroups = nextTopology.parallelGroups;
      this.state.results.splice(insertIndex, 0, {
        prompt: getWorkflowStepText(identifiedStep),
        status: STEP_STATUS.PENDING,
        timestamp: new Date(),
      });
      if (insertIndex < this.state.currentIndex) {
        this.state.currentIndex += 1;
      }
      if (this.state.completedIndices.size > 0) {
        this.state.completedIndices = new Set(
          Array.from(this.state.completedIndices, (entry) => {
            const index = parseInt(entry, 10);
            return String(index >= insertIndex ? index + 1 : index);
          })
        );
      }
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      this.emitStateChange();
      await this.persistDefinitionMutation(baseDefinitionRevision);
      Log.info(
        `[PromptQueue] ${operation} at index ${insertIndex} (definitionRevision=${this.state.definitionRevision})`
      );
      insertion = {
        stepIndex: insertIndex,
        stepId: identifiedStep._runtime?.stepId,
        ...withWarning(
          describeShiftedStepReferences(
            describeStepInsertion(1),
            shiftedReferences
          )
        ),
      };
    });
    return insertion!;
  }

  /**
   * Insert a single step immediately after an existing queue index.
   * Shifts currentIndex/completedIndices as needed so the currently-selected
   * execution position continues to point at the same logical step.
   */
  public async insertStepAfterIndex(
    afterIndex: number,
    step: WorkflowStep,
    source: string = "Clipboard paste",
    presetsPatch?: PresetsPatch
  ): Promise<string | undefined> {
    if (!this.canAppend()) {
      throw new Error(
        "Cannot insert step: Queue is in cancelled or error state"
      );
    }

    const queueLength = this.state.steps.length;
    const isEmptyInsert = queueLength === 0 && afterIndex === -1;
    const isValidExistingIndex =
      queueLength > 0 && afterIndex >= 0 && afterIndex < queueLength;

    if (!isEmptyInsert && !isValidExistingIndex) {
      throw new Error(`Invalid insert index: ${afterIndex}`);
    }
    let warning: string | undefined;
    await this.workingFileManager.runInQueue(async () => {
      // Resolve the patch before anything mutates: a conflicting name refuses
      // the whole insert with nothing written.
      const mergedPresets = mergePresetsPatch(this.workflowFile, presetsPatch);
      const previousSteps = this.state.steps;
      const topology = {
        steps: this.state.steps,
        parallelGroups: this.state.parallelGroups,
      };
      const requestedIndex = afterIndex + 1;
      const placement = resolveParallelGroupInsertIndex(
        topology,
        requestedIndex,
        PARALLEL_GROUP_INSERT_POSITIONS.AFTER
      );
      const insertIndex = placement.insertedIndex;
      this.assertPendingRewindSuffixIndex(insertIndex, "insert");
      this.assertInsertKeepsProtectedFailure(insertIndex);
      // Validate the resolved destination: a request inside a live parallel
      // group is relocated after the group before it can shift started steps.
      this.assertEditableDuringExecution(insertIndex, "insert");
      const identifiedStep = ensureStepIds([
        ...this.state.steps,
        ...stripStepRuntime(
          adoptLinkedSteps(
            [step],
            linkScopeAfterPatch(this.workflowFile, mergedPresets)
          )
        ),
      ]).at(-1)!;
      const nextTopology = insertParallelGroupSteps(topology, requestedIndex, [
        identifiedStep,
      ]);
      assertStartedStepPositionsPreserved(
        previousSteps,
        nextTopology.steps,
        "insert"
      );
      const shiftedReferences = findShiftedStepReferences(
        previousSteps,
        nextTopology.steps,
        {
          finalStep: this.workflowFile?.finalStep,
          workflowDefaults: this.workflowFile,
        }
      );
      warning = describeShiftedStepReferences(
        describeStepInsertion(1),
        shiftedReferences
      );

      this.state.steps = nextTopology.steps;
      this.state.parallelGroups = nextTopology.parallelGroups;
      this.state.results.splice(insertIndex, 0, {
        prompt: getWorkflowStepText(identifiedStep),
        status: STEP_STATUS.PENDING,
        timestamp: new Date(),
      });

      // Only an insert strictly inside the completed prefix shifts the pointer.
      // An insert *at* `currentIndex` (reachable while paused or during a pending
      // rewind, where `currentIndex` is a not-yet-started step) must leave the
      // pointer alone so the inserted step is the next one to run — shifting it
      // would push the new step into the already-consumed region and skip it.
      if (insertIndex < this.state.currentIndex) {
        this.state.currentIndex += 1;
      }

      if (this.state.completedIndices.size > 0) {
        const updated = new Set<string>();
        for (const entry of this.state.completedIndices) {
          const index = parseInt(entry, 10);
          updated.add(String(index >= insertIndex ? index + 1 : index));
        }
        this.state.completedIndices = updated;
      }

      const baseDefinitionRevision = this.bumpDefinitionRevision();
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      this.emitStateChange();
      // Intentional local definition mutation — same reasoning as `appendSteps`.
      // The merge in `updateWorkingFileDirect` is disk-authoritative for order
      // and topology, so letting it run here would rebuild the queue from the
      // pre-insert disk snapshot and drop the step that was just inserted.
      // The presets ride the same checked write as the step, so one undo
      // removes both and a revision conflict drops both.
      await this.persistDefinitionMutation(
        baseDefinitionRevision,
        mergedPresets
      );
      Log.info(
        `[PromptQueue] Inserted step from ${source} after index ${afterIndex} (insertIndex=${insertIndex})`
      );
    });
    return warning;
  }

  /**
   * Check if queue can accept appended prompts
   * @returns true if queue state allows appending
   */
  public canAppend(): boolean {
    return this.stateMachine.status !== EXECUTION_STATES.CANCELLING;
  }

  // ==================== Working File Operations (delegated to WorkingFileManager) ====================

  /**
   * Create working file from original prompt file
   * @param nameForFile Display name or file path used to generate the working file's filename
   * @param prompts Prompts to store in working file
   * @param workspaceFolderPath Path to the current workspace folder root
   * @param originalFilePath The true source file path (if any). Only set for file-based workflows;
   *   leave undefined for ephemeral/dashboard-created workflows so the save dialog defaults correctly.
   * @returns Path to created working file
   */
  public async createWorkingFile(
    nameForFile: string,
    prompts: WorkflowStep[],
    workspaceFolderPath: string,
    originalFilePath?: string,
    options?: WorkflowLineageCreationOptions,
    parallelGroups: import("../types/CtrlYokeTypes").ParallelGroupDefinition[] = []
  ): Promise<string> {
    this.workingFileWorkspaceRoot = workspaceFolderPath;
    // Compute workflow name and store back into state so loadPrompts preserves it
    const computedWorkflowName =
      this.state.workflowName || PromptQueue.extractWorkflowName(nameForFile);
    this.state.workflowName = computedWorkflowName;
    const identifiedPrompts = ensureStepIds(prompts);
    prompts.splice(0, prompts.length, ...identifiedPrompts);

    const { workingFilePath, workflowKey } =
      await this.workingFileManager.createWorkingFile(
        nameForFile,
        prompts,
        workspaceFolderPath,
        computedWorkflowName,
        originalFilePath,
        options,
        parallelGroups
      );

    this.adoptCreatedWorkingFile(workingFilePath, workflowKey);
    return workingFilePath;
  }

  /**
   * Stage a joined child's launch (design §4.3): no draft is written. The
   * launch loads its built definition with `loadPrompts`, and
   * {@link promoteChildRun} writes the run from it when it starts.
   * @returns The staged working file path the launch is addressed by
   */
  public async stageChildRunLaunch(
    workspaceFolderPath: string,
    target: ChildRunLaunchTarget,
    workflowName: string
  ): Promise<string> {
    this.workingFileWorkspaceRoot = workspaceFolderPath;
    this.state.workflowName = workflowName;
    const workingFilePath = await this.workingFileManager.stageChildRunLaunch(
      workspaceFolderPath,
      target
    );
    this.adoptCreatedWorkingFile(workingFilePath, undefined, target);
    return workingFilePath;
  }

  /**
   * Bind the queue to a just-created working file and its lineage identity.
   * A child run launch has none: it is published under its parent run when
   * it starts (see `promoteChildRun`).
   */
  private adoptCreatedWorkingFile(
    workingFilePath: string,
    workflowKey: WorkflowKey | undefined,
    childRun?: ChildRunLaunchTarget
  ): void {
    this.state.workingFilePath = workingFilePath;
    this.state.workflowKey = workflowKey;
    this.state.runRef = undefined;
    this.state.childRun = undefined;
    this.pendingChildRunLaunch = childRun;
    this.state.definitionRevision = 1;
    this.childTimelineRevision = undefined;
    this.emitStateChange();
  }

  /**
   * Promotes the lineage's draft (or previous run) into a freshly allocated run, using
   * the queue's current in-memory definition/runtime as the new run's starting state.
   * Returns `null` if this queue has no lineage yet (e.g. a manual-run source file that
   * was never loaded through `createWorkingFile`).
   */
  public async promoteToNewRun(
    workspaceFolderPath: string,
    startedAt: number,
    launchContext?: ChildRunLaunchContext,
    /** A RunRef this instance already holds the lineage's runner lock under. */
    reservedRunRef?: RunRef
  ): Promise<{
    workingFilePath: string;
    runRef: RunRef;
    runId: number;
    runDir: string;
    stagingRunDir: string;
    stagingWorkingFilePath: string;
    allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun;
  } | null> {
    this.workingFileWorkspaceRoot = workspaceFolderPath;
    const workflowKey = this.state.workflowKey;
    if (!workflowKey) {
      return null;
    }

    const identifiedSteps = ensureStepIds(this.state.steps);
    this.state.steps = identifiedSteps;
    if (this.workflowFile) {
      this.workflowFile = { ...this.workflowFile, steps: [...identifiedSteps] };
    }

    const result = await this.workingFileManager.promoteToNewRun(
      workspaceFolderPath,
      workflowKey,
      startedAt,
      launchContext,
      reservedRunRef
    );

    this.state.workingFilePath = result.workingFilePath;
    this.state.runRef = result.runRef;
    // A promoted run starts its own definition-revision sequence (mirrors the
    // hardcoded `definitionRevision: 1` WorkingFileManager.promoteToNewRun writes).
    this.state.definitionRevision = 1;
    this.childTimelineRevision = undefined;
    this.state.tokenTotals = undefined;
    this.emitStateChange();

    return {
      workingFilePath: result.workingFilePath,
      runRef: result.runRef,
      runId: result.runId,
      runDir: result.runDir,
      stagingRunDir: result.stagingRunDir,
      stagingWorkingFilePath: result.stagingWorkingFilePath,
      allocation: result.allocation,
    };
  }

  /** The parent run and segment a loaded, not yet started child run publishes under. */
  public getPendingChildRunLaunch(): ChildRunLaunchTarget | undefined {
    return this.pendingChildRunLaunch;
  }

  /**
   * Publishes a loaded child run launch (see {@link getPendingChildRunLaunch})
   * as the next attempt under its parent run. The queue's identity becomes
   * the child address; `workflowKey`/`runRef` stay undefined (Q1).
   */
  public async promoteChildRun(
    workspaceFolderPath: string,
    startedAt: number,
    launchContext?: ChildRunLaunchContext
  ): Promise<{
    workingFilePath: string;
    address: ChildRunAddress;
    runDir: string;
    runId: number;
  }> {
    const target = this.pendingChildRunLaunch;
    if (!target) {
      throw new Error("This queue has no child run launch to publish");
    }
    this.workingFileWorkspaceRoot = workspaceFolderPath;
    const identifiedSteps = ensureStepIds(this.state.steps);
    if (
      identifiedSteps.some((step, index) => step !== this.state.steps[index])
    ) {
      this.state.steps = identifiedSteps;
      if (this.workflowFile) {
        this.workflowFile = { ...this.workflowFile, steps: identifiedSteps };
      }
    }
    const result = await this.workingFileManager.promoteChildRun(
      workspaceFolderPath,
      target,
      startedAt,
      launchContext,
      // A joined child's launch staged no draft: the run starts from the
      // definition it loaded (design §4.3).
      launchContext?.definitionInputs ? this.workflowFile : undefined
    );
    if (result.definitionChanged && result.launchedDefinition) {
      const definition = result.launchedDefinition;
      const runtimeById = new Map(
        this.state.steps.map((step) => [step._runtime?.stepId, step._runtime])
      );
      const resultsById = new Map(
        this.state.steps.map((step, index) => [
          step._runtime?.stepId,
          this.state.results[index],
        ])
      );
      this.state.steps = (definition.steps ?? []).map((step) => {
        const runtime = runtimeById.get(step._runtime?.stepId);
        return runtime ? { ...step, _runtime: runtime } : step;
      });
      this.state.results = this.state.steps.map((step) => {
        const previous = resultsById.get(step._runtime?.stepId);
        if (!previous) return createPendingResult(step);
        previous.prompt = getWorkflowStepText(step);
        return previous;
      });
      this.state.parallelGroups = definition.parallelGroups ?? [];
      this.workflowFile = {
        ...definition,
        steps: this.state.steps,
        ...this.adoptDiskFinalStepDefinition(definition.finalStep),
      };
    }
    this.pendingChildRunLaunch = undefined;
    this.state.workingFilePath = result.workingFilePath;
    this.state.workflowKey = undefined;
    this.state.runRef = undefined;
    this.state.childRun = result.address;
    this.state.definitionRevision =
      result.launchedDefinition?.definitionRevision ?? 1;
    this.childTimelineRevision = undefined;
    this.emitStateChange();
    return result;
  }

  /**
   * The state root run storage is resolved from, for a queue that reads its
   * working file before it has created or promoted one (a restore). A joined
   * child is read through `ChildRunStore`, which needs it.
   */
  public setWorkingFileWorkspaceRoot(root: string | undefined): void {
    if (root) this.workingFileWorkspaceRoot = root;
  }

  /**
   * The revision this run's timeline records attempts under: a joined child's
   * own counter (design §5.5), else the definition revision. A joined child's
   * `definitionRevision` is its root's, which moves with every unrelated root
   * edit and is not a revision of the child's definition.
   */
  public getTimelineRevision(): number {
    return this.childTimelineRevision ?? this.state.definitionRevision;
  }

  /** Whether this queue runs a joined child, whose timeline is its own (§5.5). */
  public hasChildTimeline(): boolean {
    return this.childTimelineRevision !== undefined;
  }

  /**
   * Read working file
   * @param workingFilePath Path to working file
   * @returns Parsed working file
   */
  public async readWorkingFile(workingFilePath: string): Promise<WorkingFile> {
    return this.workingFileManager.readWorkingFile(workingFilePath);
  }

  /**
   * Update working file with current queue state
   * This is called after prompt completion, append, or any queue modification
   * @param skipMerge If true, writes memory state directly without checking for MCP changes (used for deletes/updates)
   */
  public async updateWorkingFile(skipMerge: boolean = false): Promise<void> {
    return this.workingFileManager.updateWorkingFile(skipMerge);
  }

  /** Persist a typed patch to the disk-authoritative worktree runtime block. */
  public async updateWorktreeRuntime(
    patch: WorkingFileWorktreeRuntimePatch
  ): Promise<void> {
    return this.workingFileManager.updateWorktreeRuntime(patch);
  }

  /** Persist a durable notice for an inherited worktree default degradation. */
  public async updateWorktreeNotice(notice: string): Promise<void> {
    return this.workingFileManager.updateWorktreeNotice(notice);
  }

  /**
   * Get runtime state for workflow-level finalStep execution.
   */
  public getFinalStepRuntime(): FinalStepRuntimeState | undefined {
    return this.finalStepRuntime ? { ...this.finalStepRuntime } : undefined;
  }

  /**
   * Persist the next final-step loop number before an explicit continuation
   * reaches the final phase.  The response/session array is deliberately
   * retained: it belongs to the preserved prefix of this run.
   */
  public async prepareFinalStepContinuation(
    nextLoopIndex: number
  ): Promise<void> {
    const next = advanceFinalStepRuntimeForContinuation(
      this.finalStepRuntime,
      nextLoopIndex
    );
    if (!next) {
      return;
    }
    this.finalStepRuntime = next;
    await this.updateWorkingFile();
  }

  /**
   * Applies a durable rewind already written by `WorkingFileManager` to the
   * live queue. It deliberately does not persist: the manager has just made
   * the disk transition atomically under the lineage/working-file locks.
   */
  public applyPendingRewind(
    fromStepIndex: number,
    baseDefinitionRevision: number,
    definitionRevision: number,
    preservePausedState: boolean
  ): void {
    const topology = normalizeParallelGroupTopology({
      steps: this.state.steps,
      parallelGroups: this.state.parallelGroups,
    });
    const boundary = snapParallelGroupIndex(topology, fromStepIndex);
    this.state.steps.forEach((step, index) => {
      if (index >= boundary) {
        this.archiveStepRuntime(step, index, "beginPendingRewind");
      }
    });
    this.state.steps = topology.steps.map((step, index) =>
      index < boundary
        ? stripViewOnlyWorkflowStepFields(step)
        : stripViewOnlyWorkflowStepFields(resetStepRuntimeForRewind(step))
    );
    this.state.results = this.state.results.map((result, index) =>
      index < boundary ? result : { ...result, status: STEP_STATUS.PENDING }
    );
    this.state.parallelGroups = topology.parallelGroups;
    this.state.currentIndex = boundary;
    this.state.completedIndices = new Set<string>(
      Array.from({ length: boundary }, (_, index) => String(index))
    );
    this.state.definitionRevision = definitionRevision;
    this.state.pendingRewind = {
      fromStepIndex: boundary,
      baseDefinitionRevision,
    };
    if (this.workflowFile) {
      this.workflowFile = {
        ...this.workflowFile,
        steps: [...this.state.steps],
        parallelGroups: this.state.parallelGroups,
      };
    }
    if (!preservePausedState) {
      this.stateMachine.reset();
    }
    this.emitStateChange();
  }

  /**
   * Forget an in-memory pending rewind once it can no longer be pending: the
   * continuation was committed on disk, or this run is starting to execute.
   * Nothing is written here — every runtime write serializes `pendingRewind`
   * from memory, so the next one persists the cleared state. Leaving it set
   * is what let a stale instance write the flag back into a committed run.
   */
  public clearPendingRewind(): void {
    if (!this.state.pendingRewind) {
      return;
    }
    Log.debug(
      `[PromptQueue] Cleared in-memory pendingRewind (fromStepIndex=${this.state.pendingRewind.fromStepIndex})`
    );
    this.state.pendingRewind = undefined;
  }

  /**
   * Persist durable runtime state for workflow-level finalStep execution.
   */
  public async setFinalStepRuntime(
    runtime: FinalStepRuntimeState | undefined
  ): Promise<void> {
    this.finalStepRuntime = runtime;
    await this.updateWorkingFile();
  }

  /**
   * Update workflow-level properties in the working file (atomic + serialized).
   */
  public async updateWorkingFileProperties(
    properties: Record<string, unknown>,
    options: {
      onlyIfUndefined?: boolean;
      ensureHarnessAndModel?: boolean;
      allowDeletes?: boolean;
      /** Keys of `properties` whose values were backfilled from settings. */
      settingsDefaultedKeys?: readonly string[];
      /** `vars` names the CLI's `--var` supplied, recorded in `_runtime.cliVarNames`. */
      cliVarNames?: readonly string[];
      /** The settings the root's defaults were computed from (first write wins). */
      settingsSnapshot?: RunSettingsSnapshot;
      resolveProperties?: (workingFile: WorkingFile) => Record<string, unknown>;
      /** Step presets this write renames (old name to new name). */
      stepPresetRenames?: Readonly<Record<string, string>>;
    } = {}
  ): Promise<WorkingFilePropertiesResult | null> {
    return this.workingFileManager.updateWorkingFileProperties(
      properties,
      options
    );
  }

  /** Guard the next definition write against a stale addressed client snapshot. */
  public expectDefinitionRevision(revision: number | undefined): void {
    this.workingFileManager.expectDefinitionRevision(revision);
  }

  /**
   * Emit state change event
   */
  private emitStateChange(): void {
    this.onStateChanged.fire(this.getState());
  }

  /**
   * Bump the in-memory definition revision counter and return the revision the
   * mutation was based on. Call from every step-definition mutation
   * (append/insert/replace/delete/reorder) — never for pure runtime persistence
   * (completion, pause/resume, session metadata) — and hand the returned base
   * to {@link persistDefinitionMutation} in the same queued operation.
   */
  private bumpDefinitionRevision(): number {
    const baseDefinitionRevision = this.state.definitionRevision ?? 1;
    this.state.definitionRevision = baseDefinitionRevision + 1;
    return baseDefinitionRevision;
  }

  /**
   * Persist a local definition mutation. The write is checked against disk
   * under the working-file lock: if another process moved the definition past
   * `baseDefinitionRevision`, the mutation is rejected and the queue resyncs
   * from disk instead of overwriting (and silently dropping) that change.
   */
  private async persistDefinitionMutation(
    baseDefinitionRevision: number,
    definitionProperties?: Record<string, unknown>
  ): Promise<void> {
    await this.workingFileManager.persistDefinitionMutationDirect(
      baseDefinitionRevision,
      false,
      definitionProperties
    );
    // The write is durable (or, for a queue with no working file such as an
    // inline projection's, there is nothing to write): put the properties on
    // the in-memory definition.
    this.applyDefinitionProperties(definitionProperties);
  }

  /**
   * The queue's `stepPresets` map just changed from `previous` (the new map is
   * already on the cached definition): re-expand, retarget or detach the
   * pending linked steps and the final step, in memory. For a queue with no
   * working file (an inline projection's); a queue with one gets the same
   * rewrite inside `WorkingFileManager.updateWorkingFileProperties`.
   *
   * @returns whether any step changed
   */
  public async reexpandLinkedStepsForStepPresets(
    previous: Readonly<Record<string, StepPreset>> | undefined,
    renames?: Readonly<Record<string, string>>
  ): Promise<boolean> {
    let changed = false;
    await this.workingFileManager.runInQueue(async () => {
      const view = {
        steps: [...this.state.steps],
        finalStep: this.workflowFile?.finalStep,
        stepPresets: this.workflowFile?.stepPresets,
        conditions: this.workflowFile?.conditions,
      };
      changed = reexpandLinkedStepsForPresetChange(
        view,
        previous,
        "inline step preset edit",
        renames
      );
      if (!changed) return;
      const steps = view.steps as WorkflowStep[];
      this.state.steps = steps;
      this.state.results = this.state.results.map((result, index) =>
        result.status === STEP_STATUS.PENDING && steps[index]
          ? { ...result, prompt: getWorkflowStepText(steps[index]) }
          : result
      );
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...steps],
            ...(view.finalStep
              ? { finalStep: view.finalStep as WorkflowStep }
              : {}),
          }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      await this.persistDefinitionMutation(baseDefinitionRevision);
      this.emitStateChange();
    });
    return changed;
  }

  /**
   * Put root properties (a merged presets patch) on the cached definition.
   * The one place that applies a merged presets patch to a queue's memory.
   */
  applyDefinitionProperties(
    properties: Readonly<Record<string, unknown>> | undefined
  ): void {
    for (const [key, value] of Object.entries(properties ?? {})) {
      this.updateWorkflowProperty(key, value);
    }
  }

  /**
   * Disk-authoritative merge that also adopts the disk definition revision.
   * Merging another writer's steps without its revision leaves memory holding
   * a superseded number that is then republished to clients (their next edit
   * conflicts spuriously) and handed to the timeline as the definition the
   * merged steps belong to (so their snapshot is never committed).
   */
  private mergeDiskDefinition(workingFile: WorkingFile): WorkflowStep[] {
    const diskIsNewer =
      (workingFile.definitionRevision ?? 1) >
      (this.state.definitionRevision ?? 1);
    const newStepsFromDisk = this.mergeDiskSteps(
      workingFile.steps ?? [],
      workingFile.parallelGroups,
      {
        diskActiveParallelGroup: workingFile._runtime?.activeParallelGroup,
        diskFinalStep: workingFile.finalStep,
      }
    );
    // Root settings follow the same rule as the steps: the newer definition
    // wins. An equal or older disk revision is a copy of what this queue
    // already holds (or lags a local edit not yet flushed), never a source.
    const adoptedRootKeys = diskIsNewer
      ? this.adoptDiskRootSettings(workingFile)
      : [];
    this.state.definitionRevision = Math.max(
      this.state.definitionRevision ?? 1,
      workingFile.definitionRevision ?? 1
    );
    if (adoptedRootKeys.length > 0) {
      this.onDiskRootPropertiesMergedEmitter.fire(adoptedRootKeys);
      this.emitStateChange();
    }
    return newStepsFromDisk;
  }

  /**
   * Take the root settings keys of a newer disk definition into the cached
   * definition the executor resolves every dispatch against, except the keys
   * a running workflow locks. `RunStartView` memoizes by authored value, so a
   * changed root re-resolves on its own. `_runtime.settingsDefaultedKeys` is
   * disk's alone (the queue's writes carry disk's `_runtime` forward), so it
   * stays consistent with the adopted values without a copy here.
   *
   * @returns the keys that changed
   */
  private adoptDiskRootSettings(workingFile: WorkingFile): string[] {
    if (!this.workflowFile) return [];
    const { definition, changedKeys } = adoptDiskRootKeys(
      this.workflowFile,
      workingFile,
      this.lockedRootKeys
    );
    this.workflowFile = definition;
    return changedKeys;
  }

  /**
   * Persist step definitions the caller changed in place (the CLI's `--force`
   * harness/model overrides write through `getState().steps`) as a checked
   * definition mutation. A runtime-only flush would merge a concurrently
   * committed definition from disk over them and drop the overrides without a
   * word; this bumps the revision instead, so a writer that landed since the
   * queue's last merge is detected: the write is refused with a
   * `DefinitionRevisionConflictError` and the queue resyncs from disk. The
   * caller re-applies its overrides to the resynced definition or gives up.
   * Root/final-step property writes can accompany the step edits in the same
   * checked save; undefined values clear properties. Only the forced-override
   * retry opts into adopting the competing root definition on a conflict.
   */
  public async commitInPlaceStepEdits(
    properties: Record<string, unknown> = {},
    adoptRootOnConflict = false
  ): Promise<void> {
    await this.workingFileManager.runInQueue(async () => {
      this.adoptRootOnConflict = adoptRootOnConflict;
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      try {
        await this.workingFileManager.persistDefinitionMutationDirect(
          baseDefinitionRevision,
          false,
          properties
        );
      } finally {
        this.adoptRootOnConflict = false;
      }
      this.emitStateChange();
    });
  }

  /** Update only authored colors. Color is legal on completed steps. */
  public async updatePromptColors(
    indices: number[],
    color: string | null
  ): Promise<void> {
    await this.workingFileManager.runInQueue(async () => {
      const unique = [...new Set(indices)];
      if (unique.length !== indices.length || unique.length === 0) {
        throw new Error(
          "Color indices must be a non-empty set of unique indices"
        );
      }
      for (const index of unique) {
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          index >= this.state.steps.length
        ) {
          throw new Error(`Invalid prompt index: ${index}`);
        }
      }
      const steps = [...this.state.steps];
      for (const index of unique) {
        steps[index] = {
          ...steps[index],
          color: color ?? undefined,
        } as WorkflowStep;
      }
      this.state.steps = steps;
      this.workflowFile = this.workflowFile
        ? { ...this.workflowFile, steps: [...steps] }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      await this.persistDefinitionMutation(baseDefinitionRevision);
      this.emitStateChange();
    });
  }

  /**
   * Atomically apply one sparse property patch to multiple editable steps.
   * `presetsPatch` is written in the same checked save; a conflicting name
   * refuses the update.
   */
  public async updateSteps(
    indices: number[],
    properties: Record<string, unknown>,
    clearProperties?: string[],
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    mergePresetsPatch(
      this.workflowFile,
      presetsPatch,
      PRESETS_PATCH_ACTIONS.UPDATE_STEPS
    );
    await this.rewindFailureTargetedBy(indices);
    await this.workingFileManager.runInQueue(async () => {
      // Resolved before anything mutates: a conflict refuses the update.
      const mergedPresets = mergePresetsPatch(
        this.workflowFile,
        presetsPatch,
        PRESETS_PATCH_ACTIONS.UPDATE_STEPS
      );
      const unique = [...new Set(indices)];
      if (unique.length !== indices.length || unique.length === 0) {
        throw new Error(
          "Update indices must be a non-empty set of unique indices"
        );
      }
      for (const index of unique) {
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          index >= this.state.steps.length
        ) {
          throw new Error(`Invalid prompt index: ${index}`);
        }
        this.assertPendingRewindSuffixIndex(index, "update");
        const step = this.state.steps[index];
        if (
          this.stateMachine.status === EXECUTION_STATES.COMPLETED ||
          index < this.state.currentIndex ||
          this.state.completedIndices.has(String(index)) ||
          step._runtime?.completedAt !== undefined ||
          step._runtime?.terminalStatus !== undefined
        ) {
          throw new Error("Cannot update a completed step");
        }
        assertStepMutable(step, "update");
        this.assertEditableDuringExecution(index, "update");
        assertBulkWorkflowStepUpdateAllowed(
          step,
          index,
          properties,
          clearProperties
        );
      }

      const nextSteps = [...this.state.steps];
      for (const index of unique) {
        nextSteps[index] = mergeWorkflowStepUpdate(
          this.state.steps[index],
          properties as Partial<WorkflowStep>,
          clearProperties
        );
      }
      assertNoParallelSiblingReferences(
        { steps: nextSteps, parallelGroups: this.state.parallelGroups },
        this.workflowFile
      );
      this.state.steps = nextSteps;
      this.workflowFile = this.workflowFile
        ? { ...this.workflowFile, steps: [...nextSteps] }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      await this.persistDefinitionMutation(
        baseDefinitionRevision,
        mergedPresets
      );
      this.emitStateChange();
    });
  }

  /**
   * Replace a step in the queue entirely (no merge).
   * Use this when the step type changes (e.g. PromptStep → ScriptStep) so stale
   * fields from the previous type are not carried over.
   * @param index - Step index (0-based)
   * @param step  - Replacement step
   * @param presetsPatch - Presets the step refers to, written in the same
   *   checked save as the step; a conflicting name refuses the replace.
   * @throws Error if index is out of range
   */
  public async replaceStep(
    index: number,
    step: WorkflowStep,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    mergePresetsPatch(
      this.workflowFile,
      presetsPatch,
      PRESETS_PATCH_ACTIONS.SAVE_STEP
    );
    await this.rewindFailureTargetedBy([index]);
    // Mutation and write run as one serialized operation, so no other
    // queued write can persist (or disk-merge away) the half-applied state.
    await this.workingFileManager.runInQueue(() =>
      this.replaceStepInOperation(index, step, presetsPatch)
    );
  }

  /**
   * Replace the queue step whose `stepId` is `stepId` with `build(existing)`.
   * The step is resolved inside the queue's serialized operation, against the
   * definition the write is about to persist, so a concurrent insert or
   * reorder cannot redirect the replacement to another position. `build` may
   * throw to refuse (for example when the step has started).
   */
  public async replaceStepById(
    stepId: string,
    build: (existing: WorkflowStep) => WorkflowStep,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    await this.workingFileManager.runInQueue(async () => {
      const index = findStepIndexById(this.state.steps, stepId);
      if (index === -1) {
        throw new Error(`Step ${stepId} is no longer in this workflow`);
      }
      await this.replaceStepInOperation(
        index,
        build(this.state.steps[index]),
        presetsPatch
      );
    });
  }

  private async replaceStepInOperation(
    index: number,
    step: WorkflowStep,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    if (index < 0 || index >= this.state.steps.length) {
      throw new Error(`Invalid prompt index: ${index}`);
    }
    // Resolved before anything mutates: a conflict refuses the replace.
    const mergedPresets = mergePresetsPatch(
      this.workflowFile,
      presetsPatch,
      PRESETS_PATCH_ACTIONS.SAVE_STEP
    );
    this.assertPendingRewindSuffixIndex(index, "replace");
    this.assertEditableDuringExecution(index, "replace");
    const existingStepId = this.state.steps[index]._runtime?.stepId;
    const carried = carryResolvedWorkflow(this.state.steps[index], step);
    // A step arriving linked keeps its link only when this definition (with
    // the same write's patch) expands the preset to the same content.
    const [adopted] = adoptLinkedSteps(
      [carried],
      linkScopeAfterPatch(this.workflowFile, mergedPresets)
    );
    const replacement: WorkflowStep =
      existingStepId === undefined
        ? adopted
        : { ...adopted, _runtime: { stepId: existingStepId } };
    const nextTopology = replaceParallelGroupStep(
      {
        steps: this.state.steps,
        parallelGroups: this.state.parallelGroups,
      },
      index,
      replacement
    );
    assertNoParallelSiblingReferences(nextTopology, this.workflowFile);
    assertStartedStepPositionsPreserved(
      this.state.steps,
      nextTopology.steps,
      "replace"
    );
    this.state.steps = nextTopology.steps;
    this.state.parallelGroups = nextTopology.parallelGroups;
    this.workflowFile = this.workflowFile
      ? {
          ...this.workflowFile,
          steps: [...this.state.steps],
          parallelGroups: this.state.parallelGroups,
        }
      : this.workflowFile;
    const baseDefinitionRevision = this.bumpDefinitionRevision();
    await this.persistDefinitionMutation(baseDefinitionRevision, mergedPresets);
    this.emitStateChange();
    Log.debug(`[PromptQueue] Replaced step at index ${index}`);
  }

  /**
   * Delete one or more steps from the queue as a single atomic mutation.
   * @param indices - Unique step indices (0-based); every index is validated
   *   before anything changes, so one bad index rejects the whole batch.
   * @throws Error if any index is out of range or duplicated, or (while
   *   executing) if any step is the running step or an already-completed step —
   *   only the pending tail after the running step is deletable mid-run.
   * @returns A warning naming steps whose references the removal affected, if any.
   */
  public async deletePrompts(indices: number[]): Promise<string | undefined> {
    const protectedFailure = this.getProtectedTerminalFailure();
    if (protectedFailure.indices.some((index) => indices.includes(index))) {
      throw new Error(
        terminalFailureMutationMessage(
          "remove",
          protectedFailure.inParallelGroup
        )
      );
    }
    await this.rewindFailureTargetedBy(indices);
    let warning: string | undefined;
    // Mutation and write run as one serialized operation, so no other
    // queued write can persist (or disk-merge away) the half-applied state.
    await this.workingFileManager.runInQueue(async () => {
      const unique = [...new Set(indices)];
      if (unique.length !== indices.length || unique.length === 0) {
        throw new Error(
          "Delete indices must be a non-empty set of unique indices"
        );
      }
      for (const index of unique) {
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          index >= this.state.steps.length
        ) {
          throw new Error(`Invalid prompt index: ${index}`);
        }
        this.assertPendingRewindSuffixIndex(index, "delete");
        this.assertEditableDuringExecution(index, "delete");
      }
      // Derive and validate the final group topology before changing runtime or
      // queue state. This allows deleting several members as one atomic edit.
      const nextTopology = deleteParallelGroupSteps(
        { steps: this.state.steps, parallelGroups: this.state.parallelGroups },
        unique
      );
      const previousSteps = this.state.steps;
      const shiftedReferences = findShiftedStepReferences(
        previousSteps,
        nextTopology.steps,
        {
          finalStep: this.workflowFile?.finalStep,
          workflowDefaults: this.workflowFile,
        }
      );

      if (this.isExecutionActive) {
        assertStartedStepPositionsPreserved(
          previousSteps,
          nextTopology.steps,
          "delete"
        );
      }
      warning = describeShiftedStepReferences(
        describeStepRemoval(unique),
        shiftedReferences
      );
      for (const index of unique) {
        this.archiveStepRuntime(this.state.steps[index], index, "deletePrompt");
      }
      for (const index of [...unique].sort((a, b) => b - a)) {
        this.removeStepAt(index);
      }
      this.state.steps = nextTopology.steps;
      this.state.parallelGroups = nextTopology.parallelGroups;
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;

      const baseDefinitionRevision = this.bumpDefinitionRevision();

      // Persist to working file (skip merge to avoid undoing the delete)
      await this.persistDefinitionMutation(baseDefinitionRevision);

      // Emit state change
      this.emitStateChange();

      Log.debug(
        `[PromptQueue] Deleted prompts at indices ${unique.join(", ")}`
      );
    });
    return warning;
  }

  private removeStepAt(index: number): void {
    this.state.steps.splice(index, 1);
    if (index < this.state.currentIndex) this.state.currentIndex--;
    const updated = new Set<string>();
    for (const entry of this.state.completedIndices) {
      const n = Number.parseInt(entry, 10);
      if (n < index) updated.add(entry);
      else if (n > index) updated.add(String(n - 1));
    }
    this.state.completedIndices = updated;
    if (this.state.results.length > index) this.state.results.splice(index, 1);
  }

  /**
   * Update workflow name in working file
   * @param workflowName - New workflow name
   */
  public async updateWorkflowName(workflowName: string): Promise<void> {
    this.assertNoPendingRewindWorkflowMutation("rename the workflow");
    this.syncWorkflowName(workflowName);
  }

  /**
   * Mirror the lineage descriptor's authoritative name into memory. Unlike
   * `updateWorkflowName` this is not a user rename, so it is not blocked by a
   * pending continuation — a reload that binds (or re-binds) a run with a
   * pending rewind must still be able to pick up the name it already has.
   */
  public syncWorkflowName(workflowName: string): void {
    this.state.workflowName = workflowName;
    this.emitStateChange();
    Log.debug(
      `[PromptQueue] Updated in-memory workflow name to: ${workflowName}`
    );
  }

  /**
   * Reorder the pending (not-yet-executed) prompts.
   * @param newPendingOrder Positions within the current pending slice (0-based)
   *   in the desired new order. These are slice-relative indices, not absolute
   *   indices into the full prompts array. Using absolute indices would break on
   *   the second reorder because state.steps has already been mutated.
   */
  async reorderPendingPrompts(
    newPendingOrder: number[],
    pendingGroups?: PendingParallelGroupRange[]
  ): Promise<string | undefined> {
    // The order is relative to the pending range it covers, which starts at
    // the rewound failure when the dashboard includes it.
    const rangeStart = this.state.steps.length - newPendingOrder.length;
    const protectedFailure = this.getProtectedTerminalFailure();
    const includesFailure = protectedFailure.indices.some(
      (index) => index >= rangeStart
    );
    if (
      reorderMovesProtectedFailure(
        protectedFailure.indices,
        rangeStart,
        newPendingOrder.map((position) => position + rangeStart)
      )
    ) {
      throw new Error(
        terminalFailureMutationMessage(
          "reorder",
          protectedFailure.inParallelGroup
        )
      );
    }
    if (includesFailure) {
      await this.rewindTerminalFailureForContinuation();
    }
    if (
      this.hasInFlightStep &&
      !this.state.pendingRewind &&
      newPendingOrder[0] !== 0
    ) {
      const currentStep = this.state.steps[this.state.currentIndex];
      assertStepMutable(currentStep, "reorder");
      // Legacy in-memory tests/files may advance the execution head before
      // the claim marker is reflected in the queue object.
      if (!hasStarted(currentStep)) {
        throw new Error(
          "Cannot reorder the currently executing step while the workflow is running"
        );
      }
    }
    // Serialize with the executor's own working-file writes (parity with
    // insert/delete) so a mid-run reorder cannot race a step-completion write.
    let warning: string | undefined;
    await this.workingFileManager.runInQueue(async () => {
      const currentIndex = this.state.currentIndex;
      const previousSteps = this.state.steps;
      const doneResults = this.state.results.slice(0, currentIndex);
      const pendingPrompts = this.state.steps.slice(currentIndex);
      const pendingResults = this.state.results.slice(currentIndex);
      const nextTopology = reorderParallelGroupPendingSteps(
        {
          steps: this.state.steps,
          parallelGroups: this.state.parallelGroups,
        },
        currentIndex,
        newPendingOrder,
        pendingGroups,
        this.hasInFlightStep
      );
      assertStartedStepPositionsPreserved(
        previousSteps,
        nextTopology.steps,
        "reorder"
      );
      const shiftedReferences = findShiftedStepReferences(
        previousSteps,
        nextTopology.steps,
        {
          workflowDefaults: this.workflowFile,
          finalStep: this.workflowFile?.finalStep,
        }
      );
      warning = describeShiftedStepReferences(
        STEP_REFERENCE_CHANGES.REORDER,
        shiftedReferences
      );

      assertNoParallelSiblingReferences(
        {
          steps: nextTopology.steps,
          parallelGroups: nextTopology.parallelGroups,
        },
        this.workflowFile
      );
      const newPending = nextTopology.steps.slice(currentIndex);
      const newPendingResults = newPending.map((step) => {
        const sourceIndex = pendingPrompts.indexOf(step);
        if (sourceIndex < 0) {
          throw new Error("Pending reorder lost a step");
        }
        return pendingResults[sourceIndex];
      });
      this.state.steps = nextTopology.steps;
      this.state.parallelGroups = nextTopology.parallelGroups;
      this.state.results = [...doneResults, ...newPendingResults];
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      this.emitStateChange();
      // Intentional local definition mutation — same reasoning as `appendSteps`.
      // A reorder is expressed entirely in memory, and the merge in
      // `updateWorkingFileDirect` treats disk as authoritative for both step
      // order and parallel-group topology, so running it here would restore
      // the pre-reorder disk snapshot and silently discard the move (and any
      // group the reorder created).
      await this.persistDefinitionMutation(baseDefinitionRevision);
    });
    return warning;
  }

  /**
   * Undo a topology insertion when executor admission loses a race after the
   * queue mutation. The identity check prevents this rollback from removing a
   * later operation that reused the same array slot.
   */
  public async rollbackParallelGroupMemberInsertion(
    insertion: { stepIndex: number; stepId?: string },
    previousParallelGroups: readonly ParallelGroupDefinition[],
    previousActiveRuntime?: ActiveParallelGroupRuntime
  ): Promise<boolean> {
    let rolledBack = false;
    await this.workingFileManager.runInQueue(async () => {
      const insertedStep = this.state.steps[insertion.stepIndex];
      if (
        !insertedStep ||
        insertedStep._runtime?.stepId !== insertion.stepId ||
        insertion.stepIndex < this.state.currentIndex
      ) {
        return;
      }

      this.state.steps = [
        ...this.state.steps.slice(0, insertion.stepIndex),
        ...this.state.steps.slice(insertion.stepIndex + 1),
      ];
      this.state.results.splice(insertion.stepIndex, 1);
      this.state.parallelGroups = previousParallelGroups.map((group) => ({
        ...group,
      }));
      this.activeParallelGroupRuntime = previousActiveRuntime
        ? { ...previousActiveRuntime }
        : undefined;
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;
      const baseDefinitionRevision = this.bumpDefinitionRevision();
      this.emitStateChange();
      await this.persistDefinitionMutation(baseDefinitionRevision);
      rolledBack = true;
    });
    return rolledBack;
  }

  /**
   * Replace all prompts with the state restored by an undo/redo operation.
   * Rebuilds results/currentIndex from restored per-step runtime metadata.
   * Does NOT emit a state change event — the webview already has the correct state.
   * The working file watcher ignores changes in non-running states, so no re-broadcast occurs.
   */
  public async syncStepsForUndoRedo(
    newSteps: WorkflowStep[],
    parallelGroups?: import("../types/CtrlYokeTypes").ParallelGroupDefinition[]
  ): Promise<void> {
    // Mutation and write run as one serialized operation, so no other
    // queued write can persist (or disk-merge away) the half-applied state.
    await this.workingFileManager.runInQueue(async () => {
      const nextParallelGroups = parallelGroups ?? this.state.parallelGroups;
      this.assertPendingRewindUndoRedoSuffix(newSteps, nextParallelGroups);
      if (!this.state.pendingRewind) {
        const failureRetry = getTerminalFailureRetry({
          executionState: this.stateMachine.status,
          currentIndex: this.state.currentIndex,
          steps: this.state.steps,
          parallelGroups: this.state.parallelGroups,
        });
        assertUndoRedoPreservesExecutedSteps(
          this.state.steps,
          newSteps,
          new Set(failureRetry?.resetIndices ?? [])
        );
      }
      let restoredFromArchive = 0;
      const incomingWithRuntime = newSteps.filter(
        (step) => step._runtime
      ).length;

      this.state.steps.forEach((step, index) => {
        this.archiveStepRuntime(step, index, "syncStepsForUndoRedo");
      });

      // Preserve _runtime from existing steps when available, but also accept
      // _runtime from the restored undo/redo snapshot. That matters for redo after
      // undo removed a completed prompt: the deleted step has no same-index live
      // counterpart, so its runtime must come from the redo snapshot.
      const nextTopology = normalizeParallelGroupTopology({
        steps: newSteps,
        parallelGroups: nextParallelGroups,
      });
      const identifiedSteps = ensureStepIds(
        nextTopology.steps,
        this.state.steps
      );
      this.state.steps = identifiedSteps.map((newStep, i) => {
        const incomingStepId = nextTopology.steps[i]._runtime?.stepId;
        const incomingHasStepId =
          incomingStepId !== undefined && incomingStepId.length > 0;
        const persistableStep = stripViewOnlyWorkflowStepFields(newStep);
        const suppressSuffixRuntime =
          this.state.pendingRewind !== undefined &&
          i >= this.state.pendingRewind.fromStepIndex;
        const runtimeSafeStep = suppressSuffixRuntime
          ? resetStepRuntimeForRewind(persistableStep)
          : persistableStep;
        const existing =
          incomingHasStepId && incomingStepId !== undefined
            ? findStepById(this.state.steps, incomingStepId)
            : this.state.steps[i];
        const existingRuntime =
          !suppressSuffixRuntime &&
          existing &&
          (incomingHasStepId ||
            this.getStepIdentityKey(existing) ===
              this.getStepIdentityKey(runtimeSafeStep))
            ? existing._runtime
            : undefined;
        const archivedRuntime = suppressSuffixRuntime
          ? undefined
          : this.getArchivedRuntime(runtimeSafeStep, i, incomingHasStepId);
        const runtime = this.mergeRuntimeMetadata(
          archivedRuntime,
          suppressSuffixRuntime
            ? undefined
            : incomingHasStepId
              ? runtimeSafeStep._runtime
              : { ...runtimeSafeStep._runtime, stepId: undefined },
          existingRuntime
        );
        const persistableRuntime =
          this.stripHistoryOnlyRuntimeFieldsForUndoRedo(
            runtime && incomingHasStepId && incomingStepId !== undefined
              ? { ...runtime, stepId: incomingStepId }
              : {
                  ...runtime,
                  stepId: runtime?.stepId ?? runtimeSafeStep._runtime?.stepId,
                }
          );
        if (!existingRuntime && !runtimeSafeStep._runtime && archivedRuntime) {
          restoredFromArchive++;
        }
        if (persistableRuntime) {
          return { ...runtimeSafeStep, _runtime: persistableRuntime };
        }
        return runtimeSafeStep;
      });
      this.state.parallelGroups = nextTopology.parallelGroups;
      this.workflowFile = this.workflowFile
        ? {
            ...this.workflowFile,
            steps: [...this.state.steps],
            parallelGroups: this.state.parallelGroups,
          }
        : this.workflowFile;

      const restoredCurrentIndex = this.getCurrentIndexFromRuntime(
        this.state.steps
      );
      this.state.currentIndex = restoredCurrentIndex;
      this.state.completedIndices = new Set<string>(
        this.state.steps
          .map((step, index) =>
            step._runtime?.completedAt !== undefined ? String(index) : undefined
          )
          .filter((index): index is string => index !== undefined)
      );

      this.state.results = this.state.steps.map((step, index) => ({
        prompt: getWorkflowStepText(step),
        status: this.getResultStatusFromRuntime(
          step,
          index,
          restoredCurrentIndex
        ),
        timestamp: new Date(),
      }));

      const baseDefinitionRevision = this.bumpDefinitionRevision();

      // Persist to working file (skip merge — we know exactly what we want)
      await this.persistDefinitionMutation(baseDefinitionRevision);

      Log.debug(
        `[PromptQueue] syncStepsForUndoRedo: ${newSteps.length} steps, currentIndex=${restoredCurrentIndex}, ` +
          `incomingRuntime=${incomingWithRuntime}, restoredFromArchive=${restoredFromArchive}, archiveSize=${this.runtimeArchive.size}`
      );
    });
  }

  private getCurrentIndexFromRuntime(steps: WorkflowStep[]): number {
    const firstPendingIndex = steps.findIndex(
      (step) => step._runtime?.completedAt === undefined
    );
    return firstPendingIndex === -1 ? steps.length : firstPendingIndex;
  }

  private assertPendingRewindSuffixIndex(
    index: number,
    operation: string
  ): void {
    const boundary = this.state.pendingRewind?.fromStepIndex;
    if (boundary !== undefined && index < boundary) {
      throw new Error(
        `Cannot ${operation} a preserved prefix step while a continuation is pending`
      );
    }
  }

  /**
   * True while execution owns the queue, i.e. the completed prefix
   * `[0, currentIndex)` belongs to a run in progress and must stay frozen.
   */
  private get isExecutionActive(): boolean {
    return ACTIVE_EXECUTION_STATES.has(this.stateMachine.status);
  }

  /**
   * True while a step is actually in flight, which is what makes the step at
   * `currentIndex` untouchable. PAUSED is deliberately excluded: a pause is only
   * ever confirmed at a step boundary (`WorkflowExecutor.confirmPauseAndStop`,
   * after `commitStepOutcomeAndAdvance()`), so a paused run's `currentIndex`
   * names the next PENDING step — nothing is executing. Treating PAUSED as
   * in-flight is what made "pause, then edit the next step" fail.
   *
   * The final-step phase is excluded for the same reason: while the final step
   * runs, `currentIndex` sits past the last queue step, so a step the final
   * step appends lands there without having started. It stays editable until
   * the executor flips the phase back to QUEUE and claims it.
   */
  private get hasInFlightStep(): boolean {
    return isStepInFlight(
      this.stateMachine.status,
      this.finalStepRuntime?.phase
    );
  }

  /**
   * While the workflow is actively executing, only steps that have not started
   * yet may be edited: completed steps `[0, currentIndex)` are locked, and so is
   * `currentIndex` while a step is actually in flight. Steps after it are freely
   * editable so the pending tail can be reordered/edited/disabled mid-run. Once
   * PAUSED, `currentIndex` is itself a not-yet-started step and becomes editable
   * — editing the next step to run is the point of pausing. When idle, nothing
   * is executing (currentIndex is the start position) so no restriction applies.
   * This is defense-in-depth behind the dashboard gating — the queue must never
   * corrupt an executing run if a stale/rogue message arrives.
   */
  private assertEditableDuringExecution(
    index: number,
    operation: string
  ): void {
    // A pending rewind is a distinct suffix-editing mode: `currentIndex` is the
    // rewind boundary (a PENDING suffix step, not a running one), and prefix vs.
    // suffix editability is governed by `assertPendingRewindSuffixIndex`. Defer to
    // it entirely rather than treating the boundary as a locked running step.
    if (this.state.pendingRewind) return;
    const step = this.state.steps[index];
    if (!this.isExecutionActive) {
      // Once execution stops, a step that ran keeps its definition and
      // position for good, as RunContinuationService enforces for offline
      // edits. A failed step continuation will retry is rewound before this
      // check, which returns it to pending.
      if (hasStarted(step) || step?._runtime?.terminalStatus !== undefined) {
        throw new Error(STEP_MUTATION_ERROR_MESSAGES.completed(operation));
      }
      return;
    }
    assertStepMutable(
      step,
      operation,
      index < this.state.currentIndex ? "completedPrefix" : undefined
    );
    if (
      index < this.state.currentIndex ||
      (index === this.state.currentIndex && this.hasInFlightStep)
    ) {
      // Legacy working files may predate per-step claim metadata. Keep the
      // execution-head boundary as a compatibility backstop until they claim.
      if (!hasStarted(step)) {
        throw new Error(
          index < this.state.currentIndex
            ? STEP_MUTATION_ERROR_MESSAGES.completed(operation)
            : `Cannot ${operation} the currently executing step`
        );
      }
    }
  }

  private assertNoPendingRewindWorkflowMutation(operation: string): void {
    if (this.state.pendingRewind) {
      throw new Error(
        `Cannot ${operation} while a continuation is pending; create a draft instead`
      );
    }
  }

  private assertPendingRewindUndoRedoSuffix(
    newSteps: WorkflowStep[],
    parallelGroups: import("../types/CtrlYokeTypes").ParallelGroupDefinition[]
  ): void {
    const boundary = this.state.pendingRewind?.fromStepIndex;
    if (boundary === undefined) {
      return;
    }
    if (newSteps.length < boundary) {
      throw new Error(
        "Cannot remove a preserved prefix step while a continuation is pending"
      );
    }
    const topology = normalizeParallelGroupTopology({
      steps: newSteps,
      parallelGroups,
    });
    for (let index = 0; index < boundary; index++) {
      const current = stripStepRuntime([this.state.steps[index]])[0];
      const incoming = stripStepRuntime([
        stripViewOnlyWorkflowStepFields(topology.steps[index]),
      ])[0];
      if (JSON.stringify(current) !== JSON.stringify(incoming)) {
        throw new Error(
          "Cannot modify a preserved prefix step while a continuation is pending"
        );
      }
    }
  }

  private getStepIdentityKey(step: WorkflowStep): string {
    const type = step.type ?? "prompt";
    const name = step.name ?? "";
    // An inline child's identity is its whole definition, not only its text.
    const text =
      isSubWorkflowStep(step) && typeof step.workflow !== "string"
        ? JSON.stringify(step.workflow)
        : getWorkflowStepText(step);
    return `${type}\0${name}\0${text}`;
  }

  private getStepRuntimeArchiveKeys(
    step: WorkflowStep,
    index: number
  ): string[] {
    const identity = this.getStepIdentityKey(step);
    const stepId = step._runtime?.stepId;
    return [
      ...(stepId === undefined ? [] : [`stepId\0${stepId}`]),
      `${index}\0${identity}`,
      identity,
    ];
  }

  private archiveStepRuntime(
    step: WorkflowStep | undefined,
    index: number,
    reason: string
  ): void {
    if (!step?._runtime) {
      return;
    }

    const runtime = { ...step._runtime };
    for (const key of this.getStepRuntimeArchiveKeys(step, index)) {
      this.runtimeArchive.set(key, runtime);
    }
    Log.debug(
      `[PromptQueue] archived _runtime for undo (${reason}) index=${index}, archiveSize=${this.runtimeArchive.size}`
    );
  }

  private getArchivedRuntime(
    step: WorkflowStep,
    index: number,
    matchByStepId: boolean
  ): PromptRuntimeMetadata | undefined {
    const boundary = this.state.pendingRewind?.fromStepIndex;
    if (boundary !== undefined && index >= boundary) {
      return undefined;
    }
    const stepId = matchByStepId ? step._runtime?.stepId : undefined;
    const archiveKeys =
      stepId === undefined
        ? this.getStepRuntimeArchiveKeys(step, index).filter(
            (key) => !key.startsWith("stepId\0")
          )
        : [`stepId\0${stepId}`];
    for (const key of archiveKeys) {
      const runtime = this.runtimeArchive.get(key);
      if (runtime) {
        return { ...runtime };
      }
    }
    return undefined;
  }

  private mergeRuntimeMetadata(
    ...candidates: Array<PromptRuntimeMetadata | undefined>
  ): PromptRuntimeMetadata | undefined {
    let merged: Partial<PromptRuntimeMetadata> | undefined;

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      merged ??= {};
      for (const [key, value] of Object.entries(candidate) as Array<
        [
          keyof PromptRuntimeMetadata,
          PromptRuntimeMetadata[keyof PromptRuntimeMetadata],
        ]
      >) {
        if (value !== undefined) {
          (merged as Record<keyof PromptRuntimeMetadata, unknown>)[key] = value;
        }
      }
    }

    return merged as PromptRuntimeMetadata | undefined;
  }

  private stripHistoryOnlyRuntimeFieldsForUndoRedo(
    runtime: PromptRuntimeMetadata | undefined
  ): PromptRuntimeMetadata | undefined {
    if (!runtime) {
      return undefined;
    }

    // Duration and context-window stats are canonical in output history
    // (events.jsonl / CliOutput tokens). They may be present in webview undo
    // snapshots because the UI decorates steps from history, but undo/redo
    // sync should not introduce them into the working file when normal
    // execution does not persist them there.
    const {
      elapsed: _elapsed,
      contextWindowUsed: _contextWindowUsed,
      contextWindowSize: _contextWindowSize,
      ...persistableRuntime
    } = runtime;
    void _elapsed;
    void _contextWindowUsed;
    void _contextWindowSize;

    return Object.keys(persistableRuntime).length > 0
      ? (persistableRuntime as PromptRuntimeMetadata)
      : undefined;
  }

  private getResultStatusFromRuntime(
    step: WorkflowStep,
    index: number,
    currentIndex: number
  ): (typeof STEP_STATUS)[keyof typeof STEP_STATUS] {
    if (step._runtime?.completedAt !== undefined) {
      return stepStatusForCompletedRuntime(step._runtime.terminalStatus);
    }

    return index === currentIndex &&
      this.stateMachine.status === EXECUTION_STATES.RUNNING
      ? STEP_STATUS.SENT
      : STEP_STATUS.PENDING;
  }
}
