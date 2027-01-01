import { expandStepPresetReferences } from "../types/StepPresetLinks";
import * as fs from "fs";
import * as path from "path";
import { HarnessIntegration, HarnessStatus } from "./HarnessIntegration";
import { CliIntegration } from "./harness/CliIntegration";
import {
  IntegrationFactory,
  type ExecutionHarnessOverride,
} from "./IntegrationFactory";
import { HarnessCapabilityRegistry } from "./HarnessCapabilityRegistry";
import { WorkflowInstance } from "./WorkflowInstance";
import {
  ExecutionPreviewService,
  type ExecutionPreviewHarness,
} from "./ExecutionPreviewService";
import {
  WorkingFileManager,
  applyWorkflowPropertyWrites,
  transformDefinitionReplacement,
  type WorkingFilePropertiesResult,
} from "./WorkingFileManager";
import type { ExecutionWorkspace } from "../types/WorkflowContextTypes";
import { RunContinuationService } from "./orchestration/RunContinuationService";
import {
  ChildDefinitionTransaction,
  lockedStartedChildRootKeys,
} from "./orchestration/ChildDefinitionTransaction";
import { ChildRunStore } from "./orchestration/ChildRunStore";
import {
  assertChildRunContinuable,
  directContinuationOf,
} from "./orchestration/ChildRunDirectAction";
import { describeRunAddress } from "../utils/ChildRunIdentity";
import {
  isTreeExecuting,
  type RunTreeLockHosts,
} from "./orchestration/RunTreeLockHost";
import { createPriorContextResolver } from "./orchestration/AddressedPriorContextResolver";
import {
  buildEphemeralWorkflowStep,
  buildMergedFinalStepEdit,
  buildMergedStepEdit,
  buildPromptStepProperties,
  buildWorkflowStepFromProperties,
  sanitizeClipboardWorkflowStep,
  stripViewOnlyWorkflowStepFields,
} from "./WorkflowStepSanitizer";
import {
  replaceEditedInlineWrapper,
  mintAndCarryEditedWrapper,
  wrapperAtPath,
  withoutTrustedExternalRoots,
  wrapperBodyOf,
} from "./InlineProjection";
import { isRecord } from "../utils/JsonTypeGuards";
import { assertStepMutable, positionalStepIds } from "./StepIdentity";
import {
  InlineProjectionCommitError,
  InlineProjectionService,
  type InlineBaseMatch,
  type InlineChildDefinitionCommit,
  assertFileTrustedRootsUnchanged,
  inlineWrapperLost,
  type InlineNewWrapperCommit,
  type InlineNewWrapperResult,
  type InlineWrapperCommit,
} from "./orchestration/InlineProjectionService";
import { inlineFrameAddress } from "./orchestration/InlineProjectionRegistry";
import { planEditInNewRun } from "./orchestration/InlineEditInNewRun";
import {
  inlineAddressOf as inlineAddressOfChildRun,
  resolve as resolveInlineChildRuns,
} from "./orchestration/InlineChildRunResolver";
import {
  InlineTestRunLauncher,
  InlineTestRunNeedsConfirmationError,
  InlineTestRunRefusedError,
  type InlineTestRunBase,
} from "./orchestration/InlineTestRunLauncher";
import { toTestRunPlacementPreview } from "./orchestration/InlineTestRunPlacement";
import { redactTestRunPlacement } from "../types/PreviewRedactor";
import {
  deriveInlineTestRunBadges,
  inlineTestRunBadgesSignature,
  listInlineTestRuns,
  readTestRunLiveness,
  type InlineTestRunViewsDeps,
} from "./orchestration/InlineTestRunViews";
import type {
  ViewDefinition,
  ViewDefinitionSource,
} from "./orchestration/ViewDefinitionSource";
import { PromptQueue } from "./PromptQueue";
import {
  QueueState,
  WorkingFile,
  WorkflowSummary,
  type RunnerHostIdentity,
  EXECUTION_STATES,
  type PromptFile,
  type ParsedPromptFile,
  type SubWorkflowStep,
  type WorktreeConfig,
  type WorkflowStep,
  type WorkflowKey,
  hasExecutableSteps,
  isSubWorkflowStep,
  type RunRef,
  type WorkflowRunAddress,
  type WorkflowViewAddress,
  type InlinePendingWrapper,
  type AuthoredInlineWorkflowDefinition,
  type WorkflowLineageViewAddress,
  type InlineViewAddress,
  type WorkflowLineageDescriptor,
  type CoordinationScopeSnapshot,
  type WorktreeRunProjection,
  type WorkspaceWorktreeOwnership,
  projectWorktreeRuntime,
} from "../types/CtrlYokeTypes";
import type { OutputExecutionTarget } from "../types/OutputHistoryTypes";
import {
  ACTION_TYPES,
  isInlineProjectionQueueAction,
  isInlineRunViewContinueAction,
  queuePositionForAction,
  EXTERNAL_EXECUTION_RESOLUTION_KINDS,
  HARNESS_IDS,
  STEP_KEY_FORMAT,
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE,
  IN_FLIGHT_EXECUTION_STATES,
  RUN_CONTINUATION_ACTIONS,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  getHarnessDisplayName,
  MESSAGE_TYPES,
  PANEL_CLIENT_ID,
  SCHEDULER_CLIENT_ID,
  RUNNER_IDS,
  USER_FEEDBACK_SEVERITY,
  WORKTREE_EDIT_KINDS,
  WORKTREE_BRANCH_STATES,
  WORKTREE_MODES,
  type EndConditionScriptType,
  type ApprovalDecision,
  type HarnessId,
  type QueuePosition,
  type AppendMode,
  type ExecutionState,
  type ActionType,
  type WorktreeManagementAction,
  type RunDefinitionDecision,
  type RunContinuationAction,
  ACTIVE_EXECUTION_STATES,
  APPEND_MODES,
  DEFAULT_WORKFLOW_NAME,
  NODE_ERROR_CODES,
  STEPS_PARALLEL_APPEND_REFUSAL,
  QUEUE_POSITION,
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  INLINE_TEST_RUN_REFUSAL_REASONS,
  INLINE_TEST_RUN_RESULT_STATUSES,
  type InlineFrameMode,
  WORKFLOW_VIEW_ADDRESS_KIND,
  SESSION_KINDS,
  TERMINAL_SESSION_STATUS,
  INSERT_STEP_SOURCES,
  INSERT_STEP_SOURCE_LABELS,
  type InsertStepSource,
  type RunCancelCause,
} from "../types/DashboardConstants";
import {
  buildSubWorkflowReferenceStep,
  resolveSubWorkflowReference,
  type SubWorkflowFileStep,
} from "./SubWorkflowReferenceStep";
import {
  buildPromptFileResolutionOptions,
  type PromptFileResolutionInput,
} from "./PromptFileResolutionOptions";
import { classifySubWorkflowWorktree } from "../utils/WorktreeConfigShape";
import {
  isWorktreePresetReference,
  resolveWorktreeConfig,
} from "../types/WorktreePresetResolver";
import type { IDashboardSink } from "../types/IDashboardSink";
import { PostMessageDashboardSink } from "../ui/PostMessageDashboardSink";
import { sendAsMessageBatch } from "../ui/MessageBatchSender";
import type {
  DashboardHostActions,
  DisposableRegistry,
  FileWatcherFactory,
  KeyValueStore,
  StatusBarSink,
} from "./HostPorts";
import type {
  OutputBookmarkRequestMessage,
  OutputBookmarksUpdatedMessage,
  ActiveTerminalWorkflowRef,
  WorkflowDefinitionMutation,
  WorkflowViewIdentityMessage,
  ExecutionPreviewScope,
  InlineTestRunResultMessage,
  CopyInlineDefinitionMessage,
  InlineDefinitionCopiedMessage,
  ExtractInlineDefinitionMessage,
  InlineDefinitionExtractedMessage,
  InlineTestRunsLoadedMessage,
  LoadInlineTestRunsMessage,
  LoadInlineCopySourceMessage,
  InlineCopySourceLoadedMessage,
  InlineCopyProvenanceChange,
  InlineWrapperTarget,
  RunInlineTestMessage,
} from "../types/WebviewMessageTypes";
import type { PendingParallelGroupRange } from "./ParallelGroupTopology";
import { Log } from "../utils/Log";
import {
  hasPresetsPatch,
  mergePresetsPatch,
  PresetsPatchConflictError,
} from "../utils/PresetsPatch";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
} from "../types/PresetsPatch";
import {
  applyStepPresetMutation,
  describeStepPresetMutation,
  stepPresetRenames,
  type StepPresetMutation,
} from "../utils/StepPresetMutation";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { harnessAvailability } from "../utils/HarnessAvailability";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../config/ExternalRootsTrustStore";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../utils/RunDefinitionAnchor";
import {
  preflightWorkflowSecrets,
  UnapprovedSecretGrantsError,
} from "../utils/SecretResolver";
import { OutputHistoryManager } from "./orchestration/OutputHistoryManager";
import { clearRunSummaryCache } from "./orchestration/RunSummaryCache";
import { clearRunWarningsCache } from "./orchestration/RunWarningsCache";
import { EndConditionEvaluator } from "./EndConditionEvaluator";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { changesMessageRunAddress } from "../utils/ChangesMessageRunAddress";
import { deleteChildRunAttempt } from "./orchestration/ChildRunDeleter";
import {
  listStepChildRuns,
  type StepChildRunsRequest,
} from "./orchestration/StepChildRunLister";
import type { StepChildRunEntry } from "../types/WebviewMessageTypes";
import { TimelineRecorder } from "./orchestration/TimelineRecorder";
import {
  isActiveLock,
  readWorkflowLockInspection,
} from "../utils/WorkflowLockInspector";
import { readRunLaunchContext } from "./orchestration/RunLaunchContextReader";
import { WorkflowLineageRepository } from "./orchestration/WorkflowLineageRepository";
import {
  WorkflowScheduler,
  isLineageRunningOnDisk,
  readScheduleDefinitionRevision,
} from "./orchestration/WorkflowScheduler";
import { currentScheduleHostId } from "../utils/WorkflowScheduleHost";
import { localTimeZone } from "../utils/ScheduleCalendar";
import {
  RecentWorkflowCatalog,
  RecentWorkflowPublisher,
} from "./orchestration/RecentWorkflowCatalog";
import { DefinitionAuthorLedger } from "./orchestration/DefinitionAuthorLedger";
import { assertDefinitionRevision } from "./orchestration/RevisionPrecondition";
import { readDraftAtRevisions } from "./orchestration/DraftRevisionPrecondition";
import {
  ExecutionRootCoordinationWatchSession,
  readCoordinationScopeSnapshot,
} from "./orchestration/ExecutionRootCoordinationWatchSession";
import type { ExternalExecutionResolution } from "./orchestration/ExternalExecutionResolver";
import {
  ExternalRunWatchCoordinator,
  type ExternalRunWatchInstance,
} from "./orchestration/ExternalRunWatchCoordinator";
import {
  deleteWorkflowStopRequest,
  waitForWorkflowStopRequestPickup,
  writeWorkflowStopRequest,
} from "../utils/WorkflowStopRequest";
import { HarnessUsageService } from "./harness/shared/usage/HarnessUsageService";
import { WorkspaceStatsService } from "./harness/shared/usage/WorkspaceStatsService";
import type { WorkspaceStatsSnapshot } from "../types/UsageTypes";
import {
  buildTerminalOpenTabsMessage,
  buildTerminalStartedMessage,
  claimTerminalsOnReplay,
  getPtyProcessManager,
  setPtyPostMessage,
} from "./harness/PtyProcessManager";

// Orchestration classes that remain at orchestrator level
import { DashboardNavigationCommands } from "./orchestration/DashboardNavigationCommands";
import { WorkspaceSessionManager } from "./orchestration/WorkspaceSessionManager";
import { WorkspaceInitializer } from "./orchestration/WorkspaceInitializer";
import { WorkflowActivityTracker } from "./orchestration/WorkflowActivityTracker";
import {
  WorkflowInstanceRegistry,
  type LineageExecutionClaim,
  lineageAddressOf,
} from "./orchestration/WorkflowInstanceRegistry";
import {
  RunViewPublisher,
  runAddressOfView,
  type DefinitionRollbackInvalidation,
  type StepColorInvalidation,
} from "./orchestration/RunViewPublisher";
import {
  inlineProjectionRefusal,
  sameViewAddress,
} from "../utils/WorkflowViewAddress";
import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type ChildRunAddress,
  type ChildRunLaunchContext,
  type RunAddress,
} from "../types/SubWorkflowTypes";
import {
  RunLifecycleService,
  type RunLifecycleViewPort,
} from "./orchestration/RunLifecycleService";
import {
  WorktreeManager,
  type WorktreeInfo,
  type WorktreeManagementState,
  type WorktreeSyncResult,
} from "./orchestration/WorktreeManager";
import {
  PromptFileParser,
  inlineForbiddenKeyIssues,
  inlineWorkflowErrors,
  isTemplateWorkflow,
} from "./PromptFileParser";
import { InlineCopyService } from "./orchestration/InlineCopyService";
import {
  InlineExtractService,
  type InlineExtractWrapper,
} from "./orchestration/InlineExtractService";
import {
  readInlineSaveCopy,
  type InlineSaveCopy,
} from "./orchestration/InlineSaveCopy";
import { snapshotReferenceBase } from "./orchestration/ResolvedWorkflowSourceCheck";
import {
  InlineCopyProvenanceService,
  type InlineWrapperIdentity,
  type QueueSnapshot,
} from "./orchestration/InlineCopyProvenanceService";
import { inlinePathKey } from "../utils/InlinePath";
import { rebaseWorkflowStepPaths } from "./WorkflowStepPathRebaser";
import {
  createNoWorktreeExecutionWorkspace,
  getCurrentApprovedExternalRoots,
  type PlatformAdapter,
} from "../platform/PlatformAdapter";
import { mapExecutionPathToSourceCheckout } from "../platform/WorkspaceRootResolver";
import type { SubWorkflowQueueTarget } from "../platform/QueueAsSubWorkflowCommand";
import { resolveWorkflowTrustSourcePath } from "../utils/WorkflowTrustIdentity";
import { SettingsPropertyResolver } from "../utils/SettingsPropertyResolver";
import type { ExecutionPropertyDefaults } from "../types/ExecutionPropertyResolver";
import type { UserFeedbackSink } from "./UserFeedbackSink";
import { notifyUserFeedback } from "./UserFeedbackSink";
import {
  DashboardBroadcastHub,
  type DashboardClient,
} from "../ui/DashboardBroadcastHub";
import { promptBatchApprovalForPendingWorkspaceSecretGrants } from "../ui/SecretGrantsTrustPrompt";
import { promptBatchApprovalForPendingWorkflowExternalRoots } from "../ui/ExternalRootsApproval";
import type { PromptEditorOrchestratorPort } from "../ui/PromptEditorSupportService";
import {
  NullUserInteractionPort,
  type UserInteractionPort,
} from "../ui/UserInteractionPort";
import { TypedEmitter } from "../utils/TypedEmitter";
import { refreshProcessSearchPath } from "../utils/SearchPathRefresh";
import { refreshModelRegistry } from "../utils/ModelRegistry";
import { getWorkspaceModelReasoningEfforts } from "../utils/WorkspaceModelReasoningEfforts";

const PANEL_READY_GRACE_PERIOD_MS = 1_000;
/**
 * How long the grace timer keeps waiting on a panel READY that has already
 * arrived but not yet finished. Bounded so a READY that throws midway can't
 * hold startup forever; the grace fallback then proceeds without the panel.
 */
const PANEL_READY_IN_FLIGHT_MAX_WAIT_MS = 30_000;

/**
 * WorkflowOrchestrator
 *
 * RESPONSIBILITY: Workflow Registry & Cross-Cutting Concerns
 *
 * Manages the registry of WorkflowInstance objects and owns resources that
 * are shared or orchestrator-scoped:
 *   - Six harness integrations (created once and shared by workflow instances)
 *   - injected host services
 *   - DashboardNavigationCommands
 *   - WorkspaceSessionManager (workspace-level session discovery)
 *   - dashboardReady / orchestratorInitialized gates
 *
 * Holds active and retired workflow instances in registry-owned maps; the
 * active workflow ID decides which one is displayed in the dashboard.
 */

/**
 * Compare two working-file paths ignoring separator style. Navigation routes
 * are forward-slash normalized (for shareable URLs / browser history), but
 * instance summaries carry native paths (backslashes on Windows). A raw `===`
 * misses on Windows, so a LOAD_WORKFLOW carrying a route-normalized path would
 * fail to match the live running instance and build a fresh STOPPED duplicate.
 */
/**
 * The `inline` arm of a method that must never act on an inline projection:
 * it refuses before anything is written.
 */
function refuseInline(operation: string): () => Promise<never> {
  return async () => {
    throw inlineProjectionRefusal(operation);
  };
}

/** Refuse a non-dispatched mutation path that would otherwise read INLINE as "no run address". */
function assertNotInlineMutation(
  mutation: WorkflowDefinitionMutation | undefined,
  operation: string
): void {
  if (mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    throw inlineProjectionRefusal(operation);
  }
}

function sameWorkingFilePath(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (a == null || b == null) return a === b;
  return a.replace(/\\/g, "/") === b.replace(/\\/g, "/");
}

function buildPromptStepChange(
  text: string | undefined,
  properties: unknown,
  promptName?: string,
  clearProperties?: string[]
): { replace: WorkflowStep; clearProperties?: string[] } {
  if (text === undefined) {
    return {
      replace: buildPromptStepProperties(properties) as WorkflowStep,
      clearProperties,
    };
  }
  return {
    replace: buildWorkflowStepFromProperties(text, properties, promptName),
    clearProperties,
  };
}

/**
 * The view address an instance's own queue currently describes: its draft while
 * the lineage has never executed, otherwise the run it holds open. `null` until
 * the instance has a lineage at all (a blank, never-edited new workflow).
 */
interface WorkflowReplayOptions {
  skipTerminalReplay?: boolean;
}

export interface WorkflowOrchestratorDependencies {
  platform: PlatformAdapter;
  dashboardHostActions: DashboardHostActions;
  /**
   * Resolves the workspace folder path. The orchestrator samples this once
   * during construction to preserve the previous workspace-folder semantics.
   */
  workspaceFolderPathResolver: () => string | undefined;
  dashboardProvider?: DashboardClient;
  userFeedbackSink: UserFeedbackSink;
  runnerHostIdentity: RunnerHostIdentity;
  fileWatcherFactory: FileWatcherFactory;
  statusBarSink?: StatusBarSink;
  disposableRegistry: DisposableRegistry;
  workspaceState: KeyValueStore;
  /**
   * Resolves the host's current workspace-trust state. Headless hosts are
   * trusted by default because they have no VS Code trust lifecycle.
   */
  isWorkspaceTrusted?: () => boolean;
  userInteractionPort?: UserInteractionPort;
}

export type ResumableSession = Awaited<
  ReturnType<WorkspaceSessionManager["discoverSessions"]>
>[number];

/**
 * States in which a resident instance takes a queued sub-workflow in memory,
 * picking it up at its next step boundary: every active execution state but
 * CANCELLING. A settled run is continued through `appendAndContinueAtRun`
 * instead. A cancelling run is neither: it takes no in-memory append, and the
 * request falls through to the continuation path, whose explicit-target
 * check refuses a run that is still executing.
 */
const SUB_WORKFLOW_LIVE_APPEND_STATES: ReadonlySet<ExecutionState> = new Set(
  [...ACTIVE_EXECUTION_STATES].filter(
    (state) => state !== EXECUTION_STATES.CANCELLING
  )
);

const snapshotContentRequests = new Map<
  string,
  Promise<
    | {
        beforeContent?: string;
        contentToRestore?: string;
        contentCaptureSkipped?: boolean;
      }
    | undefined
  >
>();

/** The label an inline definition queued as a sub-workflow step is validated under. */
const INLINE_QUEUE_STEP_LABEL = "Step";

/**
 * What differs between queueing a workflow file and an inline definition as
 * one sub-workflow step; `appendSubWorkflowForClient` does the routing.
 */
interface SubWorkflowAppendSource {
  /** Fail fast on a child that cannot run; returns its `worktree` key. */
  validate(): Promise<WorktreeConfig | undefined>;
  /** The step to queue, built against the instance whose launch will resolve it. */
  stepFor(target: WorkflowInstance | undefined): Promise<SubWorkflowStep>;
  /** Append `step` to a resident instance's queue. */
  appendToInstance(
    target: WorkflowInstance,
    position: QueuePosition,
    step: SubWorkflowStep
  ): Promise<void>;
}

/** A queue as the inline copy source record sees it (I6). */
interface InlineWrapperScope {
  definition: PromptFile;
  /** The inline path of the queue's owner: empty for a lineage's own queue. */
  parentPath: readonly string[];
  workflowKey: WorkflowKey;
  /** The step key (I10) of each queue step, by index; undefined without an identity. */
  stepKeys: readonly (string | undefined)[];
  /** Whether the queue is an inline projection's, whose step ids are re-keyed by position after each commit. */
  isProjection: boolean;
}

function queueSnapshot(scope: InlineWrapperScope): QueueSnapshot {
  const steps = scope.definition.steps ?? [];
  return {
    stepIds: new Set(
      steps.flatMap((step) =>
        step._runtime?.stepId ? [step._runtime.stepId] : []
      )
    ),
    stepContents: steps.map((step) => {
      const { _runtime: _stepRuntime, ...authored } = step;
      void _stepRuntime;
      return JSON.stringify(authored);
    }),
  };
}

/**
 * Where one step was inserted: the index at which `after` is `before` with one
 * extra entry. Undefined unless it is exactly that. Of several equal
 * neighbours the first is named, and the steps are then indistinguishable.
 */
export function insertedStepIndex(
  before: readonly string[],
  after: readonly string[]
): number | undefined {
  if (after.length !== before.length + 1) return undefined;
  let index = 0;
  while (index < before.length && before[index] === after[index]) index += 1;
  for (let rest = index; rest < before.length; rest += 1) {
    if (before[rest] !== after[rest + 1]) return undefined;
  }
  return index;
}

/** How a run-addressed write tells the viewers of that run what changed. */
type RunViewInvalidation = "snapshot" | "properties" | StepColorInvalidation;

/** A direct continue ended during preparation because a stop was latched. */
class DirectContinueStoppedError extends Error {
  constructor() {
    super("The sub-workflow run was stopped before it started");
    this.name = "DirectContinueStoppedError";
  }
}

export class WorkflowOrchestrator
  implements
    SubWorkflowQueueTarget,
    PromptEditorOrchestratorPort,
    ViewDefinitionSource
{
  // ─────────────────────────────────────────────────────────────────────────
  // Instance registry
  // ─────────────────────────────────────────────────────────────────────────

  private workflowInstanceRegistryInstance?: WorkflowInstanceRegistry;
  protected get workflowInstanceRegistry(): WorkflowInstanceRegistry {
    return (this.workflowInstanceRegistryInstance ??=
      this.createWorkflowInstanceRegistry());
  }
  protected set workflowInstanceRegistry(value: WorkflowInstanceRegistry) {
    this.workflowInstanceRegistryInstance = value;
  }

  private inlineProjectionServiceInstance?: InlineProjectionService;
  /**
   * Joined children this process is continuing directly (design §7.2), keyed
   * by `describeRunAddress`: each resolves once its run settled and its tree
   * lease was released.
   */
  protected readonly directChildContinues = new Map<string, Promise<void>>();
  /**
   * Direct continues whose child has not reported prepared yet, keyed by
   * `describeRunAddress`. A stop aimed at the child then has no live instance
   * to reach, so it is latched here and honored the moment the child is ready
   * (before any step runs).
   */
  private readonly preparingDirectContinues = new Map<
    string,
    { stopRequested: boolean }
  >();
  /** Sessions and commits behind every client's inline-projection frames. */
  private get inlineProjectionService(): InlineProjectionService {
    return (this.inlineProjectionServiceInstance ??=
      new InlineProjectionService(
        this.workflowInstanceRegistry.getInlineProjectionRegistry(),
        {
          workspaceRoot: () => this.currentWorkspaceFolderPath,
          getViewAddress: (clientId) => this.getViewAddress(clientId),
          readBaseDefinition: (base) => this.readLineageDefinition(base),
          commitWrapper: (commit) => this.commitInlineWrapper(commit),
          commitChildDefinition: (commit) =>
            this.commitInlineChildDefinition(commit),
          readJoinedChild: async (address) => {
            const joined = await ChildRunStore.readJoined(
              this.requireWorkspaceRoot(),
              address
            );
            return joined.trusted ? joined.workingFile : undefined;
          },
          commitNewWrapper: (commit) => this.commitInlineNewWrapper(commit),
          sendToClient: (clientId, message) =>
            this.viewMessageSinks.get(clientId)?.(message),
          readBaseRevisions: async (base) => {
            const [{ definitionRevision }, descriptor] = await Promise.all([
              this.readLineageDefinition(base),
              this.lineageRepository.readDescriptor(
                this.requireWorkspaceRoot(),
                base.workflowKey
              ),
            ]);
            return {
              definitionRevision,
              descriptorRevision: descriptor.revision,
              baseLabel: await this.baseCrumbLabel(base, descriptor),
            };
          },
          resolveChildRuns: (address) =>
            resolveInlineChildRuns(this.requireWorkspaceRoot(), address),
          readRunFile: (address) =>
            ChildRunStore.readRunFileForDisplay(
              this.requireWorkspaceRoot(),
              address
            ),
          publishRunModeView: async (clientId, address, runAddress, reply) => {
            const shown = await this.runViewPublisher.loadShownRunViewForClient(
              address,
              runAddress,
              reply ?? this.requireViewSink(clientId),
              clientId
            );
            // A client forgotten meanwhile (disconnect, switch) gets no watch.
            if (shown) this.watchShownChildRun(clientId, runAddress);
          },
          forgetRunMode: (clientId) => {
            this.externalRunWatchCoordinator.unwatchShownChildRun(clientId);
            this.runViewPublisher.forgetClient(clientId);
          },
          leaveRunMode: async (clientId, base, options, reply) => {
            this.externalRunWatchCoordinator.unwatchShownChildRun(clientId);
            await this.runViewPublisher.leaveShownRunView(
              base,
              reply ?? this.requireViewSink(clientId),
              clientId,
              options
            );
          },
        }
      ));
  }

  /**
   * The root crumb's text for an inline stack (design §3): the workflow's name,
   * and for a run base `— Run <runId>`. Best effort: an unreadable manifest
   * leaves the bare name.
   */
  private async baseCrumbLabel(
    base: WorkflowLineageViewAddress,
    descriptor: { workflowName?: string }
  ): Promise<string> {
    const name = descriptor.workflowName || base.workflowKey;
    if (base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return name;
    try {
      const { runId } = await this.getOutputHistoryManager().readRunManifest({
        workflowKey: base.workflowKey,
        runRef: base.runRef,
      });
      return `${name} — Run ${runId}`;
    } catch {
      return name;
    }
  }

  /**
   * Re-resolve the inline projections open on a base after its definition
   * changed outside them (design §3): a parent edit, a run's progress, another
   * client's commit. Cheap when no projection hangs from it.
   */
  protected refreshInlineProjections(match: InlineBaseMatch): void {
    this.inlineProjectionServiceInstance?.refreshLinkedViewers(match);
  }

  /**
   * A running queue adopted root settings another writer committed: viewers
   * of a top-level run get the lightweight properties push, and a run-mode
   * frame open on the tree (a child's view) re-resolves.
   */
  protected publishAdoptedRootProperties(run: RunAddress): void {
    if (!run.child) {
      this.runViewPublisherInstance
        ?.invalidateRunViewProperties(run.workflowKey, run.runRef)
        .catch((error: unknown) =>
          Log.debug(
            `[WorkflowOrchestrator] Adopted properties of ${describeRunAddress(run)} not published: ${getErrorMessage(error)}`
          )
        );
    }
    this.refreshInlineProjections({
      workflowKey: run.workflowKey,
      runRef: run.runRef,
    });
  }

  private runViewPublisherInstance?: RunViewPublisher;
  private get runViewPublisher(): RunViewPublisher {
    return (this.runViewPublisherInstance ??= this.createRunViewPublisher());
  }
  private set runViewPublisher(value: RunViewPublisher) {
    this.runViewPublisherInstance = value;
  }

  /** Builds the instance registry with this orchestrator as its host. */
  private createWorkflowInstanceRegistry(): WorkflowInstanceRegistry {
    // Every member reads through `this` at call time rather than capturing the
    // field's value here: the orchestrator's collaborators are replaceable
    // seams, and a captured reference would pin the registry to whichever
    // object happened to exist when it was built.
    const orchestrator = this;
    return new WorkflowInstanceRegistry({
      get platform() {
        return orchestrator.platform;
      },
      get dashboardSink() {
        return orchestrator.dashboardBroadcastHub as IDashboardSink;
      },
      get dashboardBroadcast() {
        return orchestrator.dashboardBroadcastHub;
      },
      get integrationFactory() {
        return (
          orchestrator.executionOverride?.integrationFactory ??
          orchestrator.integrationFactory
        );
      },
      resolveDetectorIntegration: (harnessOverride) =>
        this.executionOverride?.resolveDetectorIntegration(harnessOverride) ??
        this.resolveDetectorIntegration(harnessOverride),
      propagateWorkflowNameToIntegrations: (name) =>
        this.propagateWorkflowNameToIntegrations(name),
      updateStatusBar: () => this.updateStatusBar(),
      get currentWorkspaceFolderPath() {
        return orchestrator.currentWorkspaceFolderPath;
      },
      get compatibilityRegistry() {
        return orchestrator.compatibilityRegistry;
      },
      get userFeedbackSink() {
        return orchestrator.userFeedbackSink;
      },
      getHarnessUsageSnapshots: () =>
        this.harnessUsageService?.getHarnessUsageSnapshots() ?? [],
      refreshHarnessUsage: async (harnessId) => {
        await this.harnessUsageService?.refreshHarnessUsage(harnessId);
      },
      approveSecretGrantsForWorkflow: (workflow, workspaceRoot) =>
        this.approveSecretGrantsForWorkflow(workflow, workspaceRoot),
      get runnerHostIdentity() {
        return orchestrator.runnerHostIdentity;
      },
      get fileWatcherFactory() {
        return orchestrator.fileWatcherFactory;
      },
      get dashboardHostActions() {
        return orchestrator.dashboardHostActions;
      },
      get panelClientId() {
        return orchestrator.PANEL_CLIENT_ID;
      },
      getStoredPanelSend: () => this.storedPanelSend,
      replayWorkflowStateTo: (workflowId, send, clientId) =>
        this.replayWorkflowStateTo(workflowId, send, clientId),
      approvePendingWorkflowExternalRootsForClient: (
        clientId,
        send,
        port,
        promptUser
      ) =>
        this.approvePendingWorkflowExternalRootsForClient(
          clientId,
          send,
          port,
          promptUser
        ),
      emitWorkflowExternalRootsApprovalState: (
        clientId,
        workflowId,
        pendingRoots,
        send
      ) =>
        this.emitWorkflowExternalRootsApprovalState(
          clientId,
          workflowId,
          pendingRoots,
          send
        ),
      saveState: () => this.saveState(),
      ensureCoordinationWatchSession: (executionRoot) =>
        this.ensureCoordinationWatchSession(executionRoot),
      getActiveWorkflowId: () => this.getActiveWorkflowId(),
      fireActiveQueueStateChanged: (state) =>
        this.getActiveQueueStateChangedEmitter().fire(state),
      getActiveQueueState: () => this.getActiveQueueState(),
      getActiveTerminalWorkflowRefs: () => this.getActiveTerminalWorkflowRefs(),
      syncExecutingRunViews: (instance) => this.syncExecutingRunViews(instance),
      observeWorkflowActivity: (summary) =>
        this.observeWorkflowActivity(summary),
      refreshInlineProjections: (match) => this.refreshInlineProjections(match),
      childProgress: (child, settled) => {
        this.runViewPublisherInstance?.scheduleChildRows(child);
        if (settled) {
          this.runViewPublisherInstance?.scheduleShownChildSummary(child);
        }
      },
      runSummaryChanged: (run) => {
        this.runViewPublisherInstance?.scheduleShownRunSummary(run);
      },
      rootPropertiesAdopted: (run) => this.publishAdoptedRootProperties(run),
      viewAddressChanged: (clientId) =>
        this.runViewPublisherInstance?.dropClientPin(clientId),
      viewAddressUpdated: (clientId) => {
        // The client's badges describe the address it just left; send them
        // again for the one it is on now.
        this.publishInlineTestRunBadges(clientId, true).catch(
          (error: unknown) =>
            Log.debug(
              `[WorkflowOrchestrator] Test run badges for ${clientId} not published: ${getErrorMessage(error)}`
            )
        );
      },
      acknowledgeWorkflowView: (workflowId, address) =>
        this.acknowledgeWorkflowView(workflowId, address),
    });
  }

  private createRunViewPublisher(): RunViewPublisher {
    return new RunViewPublisher({
      workspaceRoot: this.currentWorkspaceFolderPath,
      lineageRepository: this.lineageRepository,
      registry: this.workflowInstanceRegistry,
      externalRunWatch: this.externalRunWatchCoordinator ?? {
        hasSession: () => false,
        getEntry: () => undefined,
        ensureExternalRunWatchSession: async () => false,
      },
      loadFreshInstanceAndReplay: (filePath, clientId, send, options) =>
        this.loadFreshInstanceAndReplay(filePath, clientId, send, options),
      findExecutionRunRef: (workflowKey) =>
        this.findExecutionRunRef(workflowKey),
      getActiveTerminalWorkflowRefs: () => this.getActiveTerminalWorkflowRefs(),
      replayTerminalSessionsTo: (workflowId, send, clientId) =>
        this.replayTerminalSessionsTo(workflowId, send, clientId),
    });
  }

  private runLifecycleServiceInstance?: RunLifecycleService;
  private get runLifecycleService(): RunLifecycleService {
    return (this.runLifecycleServiceInstance ??=
      this.createRunLifecycleService());
  }

  private createRunLifecycleService(): RunLifecycleService {
    const views: RunLifecycleViewPort = {
      getViewAddress: (clientId) => this.getViewAddress(clientId),
      loadRunViewForClient: (address, send, clientId) =>
        this.loadRunViewForClient(address, send, clientId),
      publishRunRevisionsToViewers: (workflowKey, runRef) =>
        this.publishRunRevisionsToViewers(workflowKey, runRef),
      invalidateRunViews: (workflowKey, runRef, definitionRollback) =>
        this.invalidateRunViews(workflowKey, runRef, definitionRollback),
      invalidateDraftViews: (workflowKey) =>
        this.invalidateDraftViews(workflowKey),
      pushRunSummariesRefreshIfNotAlreadyViewing: (
        workflowKey,
        send,
        refreshedClientIds,
        clientId
      ) =>
        this.pushRunSummariesRefreshIfNotAlreadyViewing(
          workflowKey,
          send,
          refreshedClientIds,
          clientId
        ),
    };
    return new RunLifecycleService({
      registry: this.workflowInstanceRegistry,
      views,
      panelClientId: this.PANEL_CLIENT_ID,
      getWorkspaceRoot: () => this.currentWorkspaceFolderPath,
      getLineageRepository: () => this.lineageRepository,
      getRunnerHostIdentity: () => this.runnerHostIdentity,
      getUserFeedbackSink: () => this.userFeedbackSink,
      getInstanceForClient: (clientId) => this.getInstanceForClient(clientId),
      getStoredPanelSend: () => this.storedPanelSend,
      assertNoPendingWorkflowExternalRoots: (clientId) =>
        this.assertNoPendingWorkflowExternalRoots(clientId),
      buildWorkflowInstance: () => this.buildWorkflowInstance(),
      replayWorkflowStateTo: (workflowId, send, clientId) =>
        this.replayWorkflowStateTo(workflowId, send, clientId),
      getExternalExecutionRunRef: (workflowKey) => {
        const external = this.externalRunWatchCoordinator.getEntry(workflowKey);
        return external
          ? WorkflowPaths.parseWorkingFileAddressFromPath(
              external.summary.workingFilePath ?? ""
            )?.runRef
          : undefined;
      },
      forgetRunActivity: (workflowKey, runRef) =>
        this.forgetRunActivity(workflowKey, runRef),
    });
  }

  // These accessors keep prototype-based legacy unit fixtures wired to the
  // real registry while the remaining façade tests are migrated.
  private get instances(): Map<string, WorkflowInstance> {
    return this.workflowInstanceRegistry.getInstances();
  }
  private set instances(value: Map<string, WorkflowInstance>) {
    const target = this.workflowInstanceRegistry.getInstances();
    target.clear();
    for (const [id, instance] of value) target.set(id, instance);
  }
  private get retiredInstances(): Map<string, WorkflowInstance> {
    return this.workflowInstanceRegistry.getRetiredInstances();
  }
  private set retiredInstances(value: Map<string, WorkflowInstance>) {
    const target = this.workflowInstanceRegistry.getRetiredInstances();
    target.clear();
    for (const [id, instance] of value) target.set(id, instance);
  }
  private get viewerRegistry(): Map<string, string | null> {
    return this.workflowInstanceRegistry.getViewerRegistry();
  }
  private set viewerRegistry(value: Map<string, string | null>) {
    const target = this.workflowInstanceRegistry.getViewerRegistry();
    target.clear();
    for (const [id, instanceId] of value) target.set(id, instanceId);
  }
  public get viewAddressRegistry(): Map<string, WorkflowViewAddress | null> {
    return this.workflowInstanceRegistry.getViewAddressRegistry();
  }
  public set viewAddressRegistry(
    value: Map<string, WorkflowViewAddress | null>
  ) {
    const target = this.workflowInstanceRegistry.getViewAddressRegistry();
    target.clear();
    for (const [id, address] of value) target.set(id, address);
  }
  public get viewMessageSinks(): Map<string, (message: unknown) => void> {
    return this.workflowInstanceRegistry.getViewMessageSinks();
  }
  public set viewMessageSinks(value: Map<string, (message: unknown) => void>) {
    const target = this.workflowInstanceRegistry.getViewMessageSinks();
    target.clear();
    for (const [id, send] of value) target.set(id, send);
  }
  public get lineageBindingClients(): Set<string> {
    return this.workflowInstanceRegistry.getLineageBindingClients();
  }
  public set lineageBindingClients(value: Set<string>) {
    const target = this.workflowInstanceRegistry.getLineageBindingClients();
    target.clear();
    for (const clientId of value) target.add(clientId);
  }
  public get lineageExecutionOwners(): Map<WorkflowKey, LineageExecutionClaim> {
    return this.workflowInstanceRegistry.getLineageExecutionOwners();
  }
  public set lineageExecutionOwners(
    value: Map<WorkflowKey, LineageExecutionClaim>
  ) {
    const target = this.workflowInstanceRegistry.getLineageExecutionOwners();
    target.clear();
    for (const [key, claim] of value) target.set(key, claim);
  }
  public get externallyCreatedInstanceIds(): Set<string> {
    return this.workflowInstanceRegistry.getExternallyCreatedInstanceIds();
  }
  public set externallyCreatedInstanceIds(value: Set<string>) {
    const target =
      this.workflowInstanceRegistry.getExternallyCreatedInstanceIds();
    target.clear();
    for (const id of value) target.add(id);
  }
  public get announcedExternalWorkflowIds(): Set<string> {
    return this.workflowInstanceRegistry.getAnnouncedExternalWorkflowIds();
  }
  public set announcedExternalWorkflowIds(value: Set<string>) {
    const target =
      this.workflowInstanceRegistry.getAnnouncedExternalWorkflowIds();
    target.clear();
    for (const id of value) target.add(id);
  }
  private readonly lineageRepository = new WorkflowLineageRepository();
  private readonly workflowScheduler?: WorkflowScheduler;
  private definitionAuthorLedgerInstance?: DefinitionAuthorLedger;
  private get definitionAuthorLedger(): DefinitionAuthorLedger {
    return (this.definitionAuthorLedgerInstance ??=
      new DefinitionAuthorLedger());
  }

  private readonly externalRunWatchCoordinator: ExternalRunWatchCoordinator;
  private readonly coordinationWatchSessions = new Map<
    string,
    ExecutionRootCoordinationWatchSession
  >();

  private readonly PANEL_CLIENT_ID = PANEL_CLIENT_ID;

  /** Stored send function for the VS Code panel — set when the panel connects via setDashboardReady. */
  private storedPanelSend?: (msg: unknown) => void;

  /** Called once after the startup auto-load (including deferred loads) completes. */
  private storedPostAutoLoadCallback?: () => Promise<void>;

  /**
   * Resolves to the loaded workflow ID (or null if no session was found) once
   * triggerAutoLoad() completes. Browser clients await this instead of
   * registering pending callbacks, eliminating the startup race condition.
   */
  private readonly startupAutoLoadSettled: Promise<string | null>;
  private resolveStartupAutoLoad!: (id: string | null) => void;
  /** True once startupAutoLoadSettled has been resolved (set in triggerAutoLoad finally). */
  private _autoLoadHasSettled: boolean = false;

  /** Emits the queue state of the instance currently viewed by the panel. */
  private activeQueueStateChangedEmitter?: TypedEmitter<QueueState | undefined>;
  private workflowActivityTracker?: WorkflowActivityTracker;

  // ─────────────────────────────────────────────────────────────────────────
  // Cross-cutting concerns
  // ─────────────────────────────────────────────────────────────────────────
  private readonly dashboardBroadcastHub = new DashboardBroadcastHub();
  private recentWorkflowHistoryManager?: OutputHistoryManager;
  private readonly recentWorkflowPublisher = new RecentWorkflowPublisher(
    new RecentWorkflowCatalog(this.lineageRepository, {
      getWorkflowSummaries: () => this.getWorkflowSummaries(),
      ensureExternalRunWatchSession: (filePath) =>
        this.ensureExternalRunWatchSession(filePath),
      getOutputHistoryManager: (workspaceRoot) =>
        (this.recentWorkflowHistoryManager ??= new OutputHistoryManager(
          workspaceRoot
        )),
    }),
    () => this.currentWorkspaceFolderPath,
    (message) => this.dashboardBroadcastHub.postMessage(message)
  );
  private readonly harnessUsageService?: HarnessUsageService;
  private readonly workspaceStatsService?: WorkspaceStatsService;
  private readonly integrationFactory: IntegrationFactory;
  private executionOverride?: ExecutionHarnessOverride;
  /** Seam for tests: re-reads PATH so CLIs installed after launch are found. */
  private refreshSearchPath: () => Promise<unknown> = () =>
    refreshProcessSearchPath();
  private harnessDetectionRetryPromise?: Promise<HarnessId[]>;
  /** Seam for tests: re-discovers model lists for newly detected harnesses. */
  private refreshModels: () => Promise<void> = () => refreshModelRegistry();
  private readonly compatibilityRegistry: HarnessCapabilityRegistry;
  private readonly platform: PlatformAdapter;
  private readonly dashboardHostActions: DashboardHostActions;
  private readonly statusBarSink?: StatusBarSink;
  private readonly disposableRegistry: DisposableRegistry;
  private readonly fileWatcherFactory: FileWatcherFactory;
  private readonly workspaceState: KeyValueStore;
  private readonly userFeedbackSink: UserFeedbackSink;
  private readonly runnerHostIdentity: RunnerHostIdentity;
  private readonly userInteractionPort: UserInteractionPort;
  private readonly workspaceTrustPredicate?: () => boolean;
  private readonly currentWorkspaceFolderPath: string | undefined;

  // Harness integrations — created once at startup
  private readonly copilotCliIntegration: CliIntegration;
  private readonly claudeCliIntegration: CliIntegration;
  private readonly codexCliIntegration: CliIntegration;
  private readonly openCodeCliIntegration: CliIntegration;
  private readonly qwenCliIntegration: CliIntegration;
  private readonly antigravityCliIntegration: CliIntegration;

  // Orchestration helpers
  private readonly workflowCommandHandler: DashboardNavigationCommands;
  private readonly workspaceSessionManager: WorkspaceSessionManager;
  private readonly promptFileParser: PromptFileParser;
  /** Evaluator used by the dashboard's in-app starter-script control. */
  private readonly endConditionEvaluator: EndConditionEvaluator;

  // Initialization gates
  private dashboardReady: boolean = false;
  private orchestratorInitialized: boolean = false;
  /** Guards triggerStartupAutoLoadIfReady so triggerAutoLoad fires at most once. */
  private startupAutoLoadTriggered: boolean = false;
  private panelReadyGraceTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * True from the moment the panel's READY starts being handled until it
   * reaches `setDashboardReady(panelSend)`. That handler hydrates the
   * persisted view before marking the dashboard ready, which on a cold start
   * can take seconds; the grace timer must not mistake it for an absent panel
   * and start the auto-load concurrently with it.
   */
  private panelReadyInFlight: boolean = false;
  /** Overridable so tests can exercise the grace timer without real waits. */
  protected readonly panelReadyGracePeriodMs: number =
    PANEL_READY_GRACE_PERIOD_MS;
  /** Timestamp (ms) when setDashboardReady was first called — used to compute READY→STARTUP_COMPLETE latency. */
  private dashboardReadyAt: number = 0;
  /**
   * Set when the host window has no folder open. Startup never completes: the
   * dashboard stays on its "Open a folder" screen, because opening the first
   * folder restarts the extension host rather than resolving in place.
   */
  private workspaceFolderRequired: boolean = false;
  /** Set when ctrlyoke has not yet been initialized in this workspace. Blocks startup auto-load until resolved. */
  private workspaceInitPending: boolean = false;
  /** The workspace root path waiting for ctrlyoke initialization. */
  private pendingInitWorkspaceRoot: string | undefined;
  /** Set on first-ever workspace init — blocks startup until the user chooses a panel layout preference. */
  private layoutPreferencePending: boolean = false;

  /**
   * WorkflowId of the first workflow successfully replayed to the panel during the current
   * startup sequence, or null if no startup replay has occurred yet. Used to suppress
   * redundant full snapshots from subsequent READY messages (BootstrapApp →
   * App.tsx → CLIENT_ID_ASSIGNED each trigger handleClientReady). After
   * _autoLoadHasSettled, replays are always allowed (reconnect / webview reload).
   */
  private panelStartupReplayedWorkflowId: string | null = null;

  /**
   * Set once the panel's first READY has been handled in this extension host.
   * Until then a panel READY is a fresh window opening, which is the only time
   * `general.autoLoadRecentSession` decides what the panel shows.
   */
  private panelHasConnected: boolean = false;

  /**
   * The panel's viewed workflowId as of the last `setDashboardReady()`, i.e. the
   * instance startup hydration left the panel on. `triggerAutoLoad` compares the
   * panel's *current* viewed id against this to detect that something moved the
   * view while the auto-load was still deferred behind `initialize()`.
   *
   * Only the user can move it in that window (new workflow, switch, open a run),
   * so a mismatch means the auto-load would be loading the most-recent session
   * *into the instance the user just chose* — `triggerAutoLoad` resolves the
   * target through `getActiveInstance()`, which is whatever the panel views now,
   * not the instance startup picked. That silently replaced a brand-new workflow
   * with the previous session's steps and name, then rebound the view to the
   * recent lineage's older instance. The pre-existing `panelWorkingFilePath`
   * guard does not cover it: a just-created workflow has no working file until
   * the user types, so the guard falls through precisely in the racy case.
   */
  private startupPanelViewedId: string | null = null;

  constructor(dependencies: WorkflowOrchestratorDependencies) {
    this.platform = dependencies.platform;
    this.dashboardHostActions = dependencies.dashboardHostActions;
    this.statusBarSink = dependencies.statusBarSink;
    this.disposableRegistry = dependencies.disposableRegistry;
    this.fileWatcherFactory = dependencies.fileWatcherFactory;
    this.workspaceState = dependencies.workspaceState;
    this.userFeedbackSink = dependencies.userFeedbackSink;
    this.runnerHostIdentity = dependencies.runnerHostIdentity;
    this.workspaceTrustPredicate =
      dependencies.isWorkspaceTrusted ?? (() => true);
    this.userInteractionPort =
      dependencies.userInteractionPort ?? new NullUserInteractionPort();

    // Create the startup auto-load promise — browser clients await this instead
    // of registering pending callbacks, eliminating the startup race condition.
    this.startupAutoLoadSettled = new Promise((resolve) => {
      this.resolveStartupAutoLoad = resolve;
    });

    if (dependencies.dashboardProvider) {
      this.dashboardBroadcastHub.addClient(dependencies.dashboardProvider);
    }
    this.dashboardBroadcastHub.onWorkflowSummaryUpdated((summary) =>
      this.recentWorkflowPublisher.observe(summary)
    );
    // Workspace — the folder matching the resolved `.ctrlyoke` root
    // (honors the `.code-workspace` dir and `ctrlyoke.workspaceDirectory`).
    this.currentWorkspaceFolderPath =
      dependencies.workspaceFolderPathResolver();
    if (this.currentWorkspaceFolderPath) {
      const workspaceRoot = this.currentWorkspaceFolderPath;
      this.workflowScheduler = new WorkflowScheduler({
        lineageRepository: this.lineageRepository,
        workspaceRoot,
        now: Date.now,
        timers: { setTimeout, clearTimeout },
        getHostId: currentScheduleHostId,
        getTimeZone: localTimeZone,
        isLineageRunning: async (workflowKey) =>
          this.getWorkflowSummaries().some(
            (summary) =>
              summary.workflowKey === workflowKey &&
              (summary.executionState === EXECUTION_STATES.RUNNING ||
                summary.executionState === EXECUTION_STATES.PAUSING)
          ) || isLineageRunningOnDisk(workspaceRoot, workflowKey),
        fire: (workflowKey) =>
          this.fireScheduledWorkflow(workspaceRoot, workflowKey),
      });
    }
    this.externalRunWatchCoordinator = new ExternalRunWatchCoordinator({
      broadcast: this.dashboardBroadcastHub,
      lineageRepository: this.lineageRepository,
      findInstanceForWorkingFile: (workingFilePath, includeRetired) =>
        this.findInstancesForExternalRunWatch(workingFilePath, includeRetired),
      retireWorkflow: (workflowId) => this.retireWorkflow(workflowId),
      rebindExternalRunViewers: async (
        workflowKey,
        runRef,
        workingFilePath
      ) => {
        const localInstanceIds = new Set(
          this.findInstancesForExternalRunWatch(workingFilePath, true).map(
            (instance) => instance.id
          )
        );
        const addressMatches = (address: WorkflowViewAddress | null) => {
          const lineageAddress =
            address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
              ? address.base
              : address;
          return (
            lineageAddress?.workflowKey === workflowKey &&
            (lineageAddress.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
              lineageAddress.runRef === runRef)
          );
        };
        for (const [clientId, address] of this.viewAddressRegistry) {
          const viewedId = this.getViewedWorkflowId(clientId);
          if (
            !addressMatches(address) &&
            !localInstanceIds.has(viewedId ?? "")
          ) {
            continue;
          }
          const send = this.viewMessageSinks.get(clientId);
          if (!send) continue;
          this.setViewedWorkflowId(clientId, workflowKey);
          await this.replayWorkflowStateTo(workflowKey, send, clientId);
        }
      },
      refreshExternalRunViews: async (workflowKey) => {
        const send =
          this.viewMessageSinks.get(this.PANEL_CLIENT_ID) ?? (() => undefined);
        await this.runLifecycleService.refreshRunViewsForLineages(
          [workflowKey],
          send,
          this.PANEL_CLIENT_ID
        );
      },
      notifyExternalRunSummaryChanged: (run, options) => {
        this.runViewPublisherInstance?.scheduleShownRunSummary(run, options);
      },
      notifyExternalRunWarningsChanged: (run, warnings) => {
        this.runViewPublisherInstance?.publishShownRunWarnings(run, warnings);
      },
      hasExternalRunViewer: (run) =>
        this.runViewPublisherInstance?.hasViewerForRun(run) ?? false,
      workspaceRoot: this.currentWorkspaceFolderPath,
      saveState: () => this.saveState(),
      getOutputHistoryManager: () => this.getOutputHistoryManager(),
      runnerHostIdentity: this.runnerHostIdentity,
      fileWatcherFactory: this.fileWatcherFactory,
    });
    if (this.currentWorkspaceFolderPath) {
      this.ensureCoordinationWatchSession(this.currentWorkspaceFolderPath);
      this.harnessUsageService = new HarnessUsageService(
        this.currentWorkspaceFolderPath,
        undefined,
        undefined,
        (snapshots) => this.dashboardBroadcastHub.updateHarnessUsage(snapshots),
        Date.now,
        {
          isEnabled: () => ConfigurationUtils.shouldTrackHarnessUsage(),
          isProviderRefreshEnabled: () =>
            ConfigurationUtils.shouldRefreshHarnessUsage(),
          shouldPersistObservedUsage: () =>
            ConfigurationUtils.shouldPersistObservedHarnessUsage(),
        }
      );
      this.workspaceStatsService = new WorkspaceStatsService(
        this.currentWorkspaceFolderPath
      );
    }

    this.integrationFactory = new IntegrationFactory(
      this.platform,
      this.userFeedbackSink,
      this.harnessUsageService?.getProviderUsageIngestPort(),
      this.disposableRegistry
    );
    this.compatibilityRegistry = new HarnessCapabilityRegistry();

    // Create the shared CLI harness integrations
    this.copilotCliIntegration = this.integrationFactory.createCopilotCli();
    this.claudeCliIntegration = this.integrationFactory.createClaudeCli();
    this.codexCliIntegration = this.integrationFactory.createCodexCli();
    this.openCodeCliIntegration = this.integrationFactory.createOpenCodeCli();
    this.qwenCliIntegration = this.integrationFactory.createQwenCli();
    this.antigravityCliIntegration =
      this.integrationFactory.createAntigravityCli();

    // Status updates are delegated to the optional host-owned status sink.
    // Shared parsers / orchestration helpers
    this.promptFileParser = new PromptFileParser(
      this.platform,
      this.userFeedbackSink
    );
    this.workspaceSessionManager = new WorkspaceSessionManager(
      this.promptFileParser,
      this.platform
    );
    this.endConditionEvaluator = new EndConditionEvaluator(this.platform);
    this.workflowCommandHandler = new DashboardNavigationCommands(
      this.dashboardHostActions,
      this.userFeedbackSink
    );

    this.workflowInstanceRegistry = this.createWorkflowInstanceRegistry();

    this.runViewPublisher = this.createRunViewPublisher();

    // Wire harness status subscriptions
    for (const [harnessId, integration] of this.getDetectorIntegrations()) {
      this.disposableRegistry.add(
        integration.onDidChangeStatus((status) => {
          const isDetectionResult =
            status === HarnessStatus.Ready ||
            status === HarnessStatus.Unavailable;
          const previousDefault = ConfigurationUtils.getIntegrationMode();
          if (isDetectionResult) {
            // Recorded first: an auto-detected default harness follows it.
            harnessAvailability.record(
              harnessId,
              status === HarnessStatus.Ready
            );
            this.statusBarSink?.setHarnessDetectedContext(
              harnessAvailability.getFirstAvailable() !== undefined
            );
          }
          // Resolved per event: the default harness is a setting that can
          // change after construction.
          if (
            integration === this.getDefaultIntegration() ||
            ConfigurationUtils.getIntegrationMode() !== previousDefault
          ) {
            Log.trace(
              `[WorkflowOrchestrator] Default harness ${ConfigurationUtils.getIntegrationMode()} after ${harnessId} status changed to: ${status}`
            );
            this.updateStatusBar();
          }
          if (isDetectionResult) {
            this.dashboardBroadcastHub.notifyHarnessAvailability(
              harnessId,
              integration.getAvailabilityReport()
            );
          }
        })
      );
    }

    this.updateStatusBar();
    void this.harnessUsageService?.initialize();
    Log.debug("[WorkflowOrchestrator] WorkflowOrchestrator initialized");
  }

  /**
   * Runs every workflow instance created from now on against `override`
   * instead of the real harnesses and script processes. An instance keeps the
   * factory it was built with, so install this before the first one exists.
   * Dev-only run replay (`src/dev/replay/`) is the only caller.
   */
  public setExecutionOverride(
    override: ExecutionHarnessOverride | undefined
  ): void {
    this.executionOverride = override;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dashboard provider registry
  // ─────────────────────────────────────────────────────────────────────────

  public getDashboardBroadcastHub(): DashboardBroadcastHub {
    return this.dashboardBroadcastHub;
  }

  /** Current workspace trust state for host-owned workspace services. */
  public isWorkspaceTrusted(): boolean {
    return this.workspaceTrustPredicate?.() ?? true;
  }

  public getHarnessUsageService(): HarnessUsageService | undefined {
    return this.harnessUsageService;
  }

  public async refreshHarnessUsage(): Promise<void> {
    if (!ConfigurationUtils.shouldRefreshHarnessUsage()) return;
    await this.harnessUsageService?.refreshAllHarnessUsage();
  }

  public getWorkspaceStatsService(): WorkspaceStatsService | undefined {
    return this.workspaceStatsService;
  }

  public async refreshWorkspaceStats(): Promise<
    WorkspaceStatsSnapshot | undefined
  > {
    const snapshot = await this.workspaceStatsService?.refresh();
    if (snapshot) {
      this.dashboardBroadcastHub.updateWorkspaceStats(snapshot);
    }
    return snapshot;
  }

  /** Shared installed-version-aware capability registry for dashboard consumers. */
  public getCompatibilityRegistry(): HarnessCapabilityRegistry {
    return this.compatibilityRegistry;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Instance registry management
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Create a workflow instance for an orchestrated one-shot background caller
   * (e.g. commit-message generation) that must run without hijacking any
   * client's currently displayed workflow.
   *
   * Unlike the normal dashboard workflow path, the caller loads its prompt after
   * construction so it can allocate the persisted lineage first. Registration
   * here is what wires the instance's dashboard sink and lifecycle listener into
   * the normal live-run pipeline. The instance is deliberately never adopted as
   * any client's viewed workflow — `externallyCreatedInstanceIds` marks it so
   * `buildWorkflowInstance`'s state-change listener announces it
   * (`notifyWorkflowAdded`, for the Running-workflows dropdown) once it starts
   * executing instead of skipping the announcement as "already registered", and
   * so it's excluded from the blank-panel auto-adopt behavior meant for normal
   * runs. Because nothing ever views it, there's also no currently-viewed
   * idle instance to dispose here the way the normal "make active" path does.
   */
  public createExternalWorkflowInstance(): WorkflowInstance {
    return this.workflowInstanceRegistry.createExternalWorkflowInstance();
  }

  /**
   * Creates a fresh WorkflowInstance and makes it the active workflow.
   * Phase 2: adds it alongside existing instances without clearing the registry.
   */
  private async createWorkflow(
    _filePath?: string
  ): Promise<WorkflowInstance | undefined> {
    return this.workflowInstanceRegistry.createWorkflow(_filePath);
  }

  /**
   * Silently retire a workflow from the registry — no confirmation, no stop prompts.
   * Called automatically when a workflow reaches COMPLETED, ERROR, or STOPPED state.
   */
  private retireWorkflow(workflowId: string): void {
    this.workflowInstanceRegistry.retireWorkflow(workflowId);
  }

  getWorkflow(workflowId: string): WorkflowInstance | undefined {
    return this.workflowInstanceRegistry.getWorkflow(workflowId);
  }

  getUserFeedbackSink(): UserFeedbackSink {
    return this.userFeedbackSink;
  }

  getActiveWorkflowId(): string | null {
    return this.workflowInstanceRegistry.getActiveWorkflowId();
  }

  /**
   * Subscribe to queue-state changes for the panel's active workflow.
   *
   * The event emits both state changes from the active instance and the
   * current state when the panel switches to another instance. Browser views
   * do not affect this event because context-menu commands are scoped to the
   * VS Code panel's active workflow.
   */
  onDidChangeActiveQueueState(
    listener: (state: QueueState | undefined) => void
  ): { dispose(): void } {
    const emitter = this.getActiveQueueStateChangedEmitter();
    const subscription = emitter.event(listener);
    return { dispose: () => subscription.dispose() };
  }

  /** Return the current queue state for the panel's active workflow, if any. */
  getActiveQueueState(): QueueState | undefined {
    return this.workflowInstanceRegistry.getActiveWorkflow()?.getQueueState();
  }

  /**
   * Register the VS Code context key used by Queue/Queue Next menu entries.
   * The initial value is set immediately because a newly-created queue may not
   * emit a state change before the first context menu is opened.
   */
  registerActiveQueueContextKey(): { dispose(): void } {
    const subscription = this.onDidChangeActiveQueueState((state) => {
      this.setHasQueuedStepsContext(state);
    });
    this.setHasQueuedStepsContext(this.getActiveQueueState());
    return { dispose: () => subscription.dispose() };
  }

  /**
   * Replay the full state of a specific workflow to a single client's send
   * function without changing the global active workflow or broadcasting to
   * other clients. Used by SWITCH_WORKFLOW from external WebSocket clients
   * so each browser tab can view a different workflow independently.
   *
   * @param options.skipTerminalReplay - When true, omit TERMINAL_STARTED and
   *   reconnect-buffer TERMINAL_OUTPUT messages. Pass this for workflow
   *   *switches* (both panel and browser) where the xterm.js registry is
   *   already intact, and for the panel's setDashboardReady path where the
   *   READY handler's dedicated PTY reconnect loop sends terminals.
   *   Leave false (default) for initial client connections and reloads where
   *   the client's xterm registry has been wiped.
   */
  async replayWorkflowStateTo(
    workflowId: string,
    send: (msg: unknown) => void,
    clientId: string,
    options?: WorkflowReplayOptions
  ): Promise<void> {
    const sink = new PostMessageDashboardSink(send);

    // Seed this client with the global active-terminal set so the dropdown
    // terminal icon is correct for *every* workflow immediately — not just the
    // one being replayed. Browser clients only receive per-workflow terminal
    // replay, so without this they would only ever see the icon for the
    // currently-viewed workflow and lose it on switch. Sent on every replay
    // (initial connect and workflow switches) regardless of skipTerminalReplay.
    send({
      type: MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
      workflows: this.getActiveTerminalWorkflowRefs(),
    });

    // Check live instances first, then retired (terminal-state workflows that were
    // loaded for viewing — e.g. completed workflows selected from recent list).
    const inLive = this.instances.has(workflowId);
    const inRetired = this.retiredInstances.has(workflowId);
    Log.debug(
      `[replayWorkflowStateTo] inst:${workflowId.slice(0, 8)} clientId=${clientId.slice(0, 12)} ` +
        `skipTerminalReplay=${options?.skipTerminalReplay ?? false} ` +
        `inLive=${inLive} inRetired=${inRetired}`
    );
    const instance =
      this.instances.get(workflowId) ?? this.retiredInstances.get(workflowId);
    if (instance) {
      const workingFilePath = instance.getSummary().workingFilePath ?? null;
      send({
        type: MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
        workflowId,
        workingFilePath,
      });
      // Update viewerRegistry immediately — before any awaits — so that retireWorkflow
      // called from a concurrent state-change event sees isViewed=true and keeps the
      // instance in retiredInstances rather than discarding it. Moving this after the
      // awaits created a race: the workflow could complete during run-view loading,
      // causing retirement with stale (false) isViewed.
      this.setViewedWorkflowId(clientId, workflowId);

      const queueState = instance.getQueueState();
      if (queueState.workflowKey) {
        // RunViewPublisher sends the full addressed snapshot, then overlays
        // the bound live output buffer. Its own terminal replay is keyed on a
        // bind *change*, and the client was already bound above, so it would
        // never fire here — terminals are replayed below instead.
        await this.loadRunViewForClient(
          queueState.runRef
            ? {
                workflowKey: queueState.workflowKey,
                kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
                runRef: queueState.runRef,
              }
            : {
                workflowKey: queueState.workflowKey,
                kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
              },
          send,
          clientId,
          undefined,
          undefined,
          false,
          true
        );
      } else {
        // A brand-new workflow has no lineage/address to publish, so its full
        // state replay replaces whatever the client was displaying. It goes
        // out as one batch so the dashboard applies it in a single render.
        sendAsMessageBatch(send, (batchSend) =>
          instance.replayFullStateTo(new PostMessageDashboardSink(batchSend), {
            asReplacement: true,
          })
        );
        // The addressed branch replays these through RunViewPublisher.
        instance.replayOpenHeadlessControlTargets(send);
        instance.replayPendingHeadlessApprovals(send);
      }
      // Replay against the instance the client ended up bound to: the lineage
      // bind can move it to the lineage's executing owner.
      if (!options?.skipTerminalReplay) {
        this.replayTerminalSessionsTo(
          this.getViewedWorkflowId(clientId) ?? workflowId,
          send,
          clientId
        );
      }
      return;
    }

    // External-run session
    const externalEntry = this.externalRunWatchCoordinator.getEntry(workflowId);
    if (externalEntry) {
      send({
        type: MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
        workflowId,
        workingFilePath: externalEntry.summary.workingFilePath ?? null,
      });
      // Update viewerRegistry before the await for the same reason as above.
      this.setViewedWorkflowId(clientId, workflowId);
      await this.externalRunWatchCoordinator.sendExternalRunFullStateToDashboard(
        workflowId,
        externalEntry,
        sink
      );
    } else {
      Log.warn(
        `[replayWorkflowStateTo] workflowId "${workflowId.slice(0, 8)}" not found`
      );
    }
  }

  /** Replay PTY metadata and scrollback without touching workflow/output state. */
  private replayTerminalSessionsTo(
    workflowId: string,
    send: (message: unknown) => void,
    clientId: string
  ): void {
    const ptyManager = getPtyProcessManager();
    if (!ptyManager) return;

    // Every open tab, including ended ones nobody has closed, so this client
    // shows exactly the tabs every other client shows.
    const tabs = ptyManager.getTabsForWorkflow(workflowId);
    Log.debug(
      `[replayTerminalSessionsTo] terminal replay for inst:${workflowId.slice(0, 8)} — ` +
        `found ${tabs.length} terminal tab(s): ` +
        `[${tabs.map((s) => `${s.id.slice(0, 8)}(status=${s.status},kind=${s.kind})`).join(", ") || "none"}]`
    );
    // Give this client the unowned sessions, plus every session when it is the
    // controller that disconnected and the current holder only auto-claimed them
    // and never used them. Runs before TERMINAL_STARTED so it names the right
    // controller, and updates workflowRunControllers so later steps inherit it.
    claimTerminalsOnReplay(ptyManager, workflowId, clientId);
    for (const session of tabs) {
      Log.debug(
        `[replayTerminalSessionsTo] sending TERMINAL_STARTED for session ${session.id.slice(0, 8)} ` +
          `kind=${session.kind} controllerClientId=${session.controllerClientId?.slice(0, 12) ?? "none"} ` +
          `reconnectBuffer=${session.reconnectBuffer.length} chunks`
      );
      const terminalStartedMessage = buildTerminalStartedMessage(session);
      send(terminalStartedMessage);
      // Immediately follow with current PTY dimensions so viewers can match
      // the controller's width without waiting for the next resize event.
      send({
        type: MESSAGE_TYPES.TERMINAL_SIZE_CHANGED,
        workflowId: session.workflowId,
        sessionId: session.id,
        cols: session.pty.cols,
        rows: session.pty.rows,
      });
      for (const chunk of session.reconnectBuffer) {
        send({
          type: MESSAGE_TYPES.TERMINAL_OUTPUT,
          workflowId: session.workflowId,
          sessionId: session.id,
          data: chunk,
        });
      }
    }
    // Drop any tab this client still shows that was closed while its socket
    // was down — a TERMINAL_REMOVED broadcast during the outage is lost.
    send(buildTerminalOpenTabsMessage(tabs, workflowId));
  }

  /**
   * Build the global set of workflows that currently have at least one running
   * PTY session, each paired with its stable execution address so clients can
   * match both loaded and recent rows without a mutable working-file path.
   * Source of truth is the PtyProcessManager, resolved against live,
   * retired, and external-run sessions for path lookup.
   */
  getActiveTerminalWorkflowRefs(): ActiveTerminalWorkflowRef[] {
    const ptyManager = getPtyProcessManager();
    if (!ptyManager) {
      return [];
    }
    return ptyManager
      .getWorkflowIdsWithRunningSessions()
      .map((workflowId) => {
        const instance =
          this.instances.get(workflowId) ??
          this.retiredInstances.get(workflowId);
        const summary =
          instance?.getSummary() ??
          this.externalRunWatchCoordinator.getEntry(workflowId)?.summary;
        if (!summary?.workflowKey || !summary.runRef) {
          return undefined;
        }
        return {
          workflowId,
          workflowKey: summary.workflowKey,
          runRef: summary.runRef,
        };
      })
      .filter((ref): ref is ActiveTerminalWorkflowRef => ref !== undefined);
  }

  /**
   * Broadcast the global active-terminal set to every client (panel + browser
   * tabs). Called whenever a PTY session starts or ends so the dropdown
   * terminal icon stays in sync across all workflows regardless of which one
   * each client is viewing.
   */
  broadcastActiveTerminalWorkflows(): void {
    this.dashboardBroadcastHub.postMessage({
      type: MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
      workflows: this.getActiveTerminalWorkflowRefs(),
    });
  }

  /**
   * Route every PTY message through the broadcast hub so all clients (panel +
   * browser tabs) receive TERMINAL_STARTED/OUTPUT/ENDED in real time. Each host
   * calls this once the PTY manager and this orchestrator both exist.
   *
   * This is also the single chokepoint for every PTY lifecycle message, so it
   * keeps the global active-terminal set in sync: whenever a session starts or
   * ends it re-broadcasts which workflows have running terminals.
   */
  routePtyMessagesToDashboard(): void {
    setPtyPostMessage((msg) => {
      this.dashboardBroadcastHub.postMessage(msg);
      const msgType = (msg as { type?: string } | null)?.type;
      if (
        msgType === MESSAGE_TYPES.TERMINAL_STARTED ||
        msgType === MESSAGE_TYPES.TERMINAL_ENDED
      ) {
        this.broadcastActiveTerminalWorkflows();
      }
    });
  }

  /** Return summaries without exposing WorkflowInstance internals */
  getWorkflowSummaries(): WorkflowSummary[] {
    const vsSummaries = [...this.instances.values()].map((w) => w.getSummary());
    const externalRunSummaries =
      this.externalRunWatchCoordinator.getSummaries();
    const summaries = [...vsSummaries, ...externalRunSummaries];
    Log.trace(
      `[getWorkflowSummaries] registry has ${this.instances.size} instances + ${externalRunSummaries.length} external sessions, viewed=${this.getViewedWorkflowId(this.PANEL_CLIENT_ID)?.slice(0, 8) ?? "null"}: ${summaries.map((s) => `inst:${s.id.slice(0, 8)}(${s.executionState},fp=${s.filePath ? path.basename(s.filePath) : "?"})`).join(", ") || "(none)"}`
    );
    return summaries;
  }

  /** Count only workflows whose execution this process owns and is stopping. */
  countRunningWorkflows(): number {
    return [...this.instances.values()].filter((instance) => {
      const state = instance.getSummary().executionState;
      return (
        state === EXECUTION_STATES.RUNNING || state === EXECUTION_STATES.PAUSING
      );
    }).length;
  }

  /**
   * Load a working file for a specific browser client without changing the VS Code
   * sidebar's active view. Used by LOAD_WORKFLOW from external clients.
   */
  async loadWorkflowForClient(
    filePath: string,
    send: (message: unknown) => void,
    clientId: string,
    options?: {
      /**
       * When true, load/register the workflow instance without sending
       * SESSION_RESTORED / OUTPUT_HISTORY_LOADED to the client.
       * Used by handleClientReady to suppress duplicate startup replays
       * — every extra replay sends SESSION_RESTORED which clears historyOutputs
       * and causes a visible output flash.
       */
      skipReplay?: boolean;
      interactionPort?: UserInteractionPort;
    }
  ): Promise<void> {
    // Parse working file path to get workflowId (used for external session lookup)
    const workflowId =
      WorkflowPaths.parseWorkingFileAddressFromPath(filePath)?.workflowKey ??
      "";

    // Check for an external-run session first
    const externalEntry = this.externalRunWatchCoordinator.getEntry(workflowId);
    if (externalEntry) {
      // setViewedWorkflowId is normally called inside replayWorkflowStateTo; call
      // it explicitly here so the viewer registry stays consistent when skipping.
      this.setViewedWorkflowId(clientId, workflowId);
      const pendingRoots =
        await this.approvePendingWorkflowExternalRootsForClient(
          clientId,
          undefined,
          options?.interactionPort,
          false
        );
      if (!options?.skipReplay) {
        await this.replayWorkflowStateTo(workflowId, send, clientId);
      }
      this.emitWorkflowExternalRootsApprovalState(
        clientId,
        workflowId,
        pendingRoots,
        send
      );
      return;
    }

    // If startup has not finished wiring external watch sessions yet, a preferred
    // working-file load can arrive before setupExternalRunWatching() sees an active external
    // lock. Register the external session first so a dashboard view load never
    // converts an actively external RUNNING file to a VS Code instance.
    if (await this.ensureExternalRunWatchSession(filePath)) {
      this.setViewedWorkflowId(clientId, workflowId);
      const pendingRoots =
        await this.approvePendingWorkflowExternalRootsForClient(
          clientId,
          undefined,
          options?.interactionPort,
          false
        );
      if (!options?.skipReplay) {
        await this.replayWorkflowStateTo(workflowId, send, clientId);
      }
      this.emitWorkflowExternalRootsApprovalState(
        clientId,
        workflowId,
        pendingRoots,
        send
      );
      return;
    }

    const ownershipResolution = await this.resolveExternalExecutionForPath(
      filePath,
      this.currentWorkspaceFolderPath ?? ""
    );
    if (
      this.currentWorkspaceFolderPath &&
      this.shouldDeclineUntrackedOwnership(filePath, ownershipResolution)
    ) {
      return;
    }

    // Check if already in instances registry by working file path
    const existing = [...this.instances.values()].find((w) =>
      sameWorkingFilePath(w.getSummary().workingFilePath, filePath)
    );
    if (existing) {
      this.setViewedWorkflowId(clientId, existing.id);
      const pendingRoots =
        await this.approvePendingWorkflowExternalRootsForClient(
          clientId,
          undefined,
          options?.interactionPort,
          false
        );
      if (!options?.skipReplay) {
        await this.replayWorkflowStateTo(existing.id, send, clientId);
      }
      this.emitWorkflowExternalRootsApprovalState(
        clientId,
        existing.id,
        pendingRoots,
        send
      );
      return;
    }

    // Check retired instances (completed/stopped workflows) by working file path.
    // Reuse the existing retired instance so its PTY sessions remain accessible.
    const existingRetired = [...this.retiredInstances.values()].find((w) =>
      sameWorkingFilePath(w.getSummary().workingFilePath, filePath)
    );
    if (existingRetired) {
      this.setViewedWorkflowId(clientId, existingRetired.id);
      const pendingRoots =
        await this.approvePendingWorkflowExternalRootsForClient(
          clientId,
          undefined,
          options?.interactionPort,
          false
        );
      if (!options?.skipReplay) {
        await this.replayWorkflowStateTo(existingRetired.id, send, clientId);
      }
      this.emitWorkflowExternalRootsApprovalState(
        clientId,
        existingRetired.id,
        pendingRoots,
        send
      );
      return;
    }

    // Not in registry — load file without touching the panel's viewed workflow.
    Log.debug(
      `[loadWorkflowForClient] inst not found in live/retired/CLI for ` +
        `"${path.basename(filePath)}" — creating fresh instance (clientId=${clientId.slice(0, 12)})`
    );
    await this.loadFreshInstanceAndReplay(filePath, clientId, send, options);
  }

  /**
   * Create a fresh WorkflowInstance, load it from a working file, and replay its
   * state to the client.
   *
   * Set viewedId BEFORE loadWorkingFile so retireWorkflow (triggered by terminal
   * state during load) sees isViewed=true and keeps the instance in retiredInstances
   * instead of disposing it immediately. If loadWorkingFile throws (e.g. the
   * working file path is missing/invalid), discard the broken instance and roll
   * the viewer registry back to whatever was viewed before — otherwise the viewer
   * is left pointing at an empty instance while the webview keeps showing the
   * previously-loaded workflow, and subsequent prompts get sent to the wrong place.
   */
  private async loadFreshInstanceAndReplay(
    filePath: string,
    clientId: string,
    send: (message: unknown) => void,
    options?: { skipReplay?: boolean; interactionPort?: UserInteractionPort }
  ): Promise<void> {
    const previousViewedId = this.getViewedWorkflowId(clientId);
    const instance = this.buildWorkflowInstance();
    this.instances.set(instance.id, instance);
    this.setViewedWorkflowId(clientId, instance.id);
    try {
      await instance.loadWorkingFile(filePath);
    } catch (error) {
      this.instances.delete(instance.id);
      this.setViewedWorkflowId(clientId, previousViewedId);
      instance.dispose();
      throw error;
    }
    const pendingRoots =
      await this.approvePendingWorkflowExternalRootsForClient(
        clientId,
        undefined,
        options?.interactionPort,
        false
      );
    if (!options?.skipReplay) {
      await this.replayWorkflowStateTo(instance.id, send, clientId);
    }
    this.emitWorkflowExternalRootsApprovalState(
      clientId,
      instance.id,
      pendingRoots,
      send
    );
  }

  /**
   * Ensure an external-run watch session exists for the given working file if its lock
   * belongs to a live CLI or sibling VS Code instance.
   *
   * Called by RecentWorkflowCatalog (the dropdown's recent list) to bridge the timing gap between
   * CLI lock file creation and the runnerJsonCreateWatcher firing (VS Code file-watcher
   * latency on Windows can be several hundred milliseconds).
   *
   * Also implements Entry Point 2 from the CLI Watch Mode plan: the user opens a recently-run
   * workflow from the dropdown while the CLI is still actively running it.
   *
   * @returns true if the working file is (or was just registered as) externally managed;
   *          false if no live external lock exists or the session could not be started.
   */
  async ensureExternalRunWatchSession(
    workingFilePath: string
  ): Promise<boolean> {
    return this.externalRunWatchCoordinator.ensureExternalRunWatchSession(
      workingFilePath
    );
  }

  private async resolveExternalExecutionForPath(
    workingFilePath: string,
    workspaceFolderPath: string
  ): Promise<ExternalExecutionResolution> {
    return this.externalRunWatchCoordinator.resolveExternalExecutionForPath(
      workingFilePath,
      workspaceFolderPath
    );
  }

  /**
   * Keep an active self-owned or indeterminate run on a non-mutating path when
   * no resident execution accounts for it. A host restart can leave the lock
   * briefly visible before its in-memory owner is reconciled; treating that
   * shape as an orphan would create a second editable/adopted execution.
   */
  private shouldDeclineUntrackedOwnership(
    workingFilePath: string,
    resolution: ExternalExecutionResolution
  ): boolean {
    return this.externalRunWatchCoordinator.shouldDeclineUntrackedOwnership(
      workingFilePath,
      resolution
    );
  }

  /**
   * Clears persisted workflow state from the previous architecture.
   * Running/paused workflows live only in the in-memory Map and cannot be
   * meaningfully restored after the extension host terminates, so we write
   * an empty array to clear any stale data left by earlier versions.
   */
  async saveState(): Promise<void> {
    await this.workspaceState.update("ctrlyoke.loadedWorkflows", []);
  }

  /**
   * No-op: Workflows are not persisted across restarts.
   * Only running/paused instances exist in the registry, and those are
   * impossible to restore after the extension host process terminates.
   */
  async restoreState(): Promise<void> {
    // no-op
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Initialization
  // ─────────────────────────────────────────────────────────────────────────

  async initialize(): Promise<void> {
    try {
      Log.debug("[WorkflowOrchestrator] WorkflowOrchestrator: Initializing...");

      Log.info(
        ConfigurationUtils.isDefaultHarnessAutoDetected()
          ? "[WorkflowOrchestrator] Default integration: auto-detect (first installed harness)"
          : `[WorkflowOrchestrator] Default integration: ${getHarnessDisplayName(ConfigurationUtils.getIntegrationMode())}`
      );

      await Promise.all([
        this.copilotCliIntegration.initialize(),
        this.claudeCliIntegration.initialize(),
        this.codexCliIntegration.initialize(),
        this.openCodeCliIntegration.initialize(),
        this.qwenCliIntegration.initialize(),
        this.antigravityCliIntegration.initialize(),
      ]);

      if (this.currentWorkspaceFolderPath) {
        await this.workspaceSessionManager.discoverPromptFiles(
          this.currentWorkspaceFolderPath
        );
        // Must run after harness init and before auto-load so stale RUNNING files
        // are normalized and external-run workflows are registered.
        await this.setupExternalRunWatching();
        await this.discoverWorktreesOnActivation();
      }

      this.orchestratorInitialized = true;
      Log.debug(
        "[WorkflowOrchestrator] WorkflowOrchestrator: Initialization complete"
      );

      await this.restoreState(); // no-op

      if (this.dashboardReady) {
        Log.debug(
          "[WorkflowOrchestrator] Dashboard was ready before init — triggering deferred auto-load"
        );
        await this.triggerStartupAutoLoadIfReady();
      }
    } catch (error) {
      this.orchestratorInitialized = true;
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Initialization failed: ${error}`,
        undefined,
        error
      );
    }
    if (!this.dashboardReady) {
      // Hosted browsers can be the only dashboard client. Give the VS Code
      // panel a brief chance to send READY (including during extension reload),
      // then allow startup to proceed without a panel send function.
      this.armPanelReadyGraceTimer(
        Date.now() + PANEL_READY_IN_FLIGHT_MAX_WAIT_MS
      );
    }
    await this.workflowScheduler?.start();
  }

  /** Re-read and apply one lineage's persisted schedule after a schedule edit. */
  async refreshSchedule(workflowKey: WorkflowKey): Promise<void> {
    await this.workflowScheduler?.refresh(workflowKey);
  }

  private async fireScheduledWorkflow(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<void> {
    const descriptor = await this.lineageRepository.readDescriptor(
      workspaceRoot,
      workflowKey
    );
    const definitionRevision = await readScheduleDefinitionRevision(
      workspaceRoot,
      descriptor
    );
    const clientId = SCHEDULER_CLIENT_ID;
    const bindingPath = descriptor.latestRunRef
      ? WorkflowPaths.runFilePath(
          workspaceRoot,
          workflowKey,
          descriptor.latestRunRef
        )
      : WorkflowPaths.draftFilePath(workspaceRoot, workflowKey);
    // Scheduled execution has no dashboard connection. Give the lifecycle path
    // a private view binding so draft validation and external-root trust checks
    // inspect this lineage, without changing any human client's view.
    //
    // The binding is deliberately kept after the fire. The run's incoming
    // instance is still idle (and, for a re-run, parked as retired) when
    // preparation resolves, so unregistering here would leave it unviewed and
    // the registry would dispose it before it ever executes. Like any client,
    // the scheduler moves to the next lineage on the next fire, so at most one
    // finished instance stays retained for it.
    await this.loadWorkflowForClient(bindingPath, () => undefined, clientId, {
      skipReplay: true,
    });
    if (descriptor.latestRunRef) {
      await this.seedAndExecuteAtRun(
        { workflowKey, runRef: descriptor.latestRunRef },
        definitionRevision,
        descriptor.revision,
        clientId
      );
    } else {
      await this.executeDraftAtAddress(
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        definitionRevision,
        descriptor.revision,
        clientId
      );
    }
  }

  /**
   * Start the auto-load without the panel once the grace period passes, unless
   * the panel's READY is already being handled. Firing during that READY ran
   * the auto-load concurrently with its persisted-view hydration: the two
   * loaded different workflows into different instances, STARTUP_COMPLETE
   * reached the webview before either was on screen, and the webview's
   * "nothing loaded" fallback replaced both with a blank New Workflow.
   */
  private armPanelReadyGraceTimer(inFlightDeadline: number): void {
    this.panelReadyGraceTimer = setTimeout(() => {
      this.panelReadyGraceTimer = undefined;
      if (this.dashboardReady) return;
      if (this.panelReadyInFlight && Date.now() < inFlightDeadline) {
        this.armPanelReadyGraceTimer(inFlightDeadline);
        return;
      }
      void this.setDashboardReady();
    }, this.panelReadyGracePeriodMs);
  }

  /**
   * Called when the panel's READY starts being handled, before its awaited
   * startup work. See {@link panelReadyInFlight}.
   */
  notePanelReadyStarted(): void {
    this.panelReadyInFlight = true;
  }

  /**
   * Register a one-shot callback invoked after the startup auto-load finishes
   * (whether it runs immediately or is deferred until initialization completes).
   * The router uses this to send WORKFLOW_PROPERTIES_UPDATE once the working
   * file path is known.
   */
  setPostAutoLoadCallback(callback: () => Promise<void>): void {
    this.storedPostAutoLoadCallback = callback;
  }

  /**
   * True once the startup auto-load promise has resolved (whether or not a
   * session was found). Browser clients and the panel READY fast-path use this
   * to determine whether STARTUP_COMPLETE needs to be sent directly.
   */
  get isAutoLoadTriggered(): boolean {
    return this._autoLoadHasSettled;
  }

  /**
   * Awaitable version of the startup auto-load result.
   * Resolves to the loaded workflow ID, or null if no session was found.
   * Browser clients await this in the READY handler to eliminate the race
   * condition that existed with the old pending-callback approach.
   */
  awaitStartupAutoLoad(): Promise<string | null> {
    return this.startupAutoLoadSettled;
  }

  /**
   * Returns true if the given client already has a viewed workflow assigned.
   * Used by the READY handler to avoid double-replaying browser clients that
   * handleClientReady already served via the panel's viewedId fallback.
   */
  hasViewedWorkflow(clientId: string): boolean {
    return !!this.getViewedWorkflowId(clientId);
  }

  /**
   * Mark the host window as having no folder open. Blocks startup auto-load
   * and broadcasts WORKSPACE_FOLDER_REQUIRED instead of STARTUP_COMPLETE, so
   * the dashboard offers to open a folder rather than running anywhere.
   */
  setWorkspaceFolderRequired(): void {
    this.workspaceFolderRequired = true;
    Log.info(
      "[WorkflowOrchestrator] ctrlyoke: No folder is open; waiting for the user to open one"
    );
  }

  /**
   * Mark ctrlyoke as not yet initialized in this workspace. Blocks startup
   * auto-load and broadcasts WORKSPACE_INIT_REQUIRED to the webview instead of
   * STARTUP_COMPLETE until handleInitializeWorkspace() is called.
   */
  setWorkspaceInitPending(workspaceRoot: string): void {
    this.workspaceInitPending = true;
    this.pendingInitWorkspaceRoot = workspaceRoot;
    Log.info(
      `[WorkflowOrchestrator] ctrlyoke: Workspace initialization pending for "${workspaceRoot}"`
    );
  }

  /**
   * Called when the user approves ctrlyoke initialization from the dashboard.
   * Creates the .ctrlyoke/ directory scaffold, then resumes the normal
   * startup sequence (triggers auto-load and broadcasts STARTUP_COMPLETE).
   */
  async handleInitializeWorkspace(): Promise<void> {
    const workspaceRoot =
      this.pendingInitWorkspaceRoot ?? this.currentWorkspaceFolderPath;

    if (!workspaceRoot) {
      Log.warn(
        "[WorkflowOrchestrator] ctrlyoke: handleInitializeWorkspace called with no workspace root"
      );
      return;
    }

    let isNew = false;
    try {
      isNew = await WorkspaceInitializer.initializeIfNeeded(workspaceRoot);
      // .ctrlyoke/ now exists — start file logging for this session.
      Log.enableWorkspaceFileLogging();
    } catch (err) {
      Log.warn(
        "[WorkflowOrchestrator] ctrlyoke: Workspace initialization failed:",
        err
      );
    }

    this.workspaceInitPending = false;
    this.pendingInitWorkspaceRoot = undefined;
    this.layoutPreferencePending = isNew;
    await this.triggerStartupAutoLoadIfReady();
  }

  /**
   * Called when the user dismisses the first-install layout tip. Resumes startup.
   */
  async handleLayoutPreference(): Promise<void> {
    this.layoutPreferencePending = false;
    await this.triggerStartupAutoLoadIfReady();
  }

  async setDashboardReady(panelSend?: (msg: unknown) => void): Promise<void> {
    Log.info("[WorkflowOrchestrator] Dashboard is ready");
    this.dashboardReady = true;
    if (!this.dashboardReadyAt) {
      this.dashboardReadyAt = Date.now();
    }

    if (panelSend) {
      this.panelReadyInFlight = false;
      this.storedPanelSend = panelSend;
      if (this._autoLoadHasSettled) {
        // Startup already finished (webview reload or reconnect) — replay now so
        // the panel re-hydrates immediately. Skip terminal replay: the READY
        // handler's PTY reconnect loop sends TERMINAL_STARTED + reconnect buffers.
        const viewedId = this.getViewedWorkflowId(this.PANEL_CLIENT_ID);
        if (viewedId) {
          await this.replayWorkflowStateTo(
            viewedId,
            panelSend,
            this.PANEL_CLIENT_ID,
            { skipTerminalReplay: true }
          );
        }
      }
      // If startup is still in progress (!_autoLoadHasSettled), skip the replay
      // here. The first READY's handleClientReady handles the initial replay;
      // subsequent READY messages (App.tsx, CLIENT_ID_ASSIGNED) are suppressed by
      // the panelStartupReplayedWorkflowId guard. triggerAutoLoad skips the replay
      // when handleClientReady has already sent one for the same workflowId.
    }

    // Snapshot the instance startup hydration left the panel on, so a deferred
    // auto-load can tell whether the view has since moved. Re-recorded on each
    // pre-settle READY (the panel sends three during boot, and the first can land
    // before handleClientReady has finished hydrating the persisted view — a stale
    // null here would read as "the user moved it" on a perfectly healthy startup).
    // Frozen once startup settles so a later reconnect can't rewrite history.
    if (!this._autoLoadHasSettled) {
      this.startupPanelViewedId = this.getViewedWorkflowId(
        this.PANEL_CLIENT_ID
      );
    }

    if (this.orchestratorInitialized) {
      await this.triggerStartupAutoLoadIfReady();
    } else {
      Log.debug(
        "[startup] Orchestrator not yet initialized — deferring auto-load until init completes"
      );
    }
  }

  /**
   * True once `initialize()` has finished. Commands that *start* execution are
   * refused until then: nothing in ctrlyoke ever auto-starts a workflow, so a
   * run-starting command arriving mid-startup is a replayed/stray one (a hosted
   * client flushing a queued click across an extension-host restart is the
   * known case), and honoring it launches AI work the user never asked for.
   */
  isInitialized(): boolean {
    return this.orchestratorInitialized;
  }

  private async triggerStartupAutoLoadIfReady(): Promise<void> {
    if (
      this.startupAutoLoadTriggered ||
      !this.dashboardReady ||
      !this.orchestratorInitialized
    ) {
      return;
    }

    if (this.workspaceFolderRequired) {
      this.dashboardBroadcastHub.postMessage({
        type: MESSAGE_TYPES.WORKSPACE_FOLDER_REQUIRED,
      });
      return;
    }

    if (this.workspaceInitPending) {
      this.dashboardBroadcastHub.postMessage({
        type: MESSAGE_TYPES.WORKSPACE_INIT_REQUIRED,
      });
      return;
    }

    if (this.layoutPreferencePending) {
      this.dashboardBroadcastHub.postMessage({
        type: MESSAGE_TYPES.SHOW_LAYOUT_TIP,
      });
      return;
    }

    this.startupAutoLoadTriggered = true;
    await this.triggerAutoLoad();
  }

  private async triggerAutoLoad(): Promise<void> {
    let loadedWorkflowId: string | null = null;
    try {
      if (
        ConfigurationUtils.shouldAutoLoadRecentSession() &&
        this.currentWorkspaceFolderPath
      ) {
        const panelViewedId = this.getViewedWorkflowId(this.PANEL_CLIENT_ID);
        const panelViewed = panelViewedId
          ? (this.instances.get(panelViewedId) ??
            this.retiredInstances.get(panelViewedId))
          : null;
        const panelWorkingFilePath = panelViewed?.getSummary().workingFilePath;

        // The user moved the view while this auto-load sat behind initialize().
        // Loading the most-recent session now would land in *their* instance
        // (getActiveInstance() follows the panel), overwriting the workflow they
        // just created or opened. Their choice wins; the recent session stays on
        // disk and is still reachable from the workflow dropdown.
        if (panelViewedId && panelViewedId !== this.startupPanelViewedId) {
          Log.info(
            `[startup] triggerAutoLoad: skipping auto-load — panel view moved during startup ` +
              `(inst:${this.startupPanelViewedId?.slice(0, 8) ?? "null"} inst:${panelViewedId.slice(0, 8)}); ` +
              `keeping the user's workflow`
          );
          loadedWorkflowId = panelViewedId;
          return;
        }

        if (panelViewedId && panelWorkingFilePath) {
          Log.debug(
            `[startup] triggerAutoLoad: keeping panel's persisted workflow "${path.basename(panelWorkingFilePath)}" instead of loading most recent`
          );
          loadedWorkflowId = panelViewedId;
          // Replay state to the panel now that startup is complete. Skip the replay
          // if handleClientReady already sent a successful startup replay for this
          // same workflow — replaying again would send SESSION_RESTORED which clears
          // historyOutputs and causes a visible output flash.
          const alreadyReplayed =
            this.panelStartupReplayedWorkflowId === panelViewedId;
          if (!alreadyReplayed && this.storedPanelSend) {
            await this.replayWorkflowStateTo(
              panelViewedId,
              this.storedPanelSend,
              this.PANEL_CLIENT_ID
            );
          } else if (alreadyReplayed) {
            Log.debug(
              `[startup] triggerAutoLoad: skipping panel replay — already replayed during startup for inst:${panelViewedId.slice(0, 8)}`
            );
          }
          return;
        }
        Log.debug("[startup] Triggering auto-load of recent session");

        await this.workspaceSessionManager.autoLoadRecentSession(
          this.currentWorkspaceFolderPath,
          async (workingFilePath: string) => {
            // Skip auto-loading only when the resolver proves this working file is
            // actively managed externally. A self-owned or indeterminate lock must
            // stay on this host's local execution path.
            const resolution = await this.resolveExternalExecutionForPath(
              workingFilePath,
              this.currentWorkspaceFolderPath!
            );
            if (
              resolution.kind ===
              EXTERNAL_EXECUTION_RESOLUTION_KINDS.EXTERNAL_ACTIVE_RUN
            ) {
              Log.debug(
                `[startup] triggerAutoLoad: skipping externally managed workflow "${path.basename(workingFilePath)}"`
              );
              return;
            }
            if (
              this.shouldDeclineUntrackedOwnership(workingFilePath, resolution)
            ) {
              return;
            }
            await this.getActiveInstance().autoLoadFromWorkingFile(
              workingFilePath
            );
            // Replay to the panel directly: lineage-backed sessions use the
            // addressed run-view snapshot, while a lineage-less new workflow
            // still needs SESSION_RESTORED. Neither is a hub broadcast.
            const instance = this.getActiveInstance();
            if (this.storedPanelSend) {
              await this.replayWorkflowStateTo(
                instance.id,
                this.storedPanelSend,
                this.PANEL_CLIENT_ID
              );
            }
            // Capture the loaded workflow ID so the finally block can resolve
            // the promise and browser clients can replay the correct session.
            loadedWorkflowId = instance.id;
          }
        );
      }
    } finally {
      // The panel's WORKFLOW_PROPERTIES_UPDATE / WORKFLOW_LOADED follow-up must
      // fire on every exit path, not just the two that load something: the
      // webview treats WORKFLOW_LOADED as "startup settled, editing is safe", so
      // a path that settled without it (no recent session found, auto-load
      // disabled, the user-took-over skip above, or a thrown error) left the
      // properties panel disabled with no second chance. Ordered before the
      // broadcast so STARTUP_COMPLETE stays the last startup message.
      if (this.storedPostAutoLoadCallback) {
        const callback = this.storedPostAutoLoadCallback;
        this.storedPostAutoLoadCallback = undefined;
        try {
          await callback();
        } catch (error) {
          Log.error("[startup] post-auto-load callback failed:", error);
        }
      }

      // Always settle the promise and broadcast STARTUP_COMPLETE, regardless of
      // whether a session was found or an exception occurred. This ensures:
      // - Browser clients awaiting awaitStartupAutoLoad() unblock immediately.
      // - The webview overlay lifts via hub broadcast (panel fresh startup).
      const readyToCompleteMs = this.dashboardReadyAt
        ? Date.now() - this.dashboardReadyAt
        : -1;
      Log.debug(
        `[startup] Broadcasting STARTUP_COMPLETE — session: ${loadedWorkflowId ?? "none"}, READYCOMPLETE: ${readyToCompleteMs}ms`
      );
      this._autoLoadHasSettled = true;
      this.resolveStartupAutoLoad(loadedWorkflowId);
      this.dashboardBroadcastHub.notifyStartupComplete();
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Per-workflow delegation — load / execute / control
  // ─────────────────────────────────────────────────────────────────────────

  async loadPromptFile(filePath: string): Promise<void> {
    // Phase 2: each explicit load creates a new workflow instance alongside any running ones
    await this.createWorkflow(filePath);
  }

  /**
   * Execute a specific workflow (or the active one) by ID.
   * Multiple workflows may run simultaneously.
   * Warns (but does not block) if a second workflow is started.
   */
  async executeWorkflow(
    workflowId?: string,
    modeOverride?: HarnessId,
    continueFromCurrent?: boolean
  ): Promise<void> {
    const panelViewedId = this.getViewedWorkflowId(this.PANEL_CLIENT_ID);
    // When a specific workflowId is given, check retiredInstances as a fallback
    // so that restarting a STOPPED/COMPLETED workflow that was just retired works.
    // Remove from retiredInstances first so the instance can re-register in
    // this.instances when execution starts again.
    let instance: WorkflowInstance | null | undefined;
    if (workflowId) {
      instance = this.findInstance(workflowId);
      // If found in retiredInstances, un-retire it so it can re-register in
      // this.instances when it transitions to RUNNING/PAUSED.
      if (instance) {
        this.retiredInstances.delete(workflowId);
      }
    } else {
      instance = panelViewedId ? this.findInstance(panelViewedId) : null;
    }

    if (!instance) {
      Log.warn(
        `[WorkflowOrchestrator] executeWorkflow: workflow ${workflowId ?? "viewed"} not found`
      );
      return;
    }

    try {
      await this.assertNoPendingWorkflowExternalRoots(this.PANEL_CLIENT_ID);
    } catch (error) {
      notifyUserFeedback(
        this.userFeedbackSink,
        "warning",
        getErrorMessage(error)
      );
      return;
    }

    // Note: the instance is registered in this.instances when its promptQueue
    // transitions to RUNNING or PAUSED via the onDidChangeState listener wired
    // in buildWorkflowInstance(). Registering there (not here) guarantees
    // getWorkflowSummaries() only ever returns truly running/paused workflows.

    return instance.executeLoadedPromptFile(modeOverride, continueFromCurrent);
  }

  async executeLoadedPromptFile(
    modeOverride?: HarnessId,
    continueFromCurrent?: boolean
  ): Promise<void> {
    return this.executeWorkflow(undefined, modeOverride, continueFromCurrent);
  }

  async executePromptFile(
    filePath: string,
    modeOverride?: HarnessId
  ): Promise<void> {
    // Phase 2: load into a new instance (same as loadPromptFile), then execute.
    Log.debug(
      `[WorkflowOrchestrator] executePromptFile: loading "${path.basename(filePath)}" into new instance ` +
        `(${this.instances.size} workflow(s) currently in registry)`
    );
    const panelSend = this.storedPanelSend ?? ((_: unknown) => {});
    await this.createWorkflowForClient(panelSend, this.PANEL_CLIENT_ID);
    const instance = this.getActiveInstance();
    await instance.loadPromptFile(filePath);
    return this.executeWorkflow(undefined, modeOverride);
  }

  async appendFromFile(
    filePath: string,
    position?: QueuePosition
  ): Promise<void> {
    return this.getActiveInstance().appendFromFile(filePath, position);
  }

  /**
   * "Append Steps from File": copy a file's steps (never its workflow-level
   * fields) onto the addressed workflow. Nothing starts: a run-addressed
   * append writes the run's definition head and leaves Continue to the user;
   * draft/ephemeral targets append to the client's instance queue.
   */
  async appendFromFileForClient(
    mutation: WorkflowDefinitionMutation | undefined,
    filePath: string,
    clientId: string,
    position?: QueuePosition,
    appendMode: AppendMode = APPEND_MODES.STEPS
  ): Promise<void> {
    if (appendMode === APPEND_MODES.SUB_WORKFLOW) {
      return this.appendSubWorkflowFromFileForClient(
        mutation,
        filePath,
        clientId,
        position
      );
    }
    if (position === QUEUE_POSITION.PARALLEL_WITH_CURRENT) {
      throw new Error(STEPS_PARALLEL_APPEND_REFUSAL);
    }
    assertNotInlineMutation(mutation, "appendFromFileForClient");
    if (!mutation || mutation.address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      return this.getInstanceForClient(clientId).appendFromFile(
        filePath,
        position
      );
    }
    const parsed = await this.promptFileParser.parsePromptFile(filePath);
    if (!parsed?.steps?.length) {
      throw new Error("No steps found in file");
    }
    const workspaceRoot = this.currentWorkspaceFolderPath;
    const destinationDescriptor = workspaceRoot
      ? await this.lineageRepository.readDescriptor(
          workspaceRoot,
          mutation.address.workflowKey
        )
      : undefined;
    const destinationContext =
      workspaceRoot && destinationDescriptor
        ? await this.readAddressedLaunchContext(
            workspaceRoot,
            mutation.address,
            destinationDescriptor
          )
        : undefined;
    const destinationDefinitionPath = destinationContext
      ? destinationContext.sourceDefinitionPath
      : destinationDescriptor?.originalFile;
    const steps = workspaceRoot
      ? await rebaseWorkflowStepPaths(parsed.steps, filePath, workspaceRoot, {
          namedRoots: this.platform.getNamedWorkspaceRoots(),
          trustedRoots: this.platform.getWorkspaceRoots(),
          destinationDefinitionPath,
        })
      : parsed.steps;
    // Append only, as on a draft: the user continues the run when ready. A
    // resident instance takes the steps in memory; otherwise the run head is
    // written in place (the prompt editor's run-addressed Queue does the same).
    const runAddress = {
      workflowKey: mutation.address.workflowKey,
      runRef: mutation.address.runRef,
    };
    await this.prepareDefinitionMutation(mutation, clientId);
    await this.applyRunAddressedMutation(
      runAddress,
      clientId,
      mutation.expectedDefinitionRevision,
      (live) => live.appendFromFile(filePath, position),
      // The file's parallel groups come along, as they do on the live path.
      (root) =>
        RunContinuationService.appendStepsToRun(
          root,
          runAddress,
          { steps, parallelGroups: parsed.parallelGroups ?? [] },
          mutation.expectedDefinitionRevision,
          ConfigurationUtils.getGlobalMaxSteps(),
          this.lineageRepository,
          undefined,
          position
        ).then((written) => written.definitionRevision)
    );
  }

  /**
   * The VS Code explorer's "Append as Sub-workflow": queue onto whatever the
   * panel is showing, addressed exactly as the dashboard's own queue action
   * would be, so a settled run it shows is continued rather than reopened
   * in memory.
   */
  async queueSubWorkflowFromFileForPanel(filePath: string): Promise<void> {
    const identity = await this.getViewIdentity(this.PANEL_CLIENT_ID);
    await this.appendFromFileForClient(
      identity
        ? {
            address: identity.address,
            expectedDefinitionRevision: identity.definitionRevision,
            expectedDescriptorRevision: identity.descriptorRevision,
          }
        : undefined,
      filePath,
      this.PANEL_CLIENT_ID,
      QUEUE_POSITION.END,
      APPEND_MODES.SUB_WORKFLOW
    );
  }

  /** A queued file as one sub-workflow step: the file append's half of `appendSubWorkflowForClient`. */
  private appendSubWorkflowFromFileForClient(
    mutation: WorkflowDefinitionMutation | undefined,
    filePath: string,
    clientId: string,
    position: QueuePosition = QUEUE_POSITION.END
  ): Promise<void> {
    return this.appendSubWorkflowForClient(
      mutation,
      clientId,
      position,
      this.fileSubWorkflowSource(filePath)
    );
  }

  /**
   * The inline sub-workflow append: an existing workflow, copied into
   * `definition`, queued as one step named after it. It takes the file append's
   * routes, validation, revision checks and refusals, and records `inlineCopy`
   * for the new step's key once the append has committed (none on a refusal).
   */
  async appendInlineSubWorkflowForClient(
    mutation: WorkflowDefinitionMutation | undefined,
    definition: AuthoredInlineWorkflowDefinition,
    clientId: string,
    position: QueuePosition = QUEUE_POSITION.END,
    inlineCopy?: InlineCopyProvenanceChange
  ): Promise<void> {
    // A message from a client is not typed: a string would pass validation as
    // a file reference and be queued unparsed.
    if (!isRecord(definition)) {
      throw new Error(
        "Cannot queue the workflow: the definition must be an object; nothing was queued."
      );
    }
    const source = this.inlineSubWorkflowSource(
      definition,
      await this.isTemplateParent(clientId, mutation?.address)
    );
    await this.recordInlineCopySourceOfNewStep(
      clientId,
      mutation?.address,
      inlineCopy,
      () =>
        this.appendSubWorkflowForClient(mutation, clientId, position, source)
    );
  }

  /**
   * Whether the definition the step lands in is a template, so `{placeholder}`
   * values in an inline definition are valid there (as for MCP `append_step`).
   * A draft with nothing on disk yet is not.
   */
  private async isTemplateParent(
    clientId: string,
    address: WorkflowViewAddress | null | undefined
  ): Promise<boolean> {
    const viewed = address ?? this.getViewAddress(clientId);
    if (!viewed || viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      return false;
    }
    try {
      return isTemplateWorkflow(
        (await this.readLineageDefinition(viewed)).definition
      );
    } catch {
      return false;
    }
  }

  /** A workflow file queued as a sub-workflow step: parsed (and checked) before it is referenced. */
  private fileSubWorkflowSource(filePath: string): SubWorkflowAppendSource {
    return {
      // A file child's reference resolves against its own catalog.
      validate: async () => {
        const parsed = await this.parseSubWorkflowChildFile(filePath);
        const resolution = resolveWorktreeConfig(
          parsed.worktree,
          parsed.worktreePresets
        );
        return resolution.resolved ? resolution.value : parsed.worktree;
      },
      stepFor: (target) => this.subWorkflowReferenceStepFor(filePath, target),
      // The instance parses the file and reports a failure as feedback.
      appendToInstance: (target, position, step) =>
        target.appendFromFile(filePath, position, step),
    };
  }

  /**
   * An inline definition queued as a sub-workflow step. It is validated here,
   * once, exactly as a saved inline step is, before any route can write.
   */
  private inlineSubWorkflowSource(
    definition: AuthoredInlineWorkflowDefinition,
    outerTemplate: boolean
  ): SubWorkflowAppendSource {
    const step: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: definition,
      ...(definition.name ? { name: definition.name } : {}),
    };
    const errors = inlineWorkflowErrors(
      step,
      INLINE_QUEUE_STEP_LABEL,
      outerTemplate
    );
    if (errors.length > 0) {
      throw new Error(
        `Cannot queue the workflow: ${errors.join("; ")}; nothing was queued.`
      );
    }
    return {
      validate: async () => definition.worktree,
      stepFor: async () => step,
      appendToInstance: (target, position, queued) =>
        target.appendSubWorkflowStep(
          queued,
          position,
          definition.name ?? DEFAULT_WORKFLOW_NAME
        ),
    };
  }

  /**
   * Queue one sub-workflow step, routed by the target's state: a run
   * executing here (RUNNING/PAUSING/PAUSED) appends in memory and picks the
   * step up at its next boundary; a settled addressed run
   * (COMPLETED/STOPPED/ERROR) is appended to without being continued; an
   * unaddressed draft
   * appends to its queue. `parallelWithCurrent` joins the step that is
   * running now instead. `source` supplies what differs between a file and an
   * inline definition; the routing is the same.
   */
  private async appendSubWorkflowForClient(
    mutation: WorkflowDefinitionMutation | undefined,
    clientId: string,
    position: QueuePosition,
    source: SubWorkflowAppendSource
  ): Promise<void> {
    assertNotInlineMutation(mutation, "appendSubWorkflowForClient");
    const runAddress =
      mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? {
            workflowKey: mutation.address.workflowKey,
            runRef: mutation.address.runRef,
          }
        : undefined;
    if (position === QUEUE_POSITION.PARALLEL_WITH_CURRENT) {
      await this.runSubWorkflowAlongsideCurrentStep(
        runAddress,
        source,
        clientId
      );
      return;
    }
    const live = runAddress
      ? this.findLiveInstanceForRun(runAddress)
      : undefined;
    if (!runAddress || live) {
      const target = live ?? this.getInstanceForClient(clientId);
      await source.appendToInstance(
        target,
        position,
        await source.stepFor(target)
      );
      return;
    }
    await source.validate();
    // A settled run is appended to, not continued: the user starts it when
    // ready. A resident instance takes the step in memory; otherwise the run
    // head is written in place.
    const addressed = mutation!;
    await this.prepareDefinitionMutation(addressed, clientId);
    await this.applyRunAddressedMutation(
      runAddress,
      clientId,
      addressed.expectedDefinitionRevision,
      async (resident) =>
        source.appendToInstance(
          resident,
          position,
          await source.stepFor(resident)
        ),
      async (root) =>
        (
          await RunContinuationService.appendStepsToRun(
            root,
            runAddress,
            [await source.stepFor(undefined)],
            addressed.expectedDefinitionRevision,
            ConfigurationUtils.getGlobalMaxSteps(),
            this.lineageRepository,
            undefined,
            position
          )
        ).definitionRevision
    );
  }

  /**
   * "Run workflow alongside current step": join the file or inline definition, as one sub-workflow
   * step, to the group running now, or promote the running step into a new
   * group, through the same cross-process transaction MCP `append_step` uses.
   * The run must be RUNNING, outside its final step, with
   * `queue.maxParallelSteps` above 1. The executing instance picks the member
   * up from disk and preflights it before it starts (`WORKTREE_COLLISION`,
   * `MERGE_INTO_SHARED_ROOT`, and the launcher's own dirty-checkout check).
   * The parsed child's worktree plan lets the transaction refuse a merging
   * child beside an editing member up front, as it does for a lane.
   */
  private async runSubWorkflowAlongsideCurrentStep(
    runAddress: WorkflowRunAddress | undefined,
    source: SubWorkflowAppendSource,
    clientId: string
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const boundState = runAddress
      ? undefined
      : this.getBoundInstance(clientId)?.getQueueState();
    const address =
      runAddress ??
      (boundState?.workflowKey && boundState.runRef
        ? { workflowKey: boundState.workflowKey, runRef: boundState.runRef }
        : undefined);
    if (!address) {
      throw new Error(
        "Running a workflow alongside the current step needs a running workflow; nothing was queued."
      );
    }
    const worktree = await source.validate();
    const resident =
      this.findLiveInstanceForRun(address) ??
      this.findResidentInstanceForRun(address.workflowKey, address.runRef);
    const definitionRevision =
      await RunContinuationService.readRunDefinitionRevision(workspaceRoot, {
        workflowKey: address.workflowKey,
        runRef: address.runRef,
      });
    const joined =
      await RunContinuationService.appendStepsToActiveParallelGroup(
        workspaceRoot,
        { workflowKey: address.workflowKey, runRef: address.runRef },
        [await source.stepFor(resident)],
        definitionRevision,
        ConfigurationUtils.getGlobalMaxSteps(),
        this.lineageRepository,
        QUEUE_POSITION.PARALLEL_WITH_CURRENT,
        ConfigurationUtils.getDynamicQueueConfig().maxParallelSteps,
        resident?.getExecutionRoot(),
        // A reference left unresolved here is an inline child's, which
        // resolves against the run's own catalog when the join classifies
        // it, or a file child's that names no preset and fails at launch.
        [
          isWorktreePresetReference(worktree)
            ? undefined
            : classifySubWorkflowWorktree(worktree),
        ]
      );
    // As `appendAndContinueAtRun` does: the join wrote a new definition
    // revision, so the acting client is recorded as its author (a stale
    // expectation it echoes next is reconciled, not rejected) and every
    // viewer of the run learns the revision, cheaply first, then through the
    // snapshot. Otherwise only the executing instance's watcher merge would
    // tell anyone, later, and through STEPS_EXTENDED alone, which leaves a
    // client holding the superseded revision for its next edit.
    const viewAddress = WorkflowOrchestrator.runViewAddress(address);
    await this.recordSuccessfulRevisions(viewAddress, clientId, {
      definitionRevision: joined.definitionRevision,
      recordDefinition: true,
      recordDescriptor: false,
    });
    await this.publishRunRevisionsToViewers(
      address.workflowKey,
      address.runRef
    );
    await this.invalidateRunViews(address.workflowKey, address.runRef);
  }

  /** Parse a file about to be queued as a sub-workflow, failing fast. */
  private async parseSubWorkflowChildFile(
    filePath: string
  ): Promise<ParsedPromptFile> {
    const parsed = await this.promptFileParser.parsePromptFile(filePath);
    if (!parsed) {
      throw new Error(
        `Cannot queue ${path.basename(filePath)}: ${
          this.promptFileParser.lastParseError?.message ??
          "the file could not be parsed"
        }`
      );
    }
    if (!hasExecutableSteps(parsed)) {
      throw new Error("No steps found in file");
    }
    return parsed;
  }

  /**
   * The one place the dashboard, explorer, in-memory appends and the step
   * editor's pickers build a file's reference step: relative to the
   * workspace root a launch resolves it from (D5), never to the file's own
   * folder. A file inside the target's worktree checkout is named where the
   * source checkout keeps it, so the reference outlives that checkout.
   *
   * The step is then resolved with the resolver its launch will build
   * (`buildPromptFileResolutionOptions`), from `target`'s execution workspace
   * and definition: a running worktree run resolves from its checkout, then
   * the source checkout. With no target, or one that holds no execution
   * workspace yet, that is the default workspace a fresh instance starts
   * with. A file the launch would refuse (outside the workspace and its
   * approved external roots) is refused now, with the launch's message.
   */
  private async subWorkflowReferenceStepFor(
    filePath: string,
    target: WorkflowInstance | undefined
  ): Promise<SubWorkflowStep> {
    const checked = await this.checkSubWorkflowReference(filePath, target);
    if (!checked.ok) {
      throw new Error(`${checked.message}; nothing was queued.`);
    }
    return checked.step;
  }

  /**
   * The step editor's Workflow mode: `filePath`, picked natively or in the
   * hosted modal, as the `workflow` reference a step of the workflow
   * `clientId` is editing stores, built and checked exactly as a queued
   * sub-workflow's (`subWorkflowReferenceStepFor`), and checked against the
   * instance the client is bound to, whose launch will resolve it.
   * `filePath` is absolute, resolved at the transport edge as a queued
   * file's is.
   */
  async buildSubWorkflowStepReferenceForClient(
    filePath: string,
    clientId: string
  ): Promise<{ ok: true; workflow: string } | { ok: false; message: string }> {
    const checked = await this.checkSubWorkflowReference(
      filePath,
      this.getBoundInstance(clientId) ?? undefined
    );
    return checked.ok ? { ok: true, workflow: checked.step.workflow } : checked;
  }

  private async checkSubWorkflowReference(
    filePath: string,
    target: WorkflowInstance | undefined
  ): Promise<
    { ok: true; step: SubWorkflowFileStep } | { ok: false; message: string }
  > {
    const workspaceRoot = this.requireWorkspaceRoot();
    const input: PromptFileResolutionInput =
      target?.getPromptFileResolutionInput() ?? {
        executionWorkspace: createNoWorktreeExecutionWorkspace(
          this.platform,
          workspaceRoot
        ),
        workspaceFolderPath: workspaceRoot,
      };
    const { sourceCheckoutRoot, executionCheckoutRoot } =
      input.executionWorkspace;
    const step = buildSubWorkflowReferenceStep(
      mapExecutionPathToSourceCheckout(
        filePath,
        sourceCheckoutRoot,
        executionCheckoutRoot
      ),
      workspaceRoot,
      this.platform.getNamedWorkspaceRoots()
    );
    const { promptFileResolver, sourceDefinitionPath } =
      buildPromptFileResolutionOptions(
        input,
        () => this.platform.getNamedWorkspaceRoots(),
        getCurrentApprovedExternalRoots(this.platform, input.executionWorkspace)
      );
    const resolution = await resolveSubWorkflowReference(
      step.workflow,
      promptFileResolver,
      sourceDefinitionPath
    );
    return resolution.ok ? { ok: true, step } : resolution;
  }

  /**
   * The resident instance executing `address` right now (RUNNING, PAUSING or
   * PAUSED), which takes an in-memory append at its next step boundary.
   */
  private findLiveInstanceForRun(address: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }): WorkflowInstance | undefined {
    return [...this.instances.values(), ...this.retiredInstances.values()].find(
      (instance) => {
        const state = instance.getQueueState();
        return (
          state.workflowKey === address.workflowKey &&
          state.runRef === address.runRef &&
          SUB_WORKFLOW_LIVE_APPEND_STATES.has(state.status)
        );
      }
    );
  }

  async pause(): Promise<void> {
    return this.getActiveInstance().pause();
  }

  async resume(): Promise<void> {
    return this.getActiveInstance().resume();
  }

  async stop(): Promise<void> {
    return this.getActiveInstance().stop();
  }

  /** Runtime controls resolve the live instance from its stable execution address. */
  async pauseAtRun(address: WorkflowRunAddress): Promise<void> {
    return this.getExecutionInstanceAtRun(address).pause();
  }

  async cancelPauseAtRun(address: WorkflowRunAddress): Promise<void> {
    return this.getExecutionInstanceAtRun(address).cancelPause();
  }

  async resumeAtRun(address: WorkflowRunAddress): Promise<void> {
    return this.getExecutionInstanceAtRun(address).resume();
  }

  async stopAtRun(address: WorkflowRunAddress): Promise<void> {
    return this.getExecutionInstanceAtRun(address).stop();
  }

  private getExecutionInstanceAtRun(
    address: WorkflowRunAddress
  ): WorkflowInstance {
    const instance = [...this.instances.values()].find((candidate) => {
      const state = candidate.getQueueState();
      return (
        state.workflowKey === address.workflowKey &&
        state.runRef === address.runRef
      );
    });
    if (!instance) {
      throw new Error("The requested run is no longer executing");
    }
    return instance;
  }

  /**
   * Kill the CLI process for a CLI-managed workflow by sending SIGTERM to its PID.
   * The CLI handles SIGTERM by releasing the lock and exiting cleanly, which triggers
   * ExternalRunWatchSession.onFinished() → workflow transitions to STOPPED automatically.
   */
  async stopExternalRunSession(workflowId: string): Promise<void> {
    return this.externalRunWatchCoordinator.stopExternalRunSession(workflowId);
  }

  /**
   * Ask a live sibling owner (another VS Code window or a `ctrlyoke server`)
   * to stop through its owner-token sentinel. CLI owners are stopped by signal
   * instead (`stopExternalRunSession`).
   */
  async requestSiblingStop(
    workflowId: string
  ): Promise<"picked-up" | "timed-out" | "unavailable"> {
    const entry = this.externalRunWatchCoordinator.getEntry(workflowId);
    if (!entry) return "unavailable";

    const workspaceFolderPath = this.currentWorkspaceFolderPath;
    const workflowKey = entry.summary.workflowKey;
    if (!workspaceFolderPath || !workflowKey) return "unavailable";

    // Re-resolve the exact addressed run immediately before writing. This
    // rejects self-owned, indeterminate, terminal, and replaced owners and
    // supplies the owner token for the request filename.
    const resolution = await this.resolveExternalExecutionForPath(
      entry.summary.workingFilePath ?? "",
      workspaceFolderPath
    );
    if (
      resolution.kind !==
      EXTERNAL_EXECUTION_RESOLUTION_KINDS.EXTERNAL_ACTIVE_RUN
    ) {
      return "unavailable";
    }
    const lock = resolution.inspection.lock;
    // Intentional runner-type policy after resolver proof: sibling VS Code and
    // server owners use the owner-token stop-request protocol below.
    if (
      lock.runner === RUNNER_IDS.CLI ||
      lock.workflowKey !== workflowKey ||
      lock.runRef !== entry.summary.runRef ||
      lock.ownerToken !== entry.session.getOwnerToken()
    ) {
      Log.info(
        `[WorkflowOrchestrator] sibling stop request rejected because the external lock acquisition changed for "${workflowKey}"`
      );
      return "unavailable";
    }

    const requestId = `${this.PANEL_CLIENT_ID}-${Date.now()}`;
    const requestPath = await writeWorkflowStopRequest(
      workspaceFolderPath,
      workflowKey,
      lock.ownerToken,
      requestId
    );
    const pickedUp = await waitForWorkflowStopRequestPickup(
      requestPath,
      10_000
    );
    if (!pickedUp) {
      await deleteWorkflowStopRequest(
        workspaceFolderPath,
        workflowKey,
        lock.ownerToken
      );
      Log.warn(
        `[WorkflowOrchestrator] sibling stop request timed out for "${workflowKey}"`
      );
      return "timed-out";
    }
    return "picked-up";
  }

  /** Ownership discovered for the workspace root during activation, if any. */
  getActivationWorktreeOwnership(): WorkspaceWorktreeOwnership | undefined {
    return this.externalRunWatchCoordinator.getActivationWorktreeOwnership();
  }

  async clearWorkflow(): Promise<void> {
    // Always create a fresh empty instance. This fires ACTIVE_WORKFLOW_CHANGED
    // with a new workflowId so the webview resets all per-workflow state
    // (including terminal sessions) to a clean default — regardless of whether
    // the current workflow is running, paused, completed, or idle.
    // Running/paused workflows stay alive in the background (createWorkflow only
    // deactivates them visually); completed/idle instances are disposed.
    await this.createWorkflow();
  }

  async createWorkflowForClient(
    send: (msg: unknown) => void,
    clientId: string
  ): Promise<void> {
    this.leaveInlineProjectionForSwitch(clientId, send);
    const instance = this.registerNewInstance(clientId);
    await this.replayWorkflowStateTo(instance.id, send, clientId);
  }

  /**
   * Create a fresh workflow instance seeded from an already-substituted
   * template, for either the panel or a browser client. There is no durable
   * source file — the working file created here is the only artifact, with
   * `originalFile` left undefined so Save As is the only way to export a copy.
   */
  async createWorkflowFromTemplateForClient(
    promptFile: PromptFile,
    displayName: string,
    send: (msg: unknown) => void,
    clientId: string
  ): Promise<WorkflowInstance> {
    this.leaveInlineProjectionForSwitch(clientId, send);
    const instance = this.registerNewInstance(clientId);
    await instance.loadFromTemplate(promptFile, displayName);
    await this.replayWorkflowStateTo(instance.id, send, clientId);
    return instance;
  }

  /**
   * Load a workspace prompt file into a fresh instance for one client.
   *
   * The client-scoped counterpart of {@link loadPromptFile}, which always
   * retargets the VS Code panel. "Load from File" names a *source* file (the
   * standalone file picker and the workspace-editor context menu both do), so
   * this goes through `loadPromptFile` to create the lineage's draft — not
   * through `loadWorkflowForClient`, which expects an existing working file
   * under run storage.
   */
  async loadPromptFileForClient(
    filePath: string,
    send: (msg: unknown) => void,
    clientId: string,
    interactionPort?: UserInteractionPort
  ): Promise<WorkflowInstance> {
    this.leaveInlineProjectionForSwitch(clientId, send);
    const instance = this.registerNewInstance(clientId);
    await instance.loadPromptFile(filePath);
    const pendingRoots =
      await this.approvePendingWorkflowExternalRootsForClient(
        clientId,
        undefined,
        interactionPort,
        false
      );
    await this.replayWorkflowStateTo(instance.id, send, clientId);
    this.emitWorkflowExternalRootsApprovalState(
      clientId,
      instance.id,
      pendingRoots,
      send
    );
    return instance;
  }

  /** Build a fresh workflow instance, register it, and make it the client's viewed workflow. */
  private registerNewInstance(clientId: string): WorkflowInstance {
    return this.workflowInstanceRegistry.registerNewInstance(clientId);
  }

  /**
   * Unified client-ready handler: registers the client, replays the workflow
   * state if one was previously viewed, and sends the current workflows list.
   * Called for both the VS Code panel and browser WebSocket clients.
   *
   * For browser clients with no previously-viewed workflow, falls back to the
   * panel's currently viewed workflow so the browser mirrors the panel state
   * on first connect (same auto-load behaviour as the panel).
   */
  async handleClientReady(
    clientId: string,
    send: (msg: unknown) => void,
    options?: {
      skipTerminalReplay?: boolean;
      preferredViewAddress?: WorkflowViewAddress;
      interactionPort?: UserInteractionPort;
    }
  ): Promise<void> {
    this.registerClient(clientId, send);

    // For the panel, suppress duplicate replays after the first one during startup.
    // Multiple READY messages arrive during startup (BootstrapApp → App.tsx →
    // CLIENT_ID_ASSIGNED), and each replay sends a full snapshot. After
    // _autoLoadHasSettled, replays are always allowed (reconnect / webview reload).
    const skipPanelStartupReplay =
      clientId === this.PANEL_CLIENT_ID &&
      !this._autoLoadHasSettled &&
      this.panelStartupReplayedWorkflowId !== null;

    // With general.autoLoadRecentSession off, a fresh window starts on a new
    // workflow: the panel's remembered view is dropped at startup, so nothing
    // is loaded and the webview creates a blank workflow on STARTUP_COMPLETE.
    // A reload or reconnect later in the session still keeps its view.
    const isPanelStartupReady =
      clientId === this.PANEL_CLIENT_ID &&
      (!this._autoLoadHasSettled || !this.panelHasConnected);
    if (clientId === this.PANEL_CLIENT_ID) {
      this.panelHasConnected = true;
    }
    const restoresStartupView =
      !isPanelStartupReady || ConfigurationUtils.shouldAutoLoadRecentSession();
    if (options?.preferredViewAddress && !restoresStartupView) {
      Log.debug(
        "[WorkflowOrchestrator] handleClientReady: autoLoadRecentSession is off — not reopening the panel's last workflow"
      );
    }

    if (options?.preferredViewAddress && restoresStartupView) {
      // A remembered projection reloads its base like any view, then reopens
      // its committed chain frame by frame below.
      const inlineRestore =
        options.preferredViewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
          ? options.preferredViewAddress
          : undefined;
      const preferredAddress = inlineRestore
        ? inlineRestore.base
        : options.preferredViewAddress;
      const preferredRunExists =
        preferredAddress.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
        (await this.runLifecycleService.runAddressExists(preferredAddress));
      if (!preferredRunExists) {
        Log.debug(
          `[WorkflowOrchestrator] handleClientReady: remembered run is missing, falling back: ${JSON.stringify(preferredAddress)}`
        );
      } else {
        try {
          await this.loadRunViewForClient(
            preferredAddress,
            send,
            clientId,
            undefined,
            undefined,
            true
          );
          if (inlineRestore) {
            await this.inlineProjectionService.restoreChain(
              clientId,
              inlineRestore,
              send
            );
          }
          // Record the replayed workflowId after the first successful panel startup replay.
          if (
            !skipPanelStartupReplay &&
            clientId === this.PANEL_CLIENT_ID &&
            !this._autoLoadHasSettled
          ) {
            const replayedId = this.getViewedWorkflowId(this.PANEL_CLIENT_ID);
            if (replayedId) this.panelStartupReplayedWorkflowId = replayedId;
          }
          send({
            type: MESSAGE_TYPES.WORKFLOWS_LIST,
            workflows: this.getWorkflowSummaries(),
          });
          return;
        } catch (error) {
          Log.warn(
            `[WorkflowOrchestrator] handleClientReady: preferred view is not available, falling back: ${JSON.stringify(preferredAddress)}`,
            error
          );
        }
      }
    }
    let viewedId = this.getViewedWorkflowId(clientId);

    // Browser clients connecting for the first time have no viewed workflow.
    // Re-check the queue on disk at READY time so reconnects without persisted
    // tab state fall back to the actual most recently modified workflow, not
    // whatever the panel happened to load earlier in the session. With
    // autoLoadRecentSession off they mirror the panel instead.
    if (!viewedId && clientId !== this.PANEL_CLIENT_ID) {
      const workspaceFolderPath = this.currentWorkspaceFolderPath;
      if (
        workspaceFolderPath &&
        ConfigurationUtils.shouldAutoLoadRecentSession()
      ) {
        const mostRecentWorkingFilePath =
          await this.workspaceSessionManager.getMostRecentWorkingFilePath(
            workspaceFolderPath
          );
        if (mostRecentWorkingFilePath) {
          await this.loadWorkflowForClient(
            mostRecentWorkingFilePath,
            send,
            clientId,
            { interactionPort: options?.interactionPort }
          );
          send({
            type: MESSAGE_TYPES.WORKFLOWS_LIST,
            workflows: this.getWorkflowSummaries(),
          });
          return;
        }
      }

      // If there is no recent working file on disk, fall back to whatever the
      // panel is currently viewing so browser clients still inherit some state.
      viewedId = this.getViewedWorkflowId(this.PANEL_CLIENT_ID);
    }

    if (viewedId) {
      if (!skipPanelStartupReplay) {
        await this.replayWorkflowStateTo(viewedId, send, clientId, options);
        // Record the replayed workflowId after the first successful panel startup replay.
        if (clientId === this.PANEL_CLIENT_ID && !this._autoLoadHasSettled) {
          this.panelStartupReplayedWorkflowId = viewedId;
        }
      } else {
        Log.debug(
          `[WorkflowOrchestrator] handleClientReady: skipping duplicate panel startup replay for inst:${viewedId.slice(0, 8)}`
        );
      }
    }
    send({
      type: MESSAGE_TYPES.WORKFLOWS_LIST,
      workflows: this.getWorkflowSummaries(),
    });
  }

  /**
   * Settings defaults for a Dry Run: the bare resolver defaults. An open
   * inline projection carries its own settings defaults in its definition
   * (`InlineProjectionService.materializedPreviewDefinition`).
   */
  private previewDefaults(): ExecutionPropertyDefaults {
    return SettingsPropertyResolver.createContext({
      hostCanProvidePty: true,
    }).defaults;
  }

  getQueueState(clientId: string): QueueState {
    return this.getInstanceForClient(clientId).getQueueState();
  }

  /**
   * Build one dry-run snapshot from the definition currently addressed by a
   * dashboard client. The addressed file is read at request time so external
   * and unsaved working-file changes are included; no preview state is cached.
   */
  async buildExecutionPreviewForClient(
    clientId: string,
    scope: ExecutionPreviewScope,
    editorSnapshot?: import("../types/WebviewMessageTypes").ExecutionPreviewEditorSnapshot
  ): Promise<{
    address: WorkflowViewAddress | null;
    displayedDefinitionRevision: number;
    preview: import("../types/ExecutionPreviewTypes").WorkflowExecutionPreview;
  }> {
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getActiveInstance()
        : this.getBoundInstance(clientId);
    const projected =
      await this.inlineProjectionService.materializedPreviewDefinition(
        clientId
      );
    const viewAddress = this.getViewAddress(clientId);
    // A chain under a new, unaddressed workflow has no address, and the
    // instance (if any) is not that chain's parent. The projection holds the
    // whole definition, so the preview is built from it alone: nothing is
    // created, and the result carries a null address.
    const isUnaddressedChain = !viewAddress && !!projected;
    const state = isUnaddressedChain ? undefined : instance?.getQueueState();
    const address = isUnaddressedChain
      ? null
      : (viewAddress ?? lineageAddressOf(state));
    if (!address && !isUnaddressedChain) {
      throw new Error("No workflow is loaded");
    }

    const sourcePath = isUnaddressedChain
      ? null
      : this.getViewFilePath(clientId);
    const instanceAddress = lineageAddressOf(state);
    const canUseCurrentInstanceState =
      !isUnaddressedChain &&
      !!instance &&
      (sourcePath === null || sameViewAddress(address, instanceAddress));
    let workflow: WorkingFile | undefined = projected
      ? {
          ...projected,
          startedAt: 0,
          definitionRevision:
            (await this.getViewDefinition(clientId))?.definitionRevision ?? 1,
        }
      : undefined;
    if (!workflow && sourcePath) {
      try {
        workflow = expandStepPresetReferences(
          JSON.parse(
            await fs.promises.readFile(sourcePath, "utf8")
          ) as WorkingFile
        );
      } catch (error) {
        if (!canUseCurrentInstanceState) {
          throw error;
        }
      }
    }
    if (!workflow && canUseCurrentInstanceState && instance) {
      const queueWorkflow = instance.promptQueue.getWorkflowFile();
      workflow = {
        ...queueWorkflow,
        startedAt: 0,
        definitionRevision: state?.definitionRevision ?? 1,
        steps: state?.steps ?? queueWorkflow.steps ?? [],
      };
    }
    if (!workflow) {
      throw new Error("The addressed workflow file is unavailable");
    }

    // Queue edits are the in-memory editor state. Overlay them only when the
    // instance owns this exact addressed lineage; a client browsing an older
    // run must remain sourced from that run's working file.
    if (!projected && canUseCurrentInstanceState && instance && state) {
      workflow = {
        ...workflow,
        ...instance.promptQueue.getWorkflowFile(),
        steps: state.steps,
        // getWorkflowFile() is typed as PromptFile but the object behind it
        // is the WorkingFile captured at load time, so its definitionRevision
        // is frozen at whatever the file held on load — updateWorkflowProperty
        // patches individual keys into that same object without ever
        // advancing this one. state.definitionRevision is the queue's live
        // counter (kept current by setDefinitionRevision on every property
        // write) and is what the dry-run response must report, or every
        // preview after the first property edit permanently reads as stale.
        definitionRevision: state.definitionRevision,
      };
    }

    // The editor is intentionally local until Update is pressed. Overlay its
    // one-shot snapshot so a dry run answers the question the user just asked,
    // including unsaved text and property changes, without mutating the queue
    // or working file.
    if (editorSnapshot) {
      workflow = { ...workflow };
      if (editorSnapshot.isFinalStep) {
        workflow.finalStep = editorSnapshot.step;
      } else if (
        editorSnapshot.stepIndex !== undefined &&
        editorSnapshot.stepIndex >= 0 &&
        editorSnapshot.stepIndex <= (workflow.steps ?? []).length
      ) {
        const steps = [...(workflow.steps ?? [])];
        steps[editorSnapshot.stepIndex] = editorSnapshot.step;
        workflow.steps = steps;
      }
    }

    const workspaceRoot = this.requireWorkspaceRoot();
    const previewSourcePath = sourcePath ?? state?.workingFilePath;
    const outputHistoryManager = this.getOutputHistoryManager();
    const historyFilePath =
      address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? outputHistoryManager.getHistoryFilePath(
            address.workflowKey,
            address.runRef
          )
        : "";
    const service = new ExecutionPreviewService({
      defaults: this.previewDefaults(),
      capabilities: await this.compatibilityRegistry.getSnapshot(),
      modelReasoningEfforts:
        await getWorkspaceModelReasoningEfforts(workspaceRoot),
      getHarness: (harnessId, executionWorkspace) =>
        this.getExecutionPreviewHarness(harnessId, executionWorkspace),
      workspaceRoot,
      workspaceRoots: this.platform.getWorkspaceRoots(),
      approvedExternalRoots:
        this.platform.getApprovedExternalFileRoots?.(workspaceRoot),
      namedWorkspaceRoots: this.platform.getNamedWorkspaceRoots(),
      extensionPath: this.platform.getExtensionPath(),
      hostCanProvidePty: true,
      supportsConcurrentInteractiveSessions: true,
      cwd: workspaceRoot,
      platform: process.platform,
      dynamicQueueConfig: ConfigurationUtils.getDynamicQueueConfig(),
      secretStore: this.platform.getSecretStore?.(),
      resolvePriorContextItems: createPriorContextResolver({
        workspaceRoot,
        projectionOptions: {
          workspaceRoots: this.platform.getWorkspaceRoots(),
          approvedExternalRoots:
            this.platform.getApprovedExternalFileRoots?.(workspaceRoot),
        },
        historyFilePath,
        outputResolver: outputHistoryManager.getRunOutputResolver(),
      }),
    });
    const definitionSources = await this.getViewDefinitionSources(
      clientId,
      instance
    );
    const preview = await service.build(
      {
        workflow,
        scope,
        workflowName: state?.workflowName ?? "",
        sourcePath: previewSourcePath,
        sourceDefinitionPath: definitionSources.sourceDefinitionPath,
        workflowTrustSourcePath: definitionSources.workflowTrustSourcePath,
        workingFilePath: previewSourcePath,
        definitionRevision: workflow.definitionRevision,
      },
      !!projected &&
        !Object.prototype.hasOwnProperty.call(projected, "worktree")
    );
    // A Test run of the open inline workflow executes somewhere other than
    // this preview's checkout; say where, from the committed parent, without
    // creating anything.
    const testRunPlacement =
      address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ? await this.createInlineTestRunLauncher().planTestRunPlacement(address)
        : undefined;
    return {
      address,
      displayedDefinitionRevision: workflow.definitionRevision,
      preview: testRunPlacement
        ? {
            ...preview,
            testRunPlacement: redactTestRunPlacement(
              toTestRunPlacementPreview(testRunPlacement)
            ),
          }
        : preview,
    };
  }

  /**
   * Resolve the shared planning helpers for one harness. The ordinary path
   * reuses the long-lived per-harness singletons created at startup. When a
   * worktree-remapped `executionWorkspace` is supplied (see
   * `ExecutionPreviewService.buildWorktreePreview`), those singletons cannot
   * be reused — they are bound to the default no-worktree workspace for the
   * lifetime of the extension — so a throwaway preview-only integration is
   * constructed for just this call via `IntegrationFactory.createForPreview`,
   * the same no-side-effect seam the standalone CLI binary's dry run uses.
   */
  private getExecutionPreviewHarness(
    harnessId: HarnessId,
    executionWorkspace?: ExecutionWorkspace
  ): ExecutionPreviewHarness {
    if (executionWorkspace) {
      return this.integrationFactory
        .createForPreview(harnessId, executionWorkspace)
        .getExecutionPreviewHarness();
    }
    switch (harnessId) {
      case HARNESS_IDS.CLAUDE_CLI:
        return this.claudeCliIntegration.getExecutionPreviewHarness();
      case HARNESS_IDS.CODEX_CLI:
        return this.codexCliIntegration.getExecutionPreviewHarness();
      case HARNESS_IDS.OPENCODE_CLI:
        return this.openCodeCliIntegration.getExecutionPreviewHarness();
      case HARNESS_IDS.QWEN_CLI:
        return this.qwenCliIntegration.getExecutionPreviewHarness();
      case HARNESS_IDS.ANTIGRAVITY_CLI:
        return this.antigravityCliIntegration.getExecutionPreviewHarness();
      case HARNESS_IDS.COPILOT_CLI:
      default:
        return this.copilotCliIntegration.getExecutionPreviewHarness();
    }
  }

  getViewAddress(clientId: string): WorkflowViewAddress | null {
    return this.runViewPublisher.getViewAddress(clientId);
  }

  /**
   * The launch context the addressed run recorded for itself (a child run's
   * reference base and trust identity, also retained by a seeded re-run).
   * Drafts, older runs and imported runs have none to resolve against.
   */
  private async readAddressedLaunchContext(
    workspaceRoot: string,
    address: WorkflowViewAddress,
    descriptor: Pick<WorkflowLineageDescriptor, "importedFrom">
  ): Promise<ChildRunLaunchContext | undefined> {
    if (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return undefined;
    return readRunLaunchContext(workspaceRoot, runAddressOfView(address), {
      imported: Boolean(descriptor.importedFrom),
    });
  }

  /**
   * The draft or run a client's view hangs from: its own address, or for an
   * inline projection the base the chain was opened under (null for a chain
   * under an unaddressed new workflow).
   */
  private getViewBaseAddress(
    clientId: string
  ): WorkflowLineageViewAddress | null {
    const viewed = this.getViewAddress(clientId);
    if (!viewed) {
      return this.inlineProjectionService.topFrame(clientId)?.base ?? null;
    }
    return viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? viewed.base
      : viewed;
  }

  viewsInlineProjection(clientId: string): boolean {
    return (
      this.getViewAddress(clientId)?.kind ===
        WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
      this.inlineProjectionService.hasFrames(clientId)
    );
  }

  getJoinedChildAuthoredDefinition(clientId: string): PromptFile | undefined {
    return this.inlineProjectionService.joinedAuthoredDefinition(clientId);
  }

  /**
   * The definition a client is viewing (see {@link ViewDefinitionSource}). A
   * projection is served from its session in memory with its base's revision
   * and its top-level parent's reference and trust paths; a draft or run is
   * read from its file as the surfaces always did. Neither case falls back to
   * the bound instance's queue.
   */
  async getViewDefinition(clientId: string): Promise<ViewDefinition | null> {
    const projected =
      this.inlineProjectionService.projectedDefinition(clientId);
    if (projected) {
      const { frame, definition } = projected;
      const instance =
        clientId === this.PANEL_CLIENT_ID
          ? this.getActiveInstance()
          : this.getBoundInstance(clientId);
      const sources = await this.getViewDefinitionSources(clientId, instance);
      let definitionRevision = frame.session.baseRevision || 1;
      if (frame.base) {
        try {
          definitionRevision = (await this.readLineageDefinition(frame.base))
            .definitionRevision;
        } catch (error) {
          Log.debug(
            `[WorkflowOrchestrator] Could not read base revision for ${clientId}: ${getErrorMessage(error)}`
          );
        }
      }
      const inheritedLayer =
        await this.inlineProjectionService.inheritedLayer(clientId);
      const settingsDefaults =
        await this.inlineProjectionService.inheritedSettingsDefaults(clientId);
      const containingWorktreePresets =
        await this.inlineProjectionService.containingWorktreePresets(clientId);
      // Below a file level, references and trust resolve from that file, not
      // from the top-level parent (design phase 5 §7.2).
      const fileReference =
        await this.inlineProjectionService.fileReferenceBaseOf(clientId);
      const sourceDefinitionPath =
        fileReference?.sourceDefinitionPath ?? sources.sourceDefinitionPath;
      const trustIdentityPath =
        fileReference?.trustIdentityPath ?? sources.workflowTrustSourcePath;
      return {
        definition,
        address: inlineFrameAddress(frame),
        definitionRevision,
        ...(inheritedLayer ? { inheritedLayer } : {}),
        ...(settingsDefaults ? { settingsDefaults } : {}),
        ...(containingWorktreePresets ? { containingWorktreePresets } : {}),
        ...(sourceDefinitionPath ? { sourceDefinitionPath } : {}),
        ...(trustIdentityPath ? { trustIdentityPath } : {}),
      };
    }
    // An INLINE address whose frames are gone is a stale view, not its parent.
    if (this.viewsInlineProjection(clientId)) return null;
    const filePath = this.getViewFilePath(clientId);
    if (!filePath) return null;
    try {
      const definition = expandStepPresetReferences(
        JSON.parse(await fs.promises.readFile(filePath, "utf8")) as WorkingFile
      );
      return {
        definition,
        address: this.getViewAddress(clientId),
        definitionRevision: definition.definitionRevision ?? 1,
      };
    } catch {
      return null;
    }
  }

  /**
   * Return the authored source definition for a client's addressed lineage.
   * This deliberately reads the lineage descriptor rather than deriving a
   * semantic base from the draft/run working-copy path in run storage.
   */
  async getViewSourceDefinitionPath(clientId: string): Promise<string | null> {
    return this.getLineageSourceDefinitionPath(
      this.getViewBaseAddress(clientId)
    );
  }

  /** {@link getViewSourceDefinitionPath} for an explicit draft or run. */
  private async getLineageSourceDefinitionPath(
    address: WorkflowLineageViewAddress | null
  ): Promise<string | null> {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!address || !workspaceRoot) {
      return null;
    }

    try {
      const descriptor = await this.lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      const launchContext = await this.readAddressedLaunchContext(
        workspaceRoot,
        address,
        descriptor
      );
      // A child run's own recorded base wins over the lineage's latest file,
      // even when that base is "none" (an inline child of a fileless parent).
      return launchContext
        ? (launchContext.sourceDefinitionPath ?? null)
        : (descriptor.originalFile ?? null);
    } catch (error) {
      Log.debug(
        `[WorkflowOrchestrator] Could not read source definition for ${address.workflowKey}: ${getErrorMessage(error)}`
      );
      return null;
    }
  }

  /**
   * The path the approvals of the workflow a client views are keyed by, for
   * code that records or reads them for that client.
   */
  async getViewTrustSourcePath(clientId: string): Promise<string | undefined> {
    if (this.viewsInlineProjection(clientId)) {
      const view = await this.getViewDefinition(clientId);
      return view
        ? resolveWorkflowTrustSourcePath({
            workflowTrustSourcePath: view.trustIdentityPath,
            sourceDefinitionPath: view.sourceDefinitionPath,
          })
        : undefined;
    }
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    const sources = await this.getViewDefinitionSources(clientId, instance);
    return resolveWorkflowTrustSourcePath({
      ...sources,
      filePath:
        this.getViewFilePath(clientId) ??
        instance?.promptQueue?.getState().workingFilePath,
    });
  }

  /**
   * The reference base and trust identity a client's addressed workflow
   * executes with. When `instance` owns the exact addressed draft or run
   * they come from it, as execution reads them: an inline child (D13)
   * resolves references against its parent's authored file and is trusted by
   * its parent's identity, neither of which its lineage descriptor records.
   * An older run of the instance's lineage is not that run. Otherwise the
   * descriptor's `originalFile` is the base, and the harness resolves trust
   * from it and the previewed file (`resolveWorkflowTrustSourcePath`). A
   * non-resident inline child (after a restart) previews without its parent's
   * base, as its descriptor records none.
   */
  private async getViewDefinitionSources(
    clientId: string,
    instance: WorkflowInstance | null | undefined
  ): Promise<{
    sourceDefinitionPath?: string;
    workflowTrustSourcePath?: string;
  }> {
    // A projection resolves references and trust as its top-level parent does.
    return this.getLineageDefinitionSources(
      this.getViewBaseAddress(clientId),
      instance,
      () => this.getViewSourceDefinitionPath(clientId)
    );
  }

  /** {@link getViewDefinitionSources} for an explicit draft or run (null: none addressed). */
  private async getLineageDefinitionSources(
    address: WorkflowLineageViewAddress | null,
    instance: WorkflowInstance | null | undefined,
    readSourceDefinitionPath: () => Promise<string | null> = () =>
      this.getLineageSourceDefinitionPath(address)
  ): Promise<{
    sourceDefinitionPath?: string;
    workflowTrustSourcePath?: string;
  }> {
    // The same gate as the dry run's in-memory overlay: an older run of the
    // lineage the instance is executing is read from storage, not from it.
    if (
      instance &&
      (!address ||
        sameViewAddress(address, lineageAddressOf(instance.getQueueState())))
    ) {
      return {
        sourceDefinitionPath: instance.getSourceDefinitionPath(),
        workflowTrustSourcePath: instance.getWorkflowTrustSourcePath(),
      };
    }
    const sourceDefinitionPath =
      (await readSourceDefinitionPath()) ?? undefined;
    const workspaceRoot = this.currentWorkspaceFolderPath;
    const launchContext =
      address && workspaceRoot
        ? await this.readAddressedLaunchContext(
            workspaceRoot,
            address,
            (await this.lineageRepository.tryReadDescriptor(
              workspaceRoot,
              address.workflowKey
            )) ?? {}
          )
        : undefined;
    return {
      sourceDefinitionPath,
      // A non-resident child run is trusted by the identity it launched with.
      ...(launchContext?.trustIdentityPath
        ? { workflowTrustSourcePath: launchContext.trustIdentityPath }
        : {}),
    };
  }

  async approvePendingWorkflowExternalRootsForClient(
    clientId: string,
    send?: (message: unknown) => void,
    port: UserInteractionPort = this.userInteractionPort,
    notify = true
  ): Promise<string[]> {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    // Panel resolution goes through getInstanceForClient (equivalent to
    // getActiveInstance() for the panel — see its fallback order) rather than
    // getActiveInstance() directly, so this stays on the one seam every other
    // panel-scoped instance resolution in this class already uses. Non-panel
    // clients stay on the strict getBoundInstance: unlike getInstanceForClient,
    // it never falls back to the panel's instance for a client with no binding
    // of its own (see getBoundInstance's doc comment) — this state is
    // per-client, so an unbound browser client must resolve to no instance,
    // not silently inherit the panel's pending-roots state.
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    const workflow = instance?.promptQueue?.getWorkflowFile();
    const workflowSourcePath = instance?.getWorkflowTrustSourcePath();
    const requestedRoots = workflow?.trustedExternalRoots;
    let pendingRoots: string[] = [];

    if (workspaceRoot && workflowSourcePath && Array.isArray(requestedRoots)) {
      const workflowIdentity =
        ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
          workspaceRoot,
          workflowSourcePath
        );
      pendingRoots = ConfigurationUtils.getPendingWorkflowExternalFileRoots(
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
        workflowIdentity,
        requestedRoots
      );
      if (this.workspaceTrustPredicate?.() ?? true) {
        await promptBatchApprovalForPendingWorkflowExternalRoots(
          workspaceRoot,
          workflowSourcePath,
          requestedRoots,
          port,
          undefined,
          this.workspaceTrustPredicate
        );
        pendingRoots = ConfigurationUtils.getPendingWorkflowExternalFileRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
          workflowIdentity,
          requestedRoots
        );
      }
    }

    if (notify) {
      this.emitWorkflowExternalRootsApprovalState(
        clientId,
        instance?.id ?? "",
        pendingRoots,
        send
      );
    }
    return pendingRoots;
  }

  /** Tell a client which listed folders still wait for approval, without asking. */
  publishWorkflowExternalRootsApprovalState(clientId: string): void {
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    this.emitWorkflowExternalRootsApprovalState(
      clientId,
      instance?.id ?? "",
      this.getPendingWorkflowExternalRootsForClient(clientId)
    );
  }

  /**
   * {@link publishWorkflowExternalRootsApprovalState} for every connected
   * client, after a change to the settings, approvals, or workflow lists that
   * the pending folders come from. A client with no workflow has nothing to
   * update.
   */
  publishWorkflowExternalRootsApprovalStates(): void {
    const clientIds = new Set(
      this.workflowInstanceRegistry.getViewMessageSinks().keys()
    );
    if (this.storedPanelSend) clientIds.add(this.PANEL_CLIENT_ID);
    for (const clientId of clientIds) {
      if (this.getBoundInstance(clientId)) {
        this.publishWorkflowExternalRootsApprovalState(clientId);
      }
    }
  }

  private emitWorkflowExternalRootsApprovalState(
    clientId: string,
    workflowId: string,
    pendingRoots: readonly string[],
    send?: (message: unknown) => void
  ): void {
    const target =
      send ??
      (clientId === this.PANEL_CLIENT_ID
        ? this.storedPanelSend
        : this.workflowInstanceRegistry.getViewMessageSinks().get(clientId));
    target?.({
      type: MESSAGE_TYPES.WORKFLOW_EXTERNAL_ROOTS_APPROVAL_REQUIRED,
      workflowId,
      pendingRoots: [...pendingRoots],
    });
  }

  async updateWorkflowTrustedExternalRootsForClient(
    clientId: string,
    roots: readonly string[]
  ): Promise<void> {
    // The bound instance is a projection's parent, and trusted roots are the
    // parent's (I2): approving from inside a projection must not write them.
    if (this.viewsInlineProjection(clientId)) {
      throw inlineProjectionRefusal("updateWorkflowTrustedExternalRoots");
    }
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    if (!instance) {
      throw new Error("The active workflow is unavailable.");
    }
    // A new workflow has no file yet, and so no identity to approve under.
    await instance.ensureEphemeralWorkingFile();
    await instance.updateWorkingFileProperties({
      trustedExternalRoots: [...roots],
    });
  }

  getAgentExternalRootsForClient(
    clientId: string,
    trustStore: ExternalRootsTrustStore = externalRootsTrustStore
  ): string[] {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) return [];
    const workspaceIdentity =
      ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot);
    const workflow = this.getWorkflowExternalRootsForClient(clientId);
    if (!workflow) {
      return ConfigurationUtils.getAgentExternalRoots(
        workspaceIdentity,
        undefined,
        trustStore
      );
    }
    const identity = workflow.sourcePath
      ? ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
          workspaceRoot,
          workflow.sourcePath
        )
      : undefined;
    return ConfigurationUtils.getAgentExternalRoots(
      workspaceIdentity,
      { identity, declaredRoots: workflow.declaredRoots },
      trustStore
    );
  }

  /**
   * The external roots a client's workflow states, and the authored file its
   * approvals are recorded under. `undefined` when the client has no workflow,
   * or views one no instance here holds, such as a run of another process.
   */
  getWorkflowExternalRootsForClient(
    clientId: string
  ):
    | { declaredRoots: string[] | null | undefined; sourcePath?: string }
    | undefined {
    // For a panel that views nothing, getInstanceForClient makes the blank
    // workflow. It would also replace a viewed one that is not held here.
    const viewsNothing =
      !this.getViewedWorkflowId(clientId) && !this.getViewAddress(clientId);
    const instance =
      clientId === this.PANEL_CLIENT_ID && viewsNothing
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    const workflow = instance?.promptQueue?.getWorkflowFile();
    if (!instance || !workflow) return undefined;
    return {
      declaredRoots: workflow.trustedExternalRoots,
      sourcePath: instance.getWorkflowTrustSourcePath(),
    };
  }

  private getPendingWorkflowExternalRootsForClient(clientId: string): string[] {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    // See approvePendingWorkflowExternalRootsForClient for why the panel
    // branch goes through getInstanceForClient rather than getActiveInstance().
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getInstanceForClient(clientId)
        : this.getBoundInstance(clientId);
    const requestedRoots =
      instance?.promptQueue?.getWorkflowFile().trustedExternalRoots;
    const workflowSourcePath = instance?.getWorkflowTrustSourcePath();
    if (!workspaceRoot || !workflowSourcePath) return [];
    return ConfigurationUtils.getPendingRootsForWorkflow(
      workspaceRoot,
      workflowSourcePath,
      requestedRoots
    );
  }

  private async assertNoPendingWorkflowExternalRoots(
    clientId: string
  ): Promise<void> {
    const pendingRoots =
      this.getPendingWorkflowExternalRootsForClient(clientId);
    if (pendingRoots.length > 0) {
      throw new Error(
        `Workflow external roots require approval before running: ${pendingRoots.join(", ")}. ` +
          `Run "ctrlyoke trust-workflow-external-roots <file>" or approve them in the dashboard.`
      );
    }
  }

  getSerializedRunHistory(history: object): string | undefined {
    return this.runViewPublisher.getSerializedHistory(history);
  }

  /**
   * Current address and revisions of a client's editing target, read from disk.
   *
   * Every definition write advances `definitionRevision`, and a client that
   * does not learn the new value fails its *next* optimistic mutation. The
   * caller publishes this after a write so cheap mutation paths stay addressable
   * without paying for a full `RUN_VIEW_LOADED` snapshot.
   */
  /**
   * The definition file a client is *viewing*, which is not always the file its
   * bound instance owns: `loadRunViewForClient` moves the address without
   * rebinding an executor, so anything that reads a client's current definition
   * must resolve it from the address. Reading `getQueueState(clientId)` instead
   * returns the previously bound workflow's file — or none at all.
   */
  getViewFilePath(clientId: string): string | null {
    return this.runViewPublisher.getViewFilePath(clientId);
  }

  async getViewIdentity(
    clientId: string
  ): Promise<WorkflowViewIdentityMessage | null> {
    return this.runViewPublisher.getViewIdentity(clientId);
  }

  private async publishRunRevisionsToViewers(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    await this.runViewPublisher.publishRunRevisionsToViewers(
      workflowKey,
      runRef
    );
    this.refreshInlineProjections({ workflowKey, runRef });
  }

  async publishViewIdentityToViewers(
    clientId: string
  ): Promise<WorkflowViewIdentityMessage | null> {
    return this.runViewPublisher.publishViewIdentityToViewers(clientId);
  }

  private reconcileExpectedRevisions(
    address: WorkflowViewAddress,
    clientId: string,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number
  ): {
    expectedDefinitionRevision: number;
    expectedDescriptorRevision: number;
  } {
    return {
      expectedDefinitionRevision:
        this.definitionAuthorLedger.reconcileDefinition(
          address,
          clientId,
          expectedDefinitionRevision
        ),
      expectedDescriptorRevision:
        this.definitionAuthorLedger.reconcileDescriptor(
          address.workflowKey,
          clientId,
          expectedDescriptorRevision
        ),
    };
  }

  private reconcileRunRevisions(
    address: WorkflowRunAddress,
    clientId: string,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number
  ): {
    expectedDefinitionRevision: number;
    expectedDescriptorRevision: number;
  } {
    return this.reconcileExpectedRevisions(
      WorkflowOrchestrator.runViewAddress(address),
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
  }

  private static runViewAddress(
    address: WorkflowRunAddress
  ): Extract<WorkflowViewAddress, { kind: "run" }> {
    return {
      workflowKey: address.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: address.runRef,
    };
  }

  private async recordDefinitionWrite(
    address: WorkflowViewAddress | undefined,
    clientId: string,
    newRevision?: number,
    expectedRevision?: number
  ): Promise<void> {
    if (
      newRevision !== undefined &&
      expectedRevision !== undefined &&
      newRevision === expectedRevision
    ) {
      return;
    }
    const identity =
      newRevision === undefined || address === undefined
        ? await this.getViewIdentity(clientId)
        : null;
    const effectiveAddress = address ?? identity?.address;
    const effectiveRevision = newRevision ?? identity?.definitionRevision;
    if (!effectiveAddress || effectiveRevision === undefined) {
      return;
    }
    this.definitionAuthorLedger.recordDefinition(
      effectiveAddress,
      clientId,
      effectiveRevision
    );
  }

  private async recordSuccessfulRevisions(
    fallbackAddress: WorkflowViewAddress,
    clientId: string,
    options: {
      definitionRevision?: number;
      descriptorRevision?: number;
      recordDefinition: boolean;
      recordDescriptor: boolean;
    }
  ): Promise<void> {
    const needsIdentity =
      (options.recordDefinition && options.definitionRevision === undefined) ||
      (options.recordDescriptor && options.descriptorRevision === undefined);
    const identity = needsIdentity
      ? await this.getViewIdentity(clientId)
      : null;
    const address = identity?.address ?? fallbackAddress;
    if (options.recordDefinition) {
      const revision =
        options.definitionRevision ?? identity?.definitionRevision;
      if (revision !== undefined) {
        this.definitionAuthorLedger.recordDefinition(
          address,
          clientId,
          revision
        );
      }
    }
    if (options.recordDescriptor) {
      const revision =
        options.descriptorRevision ?? identity?.descriptorRevision;
      if (revision !== undefined) {
        this.definitionAuthorLedger.recordDescriptor(
          address.workflowKey,
          clientId,
          revision
        );
      }
    }
  }

  /**
   * Instances are lineage-scoped: viewing *any* run of a lineage binds to its
   * single runtime owner, so every run view renders the same TerminalView; the
   * addressed RunRef only controls the definition/history snapshot and its
   * live-run indicator.
   *
   * Ranked, because one lineage can hold several residents at once:
   *   1. an instance actually executing this lineage;
   *   2. the instance prepared to execute it (see
   *      {@link switchClientToPreparedExecution}), until that execution ends;
   *   3. any live instance;
   *   4. among retired, the one owning the lineage's running PTY, else the first.
   *
   * Both execution rules must outrank plain residency, and this is the whole
   * reason `lineageExecutionOwners` exists. A run action parks its incoming
   * instance in `retiredInstances` until the RUNNING transition promotes it, and
   * whatever the client was already bound to is a resident of the same lineage:
   * a *retired* one still owning the PTY being torn down (Re-run after a
   * completed run), or — when the client is merely browsing an older run of a
   * lineage nothing has executed this session — a *live* idle one. Both outrank
   * the incoming instance on residency alone. The failure is silent and reads as
   * a UI bug rather than a binding one: `replayWorkflowStateTo` binds the client
   * to the incoming instance and its own `loadRunViewForClient` immediately
   * rebinds it back (two `[setViewedWorkflowId]` lines back-to-back in the
   * session log, the second reverting), after which the executing run's
   * TERMINAL_STARTED and every output message carry a `workflowId` the client no
   * longer considers active and are dropped — the run executes to completion on
   * disk while the dashboard sits on the previously viewed run's history.
   */
  /**
   * Moving a client's view address is not a read-only act. Everything
   * instance-scoped — the terminal pane's `workflowId`, live-message
   * filtering, prompt-editor execution, and every edit that still falls
   * through to `getInstanceForClient` — resolves through the client's *bound
   * instance*, not its address. Leaving that binding on the previously viewed
   * lineage is what made a switched-to workflow keep showing the old
   * workflow's terminals and then run the old workflow's steps and settings.
   *
   * Binding is lineage-scoped, never run-scoped: viewing an older run of a
   * lineage adopts the same instance that owns its executing run, so this can
   * neither fork a second instance for one lineage nor redirect an executor to
   * a different run. Only a lineage with no resident instance at all
   * materializes a fresh one.
   */

  async loadRunViewForClient(
    address: WorkflowViewAddress,
    send: (message: unknown) => void,
    clientId: string,
    requestId?: string,
    definitionRollback?: DefinitionRollbackInvalidation,
    announceReplayBoundary = false,
    skipTerminalReplay = false
  ): Promise<void> {
    // Loading a draft or run view is switching workflows: any inline
    // projection this client had open is left (design §1). Its edits are
    // already committed, so nothing is lost.
    // A refused navigation (a deleted run) leaves the client's view, its
    // frames and the publisher's record of what it shows untouched.
    await this.runViewPublisher.assertAddressAvailable(address);
    this.inlineProjectionService.clear(clientId);
    // Void an in-flight run-mode load first: one that finished between the
    // unwatch and the publisher's own release would install a watcher that
    // nothing removes.
    this.runViewPublisher.voidClientLoad(clientId);
    this.externalRunWatchCoordinator.unwatchShownChildRun(clientId);
    await this.runViewPublisher.loadRunViewForClient(
      address,
      send,
      clientId,
      requestId,
      definitionRollback,
      announceReplayBoundary,
      skipTerminalReplay
    );
  }

  /** Page bodies of a paged run view, sliced from the run-history cache. */
  async loadRunViewPagesForClient(
    request: Parameters<RunViewPublisher["loadRunViewPagesForClient"]>[0],
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    await this.runViewPublisher.loadRunViewPagesForClient(
      request,
      send,
      clientId
    );
  }

  /**
   * A child attempt's recorded changes moved (an undo or redo was recorded in
   * its timeline): refresh its row in the parent's output, whose change count
   * and "View N changes" button read that timeline.
   */
  notifyChildRunChangesRecorded(child: ChildRunAddress): void {
    this.runViewPublisher.scheduleChildRows(child);
  }

  /** The child runs of one workflow step: this run's attempts, and for level 1 the lineage's other runs. */
  async listStepChildRuns(
    request: StepChildRunsRequest
  ): Promise<StepChildRunEntry[]> {
    const stateRoot = this.currentWorkspaceFolderPath;
    if (!stateRoot) return [];
    return listStepChildRuns(
      {
        stateRoot,
        listRunRefs: (workflowKey) =>
          this.lineageRepository.listRunRefs(stateRoot, workflowKey),
        maxRuns: ConfigurationUtils.getMaxRuns(),
      },
      request
    );
  }

  /**
   * Permanently delete one child attempt (design §4.3). Refused while the
   * root's tree executes. Afterwards every client showing the root, or a
   * frame inside it, is re-resolved: a frame on the deleted attempt falls
   * back like a missing recorded attempt, and the parent's rows drop it.
   * Resolves false when the attempt was already gone.
   */
  async deleteChildRun(run: ChildRunAddress): Promise<boolean> {
    const stateRoot = this.currentWorkspaceFolderPath;
    if (!stateRoot) throw new Error("No workspace is open");
    const deleted = await deleteChildRunAttempt(
      { stateRoot, isTreeExecuting: (root) => this.isRunInFlight(root) },
      run
    );
    this.runViewPublisher.forgetChildRun(run);
    await this.invalidateRunViews(run.workflowKey, run.runRef);
    this.runViewPublisher.scheduleChildRows(run);
    return deleted;
  }

  /** One child attempt's redacted history for its changes dialog. */
  async readChildRunChanges(run: ChildRunAddress) {
    return this.runViewPublisher.readChildRunChanges(run);
  }

  /** Apply a client's output bookmark change and tell the run's viewers. */
  async changeOutputBookmarks(
    request: OutputBookmarkRequestMessage
  ): Promise<void> {
    await this.runViewPublisher.changeOutputBookmarks(request);
  }

  /** A run's bookmark list as it is on disk. */
  async readOutputBookmarksMessage(
    run: RunAddress
  ): Promise<OutputBookmarksUpdatedMessage> {
    return this.runViewPublisher.readOutputBookmarksMessage(run);
  }

  async findInRunViewForClient(
    request: Parameters<RunViewPublisher["findInRunViewForClient"]>[0],
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    await this.runViewPublisher.findInRunViewForClient(request, send, clientId);
  }

  /**
   * Whether a step of `address` is executing right now (running, pausing or
   * cancelling), in this host or in another process. Undo/redo is refused for
   * such a run: the harness may still be writing the files, and the step's
   * snapshot is not final.
   *
   * When a CLI or another window owns the run, the local instance is retired
   * and only the runner lock and run file show it, so a live lock held by
   * anyone else that names the run is judged by the run file's execution
   * state, the same state the dashboard shows for a watched run. A child
   * continued directly runs under an idle root (design §7.3), so the tree's
   * executing children count too: this window's `RunTreeLockHosts` and a
   * foreign lock's `executingChildren`.
   */
  /** This window's run tree locks, under which joined children are continued directly. */
  getRunTreeLockHosts(): RunTreeLockHosts {
    return this.workflowInstanceRegistry.runTreeLockHosts;
  }

  async isRunInFlight(address: RunAddress): Promise<boolean> {
    const state = this.workflowInstanceRegistry
      .findInstanceForRunAddress(address)
      ?.getQueueState();
    if (state && IN_FLIGHT_EXECUTION_STATES.has(state.status)) {
      return true;
    }
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) return false;
    return isTreeExecuting(workspaceRoot, address, {
      hosts: this.workflowInstanceRegistry.runTreeLockHosts,
      observer: this.runnerHostIdentity,
    });
  }

  async getWorkspaceSnapshotFileContent(
    address: RunAddress,
    target: OutputExecutionTarget,
    filePath: string
  ): Promise<
    | {
        beforeContent?: string;
        contentToRestore?: string;
        contentCaptureSkipped?: boolean;
      }
    | undefined
  > {
    const key = JSON.stringify([
      address.workflowKey,
      address.runRef,
      address.child ?? null,
      target,
      filePath,
    ]);
    const existing = snapshotContentRequests.get(key);
    if (existing) return existing;
    const request = this.readWorkspaceSnapshotFileContent(
      address,
      target,
      filePath
    );
    snapshotContentRequests.set(key, request);
    void request.then(
      () => {
        if (snapshotContentRequests.get(key) === request) {
          snapshotContentRequests.delete(key);
        }
      },
      () => {
        if (snapshotContentRequests.get(key) === request) {
          snapshotContentRequests.delete(key);
        }
      }
    );
    return request;
  }

  private async readWorkspaceSnapshotFileContent(
    address: RunAddress,
    target: OutputExecutionTarget,
    filePath: string
  ): Promise<
    | {
        beforeContent?: string;
        contentToRestore?: string;
        contentCaptureSkipped?: boolean;
      }
    | undefined
  > {
    const workspaceRoot = this.requireWorkspaceRoot();
    // A child run is read through its own address; the live instance serves it
    // only when that instance is exactly this run's (a lineage's resident owns
    // the root run, never a child's history).
    const liveInstance = address.child
      ? this.workflowInstanceRegistry.findInstanceForRunAddress(address)
      : this.workflowInstanceRegistry.findInstanceForLineage(
          address.workflowKey
        );
    const isLiveRun = address.child
      ? liveInstance !== undefined
      : liveInstance?.getQueueState().runRef === address.runRef;
    const historyManager = isLiveRun
      ? liveInstance!.getOutputHistoryManager()
      : new OutputHistoryManager(workspaceRoot);
    return historyManager.getSnapshotFileContent(
      historyManager.getHistoryFilePath(address),
      target,
      filePath
    );
  }

  private async publishRunViewToClients(
    address: WorkflowViewAddress,
    targets: ReadonlyArray<{
      clientId: string;
      send: (message: unknown) => void;
    }>,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void> {
    await this.runViewPublisher.publishRunViewToClients(
      address,
      targets,
      definitionRollback
    );
  }

  async loadRunSummariesForClient(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    requestId: string
  ): Promise<void> {
    await this.runViewPublisher.loadRunSummariesForClient(
      workflowKey,
      send,
      requestId
    );
  }

  async prepareDefinitionMutation(
    mutation: WorkflowDefinitionMutation | undefined,
    clientId: string
  ): Promise<void> {
    const viewed = this.getViewAddress(clientId);
    if (mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      this.prepareInlineMutation(mutation, mutation.address, clientId, viewed);
      return;
    }
    // A client inside a projection edits only the projection: a lineage
    // addressed mutation from it is stale, and an unaddressed one would edit
    // the parent through its still-bound instance.
    if (viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      throw inlineProjectionRefusal("prepareDefinitionMutation");
    }
    // A brand-new, as-yet-unaddressed editor still uses the ephemeral workflow
    // path. Once a client is viewing a persisted draft/run, revision context is
    // mandatory so a stale UI cannot silently alter a promoted definition.
    if (!mutation) {
      if (
        viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
        viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
      ) {
        throw new Error(
          "Definition mutation is missing its addressed revision context"
        );
      }
      return;
    }
    if (
      !viewed ||
      viewed.workflowKey !== mutation.address.workflowKey ||
      viewed.kind !== mutation.address.kind ||
      (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        mutation.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        viewed.runRef !== mutation.address.runRef)
    ) {
      throw new Error(
        "Definition mutation no longer targets this client's viewed run " +
          `(targeted: ${WorkflowOrchestrator.describeViewAddress(mutation.address)}, ` +
          `viewing: ${WorkflowOrchestrator.describeViewAddress(viewed)})`
      );
    }
    const reconciled = this.reconcileExpectedRevisions(
      mutation.address,
      clientId,
      mutation.expectedDefinitionRevision,
      mutation.expectedDescriptorRevision
    );
    mutation.expectedDefinitionRevision = reconciled.expectedDefinitionRevision;
    mutation.expectedDescriptorRevision = reconciled.expectedDescriptorRevision;

    if (mutation.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      await this.assertRunMutationPreconditions(
        mutation.address,
        mutation.expectedDefinitionRevision
      );
      return;
    }
    await this.assertDraftMutationPreconditions(
      mutation.address.workflowKey,
      mutation.expectedDefinitionRevision,
      mutation.expectedDescriptorRevision,
      clientId
    );
  }

  /**
   * An inline projection's mutation must name the client's innermost frame,
   * and its revisions are the base's (a projection has none of its own). The
   * base's on-disk checks run inside the commit, which is the only write.
   */
  private prepareInlineMutation(
    mutation: WorkflowDefinitionMutation,
    address: Extract<
      WorkflowViewAddress,
      { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
    >,
    clientId: string,
    viewed: WorkflowViewAddress | null
  ): void {
    const frame = this.inlineProjectionService.topFrame(clientId);
    if (
      !frame ||
      !sameViewAddress(inlineFrameAddress(frame), address) ||
      !sameViewAddress(viewed, address)
    ) {
      throw new Error(
        "Definition mutation no longer targets this client's open inline workflow " +
          `(targeted: ${WorkflowOrchestrator.describeViewAddress(address)}, ` +
          `viewing: ${WorkflowOrchestrator.describeViewAddress(viewed)})`
      );
    }
    const reconciled = this.reconcileExpectedRevisions(
      address.base,
      clientId,
      mutation.expectedDefinitionRevision,
      mutation.expectedDescriptorRevision
    );
    mutation.expectedDefinitionRevision = reconciled.expectedDefinitionRevision;
    mutation.expectedDescriptorRevision = reconciled.expectedDescriptorRevision;
  }

  /**
   * The revision and ownership checks a run-addressed definition write needs
   * before it is applied, priming a resident owner's one-shot write guard.
   */
  private async assertRunMutationPreconditions(
    runAddress: WorkflowRunAddress,
    expectedDefinitionRevision: number
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    // Editing a run whose resident instance owns the lineage lock is done in
    // place against its live queue. This includes active execution and a
    // completed named-worktree run retaining an injectable PTY. Both must
    // bypass the cross-process validator, which correctly rejects a lock held
    // by anyone except the local resident owner.
    const resident = this.findResidentInstanceForRun(
      runAddress.workflowKey,
      runAddress.runRef
    );
    const isLocallyOwnedRun =
      resident !== undefined &&
      (this.findExecutionRunRef(runAddress.workflowKey) === runAddress.runRef ||
        resident.ownsRunnerLock());
    if (isLocallyOwnedRun) {
      const liveRevision = resident.getQueueState().definitionRevision;
      assertDefinitionRevision(expectedDefinitionRevision, liveRevision);
      // No descriptor check here: this run's own definition head is what's
      // being edited, and the lineage descriptor is not touched by that
      // write. Checking it would spuriously reject this edit whenever
      // unrelated lineage activity (another run's rewind, a favorite
      // toggle, a second run being promoted) bumps the shared descriptor
      // revision. See `core.instructions.md`.
      resident.expectDefinitionRevision(expectedDefinitionRevision);
      return;
    }

    const target = await RunContinuationService.validateContinuationTarget(
      workspaceRoot,
      { workflowKey: runAddress.workflowKey, runRef: runAddress.runRef },
      this.lineageRepository,
      RUN_CONTINUATION_ACTIONS.EDIT
    );
    assertDefinitionRevision(
      expectedDefinitionRevision,
      target.definitionRevision
    );
    // No descriptor-revision check: see the executing-run branch above.
    // If a live instance already owns this exact run (executing/paused, or
    // simply loaded), prime its next definition write with the client's
    // observed revision — mirroring the draft-instance carve-out below.
    this.findResidentInstanceForRun(
      runAddress.workflowKey,
      runAddress.runRef
    )?.expectDefinitionRevision(expectedDefinitionRevision);
  }

  /** The draft counterpart of {@link assertRunMutationPreconditions}. */
  private async assertDraftMutationPreconditions(
    workflowKey: WorkflowKey,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string
  ): Promise<void> {
    await readDraftAtRevisions(
      this.lineageRepository,
      this.requireWorkspaceRoot(),
      workflowKey,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    this.getInstanceForClient(clientId).expectDefinitionRevision(
      expectedDefinitionRevision
    );
  }

  /** The working file of a draft or run in this workspace's run storage. */
  private lineageDefinitionFilePath(base: WorkflowLineageViewAddress): string {
    const workspaceRoot = this.requireWorkspaceRoot();
    return base.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
      ? WorkflowPaths.draftFilePath(workspaceRoot, base.workflowKey)
      : WorkflowPaths.runFilePath(workspaceRoot, base.workflowKey, base.runRef);
  }

  /** A draft or run definition as it is on disk, with its revision. */
  private async readLineageDefinition(
    base: WorkflowLineageViewAddress
  ): Promise<{ definition: PromptFile; definitionRevision: number }> {
    const workingFile = expandStepPresetReferences(
      JSON.parse(
        await fs.promises.readFile(this.lineageDefinitionFilePath(base), "utf8")
      ) as WorkingFile
    );
    return {
      definition: workingFile as unknown as PromptFile,
      definitionRevision: workingFile.definitionRevision ?? 1,
    };
  }

  /**
   * The one authoritative inline-projection commit (design §2 steps 3-4):
   * replace the level-1 wrapper at the base, through the draft route (the
   * client's bound parent instance) or the run route
   * ({@link applyRunAddressedMutation}). The wrapper is re-resolved by its
   * step key and checked mutable inside the write, against the definition
   * about to be persisted. Resolves to the base's new definition revision.
   */
  protected async commitInlineWrapper(
    commit: InlineWrapperCommit,
    newWrapper?: SubWorkflowStep
  ): Promise<number> {
    const { base, clientId } = commit;
    // Reconciled here as well as in prepare: one client message can commit
    // several times (undo/redo syncs steps, then the name, then properties),
    // and each later commit still carries the revision the message started at.
    const { expectedDefinitionRevision, expectedDescriptorRevision } =
      this.reconcileExpectedRevisions(
        base,
        clientId,
        commit.expectedDefinitionRevision,
        commit.expectedDescriptorRevision
      );
    const [segment, ...deeper] = commit.inlinePath;
    const build = (existing: WorkflowStep | undefined): WorkflowStep => {
      // A wrapper with a body to edit: an inline body, or a file wrapper's
      // recorded snapshot (phase 5 §5).
      if (!existing || (!newWrapper && !wrapperBodyOf(existing))) {
        throw inlineWrapperLost(segment);
      }
      try {
        assertStepMutable(existing, "edit");
      } catch (error) {
        throw new InlineProjectionCommitError(
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED,
          getErrorMessage(error)
        );
      }
      // The level an edit lands in: a file's `trustedExternalRoots` are the
      // file's own, so the commit may not change them (and an unchanged
      // value is not a forbidden key of an inline body, which it would be).
      const target = newWrapper
        ? undefined
        : wrapperAtPath(existing as SubWorkflowStep, deeper);
      let supplied = commit.authored;
      if (wrapperBodyOf(target)?.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
        assertFileTrustedRootsUnchanged(target, commit.authored);
        supplied = withoutTrustedExternalRoots(commit.authored);
      }
      // What the client sent must be authored content: no run metadata and no
      // snapshot of its own (a `newWrapper` was checked by its caller).
      const suppliedForbidden = newWrapper
        ? []
        : inlineForbiddenKeyIssues({
            type: STEP_TYPES.WORKFLOW,
            workflow: supplied,
          });
      let replacement: SubWorkflowStep;
      try {
        replacement =
          (newWrapper
            ? { ...newWrapper, _runtime: existing._runtime }
            : undefined) ??
          // Ids are kept so the siblings' stable ids (and the recorded
          // snapshots reached through them) survive the round trip.
          replaceEditedInlineWrapper(
            existing as SubWorkflowStep,
            deeper,
            commit.authored,
            commit.identified,
            deeper.length > 0 ? commit.containingPresets : undefined
          );
      } catch (error) {
        if (error instanceof PresetsPatchConflictError) throw error;
        throw inlineWrapperLost(segment);
      }
      // A snapshot is never taken from the client; the recorded one is carried
      // by stable id, and dropped when a wrapper's file changed.
      if (newWrapper)
        replacement = mintAndCarryEditedWrapper(
          existing as SubWorkflowStep,
          replacement,
          deeper
        );
      const forbidden = [
        ...suppliedForbidden,
        // The result is run content: stable ids and file snapshots are legal.
        ...inlineForbiddenKeyIssues(replacement, "", false, true),
      ];
      if (forbidden.length > 0) {
        throw new InlineProjectionCommitError(
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
          forbidden.map((issue) => issue.message).join("; ")
        );
      }
      return replacement;
    };

    const basePresetsPatch =
      deeper.length === 0 ? commit.containingPresets : undefined;
    if (base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      let definitionRevision: number | undefined;
      try {
        await this.assertRunMutationPreconditions(
          base,
          expectedDefinitionRevision
        );
        await this.applyRunAddressedMutation(
          base,
          clientId,
          expectedDefinitionRevision,
          async (instance) => {
            await instance.replaceStepByKey(segment, build, basePresetsPatch);
            definitionRevision = instance.getQueueState().definitionRevision;
          },
          async (workspaceRoot) => {
            const written = await WorkingFileManager.replaceStepByKeyAtRun(
              workspaceRoot,
              base.workflowKey,
              base.runRef,
              segment,
              build,
              expectedDefinitionRevision,
              this.lineageRepository,
              basePresetsPatch
            );
            definitionRevision = written.definitionRevision;
            return written.definitionRevision;
          }
        );
      } catch (error) {
        // A refused write never consumed the guard the preconditions armed.
        this.findResidentInstanceForRun(
          base.workflowKey,
          base.runRef
        )?.expectDefinitionRevision(undefined);
        throw error;
      }
      return definitionRevision ?? expectedDefinitionRevision;
    }

    const instance = this.getInstanceForClient(clientId);
    const draftPath = WorkflowPaths.draftFilePath(
      this.requireWorkspaceRoot(),
      base.workflowKey
    );
    if (
      !sameWorkingFilePath(instance.getQueueState().workingFilePath, draftPath)
    ) {
      throw new Error(
        "This client's workflow no longer holds the draft the inline workflow belongs to"
      );
    }
    try {
      await this.assertDraftMutationPreconditions(
        base.workflowKey,
        expectedDefinitionRevision,
        expectedDescriptorRevision,
        clientId
      );
      await instance.replaceStepByKey(segment, build, basePresetsPatch);
    } catch (error) {
      instance.expectDefinitionRevision(undefined);
      throw error;
    }
    const definitionRevision = instance.getQueueState().definitionRevision;
    await this.recordDefinitionWrite(
      base,
      clientId,
      definitionRevision,
      expectedDefinitionRevision
    );
    return definitionRevision;
  }

  /**
   * Commit an edit staged in a joined child's run-mode frame (or a definition
   * frame below one) into its root run (design §6.5), in place of
   * {@link commitInlineWrapper}, which refuses a started wrapper. The commit
   * is `ChildDefinitionTransaction`'s, which re-checks under the root and
   * child locks that no started step changed or moved; each step keeps the
   * runtime the child holds then. Root viewers then get the new revisions
   * before their snapshot, as for any run-addressed write.
   */
  private async commitInlineChildDefinition({
    clientId,
    address,
    body,
    expectedRootRevision,
  }: InlineChildDefinitionCommit): Promise<number> {
    const root: WorkflowLineageViewAddress = {
      workflowKey: address.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: address.runRef,
    };
    const { expectedDefinitionRevision } = this.reconcileExpectedRevisions(
      root,
      clientId,
      expectedRootRevision,
      0
    );
    const commit = await ChildDefinitionTransaction.mutate(
      this.requireWorkspaceRoot(),
      address,
      expectedDefinitionRevision,
      (current) => transformDefinitionReplacement(current, body),
      {
        action: RUN_CONTINUATION_ACTIONS.EDIT,
        lineageRepository: this.lineageRepository,
      }
    );
    await this.publishJoinedChildWrite(
      root,
      clientId,
      expectedDefinitionRevision,
      commit.definitionRevision
    );
    return commit.definitionRevision;
  }

  /** Publish the root revision shared by the child and its wrapper. */
  private async publishJoinedChildWrite(
    root: Extract<WorkflowLineageViewAddress, { kind: "run" }>,
    clientId: string,
    previousRevision: number,
    definitionRevision: number
  ): Promise<void> {
    await this.recordDefinitionWrite(
      root,
      clientId,
      definitionRevision,
      previousRevision
    );
    await this.publishRunRevisionsToViewers(root.workflowKey, root.runRef);
    // A child's write also changes the wrapper embedded in the root snapshot.
    // Root viewers need its new body even when the child's own steps did not change.
    await this.runViewPublisher.invalidateRunViews(
      root.workflowKey,
      root.runRef
    );
  }

  /**
   * The first-edit write of lazy creation (design §2 step 3, "New wrapper"):
   * insert the outermost uncommitted frame's wrapper into the top-level
   * definition as one parent mutation, through the same draft/run split and
   * revision checks as {@link commitInlineWrapper}. A new workflow with no
   * working file gets one first (the existing ephemeral path), and its fresh
   * DRAFT becomes the base. The wrapper's real key is read back from the
   * written definition, since the queue mints the step ID.
   */
  private async commitInlineNewWrapper(
    commit: InlineNewWrapperCommit
  ): Promise<InlineNewWrapperResult> {
    const { clientId, wrapper, placement } = commit;
    let base = commit.base;
    let expectedDefinitionRevision = commit.expectedDefinitionRevision;
    let expectedDescriptorRevision = commit.expectedDescriptorRevision;
    let freshDraft = false;
    if (!base) {
      await this.ensureEphemeralWorkingFile({}, clientId);
      const { workflowKey, workingFilePath } =
        this.getInstanceForClient(clientId).getQueueState();
      if (!workflowKey || !workingFilePath) {
        throw new Error(
          "The new workflow could not be saved, so its inline workflow was not created"
        );
      }
      base = { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
      freshDraft = true;
    } else {
      ({ expectedDefinitionRevision, expectedDescriptorRevision } =
        this.reconcileExpectedRevisions(
          base,
          clientId,
          expectedDefinitionRevision,
          expectedDescriptorRevision
        ));
    }
    const forbidden = inlineForbiddenKeyIssues(wrapper);
    if (forbidden.length > 0) {
      throw new InlineProjectionCommitError(
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
        forbidden.map((issue) => issue.message).join("; ")
      );
    }
    if ("replaceSegment" in placement) {
      const definitionRevision = await this.commitInlineWrapper(
        {
          clientId,
          base,
          inlinePath: [placement.replaceSegment],
          authored: wrapper.workflow as InlineWrapperCommit["authored"],
          ...(commit.containingPresets
            ? { containingPresets: commit.containingPresets }
            : {}),
          expectedDefinitionRevision,
          expectedDescriptorRevision,
        },
        wrapper
      );
      return { base, segment: placement.replaceSegment, definitionRevision };
    }
    const before = await this.readLineageDefinition(base);
    if ("finalStep" in placement && before.definition.finalStep) {
      throw new InlineProjectionCommitError(
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
        "This workflow already has a final step"
      );
    }
    if (base.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) {
      const draftPath = WorkflowPaths.draftFilePath(
        this.requireWorkspaceRoot(),
        base.workflowKey
      );
      if (
        !sameWorkingFilePath(
          this.getInstanceForClient(clientId).getQueueState().workingFilePath,
          draftPath
        )
      ) {
        throw new Error(
          "This client's workflow no longer holds the draft the inline workflow belongs to"
        );
      }
    }
    // The mutation names the base, not the projection: the write is the
    // parent's own insert, so it takes the parent's ordinary route.
    const mutation: WorkflowDefinitionMutation = {
      address: base,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
    };
    const write = () =>
      "finalStep" in placement
        ? this.updateFinalStepInQueue(
            mutation,
            wrapper,
            undefined,
            clientId,
            commit.containingPresets
          )
        : this.insertWorkflowStepAfterIndex(
            mutation,
            placement.afterIndex,
            wrapper,
            clientId,
            undefined,
            commit.containingPresets
          ).then(() => undefined);
    try {
      if (!freshDraft) {
        if (base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
          await this.assertRunMutationPreconditions(
            base,
            expectedDefinitionRevision
          );
        } else {
          await this.assertDraftMutationPreconditions(
            base.workflowKey,
            expectedDefinitionRevision,
            expectedDescriptorRevision,
            clientId
          );
        }
      }
      await write();
    } catch (error) {
      if (base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
        this.findResidentInstanceForRun(
          base.workflowKey,
          base.runRef
        )?.expectDefinitionRevision(undefined);
      } else {
        this.getInstanceForClient(clientId).expectDefinitionRevision(undefined);
      }
      throw error;
    }
    const after = await this.readLineageDefinition(base);
    let segment: string = STEP_KEY_FORMAT.FINAL_STEP;
    if (!("finalStep" in placement)) {
      const known = new Set(
        (before.definition.steps ?? []).map((step) => step._runtime?.stepId)
      );
      const written = (after.definition.steps ?? []).find(
        (step) => !known.has(step._runtime?.stepId)
      );
      if (!written?._runtime?.stepId) {
        throw new Error(
          "The new inline workflow step was not found after the write"
        );
      }
      segment = written._runtime.stepId;
    }
    return { base, definitionRevision: after.definitionRevision, segment };
  }

  /**
   * Open an existing inline workflow step one level below `from`, which must
   * be this client's current address. Writes nothing; the client's view
   * address becomes the new frame's INLINE address.
   */
  async openInlineProjection(
    clientId: string,
    from: WorkflowViewAddress,
    segment: string,
    reply?: (message: unknown) => void
  ): Promise<
    Extract<
      WorkflowViewAddress,
      { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
    >
  > {
    return this.inlineProjectionService.open(clientId, from, segment, reply);
  }

  /**
   * Open a new, empty inline workflow the step editor is drafting. Writes
   * nothing, and works from an unaddressed new workflow (`from` null).
   */
  async openPendingInlineProjection(
    clientId: string,
    from: WorkflowViewAddress | null,
    pending: InlinePendingWrapper,
    reply?: (message: unknown) => void
  ): Promise<Extract<
    WorkflowViewAddress,
    { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
  > | null> {
    return this.inlineProjectionService.openPending(
      clientId,
      from,
      pending,
      reply
    );
  }

  // ── Inline workflow Test run (I4) ─────────────────────────────────────────

  /** Test lineage → the root lineage it tests, for the ones this process has seen. */
  private readonly knownTestLineages = new Map<WorkflowKey, WorkflowKey>();
  /** Last execution state seen per known test lineage, so only transitions push badges. */
  private readonly testLineageStates = new Map<WorkflowKey, ExecutionState>();
  /** What each client was last sent as badges: its view address and the badges' signature. */
  private readonly sentTestRunBadges = new Map<string, string>();
  /** The newest badge derivation started per client; an older one that finishes later is dropped. */
  private readonly testRunBadgeSequence = new Map<string, number>();
  /**
   * Drawn from one counter for every client, so a derivation that outlived its
   * client's disconnect can never match the sequence of a later client with
   * the same ID.
   */
  private lastTestRunBadgeSequence = 0;
  /** Clients owed a forced send that a newer derivation took over. */
  private readonly forcedTestRunBadgeClients = new Set<string>();
  /**
   * Lineages seen executing that are not test lineages. Held only while they
   * stay active, so the set is bounded by what is running, and each run start
   * reads its descriptor once.
   */
  private readonly activeNonTestLineages = new Set<WorkflowKey>();

  private inlineTestRunViewsDeps(): InlineTestRunViewsDeps {
    const workspaceRoot = this.requireWorkspaceRoot();
    return {
      tryReadDescriptor: (workflowKey) =>
        this.lineageRepository.tryReadDescriptor(workspaceRoot, workflowKey),
      getRunSummaries: (workflowKey) =>
        new OutputHistoryManager(workspaceRoot).getRunSummaries(workflowKey),
      holdsRunnerLock: async (workflowKey) =>
        isActiveLock(
          await readWorkflowLockInspection(workspaceRoot, workflowKey)
        ),
    };
  }

  /**
   * The launcher with the real host behind it. It reads the committed draft or
   * run (never a projection session) and builds instances the same way a
   * sub-workflow launch does, so the test's own children launch through the
   * shared sub-workflow launcher.
   */
  private createInlineTestRunLauncher(): InlineTestRunLauncher {
    const registry = this.workflowInstanceRegistry;
    const workspaceRoot = this.requireWorkspaceRoot();
    return new InlineTestRunLauncher({
      workspaceRoot,
      lineages: this.lineageRepository,
      readBase: (base) => this.readInlineTestRunBase(base),
      readRunNextSequence: async (address) =>
        (
          await new TimelineRecorder().readManifest(
            WorkflowPaths.manifestPath(
              workspaceRoot,
              address.workflowKey,
              address.runRef
            )
          )
        ).nextSequence,
      defaultWorktree: () => ConfigurationUtils.getDefaultWorktree(),
      createInstance: (options) =>
        registry.createLauncherOwnedInstance(options),
      releaseInstance: (instance) =>
        registry.releaseLauncherOwnedInstance(instance),
    });
  }

  /**
   * The draft or run a Test run is opened on: its definition and revision as
   * committed on disk, and the top-level parent's reference, trust and checkout
   * paths. A resident instance of that exact draft or run knows them as it
   * executes with them; otherwise the descriptor and the run's recorded launch
   * context do, as for any non-resident view.
   */
  private async readInlineTestRunBase(
    base: WorkflowLineageViewAddress
  ): Promise<InlineTestRunBase> {
    const { definition, definitionRevision } =
      await this.readLineageDefinition(base);
    const resident = [...this.workflowInstanceRegistry.getInstances().values()]
      .filter((instance) => !instance.isDisposed)
      .find((instance) =>
        sameViewAddress(base, lineageAddressOf(instance.getQueueState()))
      );
    const sources = await this.getLineageDefinitionSources(base, resident);
    const workspaceRoot = this.currentWorkspaceFolderPath;
    const launchContext = workspaceRoot
      ? await this.readAddressedLaunchContext(
          workspaceRoot,
          base,
          (await this.lineageRepository.tryReadDescriptor(
            workspaceRoot,
            base.workflowKey
          )) ?? {}
        )
      : undefined;
    return {
      definition,
      definitionRevision,
      parentDefinition: {
        ...(sources.sourceDefinitionPath
          ? { sourceDefinitionPath: sources.sourceDefinitionPath }
          : {}),
        ...(sources.workflowTrustSourcePath
          ? { trustIdentityPath: sources.workflowTrustSourcePath }
          : {}),
        ...(launchContext?.sourceCheckoutRoot
          ? { sourceCheckoutRoot: launchContext.sourceCheckoutRoot }
          : {}),
      },
    };
  }

  /**
   * Launch the Test run of the inline workflow `request.address` names, for the
   * client that pressed it. Always answers with the message to send back:
   * launched, refused (a typed reason), or needing the user's confirmation, in
   * which case the client asks and re-sends with the matching flag set.
   */
  async runInlineTest(
    clientId: string,
    request: RunInlineTestMessage
  ): Promise<InlineTestRunResultMessage> {
    const reply = {
      type: MESSAGE_TYPES.INLINE_TEST_RUN_RESULT,
      ...(request.requestId ? { requestId: request.requestId } : {}),
      address: request.address,
    } as const;
    try {
      // A stale message after Back, or another client's address, tests nothing.
      if (!sameViewAddress(this.getViewAddress(clientId), request.address)) {
        throw new InlineTestRunRefusedError(
          INLINE_TEST_RUN_REFUSAL_REASONS.FAILED,
          "This inline workflow is no longer the one open here. Open it again, then run the test."
        );
      }
      const handle = await this.createInlineTestRunLauncher().launch({
        address: request.address,
        expectedDefinitionRevision: request.expectedDefinitionRevision,
        acknowledgeParentOutputReads: request.acknowledgeParentOutputReads,
        confirmWorkspaceCheckout: (checkout) =>
          this.confirmTestRunWorkspaceCheckout(
            checkout,
            request.confirmWorkspaceCheckout === true
          ),
      });
      const rootKey = request.address.base.workflowKey;
      this.knownTestLineages.set(handle.workflowKey, rootKey);
      void this.publishInlineTestRunBadgesForRoot(rootKey);
      // Settling is also a transition the badge must follow, and the last one.
      const settled = () =>
        void this.retireTestLineageIfSettled(handle.workflowKey, rootKey);
      handle.done.then(settled, settled);
      return {
        ...reply,
        status: INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
        testRun: { workflowKey: handle.workflowKey, runRef: handle.runRef },
      };
    } catch (error) {
      if (error instanceof InlineTestRunNeedsConfirmationError) {
        return {
          ...reply,
          status: INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION,
          confirmation: error.confirmation,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        };
      }
      if (!(error instanceof InlineTestRunRefusedError)) {
        Log.warn(
          `[WorkflowOrchestrator] Test run failed to launch: ${getErrorMessage(error)}`
        );
      }
      return {
        ...reply,
        status: INLINE_TEST_RUN_RESULT_STATUSES.REFUSED,
        reason:
          error instanceof InlineTestRunRefusedError
            ? error.reason
            : INLINE_TEST_RUN_REFUSAL_REASONS.FAILED,
        error: getErrorMessage(error),
      };
    }
  }

  /**
   * The workspace-checkout question: already agreed in the request, else handed
   * back for the dashboard's own modal to ask. Never a native prompt: this runs
   * inside the router's serialized queue, where waiting on a person would hold
   * every client's messages.
   */
  private async confirmTestRunWorkspaceCheckout(
    checkout: { checkoutRoot: string; why: string },
    confirmedInRequest: boolean
  ): Promise<boolean> {
    if (confirmedInRequest) return true;
    throw new InlineTestRunNeedsConfirmationError(
      INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT,
      `This Test run would run in the workspace checkout (${checkout.checkoutRoot}) because ${checkout.why}. It can change files there.`
    );
  }

  /**
   * The copy of a workflow (or of the step's workflow file) as an inline
   * definition, for the parent `request.address` names (the client's open
   * view). Reads only: the webview stores the answer in its step editor draft.
   */
  async copyInlineDefinition(
    clientId: string,
    request: CopyInlineDefinitionMessage
  ): Promise<InlineDefinitionCopiedMessage> {
    return new InlineCopyService({
      workspaceRoot: () => this.currentWorkspaceFolderPath,
      getViewAddress: (id) => this.getViewAddress(id),
      getViewSourceDefinitionPath: (id) => this.getViewSourceDefinitionPath(id),
      namedRoots: () => this.platform.getNamedWorkspaceRoots(),
      trustedRoots: () => this.platform.getWorkspaceRoots(),
      // No feedback sink: a broken `originalFile` falls back without a toast.
      createParser: () => new PromptFileParser(this.platform),
    }).copy(clientId, request);
  }

  /**
   * What Save writes for the client's inline view: a standalone copy of the
   * sub-workflow it shows, never its parent (see {@link readInlineSaveCopy}).
   * Undefined when the client no longer views `address`.
   */
  async readInlineSaveCopy(
    clientId: string,
    address: InlineViewAddress
  ): Promise<InlineSaveCopy | undefined> {
    const stateRoot = this.requireWorkspaceRoot();
    return readInlineSaveCopy(
      {
        getViewAddress: (id) => this.getViewAddress(id),
        frames: (id) => this.inlineProjectionService.frames(id),
        readBase: async (base) =>
          expandStepPresetReferences(
            JSON.parse(
              await fs.promises.readFile(
                this.lineageDefinitionFilePath(base),
                "utf8"
              )
            ) as WorkingFile
          ),
        baseSourceDefinitionPath: (base) =>
          this.getLineageSourceDefinitionPath(base),
        readChildRun: (runAddress) =>
          ChildRunStore.readRunFileForDisplay(stateRoot, runAddress),
        childSourceDefinitionPath: async (runAddress) =>
          (await readRunLaunchContext(stateRoot, runAddress))
            ?.sourceDefinitionPath ?? null,
        fileSourceDefinitionPath: async (source) =>
          (await snapshotReferenceBase(source.sourcePath, source.checkouts))
            .sourceDefinitionPath ?? null,
        environment: () => ({ parser: new PromptFileParser(this.platform) }),
      },
      clientId,
      address
    );
  }

  /**
   * **Extract to file…** (I12) for one wrapper step of the client's view:
   * `preview` builds the file and its report; `commit` writes the new file
   * and replaces the wrapper's definition with its path through the step-save
   * write (the projection commit inside a projection). Never throws for a
   * refusal; the reply carries it.
   */
  async extractInlineDefinition(
    clientId: string,
    request: ExtractInlineDefinitionMessage
  ): Promise<InlineDefinitionExtractedMessage> {
    return new InlineExtractService({
      workspaceRoot: () => this.currentWorkspaceFolderPath,
      getViewAddress: (id) => this.getViewAddress(id),
      namedRoots: () => this.platform.getNamedWorkspaceRoots(),
      trustedRoots: () => this.platform.getWorkspaceRoots(),
      readWrapper: (id, address, target) =>
        this.readExtractWrapper(id, address, target),
      pendingExternalRoots: (identityPath, roots) => {
        const workspaceRoot = this.requireWorkspaceRoot();
        return ConfigurationUtils.getPendingWorkflowExternalFileRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
          ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
            workspaceRoot,
            identityPath
          ),
          roots
        );
      },
      unapprovedSecretGrants: async (workflow) => {
        try {
          // The check a child run's startup makes, reporting instead of asking.
          await preflightWorkflowSecrets(
            workflow,
            this.platform,
            this.requireWorkspaceRoot(),
            process.env,
            { failOnMissing: false }
          );
          return [];
        } catch (error) {
          if (error instanceof UnapprovedSecretGrantsError) {
            return [...error.secretNames];
          }
          throw error;
        }
      },
      prepareMutation: (id, mutation) =>
        this.prepareDefinitionMutation(mutation, id),
      replaceWrapper: async (id, mutation, target, reference) => {
        if (target.phase === FINAL_STEP_PHASES.QUEUE) {
          await this.updatePromptInQueue(
            mutation,
            target.index,
            reference,
            { type: STEP_TYPES.WORKFLOW },
            undefined,
            undefined,
            id
          );
        } else {
          await this.updateFinalStepInQueue(
            mutation,
            { type: STEP_TYPES.WORKFLOW, workflow: reference },
            undefined,
            id
          );
        }
        // A file step has no copy source (I6).
        await this.recordInlineCopySource(id, mutation.address, target, {
          action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR,
        });
      },
    }).extract(clientId, request);
  }

  /**
   * The inline wrapper `target` names in the definition `address` shows, with
   * what it inherits: a top-level step of the addressed draft or run, or a
   * step of the client's innermost projection frame (whose stack supplies the
   * enclosing inline levels). The top-level working root is read with its
   * definition anchor, so a definition changed outside ctrlyoke is flagged.
   */
  private async readExtractWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    target: InlineWrapperTarget
  ): Promise<InlineExtractWrapper | undefined> {
    let base: WorkflowLineageViewAddress;
    let container: PromptFile | undefined;
    let enclosing: AuthoredInlineWorkflowDefinition[] = [];
    if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      const frames = this.inlineProjectionService.frames(clientId);
      const top = frames.at(-1);
      if (
        !top?.base ||
        !top.committed ||
        !sameViewAddress(inlineFrameAddress(top), address)
      ) {
        return undefined;
      }
      base = top.base;
      container =
        this.inlineProjectionService.projectedDefinition(clientId)?.definition;
      enclosing = frames.map((frame) => frame.session.authoredBase);
    } else {
      base = address;
    }
    const verified = await verifyRunDefinitionFile(
      this.lineageDefinitionFilePath(base)
    );
    if (!verified) return undefined;
    const workingRoot = expandStepPresetReferences(verified.workingFile);
    container ??= workingRoot;
    const step =
      target.phase === FINAL_STEP_PHASES.QUEUE
        ? container.steps?.[target.index]
        : container.finalStep;
    if (
      !step ||
      !isSubWorkflowStep(step) ||
      typeof step.workflow !== "object" ||
      step.workflow === null
    ) {
      return undefined;
    }
    return {
      definition: step.workflow,
      ...(step.name ? { name: step.name } : {}),
      parent: {
        workingRoot,
        enclosing,
        sourceDefinitionPath: await this.getViewSourceDefinitionPath(clientId),
      },
      parentUntrusted: isUntrustedRunDefinition(verified.verdict),
    };
  }

  private inlineCopyProvenanceServiceInstance?: InlineCopyProvenanceService;
  private get inlineCopyProvenance(): InlineCopyProvenanceService {
    return (this.inlineCopyProvenanceServiceInstance ??=
      new InlineCopyProvenanceService(
        {
          workspaceRoot: () => this.currentWorkspaceFolderPath,
          getViewAddress: (id) => this.getViewAddress(id),
          getViewSourceDefinitionPath: (id) =>
            this.getViewSourceDefinitionPath(id),
          namedRoots: () => this.platform.getNamedWorkspaceRoots(),
          trustedRoots: () => this.platform.getWorkspaceRoots(),
          resolveWrapper: (clientId, address, target) =>
            this.resolveInlineWrapper(clientId, address, target),
          snapshotQueue: (clientId, address) =>
            this.snapshotInlineQueue(clientId, address),
          resolveNewWrapper: (clientId, address, known) =>
            this.resolveNewInlineWrapper(clientId, address, known),
        },
        this.lineageRepository
      ));
  }

  /**
   * Record what a committed step save said about the copy source of the inline
   * workflow it wrote (I6). `address` is the save's mutation address, else the
   * client's view. Called after the write succeeded; never throws.
   */
  async recordInlineCopySource(
    clientId: string,
    address: WorkflowViewAddress | null | undefined,
    target: InlineWrapperTarget,
    change: InlineCopyProvenanceChange | undefined
  ): Promise<void> {
    await this.inlineCopyProvenance.applySaved(
      clientId,
      address ?? this.getViewAddress(clientId),
      target,
      change
    );
  }

  /**
   * Run `write`, which appends or inserts one new step, and record the copy
   * source its inline workflow came from under the step's new key (I6). The
   * record follows the write and never throws; `address` is the mutation's,
   * else the client's view.
   */
  async recordInlineCopySourceOfNewStep<T>(
    clientId: string,
    address: WorkflowViewAddress | null | undefined,
    change: InlineCopyProvenanceChange | undefined,
    write: () => Promise<T>
  ): Promise<T> {
    return this.inlineCopyProvenance.recordNewStep(
      clientId,
      address ?? this.getViewAddress(clientId),
      change,
      write
    );
  }

  /** Where the inline workflow of one wrapper step was copied from, and whether that still exists. */
  async loadInlineCopySource(
    clientId: string,
    request: LoadInlineCopySourceMessage
  ): Promise<InlineCopySourceLoadedMessage> {
    return this.inlineCopyProvenance.load(clientId, request);
  }

  /**
   * The queue of the definition `address` shows, with the step key (I10) each
   * step has in it: a top-level step is keyed by its carried `stepId`, a step
   * inside a projection by the frame's inline path plus its positional key
   * (the projection queue's own ids are run-local, so they never name one).
   */
  private async readInlineWrapperScope(
    clientId: string,
    address: WorkflowViewAddress
  ): Promise<InlineWrapperScope | undefined> {
    if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      const projected =
        this.inlineProjectionService.projectedDefinition(clientId);
      const frame = projected?.frame;
      if (
        !projected ||
        !frame?.base ||
        !frame.committed ||
        !sameViewAddress(inlineFrameAddress(frame), address)
      ) {
        return undefined;
      }
      const steps = projected.definition.steps ?? [];
      return {
        definition: projected.definition,
        parentPath: frame.inlinePath,
        workflowKey: frame.base.workflowKey,
        stepKeys: positionalStepIds(
          steps.length,
          projected.definition.parallelGroups
        ),
        isProjection: true,
      };
    }
    const { definition } = await this.readLineageDefinition(address);
    return {
      definition,
      parentPath: [],
      workflowKey: address.workflowKey,
      stepKeys: (definition.steps ?? []).map((step) => step._runtime?.stepId),
      isProjection: false,
    };
  }

  private inlineWrapperIdentity(
    scope: InlineWrapperScope,
    step: WorkflowStep | undefined,
    segment: string | undefined
  ): InlineWrapperIdentity | undefined {
    if (!step || !segment) return undefined;
    return {
      workflowKey: scope.workflowKey,
      pathKey: inlinePathKey([...scope.parentPath, segment]),
      isInline:
        isSubWorkflowStep(step) &&
        typeof step.workflow === "object" &&
        step.workflow !== null,
    };
  }

  /** The wrapper step `target` names under `address`, keyed as I10 keys it. */
  private async resolveInlineWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    target: InlineWrapperTarget
  ): Promise<InlineWrapperIdentity | undefined> {
    const scope = await this.readInlineWrapperScope(clientId, address);
    if (!scope) return undefined;
    if (target.phase === FINAL_STEP_PHASES.QUEUE) {
      return this.inlineWrapperIdentity(
        scope,
        scope.definition.steps?.[target.index],
        scope.stepKeys[target.index]
      );
    }
    return this.inlineWrapperIdentity(
      scope,
      scope.definition.finalStep,
      STEP_KEY_FORMAT.FINAL_STEP
    );
  }

  /** The queue of `address` as it stands now, to tell a step added after this apart. */
  private async snapshotInlineQueue(
    clientId: string,
    address: WorkflowViewAddress
  ): Promise<QueueSnapshot | undefined> {
    const scope = await this.readInlineWrapperScope(clientId, address);
    return scope && queueSnapshot(scope);
  }

  /**
   * The queue the new step landed in: `address`'s. A Run on an idle draft
   * promotes it, so the draft file is gone and the step is in the lineage's
   * new latest run (same `workflowKey`, same step ids).
   */
  private async readNewStepScope(
    clientId: string,
    address: WorkflowViewAddress
  ): Promise<InlineWrapperScope | undefined> {
    try {
      return await this.readInlineWrapperScope(clientId, address);
    } catch (error) {
      if (
        address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.DRAFT ||
        !hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)
      ) {
        throw error;
      }
    }
    const descriptor = await this.lineageRepository.readDescriptor(
      this.requireWorkspaceRoot(),
      address.workflowKey
    );
    if (!descriptor.latestRunRef) return undefined;
    return this.readInlineWrapperScope(clientId, {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      workflowKey: address.workflowKey,
      runRef: descriptor.latestRunRef,
    });
  }

  /**
   * The one queue step of `address` that the write added. A lineage queue's
   * steps are told apart by `stepId`. An inline projection re-keys its ids by
   * position after every commit, so a step inserted mid-queue (Queue Next)
   * is found by where its content sits in the queue instead. Undefined
   * unless exactly one step is new, which is also how a refused append
   * (nothing added) records nothing.
   */
  private async resolveNewInlineWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    known: QueueSnapshot
  ): Promise<InlineWrapperIdentity | undefined> {
    const scope = await this.readNewStepScope(clientId, address);
    if (!scope) return undefined;
    const steps = scope.definition.steps ?? [];
    let added: number | undefined;
    if (scope.isProjection) {
      added = insertedStepIndex(
        known.stepContents,
        queueSnapshot(scope).stepContents
      );
    } else {
      const indexes = steps.flatMap((step, index) => {
        const stepId = step._runtime?.stepId;
        return stepId && !known.stepIds.has(stepId) ? [index] : [];
      });
      added = indexes.length === 1 ? indexes[0] : undefined;
    }
    if (added === undefined) return undefined;
    return this.inlineWrapperIdentity(
      scope,
      steps[added],
      scope.stepKeys[added]
    );
  }

  /** The Test runs of one inline path, for the projection's run panel. */
  async loadInlineTestRuns(
    request: LoadInlineTestRunsMessage
  ): Promise<InlineTestRunsLoadedMessage> {
    const listed = await listInlineTestRuns(
      this.inlineTestRunViewsDeps(),
      request.address
    );
    // A settled test has no more transitions to follow, so listing it does not
    // start tracking it; a live one (or one this process executes) is tracked.
    const executionRunRef = listed.workflowKey
      ? this.findExecutionRunRef(listed.workflowKey)
      : undefined;
    if (
      listed.workflowKey &&
      (executionRunRef ||
        (listed.runs[0] &&
          ACTIVE_EXECUTION_STATES.has(listed.runs[0].summary.executionState)))
    ) {
      this.knownTestLineages.set(
        listed.workflowKey,
        request.address.base.workflowKey
      );
    }
    return {
      type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
      requestId: request.requestId,
      address: request.address,
      ...(listed.workflowKey
        ? {
            workflowKey: listed.workflowKey,
            descriptorRevision: listed.descriptorRevision,
            executionRunRef,
          }
        : {}),
      runs: listed.runs,
    };
  }

  /**
   * Send `clientId` the wrapper rows of its viewed definition that have a live
   * or paused Test run at or below them. `force` re-sends an unchanged list
   * (the client just navigated and its previous badges no longer apply).
   */
  async publishInlineTestRunBadges(
    clientId: string,
    force = false
  ): Promise<void> {
    const address = this.getViewAddress(clientId);
    const sink = this.viewMessageSinks.get(clientId);
    if (!address || !sink || !this.currentWorkspaceFolderPath) return;
    // The derivation is async, so two calls can finish out of order. Only the
    // newest one may send or record a signature. A forced call it supersedes
    // hands its force on, or a navigation's re-send could be lost to an
    // unchanged signature.
    const sequence = ++this.lastTestRunBadgeSequence;
    this.testRunBadgeSequence.set(clientId, sequence);
    if (force) this.forcedTestRunBadgeClients.add(clientId);
    const badges = await deriveInlineTestRunBadges(
      this.inlineTestRunViewsDeps(),
      address
    );
    if (this.testRunBadgeSequence.get(clientId) !== sequence) return;
    const forced = this.forcedTestRunBadgeClients.delete(clientId);
    for (const badge of badges) {
      for (const run of badge.testRuns) {
        this.knownTestLineages.set(
          run.workflowKey,
          (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
            ? address.base
            : address
          ).workflowKey
        );
      }
    }
    const signature = `${JSON.stringify(address)}|${inlineTestRunBadgesSignature(badges)}`;
    if (!forced && this.sentTestRunBadges.get(clientId) === signature) return;
    this.sentTestRunBadges.set(clientId, signature);
    sink({
      type: MESSAGE_TYPES.INLINE_TEST_RUN_BADGES,
      address,
      badges,
    });
  }

  /** {@link publishInlineTestRunBadges} for every client viewing `rootKey` or an inline workflow of it. */
  private async publishInlineTestRunBadgesForRoot(
    rootKey: WorkflowKey
  ): Promise<void> {
    const viewers = [...this.viewAddressRegistry.entries()]
      .filter(
        ([, address]) =>
          address !== null &&
          (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
            ? address.base.workflowKey
            : address.workflowKey) === rootKey
      )
      .map(([clientId]) => clientId);
    await Promise.all(
      viewers.map((clientId) =>
        this.publishInlineTestRunBadges(clientId).catch((error: unknown) =>
          Log.debug(
            `[WorkflowOrchestrator] Test run badges for ${clientId} not published: ${getErrorMessage(error)}`
          )
        )
      )
    );
  }

  /** A test lineage's execution state changed: its root's viewers see the badge follow. */
  private observeTestRunState(summary: WorkflowSummary): void {
    const key = summary.workflowKey;
    if (!key) return;
    const root = this.knownTestLineages.get(key);
    if (!root) {
      this.adoptTestLineageIfExecuting(key, summary.executionState);
      return;
    }
    if (this.testLineageStates.get(key) === summary.executionState) return;
    this.testLineageStates.set(key, summary.executionState);
    if (
      ACTIVE_EXECUTION_STATES.has(summary.executionState) ||
      summary.executionState === EXECUTION_STATES.IDLE
    ) {
      void this.publishInlineTestRunBadgesForRoot(root);
      return;
    }
    void this.retireTestLineageIfSettled(key, root);
  }

  /**
   * An untracked lineage started executing: if it is a test lineage (one
   * retired after it settled and then continued from its own run panel, or one
   * this process never launched), follow it again so its root's viewers see
   * the badge. Each run start costs one descriptor read.
   */
  private adoptTestLineageIfExecuting(
    key: WorkflowKey,
    state: ExecutionState
  ): void {
    if (!ACTIVE_EXECUTION_STATES.has(state)) {
      this.activeNonTestLineages.delete(key);
      return;
    }
    if (this.activeNonTestLineages.has(key)) return;
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) return;
    // Marked before the read so further updates of the same run wait for it.
    // The read runs inside the chain: activity observation must never throw.
    this.activeNonTestLineages.add(key);
    void Promise.resolve()
      .then(() => this.lineageRepository.tryReadDescriptor(workspaceRoot, key))
      .then((descriptor) => {
        const rootKey = descriptor?.testRunOf?.workflowKey;
        if (!rootKey) return;
        this.activeNonTestLineages.delete(key);
        this.knownTestLineages.set(key, rootKey);
        this.testLineageStates.set(key, state);
        return this.publishInlineTestRunBadgesForRoot(rootKey);
      })
      .catch((error: unknown) =>
        Log.debug(
          `[WorkflowOrchestrator] Lineage ${key} not checked for a Test run: ${getErrorMessage(error)}`
        )
      );
  }

  /**
   * Push the badges one last time for a test lineage that stopped, then stop
   * tracking it unless it is live again (a relaunch re-registers itself).
   */
  private async retireTestLineageIfSettled(
    key: WorkflowKey,
    root: WorkflowKey
  ): Promise<void> {
    try {
      await this.publishInlineTestRunBadgesForRoot(root);
      const liveness = await readTestRunLiveness(
        this.inlineTestRunViewsDeps(),
        key
      );
      if (liveness?.live) return;
    } catch (error) {
      Log.debug(
        `[WorkflowOrchestrator] Test lineage ${key} kept after a failed settle check: ${getErrorMessage(error)}`
      );
      return;
    }
    this.knownTestLineages.delete(key);
    this.testLineageStates.delete(key);
  }

  /** A trashed lineage is no test (or tested parent) to follow any more. */
  private forgetTestLineage(workflowKey: WorkflowKey): void {
    this.knownTestLineages.delete(workflowKey);
    this.testLineageStates.delete(workflowKey);
    for (const [testKey, root] of [...this.knownTestLineages]) {
      if (root !== workflowKey) continue;
      this.knownTestLineages.delete(testKey);
      this.testLineageStates.delete(testKey);
    }
  }

  /**
   * Pop this client's projection frames to `toDepth` (0 returns to the base).
   * The client's new `INLINE_PROJECTION_VIEW` goes to `reply` when given.
   */
  async closeInlineProjection(
    clientId: string,
    toDepth: number,
    reply?: (message: unknown) => void
  ): Promise<WorkflowViewAddress | null> {
    return this.inlineProjectionService.close(clientId, toDepth, reply);
  }

  /** Settle every queued inline commit and re-resolution (tests). */
  async whenInlineProjectionsIdle(): Promise<void> {
    await this.inlineProjectionServiceInstance?.whenIdle();
  }

  /**
   * Keep a run-mode client's view of a child run current when another process
   * executes it (a child has no `runner.json`, so nothing else would tell this
   * one). A child this process runs is bound live and needs no watch. The watch
   * ends itself once the client no longer shows that run.
   */
  private watchShownChildRun(
    clientId: string,
    runAddress: ChildRunAddress
  ): void {
    const coordinator = this.externalRunWatchCoordinator;
    if (this.workflowInstanceRegistry.findInstanceForRunAddress(runAddress)) {
      coordinator.unwatchShownChildRun(clientId);
      return;
    }
    coordinator.watchShownChildRun(
      clientId,
      WorkflowPaths.runAddressDir(this.requireWorkspaceRoot(), runAddress),
      () => {
        const shown = this.inlineProjectionService.shownRunAddress(clientId);
        const address = this.getViewAddress(clientId);
        if (
          !shown ||
          !WorkflowPaths.isSameRunAddress(shown, runAddress) ||
          address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ) {
          coordinator.unwatchShownChildRun(clientId);
          return;
        }
        void Promise.resolve()
          .then(() =>
            this.runViewPublisher.loadShownRunViewForClient(
              address,
              runAddress,
              this.requireViewSink(clientId),
              clientId
            )
          )
          .catch((error: unknown) => {
            Log.warn(
              `[WorkflowOrchestrator] refreshing the shown child run for client=${clientId.slice(0, 12)} failed: ${getErrorMessage(error)}`
            );
          });
      }
    );
  }

  /** The client's send channel, or a clear error when it has none. */
  private requireViewSink(clientId: string): (message: unknown) => void {
    const sink = this.viewMessageSinks.get(clientId);
    if (!sink) throw new Error(`Client ${clientId} has no message channel`);
    return sink;
  }

  /**
   * Navigate to an INLINE address, or to a child run's directory address
   * (converted here: only the host can resolve a level-1 segment against the
   * root run's definition). Closes the client's stack, shows the address's base
   * when the client is not already on it, and restores the chain; the frames'
   * modes are computed from disk as they open.
   */
  async openInlineAddress(
    clientId: string,
    request: {
      address?: Extract<
        WorkflowViewAddress,
        { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
      >;
      child?: ChildRunAddress;
    },
    reply?: (message: unknown) => void
  ): Promise<void> {
    if ((request.address === undefined) === (request.child === undefined)) {
      throw new Error(
        "Opening an inline address needs exactly one of an address or a child run"
      );
    }
    const address =
      request.address ??
      (await inlineAddressOfChildRun(
        this.requireWorkspaceRoot(),
        request.child!
      ));
    if (!address) {
      throw new Error("That child run no longer exists in its parent run");
    }
    const send = reply ?? this.requireViewSink(clientId);
    if (this.inlineProjectionService.hasFrames(clientId)) {
      await this.inlineProjectionService.close(clientId, 0, send);
    }
    if (!sameViewAddress(this.getViewAddress(clientId), address.base)) {
      await this.loadRunViewForClient(address.base, send, clientId);
    }
    if (
      !(await this.inlineProjectionService.restoreChain(
        clientId,
        address,
        send
      ))
    ) {
      throw new Error(
        "That inline workflow can no longer be opened: its step is gone or has not run"
      );
    }
  }

  /**
   * "Edit in a new run" (design §2.6): reopen the inline path an address names
   * editable in an unstarted run of the same lineage. The newest unstarted run
   * is reused only when the wrapper there holds what is on screen, otherwise
   * a new run is seeded from the viewed one. A path through a file-backed step
   * opens the levels above it and selects the step instead. Refused while the
   * lineage executes, like any new run.
   */
  async editInlineInNewRun(
    clientId: string,
    address: Extract<
      WorkflowViewAddress,
      { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
    >,
    reply?: (message: unknown) => void
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const plan = await planEditInNewRun(
      {
        isLineageExecuting: (key) => this.isLineageExecuting(key),
        // The run file read boundary: the new run is planned from the
        // expanded steps, as the projection reads them.
        readRunFile: async (runAddress) =>
          expandStepPresetReferences(
            JSON.parse(
              await fs.promises.readFile(
                WorkflowPaths.runStatePath(workspaceRoot, runAddress),
                "utf8"
              )
            ) as PromptFile
          ),
        listRunSummaries: (key) =>
          new OutputHistoryManager(workspaceRoot).getRunSummaries(key),
      },
      address
    );
    const base = address.base;
    if (base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return;
    let runRef = plan.reuseRunRef;
    if (!runRef) {
      ({ runRef } = await this.prepareNewRun(
        { workflowKey: base.workflowKey, runRef: base.runRef },
        clientId
      ));
    }
    const targetBase = {
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    } as const;
    const inlineAddress = {
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: targetBase,
      inlinePath: plan.inlinePath,
    } as const;
    const openedAddress: WorkflowViewAddress =
      plan.inlinePath.length === 0 ? targetBase : inlineAddress;
    if (plan.inlinePath.length === 0) {
      // Nothing to project: land on the new run's own view.
      const send = reply ?? this.requireViewSink(clientId);
      if (this.inlineProjectionService.hasFrames(clientId)) {
        await this.inlineProjectionService.close(clientId, 0, send);
      }
      if (!sameViewAddress(this.getViewAddress(clientId), targetBase)) {
        await this.loadRunViewForClient(targetBase, send, clientId);
      }
    } else {
      await this.openInlineAddress(clientId, { address: inlineAddress }, reply);
    }
    if (plan.selectStepIndex !== undefined) {
      (reply ?? this.requireViewSink(clientId))({
        type: MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT,
        index: plan.selectStepIndex,
        // The view the index belongs to: the client drops the message if it is
        // not showing it (its RUN_VIEW_LOADED was superseded or dropped).
        viewAddress: openedAddress,
      });
    }
  }

  /** The mode of the client's innermost inline frame; undefined while it has none. */
  inlineProjectionTopFrameMode(clientId: string): InlineFrameMode | undefined {
    return this.inlineProjectionService.topFrameMode(clientId);
  }

  /**
   * The run the client is shown when it is not its lineage's own run: its
   * run-mode frame's child run. Undefined for a client showing a draft, a
   * top-level run or a definition.
   */
  getShownChildRunAddress(clientId: string): ChildRunAddress | undefined {
    return this.inlineProjectionService.shownRunAddress(clientId);
  }

  /**
   * Whether a changes-dialog message (`workflowKey`, `runRef` and optional
   * `child`, directly or under `run`) names the run the client's run-mode
   * frame shows, or a run beneath it. A message naming the root, a sibling or
   * a malformed path is not served there.
   */
  namesShownChildRun(clientId: string, message: unknown): boolean {
    const shown = this.getShownChildRunAddress(clientId);
    if (!shown) return false;
    const named = changesMessageRunAddress(message);
    return (
      named !== undefined && WorkflowPaths.isRunAddressWithin(named, shown)
    );
  }

  /**
   * Whether the client views a child run and is bound to that child's live
   * instance, the one case where a headless approval, steer or interrupt
   * reaches the child rather than the root run.
   */
  isBoundToLiveChildRun(clientId: string): boolean {
    const shown = this.getShownChildRunAddress(clientId);
    if (!shown) return false;
    const live = this.workflowInstanceRegistry.findInstanceForRunAddress(shown);
    return live !== undefined && live === this.getBoundInstance(clientId);
  }

  /**
   * Whether a direct continue of the child the client's run-mode frame shows
   * is still preparing. Its Stop is then latched rather than routed to a live
   * instance, so the router admits that one message (not the other live
   * controls, which would reach the bound parent).
   */
  isDirectContinuePreparing(clientId: string): boolean {
    const shown = this.getShownChildRunAddress(clientId);
    return (
      shown !== undefined &&
      this.preparingDirectContinues.has(describeRunAddress(shown))
    );
  }

  /**
   * Stop the live sub-workflow run the client's run-mode frame shows (design
   * §2.4). `address` must be that frame's own address, so a stop built before
   * Back cannot reach a run the client no longer shows, and the client must be
   * bound to the live child: a child this process does not run has nothing to
   * stop here. The stop goes through the tree's root instance with the child
   * path relative to it, so the child (and what it runs) stops and its parent
   * keeps going.
   */
  async stopShownChildRun(
    clientId: string,
    address: Extract<WorkflowViewAddress, { kind: "inline" }>
  ): Promise<void> {
    const shown = this.getShownChildRunAddress(clientId);
    const top = this.inlineProjectionService.topFrame(clientId);
    const topAddress = top ? inlineFrameAddress(top) : null;
    if (!shown || !topAddress || !sameViewAddress(topAddress, address)) {
      throw new Error("This sub-workflow run is no longer on screen");
    }
    const preparing = this.preparingDirectContinues.get(
      describeRunAddress(shown)
    );
    if (preparing) {
      preparing.stopRequested = true;
      return;
    }
    if (!this.isBoundToLiveChildRun(clientId)) {
      throw new Error("This sub-workflow run is not running in this window");
    }
    const root = this.workflowInstanceRegistry.findInstanceForRunAddress({
      workflowKey: shown.workflowKey,
      runRef: shown.runRef,
    });
    // A child continued directly has no executing root to route through;
    // the tree lock host it runs under stops it (design §7.2).
    const stopped =
      (root && (await root.stopChild(shown.child))) ||
      (await this.workflowInstanceRegistry.runTreeLockHosts.stopChild(
        this.currentWorkspaceFolderPath ?? "",
        shown
      ));
    if (!stopped) {
      throw new Error("This sub-workflow run is no longer running");
    }
  }

  /**
   * Whether the client's innermost frame shows a joined child run (design
   * §8.3). The router's run-mode gate then admits that frame's definition edits,
   * composer and Continue, which act on the child, never the bound parent.
   */
  showsJoinedChildRun(clientId: string): boolean {
    return (
      this.inlineProjectionService.shownJoinedRunAddress(clientId) !== undefined
    );
  }

  /**
   * Continue the joined child run the client's run-mode frame shows, directly
   * under its root's tree lock (design §7.2). `address` must be that frame's
   * own address. Refused while the root run executes (Q6). Resolves once the
   * child's execution has started; it runs on in the background.
   */
  async continueShownChildRun(
    clientId: string,
    address: InlineViewAddress,
    expectedDefinitionRevision: number
  ): Promise<void> {
    const child = this.requireShownJoinedChildRun(clientId, address);
    await this.validateDirectChildContinue(
      child,
      RUN_CONTINUATION_ACTIONS.CONTINUE
    );
    const root: WorkflowLineageViewAddress = {
      workflowKey: child.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: child.runRef,
    };
    await this.startDirectChildContinue(
      child,
      this.reconcileExpectedRevisions(
        root,
        clientId,
        expectedDefinitionRevision,
        0
      ).expectedDefinitionRevision
    );
  }

  /** The joined child run the client's innermost frame, at `address`, shows. */
  private requireShownJoinedChildRun(
    clientId: string,
    address: WorkflowViewAddress
  ): ChildRunAddress {
    const shown = this.inlineProjectionService.shownJoinedRunAddress(clientId);
    const top = this.inlineProjectionService.topFrame(clientId);
    const topAddress = top ? inlineFrameAddress(top) : null;
    if (!shown || !topAddress || !sameViewAddress(topAddress, address)) {
      throw new Error("This sub-workflow run is no longer on screen");
    }
    return shown;
  }

  /**
   * The checks a direct continue of `child` must pass before anything is
   * written for it: a trusted joined child, a root that is not executing
   * (Q6) and no other sub-workflow of the tree running (Q7).
   */
  private async validateDirectChildContinue(
    child: ChildRunAddress,
    action: RunContinuationAction
  ): Promise<void> {
    const stateRoot = this.requireWorkspaceRoot();
    // A direct continue this process just stopped leaves its tree lease once
    // its execution settles; wait for that rather than read our own lock as
    // an untracked owner. One still running is left to the refusal below.
    const settling = this.directChildContinues.get(describeRunAddress(child));
    const live = this.workflowInstanceRegistry.findInstanceForRunAddress(child);
    if (
      settling &&
      !(live && IN_FLIGHT_EXECUTION_STATES.has(live.getQueueState().status))
    ) {
      await settling;
    }
    const direct = directContinuationOf(child);
    assertChildRunContinuable(
      await ChildRunStore.readJoined(stateRoot, direct)
    );
    await RunContinuationService.validateContinuationTarget(
      stateRoot,
      direct,
      this.lineageRepository,
      action,
      false,
      this.runnerHostIdentity
    );
  }

  /**
   * Run `child` directly on a launcher-owned instance (design §7.2): the
   * instance enters the root's tree lock, refusing while the root executes,
   * and leaves it when the execution settles. Resolves once the run is
   * prepared (then every client showing the child re-binds to its live
   * instance, so its output and Stop reach it) or rejects when it could not
   * start; a later failure is the run's own and is only logged.
   */
  protected async republishContinuedChild(
    child: ChildRunAddress
  ): Promise<void> {
    await this.inlineProjectionService.republishShownRun(child);
  }

  protected continueDirectChildInstance(
    instance: WorkflowInstance,
    child: ChildRunAddress,
    revision: number,
    onPrepared: () => Promise<void>
  ): Promise<void> {
    return instance.continueChildRunDirectly(child, revision, onPrepared);
  }

  private async startDirectChildContinue(
    child: ChildRunAddress,
    expectedDefinitionRevision: number
  ): Promise<void> {
    const registry = this.workflowInstanceRegistry;
    const instance = registry.createDirectChildContinueInstance();
    const key = describeRunAddress(child);
    const latch = { stopRequested: false };
    // As with the settle entry below, only the continue that got there first
    // owns the latch; a refused second one must not replace or clear it.
    const ownsLatch = !this.preparingDirectContinues.has(key);
    if (ownsLatch) this.preparingDirectContinues.set(key, latch);
    const clearLatch = () => {
      if (this.preparingDirectContinues.get(key) === latch) {
        this.preparingDirectContinues.delete(key);
      }
    };
    let markPrepared!: () => void;
    const prepared = new Promise<void>((resolve) => {
      markPrepared = resolve;
    });
    const run = this.continueDirectChildInstance(
      instance,
      directContinuationOf(child),
      expectedDefinitionRevision,
      async () => {
        // A stop that arrived while the child was preparing ends it here,
        // before the continuation rewinds anything or runs a step.
        if (latch.stopRequested) throw new DirectContinueStoppedError();
        markPrepared();
        // Bind every client showing the child to its live instance as soon
        // as it has one, so its output and Stop reach it.
        try {
          await this.republishContinuedChild(child);
        } catch (error) {
          // Preparation was already reported to the caller. Keep the run going
          // and report the failed view refresh rather than losing the error.
          Log.warn(
            `[WorkflowOrchestrator] Could not republish continued child: ${getErrorMessage(error)}`
          );
        } finally {
          clearLatch();
        }
        // The callback still precedes execution. Aborting here also avoids
        // waiting for this run to settle from inside its own preparation.
        if (latch.stopRequested) throw new DirectContinueStoppedError();
      }
    );
    let started = false;
    const settled: Promise<void> = run
      .catch((error: unknown) => {
        if (started && !(error instanceof DirectContinueStoppedError)) {
          Log.warn(
            `[WorkflowOrchestrator] direct continue of ${child.workflowKey}/${child.runRef} ended with an error: ${getErrorMessage(error)}`
          );
        }
      })
      .finally(() => {
        clearLatch();
        registry.releaseLauncherOwnedInstance(instance);
        if (this.directChildContinues.get(key) === settled) {
          this.directChildContinues.delete(key);
        }
      });
    // Only the continue that holds the tree owns the entry: a second one,
    // refused by the tree lock, must neither replace the first's nor delete it.
    if (!this.directChildContinues.has(key)) {
      this.directChildContinues.set(key, settled);
    }
    try {
      await Promise.race([prepared, run]);
    } catch (error) {
      if (error instanceof DirectContinueStoppedError) return;
      throw error;
    }
    started = true;
    this.directChildContinues.set(key, settled);
  }

  /**
   * The composer's Run in a joined child's run-mode frame (design §7.2):
   * append the step to the child, then continue it directly. Refused before
   * anything is written while the root executes (Q6). A child this process is
   * already running just takes the step, as a running top-level run does.
   */
  private async appendAndContinueShownChildRun(
    clientId: string,
    mutation: WorkflowDefinitionMutation,
    append: (queue: PromptQueue) => Promise<void>
  ): Promise<void> {
    const child = this.requireShownJoinedChildRun(clientId, mutation.address);
    const live = this.workflowInstanceRegistry.findInstanceForRunAddress(child);
    const running =
      live !== undefined &&
      IN_FLIGHT_EXECUTION_STATES.has(live.getQueueState().status);
    if (!running) {
      await this.validateDirectChildContinue(
        child,
        RUN_CONTINUATION_ACTIONS.APPEND
      );
    }
    await this.inlineProjectionService.applyEdit(clientId, mutation, append);
    if (running) return;
    const revision =
      this.inlineProjectionService.topFrame(clientId)?.session.baseRevision;
    if (revision === undefined) {
      throw new Error("This sub-workflow run is no longer on screen");
    }
    await this.startDirectChildContinue(child, revision);
  }

  hasInlineProjectionFrames(clientId: string): boolean {
    return this.inlineProjectionService.hasFrames(clientId);
  }

  /**
   * The client is switching to another workflow: leave any inline projection
   * it has open, without reloading the projection's parent first. Run views
   * do the same in {@link loadRunViewForClient}.
   */
  leaveInlineProjectionForSwitch(
    clientId: string,
    send: (message: unknown) => void
  ): void {
    this.inlineProjectionService.leaveForSwitch(clientId, send);
  }

  /**
   * Workflow settings use the same addressed revision and resident-owner
   * routing as every other definition mutation. Keeping this entry point as a
   * delegate preserves the UI-facing API without maintaining a second lock
   * policy that can drift from `prepareDefinitionMutation`.
   */
  async prepareWorkflowPropertiesMutation(
    mutation: WorkflowDefinitionMutation | undefined,
    clientId: string
  ): Promise<void> {
    await this.prepareDefinitionMutation(mutation, clientId);
  }

  /**
   * Finds an already-loaded `WorkflowInstance` bound to this exact run,
   * regardless of which client owns it. A client merely viewing a run (via
   * `loadRunViewForClient`) never binds an instance, so `getInstanceForClient`
   * cannot be used for this lookup — only an instance that actually loaded
   * this run's working file (executing, paused, or otherwise still resident)
   * qualifies.
   */
  private findResidentInstanceForRun(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): WorkflowInstance | undefined {
    return this.runLifecycleService.findResidentInstanceForRun(
      workflowKey,
      runRef
    ) as WorkflowInstance | undefined;
  }

  private requireWorkspaceRoot(): string {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) {
      throw new Error("No workspace folder is open");
    }
    return workspaceRoot;
  }

  /**
   * Dual-path resolver for a run-addressed dashboard mutation: reuse an
   * already-loaded live instance for this exact run if one exists (its own
   * dashboardSink push covers its owning client), otherwise apply a static,
   * descriptor+revision-locked `WorkingFileManager.*AtRun` write directly to
   * disk. Either way, every other client currently viewing this run is
   * refreshed afterward — mirroring the existing `setStartPositionAtRun`
   * precedent.
   */
  private async applyRunAddressedMutation(
    runAddress: WorkflowRunAddress,
    clientId: string,
    expectedDefinitionRevision: number,
    liveEdit: (instance: WorkflowInstance) => Promise<void>,
    staticEdit: (workspaceRoot: string) => Promise<number | undefined>,
    invalidationOrResolver:
      RunViewInvalidation | (() => RunViewInvalidation) = "snapshot"
  ): Promise<void> {
    // Reconciled first: a resident that is not executing this run may be a
    // stale cache of a run another process advanced, and the live edit writes
    // the instance's whole queue, runtime included.
    const live =
      (await this.runLifecycleService.findCurrentResidentInstanceForRun(
        runAddress.workflowKey,
        runAddress.runRef
      )) as WorkflowInstance | undefined;
    let newDefinitionRevision: number | undefined;
    if (live) {
      await liveEdit(live);
    } else {
      newDefinitionRevision = await staticEdit(this.requireWorkspaceRoot());
    }
    await this.recordDefinitionWrite(
      {
        workflowKey: runAddress.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: runAddress.runRef,
      },
      clientId,
      newDefinitionRevision,
      expectedDefinitionRevision
    );
    // Before the invalidation, never after: the write is already durable, and
    // the client cannot safely act on this address again until it holds the
    // revisions the write produced. See `publishRunRevisionsToViewers`.
    await this.publishRunRevisionsToViewers(
      runAddress.workflowKey,
      runAddress.runRef
    );
    // Resolved after the edit, for a write whose reach (steps or only root
    // properties) is known only once it has run.
    const invalidation =
      typeof invalidationOrResolver === "function"
        ? invalidationOrResolver()
        : invalidationOrResolver;
    if (invalidation === "properties") {
      await this.invalidateRunViewProperties(
        runAddress.workflowKey,
        runAddress.runRef
      );
    } else if (typeof invalidation === "object") {
      // A resident instance broadcasts the narrow update through its tagged
      // dashboard sink. Static historical-run edits have no instance sink,
      // so target their viewers directly without a full run snapshot. Keep
      // the existing properties push for workflow-level identity fields.
      await this.invalidateRunViewProperties(
        runAddress.workflowKey,
        runAddress.runRef
      );
      if (!live) {
        await this.invalidateRunViewStepColor(
          runAddress.workflowKey,
          runAddress.runRef,
          invalidation.indices
        );
      }
    } else {
      await this.invalidateRunViews(runAddress.workflowKey, runAddress.runRef);
    }
  }

  private findExecutionRunRef(workflowKey: WorkflowKey): RunRef | undefined {
    return this.runLifecycleService.findExecutionRunRef(workflowKey);
  }

  /**
   * True while any run of `workflowKey` is owned by an executor, here or in a
   * watched external process. History deletes use it alongside the runner
   * lock so a paused run (which holds no lock) is still protected.
   */
  isLineageExecuting(workflowKey: WorkflowKey): boolean {
    return this.findExecutionRunRef(workflowKey) !== undefined;
  }

  clearWorkingFilePath(clientId: string): void {
    this.getInstanceForClient(clientId).clearWorkingFilePath();
  }

  /** Restore working-file ownership for resident instances whose lineage was restored. */
  reattachRestoredWorkingFiles(
    restoredWorkflowKeys: readonly WorkflowKey[]
  ): void {
    if (restoredWorkflowKeys.length === 0) return;
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) return;
    const restored = new Set(restoredWorkflowKeys);
    for (const instance of this.workflowInstanceRegistry.getAllRegisteredWorkflows()) {
      const state = instance.getQueueState();
      const workflowKey = state.workflowKey;
      if (!workflowKey || !restored.has(workflowKey) || state.workingFilePath) {
        continue;
      }
      const workingFilePath = state.runRef
        ? WorkflowPaths.runFilePath(workspaceRoot, workflowKey, state.runRef)
        : WorkflowPaths.draftFilePath(workspaceRoot, workflowKey);
      instance.promptQueue.reattachWorkingFilePath(workingFilePath);
    }
  }

  /**
   * Get the PromptQueue of the workflow instance a client is viewing.
   * Returns null if that client has no instance. Defaults to the panel because
   * VS Code commands act on what the panel shows.
   */
  getActivePromptQueue(
    clientId: string = this.PANEL_CLIENT_ID
  ): PromptQueue | null {
    return this.getBoundInstance(clientId)?.promptQueue ?? null;
  }

  /**
   * The router's run-mode gate admits a joined child's edits by message type
   * alone. While the client's innermost frame shows a joined child run, every
   * mutation must name exactly that frame: any other address (or none) would
   * fall to the bound instance, which is the parent's.
   */
  private assertTargetsShownJoinedChildRun(
    clientId: string,
    mutation: WorkflowDefinitionMutation | undefined
  ): void {
    if (!this.showsJoinedChildRun(clientId)) return;
    if (!mutation) {
      throw new Error("This sub-workflow run is no longer on screen");
    }
    this.requireShownJoinedChildRun(clientId, mutation.address);
  }

  /** Whether a definition mutation edits the client's inline projection. */
  private targetsInlineProjection(
    mutation: WorkflowDefinitionMutation | undefined,
    clientId: string
  ): boolean {
    return (
      mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
      (!mutation && this.inlineProjectionService.hasFrames(clientId))
    );
  }

  /**
   * Route one definition mutation by the address it targets, so a method that
   * edits a definition cannot forget a kind: an unaddressed or DRAFT mutation
   * edits the client's bound instance, a RUN mutation goes through the run
   * addressed seam, and an INLINE projection edit has its own arm. Every arm is
   * required; a method that must never act on a projection passes
   * {@link refuseInline}.
   */
  private async dispatchDefinitionMutation<T>(
    mutation: WorkflowDefinitionMutation | undefined,
    clientId: string,
    arms: {
      draft: (instance: WorkflowInstance) => Promise<T>;
      run: (
        runAddress: Extract<WorkflowViewAddress, { kind: "run" }>,
        mutation: WorkflowDefinitionMutation
      ) => Promise<T>;
      /** The edit, applied to the projection's in-memory queue; the service commits it. */
      inline: (queue: PromptQueue) => Promise<T>;
      /** Presets the edited inline root refers to in its containing workflow. */
      inlineContainingPresets?: PresetsPatch;
    }
  ): Promise<T> {
    this.assertTargetsShownJoinedChildRun(clientId, mutation);
    // A chain hanging from an unaddressed new workflow has no address to
    // name, so its edits arrive without a mutation. They must never fall to the
    // draft arm: the bound instance is the parent's.
    if (this.targetsInlineProjection(mutation, clientId)) {
      return this.inlineProjectionService.applyEdit(
        clientId,
        mutation,
        arms.inline,
        arms.inlineContainingPresets
      );
    }
    if (mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      return arms.run(mutation.address, mutation);
    }
    return arms.draft(this.getInstanceForClient(clientId));
  }

  async updateWorkflowName(
    mutation: WorkflowDefinitionMutation | undefined,
    workflowName: string,
    clientId: string
  ): Promise<
    { definitionRevision: number; descriptorRevision: number } | undefined
  > {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.updateWorkflowName(workflowName);
        const { workflowKey } = instance.promptQueue.getState();
        if (workflowKey) {
          await this.persistLineageWorkflowName(workflowKey, workflowName);
        }
        return undefined;
      },
      run: async (runAddress, runMutation) => {
        let latest:
          | { definitionRevision: number; descriptorRevision: number }
          | undefined;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          // The name lives on the lineage descriptor, never in the run file, so
          // the instance's in-memory rename alone is lost on the next reload.
          async (instance) => {
            await instance.updateWorkflowName(workflowName);
            await this.persistLineageWorkflowName(
              runAddress.workflowKey,
              workflowName
            );
          },
          async (workspaceRoot) => {
            const written = await WorkingFileManager.updateWorkflowNameAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              workflowName,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository
            );
            latest = {
              definitionRevision: runMutation.expectedDefinitionRevision,
              descriptorRevision: written.descriptorRevision,
            };
            return runMutation.expectedDefinitionRevision;
          },
          // A rename leaves steps/output untouched — same as any other property
          // write — so viewers only need the lightweight properties push, not a
          // full RUN_VIEW_LOADED snapshot. The live branch above already tells
          // every viewer the new name via the WORKFLOW_NAME_UPDATED broadcast
          // (WorkflowInstance.updateWorkflowName → onQueueStateChanged →
          // dashboardSink.updateWorkflowName); a "snapshot" invalidation here was
          // redundant for that and actively harmful for the acting client, whose
          // own bumped definitionRevision always makes RUN_VIEW_LOADED look like
          // a genuine new view and clear its entire zundo undo/redo history —
          // right after the WORKFLOW_NAME_UPDATED broadcast had just made the
          // rename undoable.
          "properties"
        );
        // The static branch has no instance to broadcast WORKFLOW_NAME_UPDATED,
        // and the name lives on the descriptor, so the properties push above
        // cannot carry it either — without this the header stays stale until
        // the view is reloaded.
        if (latest) {
          this.runViewPublisher.notifyLineageWorkflowName(
            runAddress.workflowKey,
            workflowName
          );
        }
        return latest;
      },
      // An inline definition's name is its own root `name`; it has no
      // descriptor.
      inline: async (queue) => {
        queue.updateWorkflowProperty(PROMPT_PROPERTIES.NAME, workflowName);
        return undefined;
      },
    });
  }

  private async persistLineageWorkflowName(
    workflowKey: WorkflowKey,
    workflowName: string
  ): Promise<void> {
    const workspaceRoot = this.currentWorkspaceFolderPath;
    if (!workspaceRoot) return;
    await this.lineageRepository.updateDescriptor(
      workspaceRoot,
      workflowKey,
      (descriptor) => ({ ...descriptor, workflowName })
    );
  }

  async loadWorkingFile(filePath: string): Promise<void> {
    const workflowId =
      WorkflowPaths.parseWorkingFileAddressFromPath(filePath)?.workflowKey ??
      "";

    // Check for a proven external execution before creating a VS Code instance
    // (Entry Point 2). A live lock owned by this host, an indeterminate lock,
    // or a stale watch entry must remain on the local execution path.
    const workspaceFolderPath = this.currentWorkspaceFolderPath;
    if (workflowId && workspaceFolderPath) {
      const resolution = await this.resolveExternalExecutionForPath(
        filePath,
        workspaceFolderPath
      );
      if (
        resolution.kind ===
        EXTERNAL_EXECUTION_RESOLUTION_KINDS.EXTERNAL_ACTIVE_RUN
      ) {
        const existingExternalEntry =
          this.externalRunWatchCoordinator.getEntry(workflowId);
        if (existingExternalEntry) {
          Log.debug(
            `[WorkflowOrchestrator] loadWorkingFile: "${workflowId}" is externally managed (session exists) — switching view`
          );
          this.storedPanelSend?.({
            type: MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
            workflowId,
            workingFilePath:
              existingExternalEntry.summary.workingFilePath ?? null,
          });
          this.dashboardBroadcastHub.notifyWorkflowSummaryUpdated(
            existingExternalEntry.summary
          );
          return;
        }

        Log.debug(
          `[WorkflowOrchestrator] loadWorkingFile: "${workflowId}" has a proven external lock — starting external run watch session`
        );
        await this.externalRunWatchCoordinator.startExternalRunWatchSession(
          filePath,
          workspaceFolderPath,
          resolution.inspection
        );
        return;
      }
      if (this.shouldDeclineUntrackedOwnership(filePath, resolution)) {
        return;
      }
    }

    // Phase 2: loading a working file creates a new instance alongside any running ones.
    // Must use replayWorkflowStateTo after loading so the panel receives SESSION_RESTORED
    // with actual step state. DashboardBroadcastHub.updateSessionRestored() is a no-op,
    // so SESSION_RESTORED is only deliverable via a direct PostMessageDashboardSink
    // (inside replayWorkflowStateTo). Without it, all step status icons show as idle/pending.
    const panelSend = this.storedPanelSend ?? ((_: unknown) => {});

    // Reuse an existing retired instance for this file if one exists.
    // This preserves PTY session associations so terminals survive workflow switches.
    const existingRetiredForPanel = [...this.retiredInstances.values()].find(
      (w) => sameWorkingFilePath(w.getSummary().workingFilePath, filePath)
    );
    if (existingRetiredForPanel) {
      this.setViewedWorkflowId(
        this.PANEL_CLIENT_ID,
        existingRetiredForPanel.id
      );
      const pendingRoots =
        await this.approvePendingWorkflowExternalRootsForClient(
          this.PANEL_CLIENT_ID,
          undefined,
          undefined,
          false
        );
      await this.replayWorkflowStateTo(
        existingRetiredForPanel.id,
        panelSend,
        this.PANEL_CLIENT_ID
      );
      this.emitWorkflowExternalRootsApprovalState(
        this.PANEL_CLIENT_ID,
        existingRetiredForPanel.id,
        pendingRoots,
        panelSend
      );
      return;
    }

    await this.loadFreshInstanceAndReplay(
      filePath,
      this.PANEL_CLIENT_ID,
      panelSend
    );
  }

  /**
   * The prompt file a client's bound instance owns. Defaults to the panel,
   * whose instance is lazily created if it does not exist yet; a non-panel
   * client that is not bound to an instance resolves to null rather than
   * borrowing the panel's.
   */
  getCurrentPromptFile(
    clientId: string = this.PANEL_CLIENT_ID
  ): { fileName: string; steps: unknown[] } | null {
    if (clientId === this.PANEL_CLIENT_ID) {
      return this.getActiveInstance().getCurrentPromptFile();
    }
    return this.getBoundInstance(clientId)?.getCurrentPromptFile() ?? null;
  }

  /**
   * The panel instance's history manager. While the panel is bound to
   * something that is not a resident instance (a run another process
   * executes, which it watches), `getActiveInstance()` would build a fresh
   * instance and re-bind the panel to it, moving the panel off what it shows
   * in the middle of whatever asked for history (an inline drill-in's crumb
   * label did exactly that). Reads then go through a detached manager.
   */
  getOutputHistoryManager(): OutputHistoryManager {
    const viewedId = this.workflowInstanceRegistry.getViewedWorkflowId(
      this.PANEL_CLIENT_ID
    );
    if (viewedId && !this.workflowInstanceRegistry.findInstance(viewedId)) {
      return (this.detachedOutputHistoryManager ??= new OutputHistoryManager(
        this.requireWorkspaceRoot()
      ));
    }
    return this.getActiveInstance().outputHistoryManager;
  }

  private detachedOutputHistoryManager?: OutputHistoryManager;

  getPriorContextProjectionOptions() {
    const workspaceRoot = this.requireWorkspaceRoot();
    return {
      workspaceRoot,
      workspaceRoots: this.platform.getWorkspaceRoots(),
      approvedExternalRoots:
        this.platform.getApprovedExternalFileRoots?.(workspaceRoot),
    };
  }

  /** Merge a persisted managed run into its captured source checkout. */
  async mergeManagedWorktreeAtRun(
    address: Extract<WorkflowViewAddress, { kind: "run" }>
  ): Promise<WorktreeRunProjection> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const workingFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      address.workflowKey,
      address.runRef
    );
    const workingFile = JSON.parse(
      await fs.promises.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    const runtime = workingFile._runtime?.worktree;
    if (!runtime || runtime.mode !== WORKTREE_MODES.MANAGED) {
      throw new Error("Merge is available only for managed worktree runs.");
    }
    if (runtime.branchState !== WORKTREE_BRANCH_STATES.PRESENT) {
      throw new Error("The managed worktree branch is no longer present.");
    }
    const executionWorkspace = {
      stateRoot: workspaceRoot,
      executionRoot: runtime.executionRoot,
      executionCheckoutRoot: runtime.executionCheckoutRoot,
      sourceCheckoutRoot: runtime.sourceCheckoutRoot,
      workspaceRoots: runtime.namedWorkspaceRoots.map((root) => root.fsPath),
      namedWorkspaceRoots: runtime.namedWorkspaceRoots,
      approvedExternalRoots: [],
    };
    const info: WorktreeInfo = {
      mode: runtime.mode,
      origin: runtime.origin,
      lifecycleOwner: runtime.lifecycleOwner,
      branchName: runtime.branchName,
      worktreePath: runtime.worktreePath,
      sourceCheckoutRoot: runtime.sourceCheckoutRoot,
      baseCommit: runtime.baseCommit,
      ...(runtime.targetBranch ? { targetBranch: runtime.targetBranch } : {}),
      workflowKey: address.workflowKey,
      runRef: address.runRef,
      createdAt: workingFile.startedAt ?? Date.now(),
      executionWorkspace,
      dirty: runtime.dirty ?? false,
      ...(runtime.sourceCheckoutDirty !== undefined
        ? { sourceCheckoutDirty: runtime.sourceCheckoutDirty }
        : {}),
    };
    const result = await new WorktreeManager().mergeManagedWorktree(info);
    await WorkingFileManager.updateWorktreeRuntimeAtRun(
      workspaceRoot,
      address.workflowKey,
      address.runRef,
      {
        mergeOutcome: result.mergeOutcome,
        ...(result.conflictFiles
          ? { conflictFiles: result.conflictFiles }
          : {}),
        ...(result.message ? { message: result.message } : {}),
        updatedAt: Date.now(),
      }
    );
    const updated = JSON.parse(
      await fs.promises.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    const projection = projectWorktreeRuntime(updated._runtime?.worktree);
    if (!projection) {
      throw new Error(
        "The managed worktree merge did not produce a runtime projection."
      );
    }
    this.dashboardBroadcastHub.updateWorktreeMerge(address, projection);
    return projection;
  }

  async getWorktreeManagementState() {
    return this.markOpenTerminalLeases(
      await new WorktreeManager().getManagementState(
        this.requireWorkspaceRoot()
      )
    );
  }

  async refreshWorktreeManagementState() {
    return this.markOpenTerminalLeases(
      await new WorktreeManager().refreshManagementState(
        this.requireWorkspaceRoot()
      )
    );
  }

  /**
   * Flag lease owners in this process whose run has ended and whose only hold
   * on the worktree is an open harness terminal, so the dashboard can say why
   * the worktree is still reserved and offer to exit that terminal.
   */
  private markOpenTerminalLeases(
    state: WorktreeManagementState
  ): WorktreeManagementState {
    for (const entry of state.entries) {
      for (const owner of entry.leaseOwners) {
        const instance =
          owner.lease.pid === process.pid
            ? (this.instances.get(owner.lease.instanceId) ??
              this.retiredInstances.get(owner.lease.instanceId))
            : undefined;
        if (instance?.isHoldingWorktreeForRetainedTerminal()) {
          owner.heldByOpenTerminal = true;
        }
      }
    }
    return state;
  }

  /**
   * Exit the harness terminals that idle workflows kept open after their run
   * ended — every workflow's, or only `workflowKey`'s. Executing and paused
   * workflows are skipped. Returns how many workflows had terminals closed.
   */
  async exitIdleWorkflowTerminals(workflowKey?: string): Promise<number> {
    const ptyManager = getPtyProcessManager();
    if (!ptyManager) return 0;
    const residents = new Set([
      ...this.instances.values(),
      ...this.retiredInstances.values(),
    ]);
    const targets = [...residents].filter(
      (instance) =>
        (workflowKey === undefined ||
          instance.getQueueState().workflowKey === workflowKey) &&
        ptyManager
          .getSessionsForWorkflow(instance.id)
          .some(
            (session) =>
              session.kind === SESSION_KINDS.AI_CLI &&
              session.status === TERMINAL_SESSION_STATUS.RUNNING
          )
    );
    const exited = await Promise.all(
      targets.map((instance) => instance.exitRetainedTerminals())
    );
    return exited.filter(Boolean).length;
  }

  async applyWorktreeManagementAction(options: {
    action: WorktreeManagementAction;
    worktreePath?: string;
    branchName?: string;
    confirmed?: boolean;
  }): Promise<void> {
    await new WorktreeManager().applyManagementAction({
      sourceCheckoutRoot: this.requireWorkspaceRoot(),
      ...options,
    });
  }

  async syncNamedWorktree(worktreePath: string): Promise<WorktreeSyncResult> {
    return new WorktreeManager().syncNamedWorktree({
      sourceCheckoutRoot: this.requireWorkspaceRoot(),
      worktreePath,
    });
  }

  async updateNamedWorktreeFromSource(worktreePath: string) {
    return new WorktreeManager().updateNamedWorktreeFromSource({
      sourceCheckoutRoot: this.requireWorkspaceRoot(),
      worktreePath,
    });
  }

  async updateWorkingFileProperties(
    mutation: WorkflowDefinitionMutation | undefined,
    properties: Record<string, unknown>,
    options: {
      onlyIfUndefined?: boolean;
      ensureHarnessAndModel?: boolean;
      allowDeletes?: boolean;
      /** Presets an inline projection's root `worktree` refers to in its containing workflow. */
      presetsPatch?: PresetsPatch;
      restoreUndoSnapshot?: boolean;
    } = {},
    clientId: string
  ): Promise<WorkingFilePropertiesResult | null> {
    if (this.showsJoinedChildRun(clientId)) {
      if (!mutation)
        throw new Error("This sub-workflow run is no longer on screen");
      return this.inlineProjectionService.applyJoinedProperties(
        clientId,
        mutation,
        async (frame) => {
          if (hasPresetsPatch(options.presetsPatch)) {
            throw new Error(INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE);
          }
          const address = frame.runAddress;
          const root = {
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            workflowKey: address.workflowKey,
            runRef: address.runRef,
          } as const;
          const { expectedDefinitionRevision } =
            this.reconcileExpectedRevisions(
              root,
              clientId,
              mutation.expectedDefinitionRevision,
              0
            );
          const locked = lockedStartedChildRootKeys(
            frame.fileChild
              ? SUB_WORKFLOW_SOURCE_KINDS.FILE
              : SUB_WORKFLOW_SOURCE_KINDS.INLINE
          );
          // Undo snapshots also carry fixed fields. The normal write leaves
          // locked-key validation to the child transaction.
          const patch = options.restoreUndoSnapshot
            ? Object.fromEntries(
                Object.entries(properties).filter(([key]) => !locked.has(key))
              )
            : properties;
          const live =
            this.workflowInstanceRegistry.findInstanceForRunAddress(address);
          let result: WorkingFilePropertiesResult;
          if (live) {
            live.expectDefinitionRevision(expectedDefinitionRevision);
            try {
              const written = await live.updateWorkingFileProperties(
                patch,
                options
              );
              if (!written)
                throw new Error("The sub-workflow run has no working file");
              result = written;
            } finally {
              live.expectDefinitionRevision(undefined);
            }
          } else {
            const commit = await WorkingFileManager.updateChildPropertiesAtRun(
              this.requireWorkspaceRoot(),
              address,
              patch,
              expectedDefinitionRevision,
              options,
              this.lineageRepository
            );
            result = { workingFile: commit.workingFile, ...commit.result };
          }
          const revision =
            result.workingFile.definitionRevision ?? expectedDefinitionRevision;
          if (revision !== expectedDefinitionRevision) {
            await this.publishJoinedChildWrite(
              root,
              clientId,
              expectedDefinitionRevision,
              revision
            );
          }
          return result;
        }
      );
    }
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        const result = await instance.updateWorkingFileProperties(
          properties,
          options
        );
        if (result && result.appliedKeys.length > 0) {
          await this.recordDefinitionWrite(
            undefined,
            clientId,
            result.workingFile.definitionRevision
          );
        }
        return result;
      },
      run: async (runAddress, runMutation) => {
        let result: WorkingFilePropertiesResult | null = null;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          async (instance) => {
            result = await instance.updateWorkingFileProperties(
              properties,
              options
            );
          },
          async (workspaceRoot) => {
            const written = await WorkingFileManager.updatePropertiesAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              properties,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              { allowDeletes: options.allowDeletes }
            );
            result = {
              workingFile: written.workingFile,
              appliedKeys: written.appliedKeys,
              stepsChanged: written.stepsChanged,
            };
            return written.appliedKeys.length > 0
              ? written.definitionRevision
              : undefined;
          },
          // Property-only writes leave steps and output untouched, so viewers get
          // a lightweight properties push instead of a full snapshot replay,
          // unless a preset map change re-expanded linked steps.
          () => (result?.stepsChanged ? "snapshot" : "properties")
        );
        return result;
      },
      // Only what the author set is written: `ensureHarnessAndModel` would
      // bake settings defaults into the inline definition, so it is ignored.
      inline: async (queue) => {
        const definition = {
          ...queue.getWorkflowFile(),
        } as unknown as Record<string, unknown>;
        const appliedKeys = applyWorkflowPropertyWrites(
          definition,
          properties,
          {
            onlyIfUndefined: options.onlyIfUndefined,
            allowDeletes: options.allowDeletes,
          }
        );
        const previousStepPresets = queue.getWorkflowFile().stepPresets;
        for (const key of appliedKeys) {
          queue.updateWorkflowProperty(key, definition[key]);
        }
        const stepsChanged = appliedKeys.includes(
          PROMPT_PROPERTIES.STEP_PRESETS
        )
          ? await queue.reexpandLinkedStepsForStepPresets(previousStepPresets)
          : false;
        return {
          workingFile: definition as unknown as WorkingFile,
          appliedKeys,
          stepsChanged,
        };
      },
      inlineContainingPresets: options.presetsPatch,
    });
  }

  async updatePromptInQueue(
    mutation: WorkflowDefinitionMutation | undefined,
    index: number,
    text: string,
    properties: unknown,
    promptName?: string,
    clearProperties?: string[],
    clientId: string = this.PANEL_CLIENT_ID,
    /**
     * Library or built-in presets the saved step refers to that the target
     * definition lacks. Written in the same mutation as the step, so one undo
     * removes both; a conflicting name refuses the save and writes nothing.
     */
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.updatePromptInQueue(
          index,
          text,
          properties,
          promptName,
          clearProperties,
          presetsPatch
        );
        await this.recordDefinitionWrite(undefined, clientId);
        return;
      },
      run: async (runAddress, runMutation) => {
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          (instance) =>
            instance.updatePromptInQueue(
              index,
              text,
              properties,
              promptName,
              clearProperties,
              presetsPatch
            ),
          (workspaceRoot) =>
            WorkingFileManager.updateStepAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              index,
              buildPromptStepChange(
                text,
                properties,
                promptName,
                clearProperties
              ),
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              presetsPatch
            ).then((written) => written.definitionRevision)
        );
      },
      inline: (queue) =>
        queue.replaceStep(
          index,
          buildMergedStepEdit(
            queue.getState().steps[index],
            text,
            properties,
            promptName,
            clearProperties
          ),
          presetsPatch
        ),
    });
  }

  async updateStepColorInQueue(
    mutation: WorkflowDefinitionMutation | undefined,
    indices: number[],
    color: string | null,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.updateStepColorInQueue(indices, color);
        await this.recordDefinitionWrite(undefined, clientId);
        return;
      },
      run: async (runAddress, runMutation) => {
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          (instance) => instance.updateStepColorInQueue(indices, color),
          (workspaceRoot) =>
            WorkingFileManager.updateStepColorsAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              indices,
              color,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository
            ).then((written) => written.definitionRevision),
          { kind: "stepColor", indices }
        );
      },
      inline: (queue) => queue.updatePromptColors(indices, color),
    });
  }

  async updateStepsInQueue(
    mutation: WorkflowDefinitionMutation | undefined,
    indices: number[],
    properties: Record<string, unknown>,
    clearProperties?: string[],
    clientId: string = this.PANEL_CLIENT_ID,
    /** See {@link updatePromptInQueue}. */
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    const updateProperties = buildPromptStepChange(
      undefined,
      properties,
      undefined,
      clearProperties
    ).replace as unknown as Record<string, unknown>;
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.updateStepsInQueue(
          indices,
          updateProperties,
          clearProperties,
          presetsPatch
        );
        await this.recordDefinitionWrite(undefined, clientId);
        return;
      },
      run: async (runAddress, runMutation) => {
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          (instance) =>
            instance.updateStepsInQueue(
              indices,
              updateProperties,
              clearProperties,
              presetsPatch
            ),
          (workspaceRoot) =>
            WorkingFileManager.updateStepsAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              indices,
              updateProperties as Partial<WorkflowStep>,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              clearProperties,
              presetsPatch
            ).then((written) => written.definitionRevision)
        );
      },
      inline: (queue) =>
        queue.updateSteps(
          indices,
          updateProperties,
          clearProperties,
          presetsPatch
        ),
    });
  }

  /**
   * Throw the patch's conflict error when it can't be merged into the run's
   * current definition (the resident queue's, else the run file's). Lets a
   * caller refuse a save before it changes anything.
   */
  private async assertPresetsPatchAppliesToRun(
    runAddress: Extract<
      WorkflowDefinitionMutation["address"],
      { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.RUN }
    >,
    presetsPatch: PresetsPatch | undefined
  ): Promise<void> {
    if (!hasPresetsPatch(presetsPatch)) return;
    const live = this.findResidentInstanceForRun(
      runAddress.workflowKey,
      runAddress.runRef
    );
    const definition = live
      ? live.promptQueue.getWorkflowFile()
      : await WorkingFileManager.readWorkingFileFromDisk(
          WorkflowPaths.runFilePath(
            this.requireWorkspaceRoot(),
            runAddress.workflowKey,
            runAddress.runRef
          )
        );
    mergePresetsPatch(
      definition,
      presetsPatch,
      PRESETS_PATCH_ACTIONS.SAVE_STEP
    );
  }

  /**
   * Edit a completed step as one backend-coordinated "set start position, then
   * edit" action. The durable rewind snapshot is created before the prompt
   * changes, so Discard Continuation restores the exact completed definition.
   * The edit then targets the revision pair produced by the rewind instead of
   * racing a separately posted SET_START_POSITION with the client's stale pair.
   *
   * The first step has no prefix to continue from, so, like Set Start Position,
   * its edit lands in a new unstarted run and the completed run is untouched.
   *
   * @returns The address of the run that holds the edit.
   */
  async updateCompletedPromptInQueue(
    mutation: WorkflowDefinitionMutation,
    index: number,
    text: string,
    properties: unknown,
    promptName?: string,
    clearProperties?: string[],
    clientId: string = this.PANEL_CLIENT_ID,
    /** See {@link updatePromptInQueue}. */
    presetsPatch?: PresetsPatch
  ): Promise<WorkflowViewAddress> {
    this.assertTargetsShownJoinedChildRun(clientId, mutation);
    assertNotInlineMutation(mutation, "updateCompletedPromptInQueue");
    if (mutation.address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      throw new Error("A completed-step edit requires a run address");
    }
    const runAddress = mutation.address;
    // Checked before the rewind is made durable: a refused save is a no-op.
    await this.assertPresetsPatchAppliesToRun(runAddress, presetsPatch);
    const rewind = await this.setStartPositionAtRun(
      runAddress,
      index,
      mutation.expectedDefinitionRevision,
      mutation.expectedDescriptorRevision,
      clientId,
      { invalidateViews: false }
    );
    if (rewind.kind !== WORKTREE_EDIT_KINDS.REWIND) {
      const seededAddress = WorkflowOrchestrator.runViewAddress({
        workflowKey: runAddress.workflowKey,
        runRef: rewind.runRef,
      });
      try {
        const written = await WorkingFileManager.updateStepAtRun(
          this.requireWorkspaceRoot(),
          seededAddress.workflowKey,
          seededAddress.runRef,
          index,
          buildPromptStepChange(text, properties, promptName, clearProperties),
          rewind.definitionRevision,
          this.lineageRepository,
          presetsPatch
        );
        await this.recordDefinitionWrite(
          seededAddress,
          clientId,
          written.definitionRevision,
          rewind.definitionRevision
        );
      } finally {
        // The new run exists even if the edit failed, so show it either way.
        await this.runLifecycleService.switchClientToRunAddress(
          seededAddress,
          clientId
        );
        // Other viewers of the source refresh their run lists.
        await this.invalidateRunViews(
          runAddress.workflowKey,
          runAddress.runRef
        );
      }
      return seededAddress;
    }

    let newDefinitionRevision: number | undefined;
    try {
      const live = this.findResidentInstanceForRun(
        runAddress.workflowKey,
        runAddress.runRef
      );
      if (live) {
        // beginPendingRewind updated both disk and the resident queue. Arm the
        // following definition write with that new disk revision, not the
        // client's superseded pre-rewind revision.
        live.expectDefinitionRevision(rewind.definitionRevision);
        await live.updatePromptInQueue(
          index,
          text,
          properties,
          promptName,
          clearProperties,
          presetsPatch
        );
      } else {
        const written = await WorkingFileManager.updateStepAtRun(
          this.requireWorkspaceRoot(),
          runAddress.workflowKey,
          runAddress.runRef,
          index,
          buildPromptStepChange(text, properties, promptName, clearProperties),
          rewind.definitionRevision,
          this.lineageRepository,
          presetsPatch
        );
        newDefinitionRevision = written.definitionRevision;
      }
      await this.recordDefinitionWrite(
        runAddress,
        clientId,
        newDefinitionRevision,
        rewind.definitionRevision
      );
    } catch (error) {
      // The rewind is already durable even if the content edit fails. Publish
      // it so clients see the continuation state they can discard or retry.
      await this.publishRunRevisionsToViewers(
        runAddress.workflowKey,
        runAddress.runRef
      );
      await this.invalidateRunViews(runAddress.workflowKey, runAddress.runRef);
      throw error;
    }

    await this.publishRunRevisionsToViewers(
      runAddress.workflowKey,
      runAddress.runRef
    );
    await this.invalidateRunViews(runAddress.workflowKey, runAddress.runRef);
    return runAddress;
  }

  /**
   * @param presetsPatch Presets the step needs (a step preset's carried
   *   conditions, or library presets it refers to). They land in the same write
   *   as the step, so one undo removes both; a name the target holds with
   *   different content refuses the whole insert and writes nothing.
   * @returns A warning naming steps whose references the insert shifted.
   */
  async insertWorkflowStepAfterIndex(
    mutation: WorkflowDefinitionMutation | undefined,
    afterIndex: number,
    step: WorkflowStep,
    clientId: string = this.PANEL_CLIENT_ID,
    source: InsertStepSource = INSERT_STEP_SOURCES.PASTE,
    presetsPatch?: PresetsPatch
  ): Promise<string | undefined> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        const warning = await instance.insertWorkflowStepAfterIndex(
          afterIndex,
          step,
          source,
          presetsPatch
        );
        await this.recordDefinitionWrite(undefined, clientId);
        return warning;
      },
      run: async (runAddress, runMutation) => {
        let warning: string | undefined;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          async (instance) => {
            warning = await instance.insertWorkflowStepAfterIndex(
              afterIndex,
              step,
              source,
              presetsPatch
            );
          },
          (workspaceRoot) =>
            WorkingFileManager.insertStepAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              afterIndex,
              sanitizeClipboardWorkflowStep(step),
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              presetsPatch
            ).then((written) => {
              warning = written.warning;
              return written.definitionRevision;
            })
        );
        return warning;
      },
      inline: (queue) =>
        // The patch is merged first and written with the step, so a conflict
        // leaves the projection as is.
        queue.insertStepAfterIndex(
          afterIndex,
          sanitizeClipboardWorkflowStep(step),
          INSERT_STEP_SOURCE_LABELS[source],
          presetsPatch
        ),
    });
  }

  /**
   * Set or delete one named entry of the viewed workflow's own `stepPresets`
   * map, or replace the whole map (a lineage draft, a run file or an inline
   * projection's definition), as one definition write. A single-entry change
   * reads the map where it is written, so concurrent edits to other entries
   * survive. A whole-map replacement (the properties panel's Step presets
   * section) writes the panel's copy, like the panel's `conditions` and
   * `worktreePresets` writes. A joined child's run-mode frame refuses it, as
   * for any root-key change.
   *
   * @returns whether the map changed (an identical save or a delete of a
   *   missing name writes nothing).
   */
  async setWorkflowStepPreset(
    mutation: WorkflowDefinitionMutation | undefined,
    change: StepPresetMutation,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<boolean> {
    let stepsChanged = false;
    const writeLive = async (instance: WorkflowInstance): Promise<boolean> => {
      const outcome = applyStepPresetMutation(
        instance.promptQueue.getWorkflowFile().stepPresets,
        change
      );
      if (!outcome.changed) return false;
      Log.info(
        `[WorkflowOrchestrator] ${outcome.label}: ${describeStepPresetMutation(change)}`
      );
      // The write also re-expands the pending linked steps that refer to a
      // changed preset (decision 7), and the instance broadcasts them.
      const written = await instance.updateWorkingFileProperties(
        { [PROMPT_PROPERTIES.STEP_PRESETS]: outcome.next },
        {
          allowDeletes: outcome.next === undefined,
          stepPresetRenames: stepPresetRenames(change),
        }
      );
      stepsChanged = written?.stepsChanged === true;
      return true;
    };
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        const changed = await writeLive(instance);
        if (changed) await this.recordDefinitionWrite(undefined, clientId);
        return changed;
      },
      run: async (runAddress, runMutation) => {
        let changed = false;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          async (instance) => {
            changed = await writeLive(instance);
          },
          async (workspaceRoot) => {
            const written = await WorkingFileManager.updateStepPresetAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              change,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository
            );
            changed = written.changed;
            stepsChanged = written.stepsChanged;
            return written.changed ? written.definitionRevision : undefined;
          },
          // A root-key write leaves steps and output alone, so viewers get
          // the lightweight properties push; one that re-expanded linked steps
          // changed what the steps panel shows, so it gets the snapshot.
          () => (stepsChanged ? "snapshot" : "properties")
        );
        return changed;
      },
      inline: async (queue) => {
        const outcome = applyStepPresetMutation(
          queue.getWorkflowFile().stepPresets,
          change
        );
        if (outcome.changed) {
          const previous = queue.getWorkflowFile().stepPresets;
          queue.updateWorkflowProperty(
            PROMPT_PROPERTIES.STEP_PRESETS,
            outcome.next
          );
          await queue.reexpandLinkedStepsForStepPresets(
            previous,
            stepPresetRenames(change)
          );
        }
        return outcome.changed;
      },
    });
  }

  async updateFinalStepInQueue(
    mutation: WorkflowDefinitionMutation | undefined,
    finalStep: WorkflowStep | null,
    clearProperties?: string[],
    clientId: string = this.PANEL_CLIENT_ID,
    /** See {@link updatePromptInQueue}. Ignored when removing the final step. */
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.updateFinalStepInQueue(
          finalStep,
          clearProperties,
          presetsPatch
        );
        await this.recordDefinitionWrite(undefined, clientId);
        return;
      },
      run: async (runAddress, runMutation) => {
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          (instance) =>
            instance.updateFinalStepInQueue(
              finalStep,
              clearProperties,
              presetsPatch
            ),
          (workspaceRoot) =>
            WorkingFileManager.updateFinalStepAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              finalStep,
              clearProperties,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              finalStep ? presetsPatch : undefined
            ).then((written) => written.definitionRevision)
        );
      },
      inline: async (queue) => {
        // Resolved before the write so a conflict leaves the projection as is.
        const mergedPresets = finalStep
          ? mergePresetsPatch(
              queue.getWorkflowFile(),
              presetsPatch,
              PRESETS_PATCH_ACTIONS.SAVE_FINAL_STEP
            )
          : undefined;
        queue.updateWorkflowProperty(
          PROMPT_PROPERTIES.FINAL_STEP,
          finalStep
            ? buildMergedFinalStepEdit(
                queue.getWorkflowFile().finalStep,
                finalStep,
                clearProperties
              )
            : undefined
        );
        queue.applyDefinitionProperties(mergedPresets);
      },
    });
  }

  async ensureEphemeralWorkingFile(
    options: { initialProperties?: Record<string, unknown> } = {},
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    return this.getInstanceForClient(clientId).ensureEphemeralWorkingFile(
      options
    );
  }

  /**
   * Remove steps. Never refused because another step references them.
   * @returns A warning naming steps whose references the removal affected.
   */
  async deletePromptFromQueue(
    mutation: WorkflowDefinitionMutation | undefined,
    indices: number[],
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<string | undefined> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        const warning = await instance.deletePromptFromQueue(indices);
        await this.recordDefinitionWrite(undefined, clientId);
        return warning;
      },
      run: async (runAddress, runMutation) => {
        let warning: string | undefined;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          async (instance) => {
            warning = await instance.deletePromptFromQueue(indices);
          },
          (workspaceRoot) =>
            RunContinuationService.removeStepsAtRun(
              workspaceRoot,
              {
                workflowKey: runAddress.workflowKey,
                runRef: runAddress.runRef,
              },
              indices,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository
            ).then((written) => {
              warning = written.warning;
              return written.definitionRevision;
            })
        );
        return warning;
      },
      inline: (queue) => queue.deletePrompts(indices),
    });
  }

  /** @returns A warning naming steps whose references the reorder shifted. */
  async reorderPendingPrompts(
    mutation: WorkflowDefinitionMutation | undefined,
    newPendingOrder: number[],
    clientId: string = this.PANEL_CLIENT_ID,
    pendingGroups?: PendingParallelGroupRange[]
  ): Promise<string | undefined> {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        const warning = await instance.reorderPendingPrompts(
          newPendingOrder,
          pendingGroups
        );
        await this.recordDefinitionWrite(undefined, clientId);
        return warning;
      },
      run: async (runAddress, runMutation) => {
        let warning: string | undefined;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          async (instance) => {
            warning = await instance.reorderPendingPrompts(
              newPendingOrder,
              pendingGroups
            );
          },
          (workspaceRoot) =>
            WorkingFileManager.reorderStepsAtRun(
              workspaceRoot,
              runAddress.workflowKey,
              runAddress.runRef,
              newPendingOrder,
              runMutation.expectedDefinitionRevision,
              this.lineageRepository,
              pendingGroups
            ).then((written) => {
              warning = written.warning;
              return written.definitionRevision;
            })
        );
        return warning;
      },
      inline: (queue) =>
        queue.reorderPendingPrompts(newPendingOrder, pendingGroups),
    });
  }

  /**
   * Two sequential addressed writes on the static path (steps, then
   * `finalStep`), matching the instance-bound path's own two separate
   * `promptQueue` calls — not a new atomicity gap, just the existing
   * behavior carried over to the addressed primitives. Returns the resulting
   * revisions only for a static-path write, so a caller chaining a further
   * addressed write (e.g. the dashboard's bundled workflow-properties
   * restore) can target the up-to-date revision instead of the now-stale
   * one this call started with. `undefined` covers both the non-run and
   * live-instance cases, where the instance's own one-shot revision guard —
   * primed by `prepareDefinitionMutation` — already makes a chained
   * instance-bound write safe without passing revisions forward.
   */
  async syncStepsForUndoRedo(
    mutation: WorkflowDefinitionMutation | undefined,
    steps: WorkflowStep[],
    finalStep: WorkflowStep | null,
    clientId: string = this.PANEL_CLIENT_ID,
    parallelGroups?: import("../types/CtrlYokeTypes").ParallelGroupDefinition[]
  ): Promise<
    { definitionRevision: number; descriptorRevision: number } | undefined
  > {
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: async (instance) => {
        await instance.syncStepsForUndoRedo(steps, finalStep, parallelGroups);
        await this.recordDefinitionWrite(undefined, clientId);
        return undefined;
      },
      run: async (runAddress, runMutation) => {
        let latest:
          | { definitionRevision: number; descriptorRevision: number }
          | undefined;
        await this.applyRunAddressedMutation(
          runAddress,
          clientId,
          runMutation.expectedDefinitionRevision,
          (instance) =>
            instance.syncStepsForUndoRedo(steps, finalStep, parallelGroups),
          async (workspaceRoot) => {
            const stepsResult =
              await WorkingFileManager.syncStepsForUndoRedoAtRun(
                workspaceRoot,
                runAddress.workflowKey,
                runAddress.runRef,
                steps,
                runMutation.expectedDefinitionRevision,
                this.lineageRepository,
                parallelGroups
              );
            latest = {
              definitionRevision: stepsResult.definitionRevision,
              descriptorRevision: stepsResult.descriptorRevision,
            };
            if (finalStep !== null) {
              const persistableFinalStep =
                stripViewOnlyWorkflowStepFields(finalStep);
              const finalStepResult =
                await WorkingFileManager.updatePropertiesAtRun(
                  workspaceRoot,
                  runAddress.workflowKey,
                  runAddress.runRef,
                  { finalStep: persistableFinalStep },
                  stepsResult.definitionRevision,
                  this.lineageRepository
                );
              latest = {
                definitionRevision: finalStepResult.definitionRevision,
                descriptorRevision: finalStepResult.descriptorRevision,
              };
              return finalStepResult.definitionRevision;
            }
            return stepsResult.definitionRevision;
          }
        );
        return latest;
      },
      // A joined child's run-mode frame stages the undo on a session built
      // from the child's join, so the executed-step guard below runs against
      // the child's runtime, and its commit goes through the child's
      // definition transaction (design §6.6).
      inline: async (queue) => {
        const { status } = queue.getState();
        if (IN_FLIGHT_EXECUTION_STATES.has(status)) {
          throw new Error(
            `Cannot undo or redo while the child run is in state ${status}`
          );
        }
        await queue.syncStepsForUndoRedo(
          steps,
          parallelGroups ?? queue.getState().parallelGroups
        );
        queue.updateWorkflowProperty(
          PROMPT_PROPERTIES.FINAL_STEP,
          finalStep === null
            ? undefined
            : stripViewOnlyWorkflowStepFields(finalStep)
        );
        return undefined;
      },
    });
  }

  /**
   * Addressed Phase-3 start-position operation. It never infers a run from
   * "latest": the caller's addressed view, revision pair, and RunRef must all
   * agree. UI/message contracts will call this once they carry that context.
   */
  async setStartPositionAtRun(
    address: WorkflowRunAddress,
    toIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID,
    options: { invalidateViews?: boolean } = {}
  ): Promise<
    | {
        kind: "seeded";
        runRef: RunRef;
        definitionRevision: number;
        descriptorRevision: number;
      }
    | {
        kind: typeof WORKTREE_EDIT_KINDS.REWIND;
        definitionRevision: number;
        descriptorRevision: number;
      }
  > {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const result = await this.runLifecycleService.setStartPositionAtRun(
      address,
      toIndex,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId,
      options
    );
    const resultAddress =
      "runRef" in result
        ? {
            workflowKey: address.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: result.runRef,
          }
        : {
            workflowKey: address.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: address.runRef,
          };
    await this.recordSuccessfulRevisions(resultAddress, clientId, {
      definitionRevision: result.definitionRevision,
      descriptorRevision: result.descriptorRevision,
      recordDefinition: true,
      recordDescriptor: true,
    });
    return result;
  }

  /**
   * Addressed start-position operation for a lineage that has never executed.
   * Repositions the draft in place — no run is seeded, and neither revision
   * moves, because the position lives in the draft's `_runtime` rather than in
   * its definition or its descriptor, so there is nothing for the author ledger
   * to record. Never infers "the latest draft": the caller's addressed view and
   * revision pair must agree.
   */
  async setStartPositionAtDraft(
    address: Extract<WorkflowViewAddress, { kind: "draft" }>,
    toIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    const reconciled = this.reconcileExpectedRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    await this.runLifecycleService.setStartPositionAtDraft(
      address,
      toIndex,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId
    );
  }

  /** Seed a fresh RunRef from an addressed run and execute that new run. */
  async seedAndExecuteAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<{ runRef: RunRef }> {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const result = await this.runLifecycleService.seedAndExecuteAtRun(
      address,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId
    );
    await this.recordSuccessfulRevisions(
      {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: result.runRef,
      },
      clientId,
      {
        recordDefinition: true,
        recordDescriptor: true,
      }
    );
    return result;
  }

  /** Prepare (or reopen) an unstarted run from the addressed run; never executes. */
  async prepareNewRun(
    address: WorkflowRunAddress,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<{ runRef: RunRef; reused: boolean }> {
    const result = await this.runLifecycleService.prepareNewRun(
      address,
      clientId
    );
    await this.recordSuccessfulRevisions(
      {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: result.runRef,
      },
      clientId,
      {
        recordDefinition: true,
        recordDescriptor: true,
      }
    );
    return result;
  }

  /** Execute the exact viewed draft; promoted runs must use seedAndExecuteAtRun. */
  async executeDraftAtAddress(
    address: Extract<WorkflowViewAddress, { kind: "draft" }>,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    const reconciled = this.reconcileExpectedRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    await this.runLifecycleService.executeDraftAtAddress(
      address,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId
    );
    await this.recordSuccessfulRevisions(address, clientId, {
      recordDefinition: true,
      recordDescriptor: true,
    });
  }

  /** One client action: restore the committed run, then seed and execute a new RunRef. */
  async startNewRunInsteadAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    confirmEditedSuffix: boolean,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<{ runRef: RunRef } | { hasSuffixEdits: true }> {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const result = await this.runLifecycleService.startNewRunInsteadAtRun(
      address,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      confirmEditedSuffix,
      clientId
    );
    if ("runRef" in result) {
      await this.recordSuccessfulRevisions(
        {
          workflowKey: address.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: result.runRef,
        },
        clientId,
        {
          recordDefinition: true,
          recordDescriptor: true,
        }
      );
    }
    return result;
  }

  /** Human-readable view address for mismatch diagnostics in thrown errors. */
  private static describeViewAddress(
    address: WorkflowViewAddress | null | undefined
  ): string {
    return RunLifecycleService.describeViewAddress(address);
  }

  public async switchClientToPreparedExecution(
    instance: WorkflowInstance,
    clientId: string
  ): Promise<void> {
    return this.runLifecycleService.switchClientToPreparedExecution(
      instance,
      clientId
    );
  }

  /**
   * Explicit same-run append.  The requested view, both optimistic revisions,
   * the runner lock, and the run's persisted execution state are all checked
   * before the instance is allowed to bind this run for execution.
   */
  async appendAndContinueAtRun(
    address: WorkflowRunAddress,
    tail: WorkflowStep[],
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID,
    /** Presets the tail refers to, written in the same revision as the tail. */
    presetsPatch?: PresetsPatch
  ): Promise<{ definitionRevision: number; descriptorRevision: number }> {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const result = await this.runLifecycleService.appendAndContinueAtRun(
      address,
      tail,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId,
      presetsPatch
    );
    await this.recordSuccessfulRevisions(
      {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: address.runRef,
      },
      clientId,
      {
        definitionRevision: result.definitionRevision,
        descriptorRevision:
          result.descriptorRevision !== reconciled.expectedDescriptorRevision
            ? result.descriptorRevision
            : undefined,
        recordDefinition: true,
        recordDescriptor:
          result.descriptorRevision !== reconciled.expectedDescriptorRevision,
      }
    );
    return result;
  }

  /** Continue an unchanged addressed run; no target is inferred from recency. */
  async continueAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    await this.runLifecycleService.continueAtRun(
      address,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      clientId
    );
    const identity = await this.getViewIdentity(clientId);
    if (
      identity &&
      identity.descriptorRevision !== reconciled.expectedDescriptorRevision
    ) {
      this.definitionAuthorLedger.recordDescriptor(
        address.workflowKey,
        clientId,
        identity.descriptorRevision
      );
    }
  }

  /** One lifecycle operation shared by dashboard actions and startup recovery. */
  async discardContinuationAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    confirmEditedSuffix: boolean = false,
    clientId: string = this.PANEL_CLIENT_ID,
    invalidate: boolean = true
  ): Promise<
    | { discarded: false; hasSuffixEdits: true }
    | {
        discarded: true;
        hasSuffixEdits: boolean;
        definitionRevision: number;
        descriptorRevision: number;
      }
  > {
    const reconciled = this.reconcileRunRevisions(
      address,
      clientId,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const result = await this.runLifecycleService.discardContinuationAtRun(
      address,
      reconciled.expectedDefinitionRevision,
      reconciled.expectedDescriptorRevision,
      confirmEditedSuffix,
      clientId,
      invalidate
    );
    if (result.discarded) {
      await this.recordSuccessfulRevisions(
        {
          workflowKey: address.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: address.runRef,
        },
        clientId,
        {
          definitionRevision: result.definitionRevision,
          descriptorRevision: result.descriptorRevision,
          recordDefinition: true,
          recordDescriptor: true,
        }
      );
    }
    return result;
  }

  /** Accept or restore a run/draft definition changed outside ctrlyoke. */
  async resolveDefinitionChangeAtAddress(
    address: WorkflowViewAddress,
    decision: RunDefinitionDecision
  ): Promise<void> {
    await this.runLifecycleService.resolveDefinitionChangeAtAddress(
      address,
      decision
    );
  }

  /**
   * Push refreshed workflow properties — not a full run snapshot — to every
   * client viewing the changed run. Property-only writes must not replay
   * `RUN_VIEW_LOADED`: the webview treats that snapshot as a workflow load and
   * rebuilds its entire output model (steps, live timeline, history) with
   * fresh identities, visibly redrawing already-rendered output rows. The
   * bumped `definitionRevision` still reaches viewers via the router's
   * follow-up `publishViewIdentity()`.
   */
  private async invalidateRunViewProperties(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    await this.runViewPublisher.invalidateRunViewProperties(
      workflowKey,
      runRef
    );
  }

  private async invalidateRunViewStepColor(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    indices: number[]
  ): Promise<void> {
    await this.runViewPublisher.invalidateRunViewStepColor(
      workflowKey,
      runRef,
      indices
    );
  }

  private async invalidateRunViews(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void> {
    await this.runViewPublisher.invalidateRunViews(
      workflowKey,
      runRef,
      definitionRollback
    );
    this.refreshInlineProjections({ workflowKey, runRef });
  }

  private async invalidateDraftViews(workflowKey: WorkflowKey): Promise<void> {
    await this.runViewPublisher.invalidateDraftViews(workflowKey);
    this.refreshInlineProjections({ workflowKey, runRef: null });
  }

  async deleteRunAtAddress(
    address: WorkflowRunAddress,
    send: (message: unknown) => void,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    return this.runLifecycleService.deleteRunAtAddress(address, send, clientId);
  }

  /** Refreshes open run views and drilled run caches after history changes. */
  async refreshRunViewsForLineages(
    workflowKeys: readonly WorkflowKey[],
    send: (message: unknown) => void,
    clientId: string = this.PANEL_CLIENT_ID,
    preferLatestRunForDraft = false
  ): Promise<void> {
    return this.runLifecycleService.refreshRunViewsForLineages(
      workflowKeys,
      send,
      clientId,
      preferLatestRunForDraft
        ? (address, latestRunRef) =>
            address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT && latestRunRef
              ? {
                  workflowKey: address.workflowKey,
                  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
                  runRef: latestRunRef,
                }
              : address
        : undefined
    );
  }

  /**
   * Deletes every non-executing run of a lineage — the run-navigation panel's
   * "Delete all runs" footer action. Targets an explicit `workflowKey` rather
   * than the requesting client's own active queue, so it works for a
   * drilled-into lineage the client isn't executing or even currently viewing.
   */
  async deleteAllRunsForLineage(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<void> {
    return this.runLifecycleService.deleteAllRunsForLineage(
      workflowKey,
      send,
      clientId
    );
  }

  /**
   * The delete flows above only push a fresh `RUN_VIEW_LOADED` to clients
   * registered as viewers of the lineage (`getViewAddressRegistry`). A client
   * browsing this lineage's run-navigation panel without viewing it — the
   * drilled-into, non-displayed case — is not a "viewer" and would otherwise
   * see a stale run list after deleting from that panel. Push a manifest-only
   * refresh directly to the requester in that case; viewers already got a
   * full snapshot above.
   */
  private async pushRunSummariesRefreshIfNotAlreadyViewing(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    refreshedClientIds: string[],
    clientId: string
  ): Promise<void> {
    await this.runViewPublisher.pushRunSummariesRefreshIfNotAlreadyViewing(
      workflowKey,
      send,
      refreshedClientIds,
      clientId
    );
  }

  async runInNewWorkflowForClient(
    text: string,
    properties: unknown,
    promptName: string | undefined,
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    const instance = this.registerNewInstance(clientId);
    getPtyProcessManager()?.setPendingController(instance.id, clientId);
    const stepHarness = await instance.initializeEphemeralPrompt(
      text,
      properties,
      promptName
    );
    await this.replayWorkflowStateTo(instance.id, send, clientId);
    await instance.executeLoadedPromptFile(stepHarness);
  }

  async sendSteerMessage(
    workflowId: string,
    sessionId: string,
    text: string
  ): Promise<void> {
    const instance = this.findInstance(workflowId);
    if (!instance) {
      throw new Error(`Workflow "${workflowId}" was not found.`);
    }
    await instance.sendSteerMessage(sessionId, text);
  }

  async interruptHeadlessTurn(
    workflowId: string,
    sessionId: string
  ): Promise<void> {
    const instance = this.findInstance(workflowId);
    if (!instance) {
      throw new Error(`Workflow "${workflowId}" was not found.`);
    }
    await instance.interruptHeadlessTurn(sessionId);
  }

  respondToHeadlessApproval(
    workflowId: string,
    controlSessionId: string,
    approvalId: string,
    decision: ApprovalDecision,
    message?: string
  ): boolean {
    const instance = this.findInstance(workflowId);
    return (
      instance?.respondToHeadlessApproval(
        controlSessionId,
        approvalId,
        decision,
        message
      ) ?? false
    );
  }

  async executeEphemeralPrompt(
    text: string,
    properties: unknown,
    action: ActionType,
    promptName?: string,
    clientId: string = this.PANEL_CLIENT_ID,
    mutation?: WorkflowDefinitionMutation,
    /** See {@link updatePromptInQueue}. */
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    // A projection serves the queue actions only: a run action would execute
    // the client's bound instance, which is the parent's. A joined child's
    // run-mode frame also serves Run, which continues that child instead.
    this.assertTargetsShownJoinedChildRun(clientId, mutation);
    const append = (queue: PromptQueue) =>
      this.appendComposerStep(
        queue,
        text,
        properties,
        promptName,
        action,
        presetsPatch
      );
    if (
      this.targetsInlineProjection(mutation, clientId) &&
      !isInlineProjectionQueueAction(action)
    ) {
      if (
        mutation &&
        isInlineRunViewContinueAction(action) &&
        this.showsJoinedChildRun(clientId)
      ) {
        return this.appendAndContinueShownChildRun(clientId, mutation, append);
      }
      throw inlineProjectionRefusal(`executeEphemeralPrompt(${action})`);
    }
    const onBoundExecutor = () =>
      this.executeEphemeralPromptOnBoundExecutor(
        text,
        properties,
        action,
        promptName,
        clientId,
        mutation,
        presetsPatch
      );
    return this.dispatchDefinitionMutation(mutation, clientId, {
      draft: onBoundExecutor,
      // The bound-executor path routes a run-addressed mutation itself.
      run: onBoundExecutor,
      // The step the draft path builds, appended to the projection's queue.
      inline: append,
    });
  }

  /** Append the composer's step to a projection's queue at the action's position. */
  private async appendComposerStep(
    queue: PromptQueue,
    text: string,
    properties: unknown,
    promptName: string | undefined,
    action: ActionType,
    presetsPatch?: PresetsPatch
  ): Promise<void> {
    const warning = await queue.appendSteps(
      [buildEphemeralWorkflowStep(text, properties, promptName)],
      "Dashboard editor",
      queuePositionForAction(action),
      [],
      presetsPatch
    );
    if (warning) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.WARNING,
        warning
      );
    }
  }

  private async executeEphemeralPromptOnBoundExecutor(
    text: string,
    properties: unknown,
    action: ActionType,
    promptName: string | undefined,
    clientId: string,
    mutation: WorkflowDefinitionMutation | undefined,
    presetsPatch: PresetsPatch | undefined
  ): Promise<void> {
    const instance = this.getInstanceForClient(clientId);

    // A prompt-editor submission addressed at a promoted run must target that
    // exact run. The bound instance is only lineage-accurate: its queue holds
    // whatever run it last loaded (typically the latest/executing run), so
    // when the client views a different run of the lineage, appending through
    // the instance would silently mutate the wrong run. Route those through
    // the run-addressed continuation/mutation primitives instead. When the
    // instance owns the addressed run itself (the everyday single-run case,
    // including dynamic append to the executing run), the instance path below
    // already targets the right file.
    if (mutation && mutation.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      const runAddress = mutation.address;
      const queueState = instance.getQueueState();
      const instanceOwnsAddressedRun =
        queueState.workflowKey === runAddress.workflowKey &&
        queueState.runRef === runAddress.runRef;
      if (!instanceOwnsAddressedRun) {
        if (action === ACTION_TYPES.RUN_PARALLEL) {
          throw new Error(
            "Run in Parallel must target the executing workflow run."
          );
        }
        return this.executeEphemeralPromptAtRun(
          runAddress,
          mutation,
          text,
          properties,
          action,
          promptName,
          clientId,
          presetsPatch
        );
      }
      // The append below and the start decision both read the instance's
      // queue, so it must reflect the run file, not this process's last write.
      await this.runLifecycleService.reconcileResidentWithRunFile(
        instance,
        runAddress.runRef
      );
    }

    // When this action will trigger a new workflow run, register the initiating client
    // as the PTY controller so TERMINAL_STARTED carries the correct controllerClientId
    // instead of undefined — preventing all observers from racing to claim control.
    const isRunAction =
      action === ACTION_TYPES.RUN ||
      action === ACTION_TYPES.RUN_NEXT ||
      action === ACTION_TYPES.RUN_BEFORE_CURRENT;
    if (isRunAction) {
      const summary = instance.getSummary();
      const wouldStart =
        !summary.totalSteps ||
        summary.executionState === EXECUTION_STATES.IDLE ||
        summary.executionState === EXECUTION_STATES.COMPLETED ||
        summary.executionState === EXECUTION_STATES.STOPPED ||
        summary.executionState === EXECUTION_STATES.ERROR;
      if (wouldStart) {
        getPtyProcessManager()?.setPendingController(instance.id, clientId);
      }
    }

    return instance.executeEphemeralPrompt(
      text,
      properties,
      action,
      promptName,
      presetsPatch
    );
  }

  /**
   * Prompt-editor submission against an addressed promoted run the client's
   * bound instance does not own (viewing an older run while the instance
   * holds another run of the lineage). Run actions append the step and
   * continue that exact `RunRef`; queue actions append to its definition head
   * without executing. Neither may fall back to the instance's loaded run.
   */
  private async executeEphemeralPromptAtRun(
    runAddress: WorkflowRunAddress,
    mutation: WorkflowDefinitionMutation,
    text: string,
    properties: unknown,
    action: ActionType,
    promptName: string | undefined,
    clientId: string,
    presetsPatch: PresetsPatch | undefined
  ): Promise<void> {
    const step = buildEphemeralWorkflowStep(text, properties, promptName);
    const isRunAction =
      action === ACTION_TYPES.RUN ||
      action === ACTION_TYPES.RUN_NEXT ||
      action === ACTION_TYPES.RUN_BEFORE_CURRENT;
    if (isRunAction) {
      await this.appendAndContinueAtRun(
        runAddress,
        [step],
        mutation.expectedDefinitionRevision,
        mutation.expectedDescriptorRevision,
        clientId,
        presetsPatch
      );
      return;
    }

    // Queue-only: validate the addressed edit (viewed-address + revision
    // checks, resident-instance guard priming), then append the runtime-free
    // tail step to the addressed run head in place.
    await this.prepareDefinitionMutation(mutation, clientId);
    await this.applyRunAddressedMutation(
      runAddress,
      clientId,
      mutation.expectedDefinitionRevision,
      (live) =>
        live.executeEphemeralPrompt(
          text,
          properties,
          action,
          promptName,
          presetsPatch
        ),
      (workspaceRoot) =>
        WorkingFileManager.appendStepsToRun(
          workspaceRoot,
          runAddress.workflowKey,
          runAddress.runRef,
          [step],
          mutation.expectedDefinitionRevision,
          ConfigurationUtils.getGlobalMaxSteps(),
          this.lineageRepository,
          undefined,
          undefined,
          presetsPatch
        ).then((written) => written.definitionRevision)
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Orchestrator-level workflow operations
  // ─────────────────────────────────────────────────────────────────────────

  async listResumableSessions(): Promise<ResumableSession[]> {
    if (!this.currentWorkspaceFolderPath) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        "No workspace folder open"
      );
      return [];
    }

    try {
      const sessions = await this.workspaceSessionManager.discoverSessions(
        this.currentWorkspaceFolderPath
      );

      if (sessions.length === 0) {
        notifyUserFeedback(
          this.userFeedbackSink,
          USER_FEEDBACK_SEVERITY.INFO,
          "No previous sessions found. Run a workflow first to create a session."
        );
        return [];
      }

      return sessions;
    } catch (error) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `Failed to resume session: ${getErrorMessage(error)}`,
        undefined,
        error
      );
      return [];
    }
  }

  async resumeSessionFromWorkingFile(filePath: string): Promise<void> {
    try {
      // Create a fresh instance so the resumed workflow is parallel to any running ones
      const panelSend = this.storedPanelSend ?? ((_: unknown) => {});
      await this.createWorkflowForClient(panelSend, this.PANEL_CLIENT_ID);
      await this.getActiveInstance().restoreWorkflowFromWorkingFile(filePath);
      this.dashboardHostActions.focusDashboard?.();
      Log.info(
        `[WorkflowOrchestrator] Resumed session from working file: ${filePath}`
      );
    } catch (loadError) {
      Log.debug(`[WorkflowOrchestrator] Failed to load session: ${filePath}`);
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `Failed to load session: ${getErrorMessage(loadError)}`,
        undefined,
        loadError
      );
    }
  }

  async openPanel(): Promise<void> {
    await this.workflowCommandHandler.openPanel();
  }

  async openCurrentPromptFile(): Promise<void> {
    const filePath = this.getActiveInstance().getCurrentPromptFilePath();
    await this.workflowCommandHandler.openCurrentPromptFile(filePath);
  }

  /** Return the source prompt path currently loaded by one dashboard client. */
  getCurrentPromptFilePathForClient(clientId: string): string | undefined {
    return this.getInstanceForClient(clientId).getCurrentPromptFilePath();
  }

  async createSampleScript(
    scriptType: EndConditionScriptType,
    scriptName?: string
  ): Promise<string | null> {
    return this.endConditionEvaluator.createSampleScript(
      scriptType,
      scriptName
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Harness / integration status
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Re-detect every harness CLI, not only the default one: a user who installs
   * a different CLI than the configured default must see it picked up (and the
   * "No CLI coding agent" guidance dismissed) without restarting the host.
   * Resolves to the harnesses that are available afterwards.
   *
   * PATH is refreshed first: an installer that adds a new directory (agy's
   * `~/.local/bin`) to the shell profile is otherwise invisible to this
   * already-running process, and detection fails however often it is retried.
   */
  retryHarnessDetection(): Promise<HarnessId[]> {
    if (this.harnessDetectionRetryPromise) {
      return this.harnessDetectionRetryPromise;
    }
    const retryPromise = this.performHarnessDetectionRetry();
    this.harnessDetectionRetryPromise = retryPromise;
    void retryPromise.then(
      () => {
        if (this.harnessDetectionRetryPromise === retryPromise) {
          this.harnessDetectionRetryPromise = undefined;
        }
      },
      () => {
        if (this.harnessDetectionRetryPromise === retryPromise) {
          this.harnessDetectionRetryPromise = undefined;
        }
      }
    );
    return retryPromise;
  }

  private async performHarnessDetectionRetry(): Promise<HarnessId[]> {
    await this.refreshSearchPath();
    const integrations = this.getDetectorIntegrations();
    const readyBefore = new Set(
      integrations
        .filter(([, integration]) => integration.isReady())
        .map(([harnessId]) => harnessId)
    );
    await Promise.all(
      integrations.map(([, integration]) => integration.retryDetection())
    );
    const available = integrations
      .filter(([, integration]) => integration.isReady())
      .map(([harnessId]) => harnessId);
    if (available.some((harnessId) => !readyBefore.has(harnessId))) {
      // Startup discovery fell back to the static list for a CLI that was
      // missing then; ask the newly found one for its real models.
      void this.refreshModels().catch((error) =>
        Log.warn(
          `[WorkflowOrchestrator] Model discovery after harness retry failed: ${getErrorMessage(error)}`
        )
      );
    }
    return available;
  }

  /** The detector singleton of every harness, in `HARNESS_IDS` order. */
  private getDetectorIntegrations(): Array<[HarnessId, CliIntegration]> {
    return [
      [HARNESS_IDS.COPILOT_CLI, this.copilotCliIntegration],
      [HARNESS_IDS.CLAUDE_CLI, this.claudeCliIntegration],
      [HARNESS_IDS.CODEX_CLI, this.codexCliIntegration],
      [HARNESS_IDS.OPENCODE_CLI, this.openCodeCliIntegration],
      [HARNESS_IDS.QWEN_CLI, this.qwenCliIntegration],
      [HARNESS_IDS.ANTIGRAVITY_CLI, this.antigravityCliIntegration],
    ];
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Dispose
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Gracefully stop active instances and flush durable state before disposal.
   * `cause` is recorded on each run this cancels (see `WorkflowInstance.shutdown`).
   */
  async shutdown(cause?: RunCancelCause): Promise<void> {
    const instances = new Set([
      ...this.instances.values(),
      ...this.retiredInstances.values(),
    ]);
    const results = await Promise.allSettled(
      [...instances].map((instance) => instance.shutdown(cause))
    );
    for (const result of results) {
      if (result.status === "rejected") {
        Log.warn(
          "[WorkflowOrchestrator] Workflow shutdown did not settle cleanly:",
          result.reason
        );
      }
    }
  }

  dispose(): void {
    this.disposeResources(true);
  }

  /** Dispose and wait for CLI child processes to close after SIGTERM/SIGKILL. */
  async disposeAsync(): Promise<void> {
    const instances = new Set([
      ...this.instances.values(),
      ...this.retiredInstances.values(),
    ]);
    await Promise.all(
      [...instances].map((instance) => instance.disposeAsync())
    );
    const endConditionDisposal = this.endConditionEvaluator.disposeAsync();
    this.disposeResources(false, false);
    await endConditionDisposal;
  }

  private disposeResources(
    disposeInstances: boolean,
    disposeEndConditionEvaluator = true
  ): void {
    this.workflowScheduler?.dispose();
    if (this.panelReadyGraceTimer) {
      clearTimeout(this.panelReadyGraceTimer);
      this.panelReadyGraceTimer = undefined;
    }
    this.activeQueueStateChangedEmitter?.dispose();
    this.activeQueueStateChangedEmitter = undefined;
    this.workflowActivityTracker?.dispose();
    this.recentWorkflowPublisher.dispose();

    // Dispose all retired instances (completed/stopped, not in main map)
    if (disposeInstances) {
      for (const instance of this.retiredInstances.values()) {
        instance.dispose();
      }
    }
    this.retiredInstances.clear();
    this.workflowInstanceRegistry.clearRetiredChildAttention();
    this.workflowInstanceRegistry.dispose();
    this.setViewedWorkflowId(this.PANEL_CLIENT_ID, null);

    if (disposeInstances) {
      for (const instance of this.instances.values()) {
        instance.dispose();
      }
    }
    this.instances.clear();

    this.runViewPublisherInstance?.dispose();
    this.externalRunWatchCoordinator.dispose();

    for (const session of this.coordinationWatchSessions?.values() ?? []) {
      session.dispose();
    }
    this.coordinationWatchSessions?.clear();

    // The extension owns the injected status sink. Its StatusBarManager is
    // registered with context.subscriptions at construction time.
    if (disposeEndConditionEvaluator) {
      this.endConditionEvaluator.dispose();
    }
    this.compatibilityRegistry.dispose();
    // Cancels any in-flight provider quota probe so its subprocess cannot
    // outlive the host (workspace close, extension deactivate).
    this.harnessUsageService?.dispose();
    // The run-summary and warnings caches are module-level, so nothing else
    // drops them when the host tears down (workspace close, extension deactivate).
    clearRunSummaryCache();
    clearRunWarningsCache();
    Log.debug("[WorkflowOrchestrator] WorkflowOrchestrator disposed");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private findInstancesForExternalRunWatch(
    workingFilePath: string,
    includeRetired = false
  ): ReadonlyArray<ExternalRunWatchInstance> {
    const instances = includeRetired
      ? [...this.instances.values(), ...this.retiredInstances.values()]
      : [...this.instances.values()];
    return instances.filter((instance) =>
      sameWorkingFilePath(
        instance.getSummary().workingFilePath,
        workingFilePath
      )
    );
  }

  /**
   * Find a workflow instance regardless of whether it is currently executing
   * (in `instances`) or has reached a terminal state but is still alive
   * (in `retiredInstances`).
   *
   * Use this for operations that must work on both live and retired workflows
   * (e.g. resumeWorkflow, executeWorkflow).  Operations that are only valid
   * while a workflow is actively running (pauseWorkflow, stopWorkflow) should
   * keep using `this.instances.get(id)` directly so the semantic boundary
   * stays explicit.
   */
  private findInstance(workflowId: string): WorkflowInstance | undefined {
    return this.workflowInstanceRegistry.findInstance(workflowId);
  }

  /**
   * Get the active WorkflowInstance, creating one if none exists yet.
   * Always scoped to the panel client. Use getInstanceForClient() when a
   * specific clientId is available (e.g. from a browser message handler).
   */
  private getActiveInstance(): WorkflowInstance {
    return this.workflowInstanceRegistry.getActiveInstance();
  }

  /**
   * Get the WorkflowInstance currently viewed by the given client.
   * All callers must supply a valid clientId — "panel" for the VS Code panel,
   * "browser:N" for WebSocket clients. Falls back to the active instance as a
   * last resort but logs a warning so bugs are surfaced immediately.
   */
  private getInstanceForClient(clientId: string): WorkflowInstance {
    return this.workflowInstanceRegistry.getInstanceForClient(clientId);
  }

  /**
   * The instance a client is bound to, or null — the strict counterpart of
   * `getInstanceForClient`, which falls back to the panel's instance. Read
   * paths that describe a *specific* client (its INIT payload, its prompt
   * file) must use this: the fallback would hand a client with no binding of
   * its own the panel's workflow, and browser clients are unbound on every
   * reconnect because `unregisterClient` clears their viewed id.
   */
  private getBoundInstance(clientId: string): WorkflowInstance | null {
    return this.workflowInstanceRegistry.getBoundInstance(clientId);
  }

  /** Return the execution-root coordination projection for one dashboard view. */
  async getCoordinationScopeSnapshot(
    clientId: string = this.PANEL_CLIENT_ID
  ): Promise<CoordinationScopeSnapshot> {
    const instance =
      clientId === this.PANEL_CLIENT_ID
        ? this.getActiveInstance()
        : this.getBoundInstance(clientId);
    const executionRoot =
      instance?.getExecutionRoot() ?? this.currentWorkspaceFolderPath;
    if (!executionRoot) {
      throw new Error("No workspace execution root is available");
    }
    this.ensureCoordinationWatchSession(executionRoot);
    return readCoordinationScopeSnapshot(executionRoot);
  }

  private ensureCoordinationWatchSession(executionRoot: string): void {
    const key = path.normalize(executionRoot).toLowerCase();
    const sessions = this.coordinationWatchSessions;
    // Some focused tests construct the orchestrator prototype without running
    // the constructor. Those instances do not own long-lived filesystem
    // watchers and should retain their lightweight behavior.
    if (!sessions || sessions.has(key)) return;
    const session = new ExecutionRootCoordinationWatchSession(
      executionRoot,
      (snapshot) =>
        this.dashboardBroadcastHub.notifyCoordinationScopeUpdated(snapshot),
      this.fileWatcherFactory
    );
    sessions.set(key, session);
    void session.start().catch((error) => {
      Log.warn(
        `[WorkflowOrchestrator] coordination watcher failed for ${executionRoot}`,
        error
      );
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Per-client viewer registry helpers
  // ─────────────────────────────────────────────────────────────────────────

  private getViewedWorkflowId(clientId: string): string | null {
    return this.workflowInstanceRegistry.getViewedWorkflowId(clientId);
  }

  private setViewedWorkflowId(
    clientId: string,
    workflowId: string | null
  ): void {
    this.workflowInstanceRegistry.setViewedWorkflowId(clientId, workflowId);
  }

  private getActiveQueueStateChangedEmitter(): TypedEmitter<
    QueueState | undefined
  > {
    return (this.activeQueueStateChangedEmitter ??= new TypedEmitter<
      QueueState | undefined
    >());
  }

  private setHasQueuedStepsContext(state: QueueState | undefined): void {
    this.statusBarSink?.setHasQueuedStepsContext(
      (state?.steps.length ?? 0) > 0
    );
  }

  /**
   * `send` registers this client's addressed-view channel. It must be supplied
   * by every real connection: server-initiated view pushes (`syncExecutingRunViews`,
   * `invalidateRunViews`) silently skip clients with no sink, and a client that
   * never explicitly loaded a run view — the whole "new workflow → queue → run"
   * path — would otherwise never be told its draft was promoted to a run, and
   * would keep offering "Run draft" for a run that has already finished.
   */
  registerClient(clientId: string, send?: (message: unknown) => void): void {
    this.workflowInstanceRegistry.registerClient(clientId, send);
  }

  unregisterClient(clientId: string): void {
    // Dropping the sequence also voids a badge derivation still in flight.
    this.sentTestRunBadges.delete(clientId);
    this.testRunBadgeSequence.delete(clientId);
    this.forcedTestRunBadgeClients.delete(clientId);
    this.inlineProjectionServiceInstance?.clear(clientId);
    this.runViewPublisherInstance?.forgetClient(clientId);
    this.externalRunWatchCoordinator.unwatchShownChildRun(clientId);
    this.workflowInstanceRegistry.unregisterClient(clientId);
  }

  /**
   * Gate secret-grant approval on VS Code's own workspace-trust concept
   * before delegating to the (vscode-free) shared prompt helper — an
   * untrusted workspace never gets asked, same as before this was made
   * interaction-port-based.
   */
  private async approveSecretGrantsForWorkflow(
    workflow: PromptFile,
    workspaceRoot: string
  ): Promise<void> {
    if (!(this.workspaceTrustPredicate?.() ?? true)) {
      return;
    }
    await promptBatchApprovalForPendingWorkspaceSecretGrants(
      workflow,
      workspaceRoot,
      this.userInteractionPort
    );
  }

  /**
   * Construct a new WorkflowInstance wired to this orchestrator's integrations.
   */
  private buildWorkflowInstance(): WorkflowInstance {
    return this.workflowInstanceRegistry.buildWorkflowInstanceForHost();
  }

  /**
   * Moves every client still holding this lineage's draft onto the run that
   * replaced it, and publishes that run's view to them.
   *
   * The draft file is deleted by the promotion, so this is the only thing that
   * keeps such a client addressable at all: left on the draft it offers "Run
   * draft" for a run that has already finished, and every addressed action it
   * sends is rejected because the backend resolved a file that no longer
   * exists.
   *
   * Called on the run's terminal states as well as RUNNING, so a start that
   * failed after publishing its run still lands those clients on it — that run
   * holds the definition the draft used to, and the header's Resume/Run gives
   * them a one-click retry there.
   */

  private syncExecutingRunViews(instance: WorkflowInstance): void {
    const state = instance.getQueueState();
    if (!state.workflowKey || !state.runRef) {
      return;
    }
    const address: Extract<WorkflowViewAddress, { kind: "run" }> = {
      workflowKey: state.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: state.runRef,
    };

    const targets: Array<{
      clientId: string;
      send: (message: unknown) => void;
    }> = [];
    for (const [clientId, viewedInstanceId] of this.viewerRegistry) {
      if (viewedInstanceId !== instance.id) {
        continue;
      }
      const viewedAddress = this.getViewAddress(clientId);
      if (
        viewedAddress?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.DRAFT ||
        viewedAddress.workflowKey !== state.workflowKey
      ) {
        continue;
      }
      // Move the address before publishing, not after: the publish is
      // asynchronous, the draft this client is addressing is already gone, and
      // RUNNING is emitted repeatedly — an unmoved address would send a fresh
      // snapshot on every one of them.
      this.workflowInstanceRegistry
        .getViewAddressRegistry()
        .set(clientId, address);
      const send =
        this.workflowInstanceRegistry.getViewMessageSinks().get(clientId) ??
        (clientId === this.PANEL_CLIENT_ID ? this.storedPanelSend : undefined);
      if (!send) {
        continue;
      }
      targets.push({ clientId, send });
    }
    if (targets.length === 0) {
      return;
    }
    // One shared read for the whole fan-out. This is the promotion path, so the
    // run directory it reads was created milliseconds ago and the executor is
    // writing its first `_runtime` update into it right now — a per-client read
    // here is what turned every additional draft holder into extra contention
    // against that write.
    void this.publishRunViewToClients(address, targets).catch((error) =>
      Log.warn(
        `[WorkflowOrchestrator] Failed to switch ${targets.length} client(s) to executing run: ${getErrorMessage(error)}`
      )
    );
  }

  private getDefaultIntegration(): HarnessIntegration {
    return this.resolveDetectorIntegration(undefined);
  }

  /**
   * Return the DETECTOR singleton for the given harness (or the default harness if none).
   * Used for pre-flight status checks and harness availability UI only.
   * Never used for execution — execution integrations are created per-run via IntegrationFactory.
   */
  private resolveDetectorIntegration(
    harnessOverride?: HarnessId
  ): HarnessIntegration {
    const harness = harnessOverride ?? ConfigurationUtils.getIntegrationMode();
    switch (harness) {
      case HARNESS_IDS.CLAUDE_CLI:
        return this.claudeCliIntegration;
      case HARNESS_IDS.CODEX_CLI:
        return this.codexCliIntegration;
      case HARNESS_IDS.OPENCODE_CLI:
        return this.openCodeCliIntegration;
      case HARNESS_IDS.QWEN_CLI:
        return this.qwenCliIntegration;
      case HARNESS_IDS.ANTIGRAVITY_CLI:
        return this.antigravityCliIntegration;
      case HARNESS_IDS.COPILOT_CLI:
      default:
        return this.copilotCliIntegration;
    }
  }

  private propagateWorkflowNameToIntegrations(name: string | undefined): void {
    this.copilotCliIntegration.setWorkflowName(name);
    this.claudeCliIntegration.setWorkflowName(name);
    this.codexCliIntegration.setWorkflowName(name);
    this.openCodeCliIntegration.setWorkflowName(name);
    this.qwenCliIntegration.setWorkflowName(name);
    this.antigravityCliIntegration.setWorkflowName(name);
  }

  private getWorkflowActivityTracker(): WorkflowActivityTracker {
    return (this.workflowActivityTracker ??= new WorkflowActivityTracker(() =>
      this.updateStatusBar()
    ));
  }

  /** Forget status-bar failures whose run history was deleted or trashed. */
  forgetRunActivity(workflowKey: WorkflowKey, runRef?: RunRef): void {
    if (this.getWorkflowActivityTracker().forgetRun(workflowKey, runRef)) {
      this.updateStatusBar();
    }
    if (!runRef) {
      // A whole deleted workflow keeps its viewers where they are, under the
      // deleted banner (keyed by the lineage, which an inline address carries
      // too), read-only and restorable. An inline projection open on it stays
      // open in the same way, as its parent's view would.
      this.forgetTestLineage(workflowKey);
      this.inlineProjectionServiceInstance?.keepForRemovedLineage(workflowKey);
      return;
    }
    // A single deleted run moves its viewers to another run, so an inline
    // projection hanging from it closes first.
    this.inlineProjectionServiceInstance?.closeForRemovedBase({
      workflowKey,
      runRef,
    });
  }

  private observeWorkflowActivity(summary: WorkflowSummary): void {
    this.observeTestRunState(summary);
    if (this.getWorkflowActivityTracker().observe(summary)) {
      this.updateStatusBar();
    }
  }

  private acknowledgeWorkflowView(
    workflowId: string | null,
    address: WorkflowViewAddress | null
  ): void {
    if (
      this.getWorkflowActivityTracker().acknowledgeView(workflowId, address)
    ) {
      this.updateStatusBar();
    }
  }

  /**
   * Status bar click while a failure is unseen: open the panel on the oldest
   * failed run. Acknowledging explicitly covers a panel already showing it,
   * where the navigation does not change the view address.
   */
  async openUnseenFailedRun(): Promise<void> {
    const failure = this.getWorkflowActivityTracker().getOldestUnseenFailure();
    await this.openPanel();
    if (!failure) return;
    if (failure.workflowKey && failure.runRef) {
      const address = {
        workflowKey: failure.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: failure.runRef,
      } as const;
      if (await this.runLifecycleService.runAddressExists(address)) {
        await this.runLifecycleService.switchClientToRunAddress(
          address,
          this.PANEL_CLIENT_ID
        );
      }
    }
    this.acknowledgeWorkflowView(failure.workflowId, null);
  }

  private updateStatusBar(): void {
    if (!this.statusBarSink) return;
    const activity = this.getWorkflowActivityTracker().buildSummary(
      this.workflowInstanceRegistry
        .getAllWorkflows()
        .map((instance) => instance.getSummary())
    );
    const harnessId = ConfigurationUtils.getIntegrationMode();
    this.statusBarSink.updateStatusBar(activity, {
      ...this.resolveDetectorIntegration(harnessId).getDetailedStatus(),
      harnessId,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────────────────────
  // CLI Watch Mode
  // ─────────────────────────────────────────────────────────────────────────

  private async setupExternalRunWatching(): Promise<void> {
    return this.externalRunWatchCoordinator.setupExternalRunWatching();
  }

  private async discoverWorktreesOnActivation(): Promise<void> {
    return this.externalRunWatchCoordinator.discoverWorktreesOnActivation();
  }
}
