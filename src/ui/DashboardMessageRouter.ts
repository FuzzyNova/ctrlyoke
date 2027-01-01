import * as fs from "fs/promises";
import * as path from "path";
import { getErrorMessage } from "../utils/ErrorUtils";
import { isWebLinkHref } from "../utils/WebLink";
import type {
  ActionResult,
  DashboardHostActions,
  NamedRoot,
} from "../core/HostPorts";
import {
  isExistingDirectory,
  resolveNamedRelativePath,
} from "../platform/WorkspaceRootResolver";
import {
  MESSAGE_TYPES,
  INLINE_FRAME_MODES,
  isInlineProjectionAllowedRequest,
  isInlineRunViewAllowedRequest,
  type ClientMessageType,
  FINAL_STEP_PHASES,
  HISTORY_TRASH_ACTIONS,
  SECRET_REGISTRY_ACTION_STATES,
  LOG_LEVELS,
  PANEL_CLIENT_ID,
  QUEUE_POSITION,
  APPEND_MODES,
  STEPS_PARALLEL_APPEND_REFUSAL,
  isAppendMode,
  isQueuePosition,
  USER_FEEDBACK_SEVERITY,
  isStatusLineHarnessId,
  isRerunConfirmationMode,
  END_CONDITION_SCRIPT_TYPES,
  HISTORY_SEARCH_COUNT_STATES,
  HISTORY_SEARCH_INDEX_STATES,
  SEARCH_HISTORY_ERROR_CODES,
  type EndConditionScriptType,
  type UserFeedbackSeverity,
  type WebviewLogLevel,
  VSCODE_COMMANDS,
  WORKTREE_MANAGEMENT_ACTIONS,
  COMPLETION_TRIGGERS,
  COMPLETION_SOURCES,
  type CompletionSource,
  type WorktreeManagementAction,
  WORKFLOW_VIEW_ADDRESS_KIND,
  DASHBOARD_ACTION_RESULT_STATUSES,
  DASHBOARD_HOST_ACTIONS,
  PATH_SELECTION_KINDS,
  PATH_SELECTION_TITLES,
  INLINE_COPY_REFUSAL_CODES,
  INLINE_EXTRACT_PHASES,
  INLINE_EXTRACT_REFUSAL_CODES,
  type InlineExtractPhase,
  INLINE_TEST_RUN_RESULT_STATUSES,
  INLINE_TEST_RUN_REFUSAL_REASONS,
} from "../types/DashboardConstants";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import {
  exportRunBundle,
  getRunBundleExportPreview,
} from "../core/orchestration/RunBundleExporter";
import { buildRunBundleExportOptions } from "../core/orchestration/RunBundleExportOptions";
import {
  RUN_BUNDLE_DIR_SUFFIX,
  RUN_IMPORT_STATUSES,
} from "../types/RunBundleTypes";
import { RunBundleImporter } from "../core/orchestration/RunBundleImporter";
import { RunImportPreviewService } from "../core/orchestration/RunImportPreview";
import { WorkflowLineageRepository } from "../core/orchestration/WorkflowLineageRepository";
import { CTRLYOKE_VERSION } from "../utils/BuildConfig";
import {
  UPDATE_CHECK_ACTIONS,
  type UpdateCheckAction,
} from "../types/UpdateCheckTypes";
import { HarnessCapabilityRegistry } from "../core/HarnessCapabilityRegistry";
import { getCliDistribution } from "../utils/CliAboutInfo";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
} from "../types/ServerUpdateTypes";
import type { ServerUpdatePreflight } from "../types/ServerUpdateTypes";
import { getPtyProcessManager } from "../core/harness/PtyProcessManager";
import {
  isInlineCopyProvenance,
  parseInlineCopyProvenanceChange,
  parseInlineWrapperTarget,
} from "../utils/InlineCopyProvenanceGuards";
import { Log } from "../utils/Log";
import { ProcessReplacingError } from "../utils/ProcessReplacementGate";
import {
  inlineProjectionRefusal,
  messageNamesInlineAddress,
  parseClientChildRunAddress,
  parseClientViewAddress,
} from "../utils/WorkflowViewAddress";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import type {
  ChildRunChangesMessage,
  ChildRunDeletedMessage,
  StepChildRunsMessage,
  WorkspaceSnapshotContentMessage,
} from "../types/WebviewMessageTypes";
import { isChildRunAddress } from "../types/SubWorkflowTypes";
import {
  changesMessageRunAddress,
  parseStepChildRunsParent,
} from "../utils/ChangesMessageRunAddress";
import { parseOutputBookmarkRequest } from "../utils/OutputBookmarkRequest";
import { isRunAddressWithin } from "../utils/ChildRunIdentity";
import type { DashboardSettingsSync } from "./DashboardSettingsSync";
import type { PostMessageFn } from "./DashboardClientEndpoint";
import type { WorkflowLibraryHandlers } from "./WorkflowLibraryHandlers";
import type {
  DeleteMcpFromHarnessMessage,
  DeleteMcpRegistryServerMessage,
  ExportMcpToHarnessMessage,
  ExecuteDraftMessage,
  SeedNewRunMessage,
  PrepareNewRunMessage,
  StartNewRunInsteadMessage,
  ContinueRunMessage,
  ContinueChildRunMessage,
  AppendAndContinueRunMessage,
  RunExecutionControlMessage,
  StopChildRunMessage,
  SetStartPositionMessage,
  ReorderPromptsMessage,
  DiscardContinuationMessage,
  ResolveRunDefinitionChangeMessage,
  RequestMcpConfigPreviewMessage,
  RequestMcpRegistrySearchMessage,
  RequestCommunityTemplateIndexMessage,
  InstallCommunityTemplateMessage,
  UninstallCommunityTemplateMessage,
  SaveMcpRegistryServerMessage,
  UndoPromptChangesMessage,
  RedoPromptChangesMessage,
  UndoWorkflowChangesMessage,
  RedoWorkflowChangesMessage,
  DevDashboardAction,
  RequestHarnessFilesMessage,
  ExportToHarnessMessage,
  ImportToCtrlYokeMessage,
  DeleteFromHarnessMessage,
  SyncAllToHarnessMessage,
  DeleteAllFromHarnessMessage,
  OpenHarnessDirMessage,
  RequestSkillsRegistrySearchMessage,
  RequestSkillsRegistryAuditsMessage,
  RequestRegistrySkillLocationMessage,
  InstallRegistrySkillMessage,
  ShowNativeFeedbackMessage,
  DisableStatusLineTrackingMessage,
  SetStatusLineFormatModeMessage,
  UpdateExternalRootDecisionMessage,
  BrowseAndAddExternalRootMessage,
  SpellingAddWordMessage,
  CreateEndConditionScriptMessage,
  RetryHarnessDetectionMessage,
  ClearWorkflowHistoryMessage,
  HistoryClearPreviewRequestMessage,
  HistoryTrashEntryActionMessage,
  HistoryTrashEmptyMessage,
  DeleteSecretMessage,
  SetSecretMessage,
  BatchApprovalResponseMessage,
  HeadlessApprovalResponseMessage,
  ChoiceResponseMessage,
  ExternalFileAccessRequestMessage,
  ServerPortFallbackInfo,
  HostedServerRunningInfo,
  DashboardHostActionResultMessage,
  WorktreeManagementActionResultMessage,
  SaveLspDefinitionMessage,
  DeleteLspDefinitionMessage,
  InstallLspServerMessage,
  RestartLspServerMessage,
  ValidateWorkflowDocumentMessage,
  RequestAttachmentTokenCountsMessage,
  ExitIdleTerminalsMessage,
  OpenInlineAddressMessage,
  EditInlineInNewRunMessage,
  OpenInlineProjectionMessage,
  CloseInlineProjectionMessage,
  LoadInlineTestRunsMessage,
  AppendInlineSubWorkflowMessage,
  CopyInlineDefinitionMessage,
  ExtractInlineDefinitionMessage,
  LoadInlineCopySourceMessage,
  RunInlineTestMessage,
  AboutInfoUpdatedMessage,
  UpdateCheckActionFailedMessage,
} from "../types/WebviewMessageTypes";
import type { OutputExecutionTarget } from "../types/OutputHistoryTypes";
import type {
  NormalizeSubWorkflowStepFileMessage,
  SubWorkflowStepFileValidatedMessage,
  SelectSubWorkflowStepFileMessage,
  SubWorkflowStepFileSelectedMessage,
  WorkflowVariantCreatedMessage,
  WorkflowVariantFailedMessage,
} from "../types/WebviewMessageTypes";
import { UndoRedoCoordinator } from "./UndoRedoCoordinator";
import { WorkflowMutationCoordinator } from "./WorkflowMutationCoordinator";
import { PromptEditorSupportService } from "./PromptEditorSupportService";
import type {
  ContextReferenceValidationOptions,
  ContextReferenceValidationResult,
  IdentifiedContextReference,
} from "../utils/PromptDiagnosticRules";
import { HarnessFileMessageService } from "./HarnessFileMessageService";
import { McpManagerService } from "./McpManagerService";
import { CommunityTemplateService } from "./CommunityTemplateService";
import { LanguageServerManagerService } from "./LanguageServerManagerService";
import { SecretRegistryService } from "./SecretRegistryService";
import { TerminalMessageHandlers } from "./TerminalMessageHandlers";
import { WorkflowStepHandlers } from "./WorkflowStepHandlers";
import {
  createDashboardClientContext,
  type DashboardClientContext,
} from "./DashboardClientContext";
import { HistorySearchService } from "../core/orchestration/HistorySearchService";
import { HistorySearchCancelledError } from "../core/orchestration/HistorySearchIndexService";
import {
  HistorySearchRegexTimeoutError,
  InvalidHistorySearchPatternError,
} from "../core/orchestration/HistorySearchMatcher";
import {
  normalizeHistorySearchFilters,
  normalizeHistorySearchQueryKey,
} from "../core/orchestration/HistorySearchFilters";
import type { HistorySearchFilters } from "../types/WorkflowTimelineTypes";
import { WorkflowVariantService } from "../core/orchestration/WorkflowVariantService";
import { redactExecutionPreview } from "../types/PreviewRedactor";
import { isWorktreeMergeSuccess } from "../utils/formatWorktreeOutcome";
import {
  LicenseSettingsHandlers,
  type LicenseActionService,
} from "./LicenseSettingsHandlers";
import { DashboardUserInteractionPort } from "./DashboardUserInteractionPort";
import { ExternalFileAccessRequests } from "./ExternalFileAccessRequests";
import { NullUserInteractionPort } from "./UserInteractionPort";

function isValidOutputExecutionTarget(
  value: unknown
): value is OutputExecutionTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  return (
    (target.kind === FINAL_STEP_PHASES.QUEUE &&
      Number.isInteger(target.stepIndex) &&
      (target.stepIndex as number) >= 0) ||
    (target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
      Number.isInteger(target.loopIndex) &&
      (target.loopIndex as number) >= 0)
  );
}

/** The action a refused sub-workflow step file is reported under. */
const SUB_WORKFLOW_STEP_FILE_ACTION = "use the workflow file for this step";

/**
 * A dispatch-table entry. Every handler receives the originating client's scope
 * explicitly; none of them may read it off the router.
 */
type WebviewMessageHandler = (
  message: any,
  ctx: DashboardClientContext
) => void | Promise<void>;

/**
 * Keyed by `ClientMessageType`, so a handler for a message the inline gate has
 * not classified (`INLINE_PROJECTION_MESSAGE_POLICY`) fails typecheck.
 */
type DispatchTable = Map<ClientMessageType, WebviewMessageHandler>;

type WorkflowVariantReply =
  WorkflowVariantCreatedMessage | WorkflowVariantFailedMessage;

interface WorkflowVariantRequestCacheEntry {
  reply: Promise<WorkflowVariantReply>;
  completedAt?: number;
}

interface LoadRunViewRouteEntry {
  promise: Promise<void>;
}

const WORKFLOW_VARIANT_REQUEST_CACHE_TTL_MS = 10 * 60 * 1000;
const WORKFLOW_VARIANT_REQUEST_CACHE_MAX_ENTRIES = 256;

/**
 * Every client shares one `routeQueue`, so a slow handler delays every later
 * queued message from every client. A message that runs or
 * waits longer than these is logged with its type and client so a stall can be
 * pinned on the handler that caused it.
 */
const SLOW_ROUTE_RUN_MS = 250;
const SLOW_ROUTE_WAIT_MS = 1000;

/**
 * Messages routed outside `routeQueue` because they wait on slow I/O, or are
 * too frequent to queue, and mutate no state other handlers depend on. Each
 * still replies only to a client that is connected when it finishes.
 */
const OFF_QUEUE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  // Harness probes can spawn shells and several CLI processes.
  MESSAGE_TYPES.RETRY_HARNESS_DETECTION,
  // Forwarded client log lines. Queued, they were timestamped when the queue
  // reached them (seconds late behind a slow handler) and a chatty client
  // delayed every other client's commands.
  MESSAGE_TYPES.LOG_MESSAGE,
  MESSAGE_TYPES.REQUEST_COMPLETIONS,
  // These handlers only create/read standalone files or resolve a preview URI;
  // they do not touch state that other serialized handlers depend on.
  MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE,
  MESSAGE_TYPES.SAVE_PASTED_IMAGE,
  MESSAGE_TYPES.SAVE_DROPPED_FILE,
  MESSAGE_TYPES.RESOLVE_DROPPED_URI,
  MESSAGE_TYPES.SAVE_OUTPUT_SNAPSHOT,
  MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI,
  MESSAGE_TYPES.REQUEST_SECRET_REGISTRY,
  // Waits on a dialog a person answers; queued, it would freeze every client.
  MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS,
  // Read-only: a step's snapshot is looked up from run storage, and the first
  // request on a large run streams its timeline for about a second. Queued, it
  // held every other client's messages (the page requests included) behind it.
  MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
  MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_SEARCH,
  MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_AUDITS,
  MESSAGE_TYPES.REQUEST_REGISTRY_SKILL_LOCATION,
  MESSAGE_TYPES.INSTALL_REGISTRY_SKILL,
  MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_UPDATE_CHECK,
  // Community template downloads wait on the network; an install only adds
  // a new file to a custom-template folder.
  MESSAGE_TYPES.REQUEST_COMMUNITY_TEMPLATE_INDEX,
  MESSAGE_TYPES.INSTALL_COMMUNITY_TEMPLATE,
]);

/**
 * Messages that can start or resume execution. A STOP_RUN skips `routeQueue`
 * unless one of these that could start the run it targets is still waiting,
 * because overtaking it would stop nothing and then let the run start. The
 * addressed ones block only their own run; the rest act on whatever the
 * client is viewing, so they block every STOP_RUN.
 */
const ADDRESSED_RUN_START_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.RESUME_RUN,
  MESSAGE_TYPES.CONTINUE_RUN,
  MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN,
]);
const UNADDRESSED_RUN_START_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.RUN,
  MESSAGE_TYPES.RESUME,
  MESSAGE_TYPES.EXECUTE_PROMPT,
]);
const ANY_RUN_KEY = "*";

/**
 * The run a waiting message could start, as a `pendingRunStarts` key, or
 * `undefined` when the message cannot start one.
 */
function getRunStartKey(message: any): string | undefined {
  const type = message?.type;
  if (UNADDRESSED_RUN_START_MESSAGE_TYPES.has(type)) return ANY_RUN_KEY;
  if (!ADDRESSED_RUN_START_MESSAGE_TYPES.has(type)) return undefined;
  return getRunAddressKey(message.address) ?? ANY_RUN_KEY;
}

function getRunAddressKey(address: unknown): string | undefined {
  if (!address || typeof address !== "object") return undefined;
  const run = address as {
    kind?: unknown;
    workflowKey?: unknown;
    runRef?: unknown;
  };
  if (
    run.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
    typeof run.workflowKey !== "string" ||
    typeof run.runRef !== "string"
  ) {
    return undefined;
  }
  return `${run.workflowKey}\0${run.runRef}`;
}

/**
 * The history searches one client currently has in flight, all of them for
 * the same `listingKey`. See `DashboardMessageRouter.beginHistorySearch`.
 */
interface HistorySearchClientRegistration {
  listingKey: string;
  controllers: Set<AbortController>;
}

/**
 * Identifies the result set a SEARCH_HISTORY message belongs to, so paging
 * requests for one listing can be told apart from a genuinely new search.
 * Deliberately built from the same normalization the index service keys its
 * snapshots by (`normalizeHistorySearchFilters`), so two messages that would
 * be answered from one snapshot are never treated as rival listings here.
 */
function getHistorySearchListingKey(message: {
  query?: unknown;
  filters?: unknown;
  deep?: unknown;
  regex?: unknown;
}): string {
  const regex = message.regex === true;
  const query =
    typeof message.query === "string"
      ? normalizeHistorySearchQueryKey(message.query, regex)
      : "";
  const filters =
    message.filters && typeof message.filters === "object"
      ? (message.filters as HistorySearchFilters)
      : undefined;
  return JSON.stringify({
    query,
    filters: normalizeHistorySearchFilters(filters),
    deep: message.deep === true,
    regex,
  });
}

function logSlowRoute(
  type: unknown,
  clientId: string,
  enqueuedAt: number,
  startedAt: number
): void {
  const waitMs = Math.round(startedAt - enqueuedAt);
  const runMs = Math.round(performance.now() - startedAt);
  if (runMs < SLOW_ROUTE_RUN_MS && waitMs < SLOW_ROUTE_WAIT_MS) return;
  Log.debug(
    `[RouteTiming] slow route type=${String(type)} client=${clientId} waitMs=${waitMs} runMs=${runMs}`
  );
}

function isUserFeedbackSeverity(value: unknown): value is UserFeedbackSeverity {
  return (
    value === USER_FEEDBACK_SEVERITY.INFO ||
    value === USER_FEEDBACK_SEVERITY.SUCCESS ||
    value === USER_FEEDBACK_SEVERITY.WARNING ||
    value === USER_FEEDBACK_SEVERITY.ERROR
  );
}

function isEndConditionScriptType(
  value: unknown
): value is EndConditionScriptType {
  return Object.values(END_CONDITION_SCRIPT_TYPES).includes(
    value as EndConditionScriptType
  );
}

function describeWorktreeActionSuccess(
  action: WorktreeManagementAction,
  target: string
): string {
  switch (action) {
    case WORKTREE_MANAGEMENT_ACTIONS.REMOVE:
      return `Worktree removed: "${target}".`;
    case WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE:
      return `Worktree force-removed: "${target}".`;
    case WORKTREE_MANAGEMENT_ACTIONS.PRUNE:
      return "Stale Git worktree entries pruned.";
    case WORKTREE_MANAGEMENT_ACTIONS.REPAIR:
      return `Worktree entry repaired: "${target}".`;
    case WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH:
      return `Branch deleted: "${target}".`;
    default:
      return `Worktree action "${action}" completed.`;
  }
}

/**
 * DashboardMessageRouter
 *
 * Dispatch table replacing the giant switch statement in CtrlYokeWebviewProvider.
 * Routes incoming webview messages to the appropriate handler on the provider,
 * DashboardSettingsSync, or WorkflowLibraryHandlers.
 *
 * Each handler function is registered in the dispatch table at construction time.
 */
export class DashboardMessageRouter {
  private readonly unsubscribeServerUpdate?: () => void;
  private serverUpdatePreflight?: Promise<ServerUpdatePreflight>;
  private routeQueue: Promise<void> = Promise.resolve();
  // Run-start messages waiting in `routeQueue`, counted per run key (see
  // `getRunStartKey`). A STOP_RUN skips the queue only while its run has none.
  private readonly pendingRunStarts = new Map<string, number>();
  private readonly loadRunViewRoutes = new Map<string, LoadRunViewRouteEntry>();
  private readonly loadRunViewConnectionIds = new WeakMap<
    PostMessageFn,
    number
  >();
  private nextLoadRunViewConnectionId = 1;
  private readonly externalFileAccessRequests =
    new ExternalFileAccessRequests();
  private readonly clientInteractionPorts = new Map<
    string,
    DashboardUserInteractionPort
  >();
  private readonly clientRouteEpochs = new Map<string, number>();
  private themeVarsCapturedCallback?: (vars: Record<string, string>) => void;

  private readonly handlers: DispatchTable;
  private readonly undoRedoCoordinator: UndoRedoCoordinator;
  private readonly mutationCoordinator: WorkflowMutationCoordinator;
  private readonly promptEditorSupport: PromptEditorSupportService;
  private readonly harnessFiles: HarnessFileMessageService;
  private readonly mcpManager: McpManagerService;
  private readonly communityTemplates: CommunityTemplateService;
  readonly languageServerManager: LanguageServerManagerService;
  private readonly terminalHandlers: TerminalMessageHandlers;
  private readonly workflowStepHandlers: WorkflowStepHandlers;
  private readonly licenseHandlers: LicenseSettingsHandlers;
  private readonly workflowVariantRequests = new Map<
    string,
    WorkflowVariantRequestCacheEntry
  >();
  // One entry per client with in-flight history searches, holding every
  // controller for the listing (query + filters) that client is currently
  // showing. A SEARCH_HISTORY message for a *different* listing aborts them
  // all; one for the same listing joins them — see `beginHistorySearch()`.
  private readonly historySearchAbortControllers = new Map<
    string,
    HistorySearchClientRegistration
  >();
  private readonly completionAbortControllers = new Map<
    string,
    Map<CompletionSource, AbortController>
  >();

  constructor(
    private readonly defaultPostMessage: PostMessageFn,
    private readonly settingsSync: DashboardSettingsSync,
    private readonly serializer: WorkflowLibraryHandlers,
    private readonly getOrchestrator: () => WorkflowOrchestrator | undefined,
    private readonly historySearchService: HistorySearchService,
    private readonly callbacks: WebviewRouterCallbacks,
    private readonly secretRegistry?: SecretRegistryService,
    licenseService?: LicenseActionService,
    private readonly hostDependencies: WebviewRouterHostDependencies = {
      actions: {
        openWorkspaceTarget: async () => ({
          status: DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
        }),
      },
      getNamedRoots: () => [],
    }
  ) {
    this.undoRedoCoordinator = new UndoRedoCoordinator(getOrchestrator, () => {
      const namedWorkspaceRoots = this.hostDependencies.getNamedRoots();
      const executionRoot =
        this.hostDependencies.getWorkspaceRoot?.() ??
        namedWorkspaceRoots[0]?.fsPath ??
        process.cwd();
      return { executionRoot, namedWorkspaceRoots };
    });
    this.mutationCoordinator = new WorkflowMutationCoordinator(getOrchestrator);
    this.promptEditorSupport = new PromptEditorSupportService(
      () => this.getWorkspaceRoot(),
      getOrchestrator,
      (absolutePath) => this.callbacks.resolveImageWebviewUri?.(absolutePath),
      secretRegistry,
      this.hostDependencies.actions,
      this.hostDependencies.getNamedRoots,
      this.hostDependencies.getTrustedRoots ?? (() => []),
      this.hostDependencies.fileWatcherFactory,
      this.hostDependencies.completionCore
    );
    this.harnessFiles = new HarnessFileMessageService(
      () => this.getWorkspaceRoot(),
      this.hostDependencies.actions,
      async () => this.callbacks.onHarnessFilesChanged?.()
    );
    this.mcpManager = new McpManagerService(() => this.getWorkspaceRoot());
    this.communityTemplates = new CommunityTemplateService({
      hasUnmarkedCommunityInstallCandidate: (name, scope, expectedFile) =>
        this.serializer.hasUnmarkedCommunityInstallCandidate(
          name,
          scope,
          expectedFile
        ),
      installTemplateContent: (name, scope, format, content, installFile) =>
        this.serializer.installTemplateContent(
          name,
          scope,
          format,
          content,
          installFile
        ),
      markLegacyCommunityInstall: (name, scope, format, installFile, content) =>
        this.serializer.markLegacyCommunityInstall(
          name,
          scope,
          format,
          installFile,
          content
        ),
      uninstallTemplate: (name, scope) =>
        this.serializer.uninstallCommunityTemplate(name, scope),
      clearSavedValues: async (templateId, ctx) => {
        await this.serializer.clearTemplateVariableDefaults(
          templateId,
          ctx.postMessage
        );
        // Settings → Templates reads per-scope values from the full payload.
        await this.settingsSync.handleGlobalSettingsLoadRequest(
          ctx.postMessage
        );
      },
      refreshTemplateCatalog: (ctx) =>
        this.serializer.handleTemplateCatalogRequest(ctx.postMessage),
    });
    this.languageServerManager = new LanguageServerManagerService(() =>
      this.getWorkspaceRoot()
    );
    this.terminalHandlers = new TerminalMessageHandlers(
      () => this.getOrchestrator()?.getUserFeedbackSink(),
      undefined,
      (workflowId) => this.resolveShellCwd(workflowId)
    );
    this.workflowStepHandlers = new WorkflowStepHandlers(
      getOrchestrator,
      settingsSync,
      this.mutationCoordinator
    );
    this.licenseHandlers = new LicenseSettingsHandlers(licenseService);
    this.handlers = this.buildDispatchTable();
    this.unsubscribeServerUpdate =
      this.hostDependencies.serverUpdate?.subscribe((state) =>
        (this.hostDependencies.broadcastMessage ?? this.defaultPostMessage)({
          type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
          state,
        })
      );
  }

  dispose(): void {
    this.unsubscribeServerUpdate?.();
  }

  /** Validate prompt references for a host with no webview client (VS Code diagnostics). */
  validateContextReferences(
    references: IdentifiedContextReference[],
    sourceDefinitionPath: string | undefined,
    options: ContextReferenceValidationOptions
  ): Promise<ContextReferenceValidationResult[]> {
    return this.promptEditorSupport.validateContextReferences(
      references,
      sourceDefinitionPath,
      options
    );
  }

  setThemeVarsCapturedCallback(
    cb: ((vars: Record<string, string>) => void) | undefined
  ): void {
    this.themeVarsCapturedCallback = cb;
  }

  /**
   * Route a webview message to the appropriate handler.
   *
   * The sending client's scope is resolved once, here, and then passed by value
   * to the handler. Handlers must not reach back to the router for it — see
   * {@link DashboardClientContext} for why holding it as router state was unsafe.
   */
  async route(message: any, options?: WebviewRouteOptions): Promise<void> {
    const clientId = options?.clientTag ?? PANEL_CLIENT_ID;
    const postMessage = options?.postMessage ?? this.defaultPostMessage;
    const loadRunViewKey =
      message?.type === MESSAGE_TYPES.LOAD_RUN_VIEW &&
      typeof message.requestId === "string"
        ? `${clientId}\0${this.getLoadRunViewConnectionId(postMessage)}\0${message.requestId}`
        : undefined;
    if (loadRunViewKey) {
      const existing = this.loadRunViewRoutes.get(loadRunViewKey);
      if (existing) {
        await existing.promise;
        return;
      }
    }
    const interactionPort = this.getClientInteractionPort(
      clientId,
      postMessage
    );
    let ctx = createDashboardClientContext(
      clientId,
      postMessage,
      interactionPort
    );
    let completionController: AbortController | undefined;
    let completionSource: CompletionSource | undefined;
    if (message?.type === MESSAGE_TYPES.REQUEST_COMPLETIONS) {
      completionSource =
        message.trigger === COMPLETION_TRIGGERS.PATH
          ? COMPLETION_SOURCES.PATH
          : COMPLETION_SOURCES.CUSTOM;
      let clientControllers = this.completionAbortControllers.get(clientId);
      if (!clientControllers) {
        clientControllers = new Map<CompletionSource, AbortController>();
        this.completionAbortControllers.set(clientId, clientControllers);
      }
      clientControllers.get(completionSource)?.abort();
      completionController = new AbortController();
      clientControllers.set(completionSource, completionController);
      ctx = { ...ctx, completionAbortSignal: completionController.signal };
    }
    if (OFF_QUEUE_MESSAGE_TYPES.has(message?.type)) {
      // These can take seconds (credential-store reads on Windows, requests to
      // skills.sh and GitHub). Keep them outside the shared routeQueue, and
      // suppress a reply if this browser disconnected while one was running.
      const epoch = this.clientRouteEpochs.get(clientId) ?? 0;
      const originalEmit = ctx.emit;
      ctx = {
        ...ctx,
        emit: (reply) => {
          if ((this.clientRouteEpochs.get(clientId) ?? 0) === epoch) {
            originalEmit(reply);
          }
        },
      };
      try {
        await this.routeSingleMessage(message, ctx);
      } finally {
        if (completionController?.signal.aborted) {
          ctx.emit({
            type: MESSAGE_TYPES.COMPLETIONS_RESPONSE,
            items: [],
            from: message.position,
            seq: message.seq,
            partial: false,
          });
        }
        if (
          completionController &&
          completionSource &&
          this.completionAbortControllers
            .get(clientId)
            ?.get(completionSource) === completionController
        ) {
          const clientControllers =
            this.completionAbortControllers.get(clientId);
          clientControllers?.delete(completionSource);
          if (clientControllers?.size === 0) {
            this.completionAbortControllers.delete(clientId);
          }
        }
      }
      return;
    }
    let releaseHistorySearch: (() => void) | undefined;
    let deferHistorySearchRelease = false;
    if (message?.type === MESSAGE_TYPES.SEARCH_HISTORY) {
      // Called synchronously, before this message is queued behind whatever
      // is already routing: every message shares `routeQueue`, so a search
      // handler already running won't be pre-empted by the queue reaching
      // this one — it has to notice the abort itself. See the SEARCH_HISTORY
      // handler and HistorySearchIndexService's scan cancellation.
      const registration = this.beginHistorySearch(
        clientId,
        getHistorySearchListingKey(message)
      );
      ctx = {
        ...ctx,
        historySearchAbortSignal: registration.signal,
        deferHistorySearchRelease: () => {
          deferHistorySearchRelease = true;
          return registration.release;
        },
      };
      releaseHistorySearch = registration.release;
    }
    if (
      message?.type === MESSAGE_TYPES.BATCH_APPROVAL_RESPONSE ||
      message?.type === MESSAGE_TYPES.CHOICE_RESPONSE ||
      message?.type === MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL
    ) {
      await this.routeSingleMessage(message, ctx);
      return;
    }
    if (this.canStopSkipQueue(message)) {
      // Stop is what the user reaches for while a slow handler holds the
      // queue, so it must not wait behind one. See `getRunStartKey`.
      await this.routeSingleMessage(message, ctx);
      return;
    }
    const runStartKey = getRunStartKey(message);
    if (runStartKey) this.adjustPendingRunStarts(runStartKey, 1);
    const enqueuedAt = performance.now();
    this.routeQueue = this.routeQueue.then(async () => {
      const startedAt = performance.now();
      try {
        await this.routeSingleMessage(message, ctx);
      } finally {
        if (runStartKey) this.adjustPendingRunStarts(runStartKey, -1);
        if (!deferHistorySearchRelease) releaseHistorySearch?.();
        logSlowRoute(message?.type, clientId, enqueuedAt, startedAt);
      }
    });

    const queuedRoute = this.routeQueue;
    if (loadRunViewKey) {
      this.loadRunViewRoutes.set(loadRunViewKey, {
        promise: queuedRoute,
      });
    }
    try {
      await queuedRoute;
    } finally {
      if (
        loadRunViewKey &&
        this.loadRunViewRoutes.get(loadRunViewKey)?.promise === queuedRoute
      ) {
        this.loadRunViewRoutes.delete(loadRunViewKey);
      }
    }
  }

  private canStopSkipQueue(message: any): boolean {
    if (message?.type !== MESSAGE_TYPES.STOP_RUN) return false;
    const runKey = getRunAddressKey(message.address);
    return (
      runKey !== undefined &&
      !this.pendingRunStarts.has(runKey) &&
      !this.pendingRunStarts.has(ANY_RUN_KEY)
    );
  }

  private adjustPendingRunStarts(runKey: string, delta: 1 | -1): void {
    const count = (this.pendingRunStarts.get(runKey) ?? 0) + delta;
    if (count > 0) {
      this.pendingRunStarts.set(runKey, count);
    } else {
      this.pendingRunStarts.delete(runKey);
    }
  }

  /**
   * Registers a history search for `clientId` and returns its cancellation
   * signal, aborting only the searches this one actually supersedes.
   *
   * Supersession is scoped to the *listing* (query plus filters), not to the
   * client: scrolling a result set issues one SEARCH_HISTORY per page, and
   * those are additive — each extends the same scan a little further, and
   * every one of them owes the webview a response, because a page with no
   * response leaves its rows stuck as placeholders forever (the webview
   * requests each offset exactly once). Only a genuinely different listing —
   * the user typed something else, or changed a filter — makes the in-flight
   * work worthless, and that is the case worth aborting.
   */
  private beginHistorySearch(
    clientId: string,
    listingKey: string
  ): { signal: AbortSignal; release: () => void } {
    const existing = this.historySearchAbortControllers.get(clientId);
    let entry = existing;
    if (existing && existing.listingKey !== listingKey) {
      for (const controller of existing.controllers) {
        controller.abort();
      }
      entry = undefined;
    }
    if (!entry) {
      entry = { listingKey, controllers: new Set<AbortController>() };
      this.historySearchAbortControllers.set(clientId, entry);
    }

    const controller = new AbortController();
    entry.controllers.add(controller);
    const owningEntry = entry;
    return {
      signal: controller.signal,
      release: () => {
        owningEntry.controllers.delete(controller);
      },
    };
  }

  disposeClient(clientId: string): void {
    this.clientRouteEpochs.set(
      clientId,
      (this.clientRouteEpochs.get(clientId) ?? 0) + 1
    );
    this.languageServerManager.disposeClient(clientId);
    for (const controller of this.completionAbortControllers
      .get(clientId)
      ?.values() ?? []) {
      controller.abort();
    }
    this.completionAbortControllers.delete(clientId);
    this.clientInteractionPorts.get(clientId)?.disposeAllPending();
    this.clientInteractionPorts.delete(clientId);
    for (const controller of this.historySearchAbortControllers.get(clientId)
      ?.controllers ?? []) {
      controller.abort();
    }
    this.historySearchAbortControllers.delete(clientId);
  }

  /**
   * Hosted routes receive one stable send function per WebSocket. Include that
   * identity in LOAD_RUN_VIEW de-duplication so a reconnect gets its own load
   * and can replace the per-client view sink with its live transport.
   */
  private getLoadRunViewConnectionId(postMessage: PostMessageFn): number {
    const existingId = this.loadRunViewConnectionIds.get(postMessage);
    if (existingId !== undefined) return existingId;
    const connectionId = this.nextLoadRunViewConnectionId++;
    this.loadRunViewConnectionIds.set(postMessage, connectionId);
    return connectionId;
  }

  private getClientInteractionPort(
    clientId: string,
    postMessage: PostMessageFn
  ): DashboardUserInteractionPort {
    const existing = this.clientInteractionPorts.get(clientId);
    if (existing) return existing;

    const port = new DashboardUserInteractionPort(postMessage, () => true);
    this.clientInteractionPorts.set(clientId, port);
    return port;
  }

  private async completeBrowserReadyAfterStartup(
    ctx: DashboardClientContext,
    orchestrator: WorkflowOrchestrator
  ): Promise<void> {
    try {
      const loadedWorkflowId = await orchestrator.awaitStartupAutoLoad();
      const alreadyReplayed = orchestrator.hasViewedWorkflow(ctx.clientId);
      if (loadedWorkflowId && !alreadyReplayed) {
        await orchestrator.replayWorkflowStateTo(
          loadedWorkflowId,
          ctx.postMessage,
          ctx.clientId
        );
      }

      await this.settingsSync.sendWorkflowPropertiesToSettings(
        ctx.postMessage,
        ctx.clientId
      );
      this.settingsSync.sendStartupComplete(ctx.postMessage);
    } catch (error) {
      Log.error(
        `[DashboardMessageRouter] browser READY follow-up failed clientId=${ctx.clientId}: ${getErrorMessage(error)}`
      );
    }
  }

  /**
   * Whether the inline gate admits `message` from a client that has frames: a
   * definition-mode frame serves the projection allowlist, a run-mode frame
   * (which shows a child run) the child-run one, whose live controls pass only
   * while the client is bound to that live child.
   */
  private isAllowedWhileInline(
    message: unknown,
    ctx: DashboardClientContext
  ): boolean {
    const orchestrator = this.getOrchestrator();
    return orchestrator?.inlineProjectionTopFrameMode?.(ctx.clientId) ===
      INLINE_FRAME_MODES.RUN
      ? isInlineRunViewAllowedRequest(message, {
          boundToLiveChild: orchestrator.isBoundToLiveChildRun?.(ctx.clientId),
          namesShownRun: orchestrator.namesShownChildRun?.(
            ctx.clientId,
            message
          ),
          joinedChild: orchestrator.showsJoinedChildRun?.(ctx.clientId),
          preparingChild: orchestrator.isDirectContinuePreparing?.(
            ctx.clientId
          ),
        })
      : isInlineProjectionAllowedRequest(message);
  }

  private async routeSingleMessage(
    message: any,
    ctx: DashboardClientContext
  ): Promise<void> {
    // The bound executor remains the parent while a projection is open. Gate
    // even messages without an address before they can reach that executor.
    if (
      this.getOrchestrator()?.hasInlineProjectionFrames?.(ctx.clientId) &&
      !this.isAllowedWhileInline(message, ctx)
    ) {
      Log.warn(
        `[DashboardMessageRouter] Refused ${String(message?.type)}${
          message?.type === MESSAGE_TYPES.EXECUTE_PROMPT
            ? ` (action ${String(message?.action)})`
            : ""
        } while clientId=${ctx.clientId} has an inline projection open`
      );
      const refusal: import("../types/WebviewMessageTypes").InlineProjectionActionRefusedMessage =
        {
          type: MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED,
          action: String(message?.type),
          ...(typeof message?.requestId === "string"
            ? { requestId: message.requestId }
            : {}),
        };
      ctx.emit(refusal);
      return;
    }
    // Only the host opens an inline projection, and only the allow-listed
    // messages serve one (each definition edit's orchestrator method has an
    // `inline` dispatch arm). Any other message naming an INLINE address is
    // refused before its handler can read it as its base draft or run. READY
    // is exempt: the host reopens its `preferredViewAddress` chain itself.
    if (
      message?.type !== MESSAGE_TYPES.READY &&
      (message?.type === MESSAGE_TYPES.LOAD_RUN_VIEW ||
        !(this.getOrchestrator()?.hasInlineProjectionFrames?.(ctx.clientId)
          ? this.isAllowedWhileInline(message, ctx)
          : isInlineProjectionAllowedRequest(message))) &&
      messageNamesInlineAddress(message)
    ) {
      const refusal = inlineProjectionRefusal(String(message?.type));
      Log.warn(`[DashboardMessageRouter] ${getErrorMessage(refusal)}`);
      await this.mutationCoordinator.reportActionFailure(
        ctx,
        String(message?.type),
        refusal,
        typeof message?.requestId === "string" ? message.requestId : undefined
      );
      return;
    }
    try {
      const handler = this.handlers.get(message.type);
      if (handler) {
        await handler(message, ctx);
      } else {
        Log.warn(
          `[DashboardMessageRouter] Unknown message type: ${message.type}`
        );
      }
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      Log.error(
        `[DashboardMessageRouter] Error handling webview message (${message.type}):`,
        errorMsg
      );
      // An addressed mutation that throws here never reached its success path,
      // so the client was never handed the revisions its next mutation needs.
      // Left alone, one rejection wedges every later edit on that address.
      if (
        error instanceof ProcessReplacingError ||
        message?.mutation ||
        message?.expectedDefinitionRevision !== undefined
      ) {
        await this.mutationCoordinator.reportActionFailure(
          ctx,
          message.type,
          error
        );
      }
    }
  }

  // ============================================================================
  // Dispatch Table
  // ============================================================================

  private buildDispatchTable(): DispatchTable {
    const table: DispatchTable = new Map();
    this.registerLifecycle(table);
    this.registerUserFeedback(table);
    this.registerDevActions(table);
    this.registerWorkflowControl(table);
    this.registerPromptEditor(table);
    this.registerEditorSupport(table);
    this.registerMcpManager(table);
    this.registerLanguageServerManager(table);
    this.registerSecretRegistry(table);
    this.registerUserInteraction(table);
    this.registerHarnessFiles(table);
    this.registerOutputHistory(table);
    this.registerWorkflowVariants(table);
    this.registerWorkflowModal(table);
    this.registerWorkflowStatus(table);
    this.registerHistoryTrash(table);
    this.registerSettings(table);
    this.registerLicense(table);
    this.registerSaveWorkflow(table);
    this.registerMultiWorkflow(table);
    this.registerRunLifecycle(table);
    this.registerUndoRedo(table);
    this.registerTerminal(table);
    this.registerWorkspaceInit(table);
    return table;
  }

  private reportUpdateCheckFailure(
    ctx: DashboardClientContext,
    action: UpdateCheckAction,
    error: unknown
  ): void {
    Log.warn(
      `[DashboardMessageRouter] Update check ${action} failed: ${getErrorMessage(error)}`
    );
    const message: UpdateCheckActionFailedMessage = {
      type: MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED,
      action,
      error: getErrorMessage(error),
    };
    ctx.postMessage(message);
  }

  private registerLicense(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.ACTIVATE_LICENSE_KEY, (message, ctx) =>
      this.licenseHandlers.handleActivateLicenseKey(message, ctx)
    );
    table.set(MESSAGE_TYPES.IMPORT_LICENSE_FILE, (message, ctx) =>
      this.licenseHandlers.handleImportLicenseFile(message, ctx)
    );
    table.set(MESSAGE_TYPES.DEACTIVATE_LICENSE, (_message, ctx) =>
      this.licenseHandlers.handleDeactivateLicense(ctx)
    );
    table.set(MESSAGE_TYPES.REQUEST_LICENSE_MACHINES, (_message, ctx) =>
      this.licenseHandlers.handleRequestLicenseMachines(ctx)
    );
    table.set(MESSAGE_TYPES.REQUEST_ABOUT_INFO, (_message, ctx) => {
      const packageRoot =
        this.hostDependencies.getExtensionPath?.() ?? process.cwd();
      const message: AboutInfoUpdatedMessage = {
        type: MESSAGE_TYPES.ABOUT_INFO_UPDATED,
        version: CTRLYOKE_VERSION,
        distribution: getCliDistribution(packageRoot),
        nodeVersion: process.version,
        packageRoot,
        harnesses:
          HarnessCapabilityRegistry.getDocumentationFacts().harnesses.map(
            ({ harnessId, versionPolicy }) => ({
              harnessId,
              minimumVersion: versionPolicy.minimum,
              testedWithVersion: versionPolicy.testedWith,
            })
          ),
      };
      ctx.postMessage(message);
    });
    table.set(MESSAGE_TYPES.CHECK_FOR_UPDATES, (_message, ctx) => {
      const updateCheck = this.hostDependencies.updateCheck;
      // Not awaited: the request must not hold up the shared route queue.
      void updateCheck
        ?.checkNow()
        .catch((error: unknown) =>
          this.reportUpdateCheckFailure(ctx, UPDATE_CHECK_ACTIONS.CHECK, error)
        );
    });
    table.set(MESSAGE_TYPES.START_SERVER_UPDATE, (message) => {
      const serverUpdate = this.hostDependencies.serverUpdate;
      if (
        !serverUpdate ||
        Object.keys(message).some(
          (key) => !["type", "operation", "whenIdle"].includes(key)
        ) ||
        !Object.values(SERVER_UPDATE_OPERATIONS).includes(message.operation) ||
        typeof message.whenIdle !== "boolean"
      )
        return;
      const operation = message.operation;
      // Starting an install/restart must not hold the shared route queue. State
      // changes are broadcast independently as the service advances.
      void (operation === SERVER_UPDATE_OPERATIONS.UPDATE
        ? serverUpdate.updateAndRestart({ whenIdle: message.whenIdle })
        : serverUpdate.restartToFinishUpdate({ whenIdle: message.whenIdle }));
    });
    table.set(MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT, () => {
      this.hostDependencies.serverUpdate?.cancelWaiting();
    });
    table.set(MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE, () => {
      this.hostDependencies.serverUpdate?.dismissFailure();
    });
    table.set(MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS, (message, ctx) => {
      const serverUpdate = this.hostDependencies.serverUpdate;
      if (
        !serverUpdate ||
        typeof message.requestId !== "string" ||
        !message.requestId
      )
        return;
      const requestId = message.requestId;
      // The preflight runs npm, so refreshing the counts reuses the last one.
      const preflight =
        (message.reusePreflight === true && this.serverUpdatePreflight) ||
        serverUpdate.preflight().catch((): ServerUpdatePreflight => ({
          possible: false,
          reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
        }));
      this.serverUpdatePreflight = preflight;
      void preflight.then((result) =>
        ctx.postMessage({
          type: MESSAGE_TYPES.SERVER_UPDATE_DETAILS,
          requestId,
          preflight: result,
          canRestart: serverUpdate.canRestart(),
          runningWorkflows:
            this.getOrchestrator()?.countRunningWorkflows() ?? 0,
          openTerminals: getPtyProcessManager()?.getAllTabs().length ?? 0,
        })
      );
    });
    table.set(
      MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT,
      async (message, ctx) => {
        const updateCheck = this.hostDependencies.updateCheck;
        if (!updateCheck || typeof message.enabled !== "boolean") return;
        try {
          await updateCheck.answerConsent(message.enabled);
        } catch (error) {
          this.reportUpdateCheckFailure(
            ctx,
            UPDATE_CHECK_ACTIONS.CONSENT,
            error
          );
        }
      }
    );
    table.set(MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE, (_message, ctx) =>
      this.licenseHandlers.handleRequestLicenseSeatUsage(ctx)
    );
    table.set(MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE, (message, ctx) =>
      this.licenseHandlers.handleDeactivateLicenseMachine(message, ctx)
    );
  }

  /** Webview replies to UserInteractionPort batch and choice requests. */
  private registerUserInteraction(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.BATCH_APPROVAL_RESPONSE, (message, ctx) => {
      const request = message as BatchApprovalResponseMessage;
      this.clientInteractionPorts
        .get(ctx.clientId)
        ?.handleResponse(request.id, request.result ?? undefined);
      this.callbacks.handleBatchApprovalResponse?.(
        request.id,
        request.result ?? undefined
      );
    });
    table.set(
      MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS,
      async (message, ctx) => {
        const { requestId, path } = message as ExternalFileAccessRequestMessage;
        if (typeof requestId !== "string" || typeof path !== "string") return;
        const granted = await this.externalFileAccessRequests.request(
          ctx.clientId,
          path,
          {
            port: ctx.interactionPort ?? new NullUserInteractionPort(),
            workspaceRoot: this.getWorkspaceRoot(),
            namedRoots: this.hostDependencies.getNamedRoots(),
          }
        );
        ctx.emit({
          type: MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT,
          requestId,
          granted,
        });
      }
    );
    table.set(MESSAGE_TYPES.CHOICE_RESPONSE, (message, ctx) => {
      const request = message as ChoiceResponseMessage;
      this.clientInteractionPorts
        .get(ctx.clientId)
        ?.handleChoiceResponse(request.id, request.value ?? undefined);
      this.callbacks.handleChoiceResponse?.(
        request.id,
        request.value ?? undefined
      );
    });
  }

  private registerUserFeedback(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK, (message) => {
      if (!this.callbacks.handleNativeFeedback) {
        return;
      }

      if (
        !isUserFeedbackSeverity(message.severity) ||
        typeof message.message !== "string"
      ) {
        return;
      }

      this.callbacks.handleNativeFeedback({
        severity: message.severity,
        message: message.message,
        detail: typeof message.detail === "string" ? message.detail : undefined,
      });
    });
  }

  private registerLifecycle(table: DispatchTable): void {
    // ── Lifecycle ──────────────────────────────────────────────────────────
    table.set(MESSAGE_TYPES.READY, async (message, ctx) => {
      if (ctx.clientId === PANEL_CLIENT_ID) {
        // Cancel RECONNECT retries before any awaited startup work so a valid
        // panel READY immediately stops further nudges from the extension.
        const shouldHandleReady = this.callbacks.onPanelReady?.(
          typeof message.pageLoadId === "string"
            ? message.pageLoadId
            : undefined
        );
        if (shouldHandleReady === false) {
          Log.debug(
            "[DashboardMessageRouter] Ignoring duplicate panel READY for the current webview"
          );
          return;
        }
        // Before any await: the orchestrator's panel-absent grace timer must
        // see this READY as in flight, not missing.
        this.getOrchestrator()?.notePanelReadyStarted();
      }
      await this.settingsSync.sendInitialState(ctx.postMessage, ctx.clientId);
      // Tell the webview its own client identity so it can compute isController
      ctx.emit({
        type: MESSAGE_TYPES.CLIENT_ID_ASSIGNED,
        clientId: ctx.clientId,
      });
      const updateCheck = this.hostDependencies.updateCheck;
      if (updateCheck) {
        ctx.postMessage(updateCheck.getStatusMessage());
        void updateCheck.refresh();
      }
      const serverUpdate = this.hostDependencies.serverUpdate;
      if (serverUpdate) {
        ctx.postMessage({
          type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
          state: serverUpdate.getState(),
        });
      }
      const orchestrator = this.getOrchestrator();

      if (orchestrator) {
        await orchestrator.handleClientReady(ctx.clientId, ctx.postMessage, {
          skipTerminalReplay:
            this.terminalHandlers.shouldSkipClientReadyReplay(ctx),
          // The INLINE arm is accepted here: the host reopens the committed
          // chain from its base, or falls back to the base alone.
          preferredViewAddress: parseClientViewAddress(
            message.preferredViewAddress
          ),
          interactionPort: ctx.interactionPort,
        });
        const worktreeOwnership = orchestrator.getActivationWorktreeOwnership();
        if (worktreeOwnership) {
          ctx.emit({
            type: MESSAGE_TYPES.WORKSPACE_WORKTREE_OWNERSHIP,
            ownership: worktreeOwnership,
          });
        }
        // For browser clients: SESSION_RESTORED (sent during replay) triggers
        // applyWorkflowChange() which no longer clears workflowProperties, but
        // WORKFLOW_PROPERTIES_UPDATE is still needed to replace any stale values
        // from the previously-viewed workflow with the correct ones.
        if (ctx.clientId !== PANEL_CLIENT_ID) {
          // Do not await the browser startup follow-up while holding the
          // shared routeQueue. Browser READY can arrive before panel READY
          // during extension reloads, and awaitStartupAutoLoad() depends on
          // the panel READY path reaching setDashboardReady(). Running this
          // continuation in the background avoids deadlocking panel startup.
          // `ctx` is safe to hand to a detached continuation: it is a captured
          // value, not the router's live scope.
          void this.completeBrowserReadyAfterStartup(ctx, orchestrator);
        }
      }

      // Panel-only extras:
      if (ctx.clientId === PANEL_CLIENT_ID) {
        if (orchestrator) {
          // Register the callback before setDashboardReady so it's in place
          // whether the auto-load runs immediately (orchestrator already init'd)
          // or is deferred until initialize() completes.
          orchestrator.setPostAutoLoadCallback(async () => {
            await this.settingsSync.sendWorkflowPropertiesToSettings(
              ctx.postMessage,
              ctx.clientId
            );
          });
          await orchestrator.setDashboardReady(ctx.postMessage);
          // Both follow-ups are gated on startup having already settled, and for
          // the same reason: on a cold start the panel READY arrives long before
          // initialize() finishes, so anything sent here lands mid-startup. The
          // replay that makes the properties send necessary only happens inside
          // setDashboardReady when _autoLoadHasSettled, and WORKFLOW_LOADED
          // (emitted by sendWorkflowPropertiesToSettings) enables editing UI — it
          // must not appear until the deferred auto-load has run, or an edit made
          // against it gets overwritten when the auto-load lands. For the still-
          // starting case, triggerAutoLoad's finally block fires the same callback
          // and the hub broadcasts STARTUP_COMPLETE.
          if (orchestrator.isAutoLoadTriggered) {
            await this.settingsSync.sendWorkflowPropertiesToSettings(
              ctx.postMessage,
              ctx.clientId
            );
            // triggerAutoLoad won't re-run (webview reload or panel reconnect), so
            // the hub broadcast won't fire again — send STARTUP_COMPLETE directly.
            this.settingsSync.sendStartupComplete(ctx.postMessage);
          }
        }
        this.terminalHandlers.reconnectPanel(ctx);
      }
      // Every client: the panel after a webview reload while the server is
      // up, and a browser, whose Server tab shows the same controls.
      this.emitServerState(ctx);
    });
  }

  /** The running server's address and settings, if it is running. */
  private emitServerState(ctx: DashboardClientContext): void {
    const serverUrl = this.callbacks.getServerUrl?.();
    if (!serverUrl) return;
    const availableIps = this.callbacks.getAvailableIps?.() ?? [];
    const allInterfaces = this.callbacks.getAllInterfaces?.() ?? false;
    const portFallback = this.callbacks.getPortFallback?.();
    const running = this.callbacks.getServerRunningInfo?.();
    ctx.emit({
      type: MESSAGE_TYPES.SERVER_STARTED,
      url: serverUrl,
      availableIps,
      allInterfaces,
      ...(portFallback ? { portFallback } : {}),
      ...(running ? { running } : {}),
    });
  }

  private registerDevActions(table: DispatchTable): void {
    // ── Developer Actions ──────────────────────────────────────────────────
    const routeDevAction =
      (action: DevDashboardAction): WebviewMessageHandler =>
      async (_message, ctx) => {
        if (!this.callbacks.handleDevAction) {
          ctx.emit({
            type: MESSAGE_TYPES.DEV_COMMAND_UNAVAILABLE,
            command: action,
            reason: "Developer actions are unavailable in this build.",
          });
          return;
        }
        await this.callbacks.handleDevAction(action, ctx.postMessage);
      };

    table.set(
      MESSAGE_TYPES.DEV_BUILD_EXTENSION,
      routeDevAction("buildExtension")
    );
    table.set(MESSAGE_TYPES.DEV_BUILD_WEBVIEW, routeDevAction("buildWebview"));
    table.set(MESSAGE_TYPES.DEV_BUILD_ALL, routeDevAction("buildAll"));
    table.set(MESSAGE_TYPES.DEV_RELOAD_WINDOW, routeDevAction("reloadWindow"));
    table.set(
      MESSAGE_TYPES.DEV_RESTART_EXTENSION_HOST,
      routeDevAction("restartExtensionHost")
    );
    table.set(
      MESSAGE_TYPES.DEV_BUILD_EXTENSION_AND_RELOAD,
      routeDevAction("buildExtensionAndReload")
    );
    table.set(
      MESSAGE_TYPES.DEV_BUILD_WEBVIEW_AND_RELOAD,
      routeDevAction("buildWebviewAndReload")
    );
    table.set(
      MESSAGE_TYPES.DEV_BUILD_ALL_AND_RELOAD,
      routeDevAction("buildAllAndReload")
    );
    table.set(MESSAGE_TYPES.DEV_RUN_TESTS, routeDevAction("runTests"));
    table.set(
      MESSAGE_TYPES.DEV_SEND_TEST_NOTIFICATION,
      routeDevAction("sendTestNotification")
    );
    table.set(MESSAGE_TYPES.DEV_REQUEST_STATUS, async (_message, ctx) => {
      await this.callbacks.handleDevStatusRequest?.(ctx.postMessage);
    });

    // UX Snapshot capture — carries a payload (markdown + optional png), unlike
    // the routeDevAction commands above. Gated the same way: when no write
    // callback is registered (production build) emit DEV_COMMAND_UNAVAILABLE so
    // no file-write path exists. Resolves the workspace root here so the same
    // handler serves both the VS Code panel and phone/browser clients (whose
    // messages arrive via routeExternalMessage on this same router).
    table.set(MESSAGE_TYPES.UX_SNAPSHOT_CAPTURE, async (message, ctx) => {
      if (!this.callbacks.handleUxSnapshot) {
        ctx.emit({
          type: MESSAGE_TYPES.DEV_COMMAND_UNAVAILABLE,
          command: MESSAGE_TYPES.UX_SNAPSHOT_CAPTURE,
          reason: "Developer actions are unavailable in this build.",
        });
        return;
      }
      await this.callbacks.handleUxSnapshot(
        {
          markdown:
            typeof message.markdown === "string" ? message.markdown : "",
          png: typeof message.png === "string" ? message.png : undefined,
        },
        this.getWorkspaceRoot(),
        ctx.postMessage
      );
    });
  }

  /**
   * Answer a step-editor workflow-file pick with the reference the
   * orchestrator builds for the workflow this client edits, or report the
   * refusal as every other picker failure is reported.
   */
  private async replySubWorkflowStepFile(
    filePath: string,
    targetKey: string | undefined,
    ctx: DashboardClientContext
  ): Promise<void> {
    try {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        throw new Error(
          "ctrlyoke is still starting up — try again in a moment"
        );
      }
      const reference =
        await orchestrator.buildSubWorkflowStepReferenceForClient(
          filePath,
          ctx.clientId
        );
      if (!reference.ok) throw new Error(reference.message);
      const reply: SubWorkflowStepFileSelectedMessage = {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED,
        path: reference.workflow,
        ...(typeof targetKey === "string" ? { targetKey } : {}),
      };
      ctx.emit(reply);
    } catch (error) {
      this.mutationCoordinator.showRunActionFailure(
        ctx,
        SUB_WORKFLOW_STEP_FILE_ACTION,
        error
      );
    }
  }

  /**
   * Resolve a workflow file path supplied by a dashboard client.
   *
   * Client-supplied paths are not guaranteed absolute: `WorkflowFilePickerModal`
   * documents its manual field as workspace-relative (`path/to/workflow.ctrlyoke.yaml`),
   * and nothing downstream resolves one — `PromptFileParser.parsePromptFile`
   * does a bare `fs.readFile`, so a relative path would silently resolve
   * against the extension host's cwd and fail (or worse, hit an unrelated
   * file). Every file-addressed action — LOAD_WORKFLOW, APPEND_FILE and
   * NORMALIZE_SUB_WORKFLOW_STEP_FILE — therefore resolves here, at the
   * transport edge, so they cannot drift apart.
   * Folder-name-prefixed multi-root paths (`otherFolder/flows/x.yaml`, the form
   * workflow discovery reports) go through the same resolver as `@`-references.
   */
  private resolveClientWorkflowFilePath(filePath: string): string {
    return resolveNamedRelativePath(
      filePath,
      this.getWorkspaceRoot(),
      this.hostDependencies.getNamedRoots()
    );
  }

  private registerWorkflowControl(table: DispatchTable): void {
    // ── Dashboard — Workflow Control ──────────────────────────────────────
    table.set(MESSAGE_TYPES.SELECT_FILE, async (_message, ctx) => {
      const selectPath = this.hostDependencies.actions.selectWorkspacePath;
      if (!selectPath) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.SELECT_FILE);
        return;
      }
      const filePath = await selectPath.call(this.hostDependencies.actions, {
        kind: PATH_SELECTION_KINDS.FILE,
        title: PATH_SELECTION_TITLES.LOAD_WORKFLOW,
      });
      if (!filePath) return;
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      await orchestrator.loadPromptFileForClient(
        this.resolveClientWorkflowFilePath(filePath),
        ctx.postMessage,
        ctx.clientId,
        ctx.interactionPort
      );
      await this.settingsSync.sendWorkflowPropertiesToSettings(
        ctx.postMessage,
        ctx.clientId
      );
    });

    // The step editor's Workflow mode: the file a sub-workflow step runs,
    // picked natively here or in the hosted browser's own modal (which sends
    // NORMALIZE_SUB_WORKFLOW_STEP_FILE), handed back as its `workflow`
    // reference. The orchestrator builds and checks it exactly as the
    // "queue as sub-workflow" entries do, so a file the launch would refuse
    // is refused at pick time.
    table.set(
      MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
      async (message: SelectSubWorkflowStepFileMessage, ctx) => {
        const selectPath = this.hostDependencies.actions.selectWorkspacePath;
        if (!selectPath) return;
        const filePath = await selectPath.call(this.hostDependencies.actions, {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.SUB_WORKFLOW_STEP_FILE,
        });
        if (!filePath) return;
        await this.replySubWorkflowStepFile(
          this.resolveClientWorkflowFilePath(filePath),
          message.targetKey,
          ctx
        );
      }
    );
    table.set(
      MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
      async (message: NormalizeSubWorkflowStepFileMessage, ctx) => {
        if (message.validationOnly === true) {
          if (
            typeof message.requestId !== "string" ||
            !message.requestId ||
            typeof message.filePath !== "string"
          )
            return;
          const filePath = message.filePath.trim();
          let error: string | undefined;
          try {
            if (!filePath) throw new Error("No workflow file was named");
            const orchestrator = this.getOrchestrator();
            if (!orchestrator) {
              throw new Error(
                "ctrlyoke is still starting up — try again in a moment"
              );
            }
            const reference =
              await orchestrator.buildSubWorkflowStepReferenceForClient(
                this.resolveClientWorkflowFilePath(filePath),
                ctx.clientId
              );
            if (!reference.ok) error = reference.message;
          } catch (validationError) {
            error =
              validationError instanceof Error
                ? validationError.message
                : String(validationError);
          }
          const reply: SubWorkflowStepFileValidatedMessage = {
            type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED,
            requestId: message.requestId,
            filePath: message.filePath,
            ...(error ? { error } : {}),
          };
          ctx.emit(reply);
          return;
        }
        if (typeof message.filePath !== "string" || !message.filePath.trim()) {
          this.mutationCoordinator.showRunActionFailure(
            ctx,
            SUB_WORKFLOW_STEP_FILE_ACTION,
            new Error("No workflow file was named")
          );
          return;
        }
        await this.replySubWorkflowStepFile(
          this.resolveClientWorkflowFilePath(message.filePath.trim()),
          message.targetKey,
          ctx
        );
      }
    );

    table.set(MESSAGE_TYPES.SELECT_RUN_BUNDLE, async (_message, ctx) => {
      const selectPath = this.hostDependencies.actions.selectWorkspacePath;
      const bundleDir = selectPath
        ? await selectPath.call(this.hostDependencies.actions, {
            kind: PATH_SELECTION_KINDS.FOLDER,
            title: "Select a .ctrlyokerun folder",
          })
        : undefined;
      if (bundleDir) {
        const requestId = `import-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await this.sendRunImportPreview(bundleDir, requestId, ctx);
      } else if (!selectPath) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.SELECT_FILE);
      }
    });

    table.set(
      MESSAGE_TYPES.REQUEST_RUN_IMPORT_PREVIEW,
      async (message, ctx) => {
        await this.sendRunImportPreview(
          this.resolveClientWorkflowFilePath(message.bundleDir),
          message.requestId,
          ctx
        );
      }
    );

    const importBundle = async (
      message: any,
      ctx: any,
      shouldContinue: boolean
    ) => {
      try {
        const bundleDir = this.resolveClientWorkflowFilePath(message.bundleDir);
        const result = await new RunBundleImporter().importRun({
          workspaceRoot: this.getWorkspaceRoot(),
          bundleDir,
          changes: message.changes,
          again: message.again,
        });
        if (result.status === RUN_IMPORT_STATUSES.ALREADY_IMPORTED) {
          const descriptor =
            await new WorkflowLineageRepository().tryReadDescriptor(
              this.getWorkspaceRoot(),
              result.workflowKey
            );
          if (descriptor?.latestRunRef)
            await this.getOrchestrator()?.loadRunViewForClient(
              {
                workflowKey: result.workflowKey,
                kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
                runRef: descriptor.latestRunRef,
              },
              ctx.postMessage,
              ctx.clientId
            );
          ctx.emit({
            type: MESSAGE_TYPES.RUN_IMPORT_RESULT,
            requestId: message.requestId,
            workflowKey: result.workflowKey,
          });
          return;
        }
        const address = {
          workflowKey: result.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: result.runRef,
        } as const;
        await this.getOrchestrator()?.loadRunViewForClient(
          address,
          ctx.postMessage,
          ctx.clientId
        );
        if (shouldContinue && result.placement?.canContinue !== false) {
          const orchestrator = this.getOrchestrator();
          const identity = await orchestrator?.getViewIdentity(ctx.clientId);
          if (identity) {
            await orchestrator?.continueAtRun(
              address,
              identity.definitionRevision,
              identity.descriptorRevision,
              ctx.clientId
            );
          }
        }
        ctx.emit({
          type: MESSAGE_TYPES.RUN_IMPORT_RESULT,
          requestId: message.requestId,
          workflowKey: result.workflowKey,
          runRef: result.runRef,
        });
      } catch (error) {
        ctx.emit({
          type: MESSAGE_TYPES.RUN_IMPORT_RESULT,
          requestId: message.requestId,
          error: getErrorMessage(error),
        });
      }
    };
    table.set(MESSAGE_TYPES.IMPORT_RUN, (message, ctx) =>
      importBundle(message, ctx, false)
    );
    table.set(MESSAGE_TYPES.IMPORT_RUN_AND_CONTINUE, (message, ctx) =>
      importBundle(message, ctx, true)
    );
    table.set(MESSAGE_TYPES.OPEN_IMPORTED_RUN, async (message, ctx) => {
      const descriptor =
        await new WorkflowLineageRepository().tryReadDescriptor(
          this.getWorkspaceRoot(),
          message.workflowKey
        );
      const runRef = message.runRef ?? descriptor?.latestRunRef;
      if (runRef) {
        await this.getOrchestrator()?.loadRunViewForClient(
          {
            workflowKey: message.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef,
          },
          ctx.postMessage,
          ctx.clientId
        );
      }
    });

    table.set(MESSAGE_TYPES.APPEND_FILE, async (message, ctx) => {
      if (
        (message.appendMode !== undefined &&
          !isAppendMode(message.appendMode)) ||
        (message.position !== undefined && !isQueuePosition(message.position))
      ) {
        this.mutationCoordinator.showRunActionFailure(
          ctx,
          "queue from file",
          new Error(
            `Unknown append mode or position (${String(message.appendMode)}, ${String(message.position)}); nothing was queued`
          )
        );
        return;
      }
      const appendMode = message.appendMode ?? APPEND_MODES.STEPS;
      const position = message.position ?? QUEUE_POSITION.END;
      const failureAction =
        position === QUEUE_POSITION.PARALLEL_WITH_CURRENT
          ? "run the workflow alongside the current step"
          : appendMode === APPEND_MODES.STEPS
            ? "append steps from file"
            : "queue the workflow as a sub-workflow";
      // Refused before any file is picked, on either branch: the steps-mode
      // picker path below has no failure channel of its own.
      if (
        appendMode === APPEND_MODES.STEPS &&
        position === QUEUE_POSITION.PARALLEL_WITH_CURRENT
      ) {
        this.mutationCoordinator.showRunActionFailure(
          ctx,
          failureAction,
          new Error(STEPS_PARALLEL_APPEND_REFUSAL)
        );
        return;
      }
      let filePath = message.filePath;
      if (!filePath) {
        const selectPath = this.hostDependencies.actions.selectWorkspacePath;
        if (!selectPath) {
          this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.APPEND_FILE);
          return;
        }
        filePath = await selectPath.call(this.hostDependencies.actions, {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.APPEND_WORKFLOW,
        });
        if (!filePath) return;
      }
      // The native picker and the hosted modal take the same path: both carry
      // the address the client is viewing, so an append onto a viewed run
      // lands on that run rather than on whatever the client's instance holds.
      const mutation =
        this.mutationCoordinator.asWorkflowDefinitionMutation(message);
      const isRunAddressed =
        mutation?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN;
      try {
        await this.getOrchestrator()?.appendFromFileForClient(
          mutation,
          this.resolveClientWorkflowFilePath(filePath),
          ctx.clientId,
          position,
          appendMode
        );
      } catch (error) {
        // Steps-mode drafts keep their original rethrow; a sub-workflow queue
        // reports every refusal, since "run alongside" has no other channel.
        if (!isRunAddressed && appendMode === APPEND_MODES.STEPS) {
          throw error;
        }
        this.mutationCoordinator.showRunActionFailure(
          ctx,
          failureAction,
          error
        );
      }
    });

    // An existing workflow, copied into an inline definition, queued as one
    // sub-workflow step. Every refusal is reported; nothing else answers.
    table.set(
      MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
      async (message: AppendInlineSubWorkflowMessage, ctx) => {
        const position = message.position ?? QUEUE_POSITION.END;
        const failureAction =
          position === QUEUE_POSITION.PARALLEL_WITH_CURRENT
            ? "run the workflow alongside the current step"
            : "queue the workflow as a sub-workflow";
        try {
          await this.getOrchestrator()?.appendInlineSubWorkflowForClient(
            this.mutationCoordinator.asWorkflowDefinitionMutation(message),
            message.definition,
            ctx.clientId,
            position,
            parseInlineCopyProvenanceChange(message.inlineCopy)
          );
        } catch (error) {
          this.mutationCoordinator.showRunActionFailure(
            ctx,
            failureAction,
            error
          );
        }
      }
    );

    table.set(MESSAGE_TYPES.EDIT_FILE, async (_message, ctx) => {
      const path = this.getOrchestrator()?.getCurrentPromptFilePathForClient(
        ctx.clientId
      );
      if (!path) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.EDIT_FILE);
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.EDIT_FILE,
        this.hostDependencies.actions.openWorkspaceTarget({ path })
      );
    });

    table.set(MESSAGE_TYPES.CLEAR_WORKFLOW, async (_message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (orchestrator) {
        await orchestrator.createWorkflowForClient(
          ctx.postMessage,
          ctx.clientId
        );
        // A new workflow has no working file, so sendWorkflowPropertiesToSettings
        // returns early without sending anything. Explicitly clear the panel so it
        // shows global defaults instead of the previous workflow's properties.
        ctx.emit({
          type: MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE,
          workflowProperties: {},
        });
        return;
      }
      // Fallback when orchestrator is not yet available
      await this.callbacks.handleClearWorkflow();
    });

    table.set(MESSAGE_TYPES.RUN, () => {
      return this.getOrchestrator()?.executeLoadedPromptFile();
    });

    table.set(MESSAGE_TYPES.PAUSE, () => {
      return this.getOrchestrator()?.pause();
    });

    table.set(MESSAGE_TYPES.RESUME, () => {
      return this.getOrchestrator()?.resume();
    });

    table.set(MESSAGE_TYPES.STOP, () => {
      return this.getOrchestrator()?.stop();
    });

    table.set(MESSAGE_TYPES.SHOW_OUTPUT, async (_message, ctx) => {
      const reveal = this.hostDependencies.actions.revealOutput;
      if (!reveal) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.SHOW_OUTPUT);
        return;
      }
      await reveal.call(this.hostDependencies.actions);
    });

    table.set(MESSAGE_TYPES.EXPORT_OUTPUT, async (message, ctx) => {
      await this.serializer.handleExportOutput(
        message.content,
        message.fileName,
        ctx.postMessage
      );
    });
  }

  private registerPromptEditor(table: DispatchTable): void {
    // ── Dashboard — Prompt Editor ────────────────────────────────────────
    table.set(
      MESSAGE_TYPES.CREATE_END_CONDITION_SCRIPT,
      async (message, ctx) => {
        const request = message as CreateEndConditionScriptMessage;
        if (typeof request.requestId !== "string") {
          return;
        }

        if (!isEndConditionScriptType(request.scriptType)) {
          ctx.emit({
            type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED,
            requestId: request.requestId,
            error: "Unsupported end-condition script type.",
          });
          return;
        }

        if (
          request.scriptName !== undefined &&
          typeof request.scriptName !== "string"
        ) {
          ctx.emit({
            type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED,
            requestId: request.requestId,
            error: "Script name must be a file name inside .ctrlyoke/scripts.",
          });
          return;
        }

        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again shortly"
            );
          }
          const scriptPath = await orchestrator.createSampleScript(
            request.scriptType,
            request.scriptName
          );
          if (!scriptPath) {
            throw new Error(
              "Check that you have a workspace folder open and try again."
            );
          }
          ctx.emit({
            type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATED,
            requestId: request.requestId,
            scriptPath,
          });
        } catch (error) {
          const errorMessage = getErrorMessage(error);
          Log.error(
            "[DashboardMessageRouter] Failed to create end-condition script:",
            errorMessage
          );
          ctx.emit({
            type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED,
            requestId: request.requestId,
            error: errorMessage,
          });
        }
      }
    );

    table.set(MESSAGE_TYPES.EXECUTE_PROMPT, (message, ctx) => {
      void this.workflowStepHandlers.handleExecutePrompt(ctx, message);
    });

    table.set(MESSAGE_TYPES.SEND_STEER_MESSAGE, (message, ctx) => {
      void this.workflowStepHandlers.handleSendSteerMessage(ctx, message);
    });

    table.set(MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN, (message, ctx) => {
      void this.workflowStepHandlers.handleInterruptHeadlessTurn(ctx, message);
    });

    table.set(MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL, (message, ctx) => {
      void this.workflowStepHandlers.handleHeadlessApprovalResponse(
        ctx,
        message as HeadlessApprovalResponseMessage
      );
    });

    table.set(MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW, (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      void orchestrator
        .runInNewWorkflowForClient(
          message.text,
          message.properties,
          message.promptName,
          ctx.postMessage,
          ctx.clientId
        )
        .catch((error) => {
          Log.error(
            "[DashboardMessageRouter] Failed to run prompt in new workflow:",
            error
          );
          ctx.emit({
            type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
            text: message.text,
          });
          ctx.emit({
            type: MESSAGE_TYPES.USER_FEEDBACK,
            id: `run-in-new-workflow-error-${Date.now()}`,
            severity: USER_FEEDBACK_SEVERITY.WARNING,
            message: getErrorMessage(error),
          });
        });
    });

    table.set(MESSAGE_TYPES.UPDATE_PROMPT, (message, ctx) => {
      void this.workflowStepHandlers.handleUpdatePrompt(ctx, message);
    });

    table.set(MESSAGE_TYPES.UPDATE_STEP_COLOR, (message, ctx) => {
      void this.workflowStepHandlers.handleUpdateStepColor(ctx, message);
    });

    table.set(MESSAGE_TYPES.UPDATE_STEPS, (message, ctx) => {
      void this.workflowStepHandlers.handleUpdateSteps(ctx, message);
    });

    table.set(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, async (message, ctx) => {
      await this.workflowStepHandlers.handleInsertWorkflowStep(ctx, message);
    });

    table.set(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET, async (message, ctx) => {
      await this.workflowStepHandlers.handleSetWorkflowStepPreset(ctx, message);
    });

    table.set(MESSAGE_TYPES.UPDATE_FINAL_PROMPT, async (message, ctx) => {
      await this.workflowStepHandlers.handleUpdateFinalStep(ctx, message);
    });

    table.set(MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, (message, ctx) => {
      ctx.emit({
        type: MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT,
        index: message.index,
        // The webview drops a select that does not name the view on screen.
        viewAddress: message.viewAddress,
      });
    });

    table.set(MESSAGE_TYPES.DELETE_PROMPT, async (message, ctx) => {
      await this.workflowStepHandlers.handleDeletePrompt(ctx, message);
    });

    table.set(MESSAGE_TYPES.SET_START_POSITION, async (message, ctx) => {
      await this.workflowStepHandlers.handleSetStartPosition(
        ctx,
        message as SetStartPositionMessage
      );
    });

    table.set(MESSAGE_TYPES.DISCARD_CONTINUATION, async (message, ctx) => {
      await this.workflowStepHandlers.handleDiscardContinuation(
        ctx,
        message as DiscardContinuationMessage
      );
    });

    table.set(
      MESSAGE_TYPES.RESOLVE_RUN_DEFINITION_CHANGE,
      async (message, ctx) => {
        await this.workflowStepHandlers.handleResolveRunDefinitionChange(
          ctx,
          message as ResolveRunDefinitionChangeMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.REORDER_PROMPTS, async (message, ctx) => {
      await this.workflowStepHandlers.handleReorderPrompts(
        ctx,
        message as ReorderPromptsMessage
      );
    });

    table.set(MESSAGE_TYPES.UNDO_REDO_SYNC, async (message, ctx) => {
      await this.workflowStepHandlers.handleUndoRedoSync(ctx, message);
    });
  }

  private registerEditorSupport(table: DispatchTable): void {
    // ── Dashboard — CodeMirror Editor ────────────────────────────────────
    table.set(MESSAGE_TYPES.REQUEST_COMPLETIONS, async (message, ctx) => {
      await this.promptEditorSupport.handleCompletionRequest(
        ctx,
        message.trigger,
        message.prefix,
        message.position,
        message.seq
      );
    });

    table.set(
      MESSAGE_TYPES.SCRIPT_COMPLETIONS_REQUEST,
      async (message, ctx) => {
        await this.promptEditorSupport.handleScriptCompletionRequest(
          ctx,
          message.text,
          message.position,
          message.seq
        );
      }
    );

    table.set(
      MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_REQUEST,
      async (message, ctx) => {
        await this.promptEditorSupport.handleHarnessFlagCompletionRequest(
          ctx,
          message.harnessId,
          message.text,
          message.position,
          message.seq
        );
      }
    );

    table.set(
      MESSAGE_TYPES.PERMISSION_COMPLETIONS_REQUEST,
      async (message, ctx) => {
        await this.promptEditorSupport.handlePermissionCompletionRequest(
          ctx,
          message.text,
          message.position,
          message.seq
        );
      }
    );

    table.set(MESSAGE_TYPES.BRANCH_LIST_REQUEST, async (message, ctx) => {
      await this.promptEditorSupport.handleBranchListRequest(
        ctx,
        message.filterText,
        message.seq
      );
    });

    table.set(
      MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_REQUEST,
      async (message, ctx) => {
        await this.promptEditorSupport.handleWorktreeDirectoryListRequest(
          ctx,
          message.filterText,
          message.seq
        );
      }
    );

    table.set(MESSAGE_TYPES.OPEN_FILE, (message, ctx) => {
      this.promptEditorSupport.handleOpenFile(
        ctx,
        message.path,
        message.lineStart,
        message.lineEnd
      );
    });

    table.set(MESSAGE_TYPES.OPEN_SETTINGS_FILE, (message, ctx) => {
      this.promptEditorSupport.handleOpenSettingsFile(ctx, message.scope);
    });

    table.set(MESSAGE_TYPES.OPEN_SKILL, (message, ctx) => {
      this.promptEditorSupport.handleOpenSkill(ctx, message.skillName);
    });

    table.set(MESSAGE_TYPES.OPEN_WEB_LINK, (message, ctx) => {
      // A browser client opens links itself. Its request must not open pages
      // on the host machine.
      if (ctx.clientId !== PANEL_CLIENT_ID) return;
      if (!isWebLinkHref(message.href)) {
        Log.warn("[DashboardMessageRouter] Refused to open a non-web link");
        return;
      }
      const openWebLink = this.hostDependencies.actions.openWebLink;
      if (!openWebLink) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.OPEN_WEB_LINK);
        return;
      }
      // Not awaited: VS Code may ask whether to trust the domain, and the
      // route queue must not wait for that answer.
      void this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.OPEN_WEB_LINK,
        openWebLink.call(this.hostDependencies.actions, message.href)
      );
    });

    table.set(MESSAGE_TYPES.OPEN_GIT_CHANGE, async (message, ctx) => {
      const openGitDiff = this.hostDependencies.actions.openGitDiff;
      if (!openGitDiff) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.OPEN_GIT_CHANGE);
        return;
      }
      const workspaceRoot = this.hostDependencies.getNamedRoots()[0]?.fsPath;
      if (!workspaceRoot) return;
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.OPEN_GIT_CHANGE,
        openGitDiff.call(this.hostDependencies.actions, {
          kind: "change",
          workspaceRoot,
          ref: message.ref,
        })
      );
    });

    table.set(MESSAGE_TYPES.OPEN_WORKTREE, async (message, ctx) => {
      const openFolder = this.hostDependencies.actions.openFolderWindow;
      if (!openFolder) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE);
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE,
        openFolder.call(this.hostDependencies.actions, message.worktreePath)
      );
    });

    table.set(MESSAGE_TYPES.VIEW_WORKTREE_DIFF, async (message, ctx) => {
      const openGitDiff = this.hostDependencies.actions.openGitDiff;
      if (!openGitDiff) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.VIEW_WORKTREE_DIFF);
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.VIEW_WORKTREE_DIFF,
        openGitDiff.call(this.hostDependencies.actions, {
          kind: "worktree",
          sourceCheckoutRoot: message.sourceCheckoutRoot,
          baseCommit: message.baseCommit,
          branchName: message.branchName,
        })
      );
    });

    table.set(MESSAGE_TYPES.MERGE_WORKTREE, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      try {
        await orchestrator.mergeManagedWorktreeAtRun(message.address);
      } catch (error) {
        ctx.emit({
          type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
          action: "merge worktree",
          error: getErrorMessage(error),
        });
      }
    });

    table.set(MESSAGE_TYPES.OPEN_PRIOR_CONTEXT, async (message, ctx) => {
      await this.promptEditorSupport.handleOpenPriorContext(
        ctx,
        message.ref as string,
        (message.stepCount as number) ?? 0
      );
    });

    table.set(
      MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
      async (message, ctx) => {
        const content = await this.promptEditorSupport.buildPriorContextContent(
          ctx,
          message.ref as string,
          (message.stepCount as number) ?? 0
        );
        ctx.emit({
          type: MESSAGE_TYPES.PRIOR_CONTEXT_PREVIEW_RESULT,
          ref: message.ref,
          content,
        });
      }
    );

    table.set(MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW, async (message, ctx) => {
      const openPreview = this.hostDependencies.actions.openContentPreview;
      if (!openPreview) {
        this.replyHostAction(
          ctx,
          DASHBOARD_HOST_ACTIONS.EXPORT_CONTENT_PREVIEW
        );
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.EXPORT_CONTENT_PREVIEW,
        openPreview.call(this.hostDependencies.actions, {
          content: message.content as string,
          language: message.language as string,
        })
      );
    });

    table.set(MESSAGE_TYPES.VALIDATE_FILE_REF, async (message, ctx) => {
      await this.promptEditorSupport.handleFileRefValidation(
        ctx,
        message.filePath,
        message.seq,
        message.address
      );
    });

    table.set(MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE, async (message, ctx) => {
      await this.promptEditorSupport.handleConvertPromptToFile(ctx, message);
    });

    table.set(MESSAGE_TYPES.OPEN_PROMPT_FILE, async (message, ctx) => {
      await this.promptEditorSupport.handleOpenPromptFile(ctx, message.path);
    });

    table.set(MESSAGE_TYPES.VALIDATE_CONTEXT_REFS, async (message, ctx) => {
      await this.promptEditorSupport.handleContextRefsValidation(
        ctx,
        message.references ?? [],
        message.seq
      );
    });

    table.set(
      MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT,
      (message: ValidateWorkflowDocumentMessage, ctx) => {
        ctx.emit({
          type: MESSAGE_TYPES.WORKFLOW_DOCUMENT_DIAGNOSTICS,
          seq: message.seq,
          issues: this.promptEditorSupport.validateWorkflowDocument(
            message.text,
            message.kind
          ),
        });
      }
    );

    table.set(MESSAGE_TYPES.SAVE_PASTED_IMAGE, async (message, ctx) => {
      await this.promptEditorSupport.handleSavePastedImage(ctx, message);
    });

    table.set(MESSAGE_TYPES.SAVE_DROPPED_FILE, async (message, ctx) => {
      await this.promptEditorSupport.handleSaveDroppedFile(ctx, message);
    });

    table.set(MESSAGE_TYPES.RESOLVE_DROPPED_URI, async (message, ctx) => {
      await this.promptEditorSupport.handleResolveDroppedUri(ctx, message);
    });

    table.set(MESSAGE_TYPES.SAVE_OUTPUT_SNAPSHOT, async (message, ctx) => {
      await this.promptEditorSupport.handleSaveOutputSnapshot(ctx, message);
    });

    table.set(MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI, async (message, ctx) => {
      await this.promptEditorSupport.handleFilePreviewUriRequest(ctx, message);
    });

    table.set(
      MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS,
      async (message, ctx) => {
        const request = message as RequestAttachmentTokenCountsMessage;
        await this.promptEditorSupport.handleAttachmentTokenCountRequest(
          ctx,
          request.references,
          request.sourceDefinitionPath
        );
      }
    );
  }

  private registerMcpManager(table: DispatchTable): void {
    // ── MCP Manager ─────────────────────────────────────────────────────
    table.set(
      MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SERVERS,
      async (_message, ctx) => {
        await this.mcpManager.handleRequestRegistryServers(ctx);
      }
    );

    table.set(MESSAGE_TYPES.SAVE_MCP_REGISTRY_SERVER, async (message, ctx) => {
      await this.mcpManager.handleSaveRegistryServer(
        ctx,
        message as SaveMcpRegistryServerMessage
      );
    });

    table.set(
      MESSAGE_TYPES.DELETE_MCP_REGISTRY_SERVER,
      async (message, ctx) => {
        await this.mcpManager.handleDeleteRegistryServer(
          ctx,
          message as DeleteMcpRegistryServerMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.REQUEST_MCP_LOCAL_SCAN, async (_message, ctx) => {
      await this.mcpManager.handleRequestLocalScan(ctx);
    });

    table.set(
      MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SEARCH,
      async (message, ctx) => {
        await this.mcpManager.handleRequestRegistrySearch(
          ctx,
          message as RequestMcpRegistrySearchMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.EXPORT_MCP_TO_HARNESS, async (message, ctx) => {
      await this.mcpManager.handleExportToHarness(
        ctx,
        message as ExportMcpToHarnessMessage
      );
    });

    table.set(MESSAGE_TYPES.DELETE_MCP_FROM_HARNESS, async (message, ctx) => {
      await this.mcpManager.handleDeleteFromHarness(
        ctx,
        message as DeleteMcpFromHarnessMessage
      );
    });

    table.set(
      MESSAGE_TYPES.REQUEST_MCP_CONFIG_PREVIEW,
      async (message, ctx) => {
        await this.mcpManager.handleRequestMcpConfigPreview(
          ctx,
          message as RequestMcpConfigPreviewMessage
        );
      }
    );
  }

  private registerLanguageServerManager(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.REQUEST_LSP_SERVERS, async (_message, ctx) =>
      this.languageServerManager.handleRequestServers(ctx)
    );
    table.set(MESSAGE_TYPES.CLOSE_LSP_MANAGER, async (_message, ctx) =>
      this.languageServerManager.closeManager(ctx.clientId)
    );
    table.set(MESSAGE_TYPES.REQUEST_LSP_LOCAL_SCAN, async (message, ctx) =>
      this.languageServerManager.handleRequestLocalScan(ctx, message)
    );
    table.set(MESSAGE_TYPES.EXPORT_LSP_DEFINITION, async (message, ctx) =>
      this.languageServerManager.handleExport(ctx, message)
    );
    table.set(MESSAGE_TYPES.SAVE_LSP_DEFINITION, async (message, ctx) =>
      this.languageServerManager.handleSave(
        ctx,
        message as SaveLspDefinitionMessage
      )
    );
    table.set(MESSAGE_TYPES.DELETE_LSP_DEFINITION, async (message, ctx) =>
      this.languageServerManager.handleDelete(
        ctx,
        message as DeleteLspDefinitionMessage
      )
    );
    table.set(MESSAGE_TYPES.INSTALL_LSP_SERVER, async (message, ctx) =>
      this.languageServerManager.handleInstall(
        ctx,
        message as InstallLspServerMessage
      )
    );
    table.set(MESSAGE_TYPES.RESTART_LSP_SERVER, async (message, ctx) =>
      this.languageServerManager.handleRestart(
        ctx,
        message as RestartLspServerMessage
      )
    );
    table.set(MESSAGE_TYPES.REQUEST_LSP_APPROVAL, async (_message, ctx) =>
      this.languageServerManager.handleRequestApproval(ctx)
    );
    table.set(MESSAGE_TYPES.STOP_LSP_SERVER, async (message, ctx) =>
      this.languageServerManager.handleStop(ctx, String(message.id ?? ""))
    );
  }

  private registerSecretRegistry(table: DispatchTable): void {
    if (!this.secretRegistry) return;

    table.set(MESSAGE_TYPES.REQUEST_SECRET_REGISTRY, async (message, ctx) => {
      try {
        ctx.emit({
          type: MESSAGE_TYPES.SECRET_REGISTRY_UPDATE,
          scope: message.scope,
          secrets: await this.secretRegistry!.list(
            message.scope,
            message.additionalKnownNames ?? []
          ),
        });
      } catch (error) {
        this.emitSecretRegistryFailure(ctx, "load secret registry", error);
      }
    });

    table.set(MESSAGE_TYPES.SET_SECRET, async (message, ctx) => {
      try {
        const request = message as SetSecretMessage;
        await this.secretRegistry!.set(
          request.name,
          request.scope,
          request.value,
          request.description
        );
        ctx.emit({
          type: MESSAGE_TYPES.SECRET_SET,
          name: request.name,
          scope: request.scope,
          state: SECRET_REGISTRY_ACTION_STATES.SET,
        });
      } catch (error) {
        // A credential-store implementation must not be able to put the
        // submitted value into an error that crosses this transport boundary.
        this.emitSecretRegistryFailure(ctx, "set secret", error, true);
      }
    });

    table.set(MESSAGE_TYPES.DELETE_SECRET, async (message, ctx) => {
      try {
        const request = message as DeleteSecretMessage;
        await this.secretRegistry!.delete(request.name, request.scope);
        ctx.emit({
          type: MESSAGE_TYPES.SECRET_DELETED,
          name: request.name,
          scope: request.scope,
          state: SECRET_REGISTRY_ACTION_STATES.DELETED,
        });
      } catch (error) {
        this.emitSecretRegistryFailure(ctx, "delete secret", error);
      }
    });
  }

  private emitSecretRegistryFailure(
    ctx: DashboardClientContext,
    action: string,
    error: unknown,
    hideDetails = false
  ): void {
    const message = hideDetails
      ? `${action} failed.`
      : `${action} failed: ${getErrorMessage(error)}`;
    // The dashboard toasts and logs `message`; no host log line needed.
    ctx.emit({
      type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
      action,
      error: message,
    });
  }

  private registerHarnessFiles(table: DispatchTable): void {
    // ── Harness File Manager ─────────────────────────────────────────────
    table.set(MESSAGE_TYPES.REQUEST_HARNESS_FILES, async (message, ctx) => {
      await this.harnessFiles.handleRequestHarnessFiles(
        ctx,
        message as RequestHarnessFilesMessage
      );
    });

    table.set(MESSAGE_TYPES.EXPORT_TO_HARNESS, async (message, ctx) => {
      await this.harnessFiles.handleExportToHarness(
        ctx,
        message as ExportToHarnessMessage
      );
    });

    table.set(MESSAGE_TYPES.IMPORT_TO_CTRLYOKE, async (message, ctx) => {
      await this.harnessFiles.handleImportToCtrlYoke(
        ctx,
        message as ImportToCtrlYokeMessage
      );
    });

    table.set(MESSAGE_TYPES.DELETE_FROM_HARNESS, async (message, ctx) => {
      await this.harnessFiles.handleDeleteFromHarness(
        ctx,
        message as DeleteFromHarnessMessage
      );
    });

    table.set(MESSAGE_TYPES.SYNC_ALL_TO_HARNESS, async (message, ctx) => {
      await this.harnessFiles.handleSyncAllToHarness(
        ctx,
        message as SyncAllToHarnessMessage
      );
    });

    table.set(MESSAGE_TYPES.DELETE_ALL_FROM_HARNESS, async (message, ctx) => {
      await this.harnessFiles.handleDeleteAllFromHarness(
        ctx,
        message as DeleteAllFromHarnessMessage
      );
    });

    table.set(MESSAGE_TYPES.OPEN_HARNESS_DIR, async (message, ctx) => {
      await this.harnessFiles.handleOpenHarnessDir(
        ctx,
        message as OpenHarnessDirMessage
      );
    });

    table.set(
      MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_SEARCH,
      async (message, ctx) => {
        await this.harnessFiles.handleSkillsRegistrySearch(
          ctx,
          message as RequestSkillsRegistrySearchMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_AUDITS,
      async (message, ctx) => {
        await this.harnessFiles.handleSkillsRegistryAudits(
          ctx,
          message as RequestSkillsRegistryAuditsMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.REQUEST_REGISTRY_SKILL_LOCATION,
      async (message, ctx) => {
        await this.harnessFiles.handleRegistrySkillLocation(
          ctx,
          message as RequestRegistrySkillLocationMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.INSTALL_REGISTRY_SKILL, async (message, ctx) => {
      await this.harnessFiles.handleInstallRegistrySkill(
        ctx,
        message as InstallRegistrySkillMessage
      );
    });

    table.set(
      MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_UPDATE_CHECK,
      async (_message, ctx) => {
        await this.harnessFiles.handleSkillsRegistryUpdateCheck(ctx);
      }
    );
  }

  private registerOutputHistory(table: DispatchTable): void {
    // ── Output History ───────────────────────────────────────────────────
    table.set(MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        throw new Error(
          "ctrlyoke is still starting up — try again in a moment"
        );
      }
      const result = await orchestrator.buildExecutionPreviewForClient(
        ctx.clientId,
        message.scope,
        message.editorSnapshot
      );
      // Keep redaction at the final webview transport boundary as well as in
      // ExecutionPreviewService. Hosted browser messages use this same route.
      ctx.emit({
        type: MESSAGE_TYPES.EXECUTION_PREVIEW_RESULT,
        requestToken: message.requestToken,
        scope: message.scope,
        address: result.address,
        displayedDefinitionRevision: result.displayedDefinitionRevision,
        preview: redactExecutionPreview(result.preview),
      });
    });

    table.set(
      MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      async (message: OpenInlineProjectionMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          // `from` is null for a new workflow that has no address yet; only a
          // step-editor draft (`pending`) can open from there.
          const from =
            message.from === null ? null : parseClientViewAddress(message.from);
          const hasSegment =
            typeof message.segment === "string" && message.segment.length > 0;
          if (
            from === undefined ||
            hasSegment === (message.pending !== undefined)
          ) {
            throw new Error(
              "Opening an inline workflow needs the current view address and either a step or a new-workflow draft"
            );
          }
          if (hasSegment) {
            if (!from) {
              throw new Error(
                "Opening an inline workflow step needs the current view address"
              );
            }
            await orchestrator.openInlineProjection(
              ctx.clientId,
              from,
              message.segment!,
              (reply) => ctx.emit(reply)
            );
          } else {
            await orchestrator.openPendingInlineProjection(
              ctx.clientId,
              from,
              message.pending!,
              (reply) => ctx.emit(reply)
            );
          }
          await this.mutationCoordinator.publishViewIdentity(ctx);
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "open inline workflow",
            error,
            message.requestId
          );
        }
      }
    );

    table.set(
      MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      async (message: OpenInlineAddressMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          const address =
            message.address === undefined
              ? undefined
              : parseClientViewAddress(message.address);
          const child =
            message.child === undefined
              ? undefined
              : parseClientChildRunAddress(message.child);
          if (
            (message.address !== undefined &&
              address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) ||
            (message.child !== undefined && !child)
          ) {
            throw new Error("That inline address is not valid");
          }
          await orchestrator.openInlineAddress(
            ctx.clientId,
            {
              ...(address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
                ? { address }
                : {}),
              ...(child ? { child } : {}),
            },
            (reply) => ctx.emit(reply)
          );
          await this.mutationCoordinator.publishViewIdentity(ctx);
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "open inline address",
            error,
            message.requestId
          );
        }
      }
    );

    table.set(
      MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN,
      async (message: EditInlineInNewRunMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          const address = parseClientViewAddress(message.address);
          if (address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
            throw new Error("That inline address is not valid");
          }
          await orchestrator.editInlineInNewRun(
            ctx.clientId,
            address,
            (reply) => ctx.emit(reply)
          );
          await this.mutationCoordinator.publishViewIdentity(ctx);
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "edit in a new run",
            error,
            message.requestId
          );
        }
      }
    );

    table.set(
      MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      async (message: CloseInlineProjectionMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          if (!Number.isInteger(message.toDepth) || message.toDepth < 0) {
            throw new Error("Closing an inline workflow needs a depth");
          }
          await orchestrator.closeInlineProjection(
            ctx.clientId,
            message.toDepth,
            (reply) => ctx.emit(reply)
          );
          await this.mutationCoordinator.publishViewIdentity(ctx);
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "close inline workflow",
            error,
            message.requestId
          );
        }
      }
    );

    // Test run (I4). The answer is always one INLINE_TEST_RUN_RESULT: a refusal
    // or a needed confirmation is a result the webview shows, not an action
    // failure. The test reads the parent as committed on disk, so it is served
    // from a projection and never touches the client's bound parent.
    table.set(
      MESSAGE_TYPES.RUN_INLINE_TEST,
      async (message: RunInlineTestMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          const address = parseClientViewAddress(message.address);
          if (
            address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
            !Number.isInteger(message.expectedDefinitionRevision)
          ) {
            throw new Error(
              "A Test run needs the inline workflow's address and the parent revision it last saw"
            );
          }
          ctx.emit(
            await orchestrator.runInlineTest(ctx.clientId, {
              type: MESSAGE_TYPES.RUN_INLINE_TEST,
              requestId: message.requestId,
              address,
              expectedDefinitionRevision: message.expectedDefinitionRevision,
              confirmWorkspaceCheckout:
                message.confirmWorkspaceCheckout === true,
              acknowledgeParentOutputReads:
                message.acknowledgeParentOutputReads === true,
            })
          );
        } catch (error) {
          Log.error("[Inline Test run] Launch failed", error);
          ctx.emit({
            type: MESSAGE_TYPES.INLINE_TEST_RUN_RESULT,
            requestId: message.requestId,
            address: message.address,
            status: INLINE_TEST_RUN_RESULT_STATUSES.REFUSED,
            reason: INLINE_TEST_RUN_REFUSAL_REASONS.FAILED,
            error: getErrorMessage(error),
          });
        }
      }
    );

    table.set(
      MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
      async (message: LoadInlineTestRunsMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) return;
          const address = parseClientViewAddress(message.address);
          if (address?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
            throw new Error(
              "Listing Test runs needs an inline workflow address"
            );
          }
          ctx.emit(
            await orchestrator.loadInlineTestRuns({
              type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
              requestId: message.requestId,
              address,
            })
          );
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "load inline workflow test runs",
            error,
            message.requestId
          );
        }
      }
    );

    // Copy from existing / Inline a copy. Always one INLINE_DEFINITION_COPIED:
    // a refusal is an answer the webview shows, not an action failure. Writes
    // nothing; the webview puts the definition in its step editor draft.
    table.set(
      MESSAGE_TYPES.COPY_INLINE_DEFINITION,
      async (message: CopyInlineDefinitionMessage, ctx) => {
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          const address = parseClientViewAddress(message.address);
          if (!address || !isInlineCopyProvenance(message.source)) {
            throw new Error(
              "Copying a workflow needs the open workflow's address and a source"
            );
          }
          ctx.emit(
            await orchestrator.copyInlineDefinition(ctx.clientId, {
              type: MESSAGE_TYPES.COPY_INLINE_DEFINITION,
              requestId: message.requestId,
              address,
              source: message.source,
            })
          );
        } catch (error) {
          Log.error("[Inline copy] Copy failed", error);
          ctx.emit({
            type: MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
            requestId: message.requestId,
            address: message.address,
            ok: false,
            code: INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED,
            message: getErrorMessage(error),
          });
        }
      }
    );

    // Extract to file (I12). Always one INLINE_DEFINITION_EXTRACTED: a refusal
    // is an answer the webview shows. A commit is a definition write, so the
    // client gets its new revisions whether it landed or was refused.
    table.set(
      MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
      async (message: ExtractInlineDefinitionMessage, ctx) => {
        const phases: readonly unknown[] = Object.values(INLINE_EXTRACT_PHASES);
        const phase = phases.includes(message.phase)
          ? (message.phase as InlineExtractPhase)
          : undefined;
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          const address = parseClientViewAddress(message.address);
          const target = parseInlineWrapperTarget(message.target);
          if (
            !address ||
            !target ||
            !phase ||
            (message.targetPath !== undefined &&
              typeof message.targetPath !== "string")
          ) {
            throw new Error(
              "Extracting needs the open workflow's address, a wrapper step and a phase"
            );
          }
          const mutation =
            this.mutationCoordinator.asWorkflowDefinitionMutation(message);
          ctx.emit(
            await orchestrator.extractInlineDefinition(ctx.clientId, {
              type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
              requestId: message.requestId,
              address,
              target,
              phase,
              ...(message.targetPath !== undefined && {
                targetPath: message.targetPath,
              }),
              ...(mutation && { mutation }),
            })
          );
        } catch (error) {
          Log.error("[Inline extract] Extract failed", error);
          ctx.emit({
            type: MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED,
            requestId: message.requestId,
            address: message.address,
            target: message.target,
            phase: message.phase,
            ok: false,
            code: INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED,
            message: getErrorMessage(error),
          });
        }
        if (phase === INLINE_EXTRACT_PHASES.COMMIT) {
          await this.mutationCoordinator.publishViewIdentity(ctx);
        }
      }
    );

    // Where a wrapper step's inline workflow was copied from (Refresh from
    // source). Always one INLINE_COPY_SOURCE_LOADED; `source` is absent when
    // there is nothing to show. Reads only.
    table.set(
      MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE,
      async (message: LoadInlineCopySourceMessage, ctx) => {
        const address = parseClientViewAddress(message.address);
        const target = parseInlineWrapperTarget(message.target);
        const reply = {
          type: MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED,
          requestId: message.requestId,
          address: message.address,
          target: message.target,
        } as const;
        try {
          const orchestrator = this.getOrchestrator();
          if (!orchestrator || !address || !target) {
            ctx.emit(reply);
            return;
          }
          ctx.emit(
            await orchestrator.loadInlineCopySource(ctx.clientId, {
              type: MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE,
              requestId: message.requestId,
              address,
              target,
            })
          );
        } catch (error) {
          Log.error("[Inline copy] Loading the copy source failed", error);
          ctx.emit(reply);
        }
      }
    );

    table.set(MESSAGE_TYPES.LOAD_RUN_VIEW, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) {
        // Returning silently leaves the client's request outstanding forever,
        // which suppresses every requestless run-view push it would otherwise
        // apply (see the catch below). Answer it instead.
        await this.mutationCoordinator.reportActionFailure(
          ctx,
          "load run",
          new Error("ctrlyoke is still starting up — try again in a moment"),
          message.requestId
        );
        return;
      }
      try {
        await orchestrator.loadRunViewForClient(
          message.address,
          ctx.postMessage,
          ctx.clientId,
          message.requestId
        );
      } catch (error) {
        // The requestId must come back: the client suppresses run-view
        // snapshots and view-identity updates while its own request is in
        // flight, so a silent failure would freeze its revisions permanently.
        await this.mutationCoordinator.reportActionFailure(
          ctx,
          "load run",
          error,
          message.requestId
        );
      }
    });

    table.set(MESSAGE_TYPES.FIND_IN_RUN_VIEW, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (
        !orchestrator ||
        typeof message.requestId !== "string" ||
        typeof message.address?.workflowKey !== "string" ||
        typeof message.nextSequence !== "number" ||
        !Number.isFinite(message.nextSequence) ||
        typeof message.query !== "string" ||
        typeof message.caseSensitive !== "boolean"
      ) {
        Log.warn("[RunViewPaging] ignored malformed or early FIND_IN_RUN_VIEW");
        return;
      }
      try {
        await orchestrator.findInRunViewForClient(
          {
            address: message.address,
            requestId: message.requestId,
            nextSequence: message.nextSequence,
            query: message.query,
            caseSensitive: message.caseSensitive,
          },
          ctx.postMessage,
          ctx.clientId
        );
      } catch (error) {
        Log.warn(
          `[RunViewPaging] find request failed: ${getErrorMessage(error)}`
        );
      }
    });

    table.set(MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES, async (message, ctx) => {
      const run = changesMessageRunAddress(message);
      if (
        typeof message.requestId !== "string" ||
        !run ||
        !isChildRunAddress(run)
      ) {
        Log.warn("[ChildRunChanges] ignored malformed LOAD_CHILD_RUN_CHANGES");
        return;
      }
      const history = await this.getOrchestrator()?.readChildRunChanges(run);
      const reply: ChildRunChangesMessage = {
        type: MESSAGE_TYPES.CHILD_RUN_CHANGES,
        requestId: message.requestId,
        run,
        ...(history ? { history } : {}),
      };
      ctx.emit(reply);
    });

    // Not gated on the runner lock or execution state: a bookmark is the
    // user's note beside the run, which any process may be executing.
    for (const type of [
      MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
    ]) {
      table.set(type, async (message, ctx) => {
        const request = parseOutputBookmarkRequest(message);
        if (!request) {
          Log.warn(`[OutputBookmarks] ignored malformed ${type}`);
          return;
        }
        const orchestrator = this.getOrchestrator();
        try {
          if (!orchestrator) {
            throw new Error(
              "ctrlyoke is still starting up — try again in a moment"
            );
          }
          await orchestrator.changeOutputBookmarks(request);
        } catch (error) {
          Log.warn(
            `[OutputBookmarks] ${type} failed: ${getErrorMessage(error)}`
          );
          // Put the sender's display back to what the file holds.
          if (orchestrator) {
            ctx.emit(
              await orchestrator.readOutputBookmarksMessage(request.run)
            );
          }
          await this.mutationCoordinator.reportActionFailure(ctx, type, error);
        }
      });
    }

    table.set(MESSAGE_TYPES.LIST_STEP_CHILD_RUNS, async (message, ctx) => {
      const parent = parseStepChildRunsParent(message.parent);
      if (
        typeof message.requestId !== "string" ||
        typeof message.stepKey !== "string" ||
        !parent
      ) {
        Log.warn("[StepChildRuns] ignored malformed LIST_STEP_CHILD_RUNS");
        return;
      }
      const entries =
        (await this.getOrchestrator()?.listStepChildRuns({
          parent,
          stepKey: message.stepKey,
          ...(typeof message.pass === "number" ? { pass: message.pass } : {}),
        })) ?? [];
      const reply: StepChildRunsMessage = {
        type: MESSAGE_TYPES.STEP_CHILD_RUNS,
        requestId: message.requestId,
        stepKey: message.stepKey,
        ...(typeof message.pass === "number" ? { pass: message.pass } : {}),
        entries,
      };
      ctx.emit(reply);
    });

    table.set(MESSAGE_TYPES.DELETE_CHILD_RUN, async (message, ctx) => {
      const run = changesMessageRunAddress(message);
      if (
        typeof message.requestId !== "string" ||
        !run ||
        !isChildRunAddress(run)
      ) {
        Log.warn("[ChildRunDelete] ignored malformed DELETE_CHILD_RUN");
        return;
      }
      try {
        const orchestrator = this.getOrchestrator();
        if (!orchestrator) {
          throw new Error(
            "ctrlyoke is still starting up — try again in a moment"
          );
        }
        await orchestrator.deleteChildRun(run);
        const reply: ChildRunDeletedMessage = {
          type: MESSAGE_TYPES.CHILD_RUN_DELETED,
          requestId: message.requestId,
          run,
        };
        ctx.emit(reply);
      } catch (error) {
        await this.mutationCoordinator.reportActionFailure(
          ctx,
          "delete child run",
          error,
          message.requestId
        );
      }
    });

    table.set(MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (
        !orchestrator ||
        typeof message.requestId !== "string" ||
        typeof message.address?.workflowKey !== "string" ||
        !Array.isArray(message.pageIds) ||
        !message.pageIds.every((id: unknown) => typeof id === "string") ||
        typeof message.nextSequence !== "number"
      ) {
        Log.warn(
          "[RunViewPaging] ignored malformed or early LOAD_RUN_VIEW_PAGES"
        );
        return;
      }
      try {
        await orchestrator.loadRunViewPagesForClient(
          {
            address: message.address,
            requestId: message.requestId,
            pageIds: message.pageIds,
            nextSequence: message.nextSequence,
          },
          ctx.postMessage,
          ctx.clientId
        );
      } catch (error) {
        Log.warn(
          `[RunViewPaging] page request failed: ${getErrorMessage(error)}`
        );
      }
    });

    table.set(
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      async (message, ctx) => {
        // A client showing a child run reads that run's snapshots, whatever
        // address the request names (an INLINE address has no `runRef` of its
        // own): the host resolves the run from the client's own view.
        const shownRun = this.getOrchestrator()?.getShownChildRunAddress?.(
          ctx.clientId
        );
        // A request may name a child attempt itself (the changes dialog of a
        // summary row reads that attempt's snapshots from any view). A frame
        // showing a child serves only that child or one beneath it.
        const named =
          message.address?.child !== undefined
            ? changesMessageRunAddress({ data: message.address })
            : undefined;
        const namesOutsideShown =
          (message.address?.child !== undefined && !named) ||
          (shownRun !== undefined &&
            named !== undefined &&
            !isRunAddressWithin(named, shownRun));
        if (
          namesOutsideShown ||
          typeof message.requestId !== "string" ||
          typeof message.address?.workflowKey !== "string" ||
          (!shownRun && typeof message.address?.runRef !== "string") ||
          typeof message.path !== "string" ||
          !isValidOutputExecutionTarget(message.target)
        ) {
          if (typeof message.requestId === "string") {
            ctx.emit({
              type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
              requestId: message.requestId,
              address: message.address,
              target: message.target,
              path: message.path,
            } as WorkspaceSnapshotContentMessage);
          }
          return;
        }

        const readAddress = named ??
          shownRun ?? {
            workflowKey: message.address.workflowKey,
            runRef: message.address.runRef,
          };
        const request = {
          requestId: message.requestId as string,
          address:
            shownRun || named
              ? message.address
              : {
                  workflowKey: message.address.workflowKey,
                  runRef: message.address.runRef,
                },
          target: message.target,
          path: message.path as string,
        };
        let content:
          | {
              beforeContent?: string;
              contentToRestore?: string;
              contentCaptureSkipped?: boolean;
            }
          | undefined;
        try {
          content =
            await this.getOrchestrator()?.getWorkspaceSnapshotFileContent(
              readAddress,
              request.target,
              request.path
            );
        } catch (error) {
          Log.warn(
            `[DashboardMessageRouter] Snapshot content request failed: ${getErrorMessage(error)}`
          );
        }
        ctx.emit({
          type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
          ...request,
          ...content,
        });
      }
    );

    table.set(MESSAGE_TYPES.LOAD_RUN_SUMMARIES, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      try {
        await orchestrator.loadRunSummariesForClient(
          message.workflowKey,
          ctx.postMessage,
          message.requestId
        );
      } catch (error) {
        await this.mutationCoordinator.reportActionFailure(
          ctx,
          "load run summaries",
          error,
          message.requestId
        );
      }
    });

    table.set(MESSAGE_TYPES.SEARCH_HISTORY, async (message, ctx) => {
      const query =
        typeof message.query === "string" ? message.query.trim() : "";
      const listingScope =
        typeof message.listingId === "string"
          ? { listingId: message.listingId }
          : {};
      const limit =
        typeof message.limit === "number" && message.limit > 0
          ? Math.min(message.limit, 100)
          : 50;
      const workspacePath = this.getWorkspaceRoot();
      if (!workspacePath) {
        ctx.emit({
          type: MESSAGE_TYPES.SEARCH_HISTORY_RESULTS,
          query,
          ...listingScope,
          offset: 0,
          results: [],
          totalCount: 0,
          countState: HISTORY_SEARCH_COUNT_STATES.EXACT,
          hasMore: false,
          indexState: HISTORY_SEARCH_INDEX_STATES.FALLBACK,
        });
        return;
      }

      try {
        const searchRequest = {
          query,
          limit,
          offset:
            typeof message.offset === "number" && message.offset > 0
              ? Math.floor(message.offset)
              : undefined,
          filters:
            message.filters && typeof message.filters === "object"
              ? message.filters
              : undefined,
          deep: message.deep === true,
          regex: message.regex === true,
        };
        const response = await this.historySearchService.search(
          searchRequest,
          workspacePath,
          (processedRuns, totalRuns) => {
            ctx.emit({
              type: MESSAGE_TYPES.SEARCH_INDEX_REBUILD_PROGRESS,
              processedRuns,
              totalRuns,
            });
          },
          ctx.historySearchAbortSignal,
          (partialResponse) => {
            ctx.emit({
              type: MESSAGE_TYPES.SEARCH_HISTORY_PARTIAL_RESULTS,
              ...listingScope,
              ...partialResponse,
            });
          },
          { allowRebuild: false, rebuildInBackground: true }
        );
        ctx.emit({
          type: MESSAGE_TYPES.SEARCH_HISTORY_RESULTS,
          ...listingScope,
          ...response,
        });
        if (response.indexState === "building") {
          const releaseFollowUp = ctx.deferHistorySearchRelease?.();
          void this.historySearchService
            .waitForActiveRefresh(workspacePath)
            .then(async (outcome) => {
              if (ctx.historySearchAbortSignal?.aborted) return;
              if (outcome.failed) {
                ctx.emit({
                  type: MESSAGE_TYPES.SEARCH_HISTORY_RESULTS,
                  ...listingScope,
                  ...response,
                  indexState: HISTORY_SEARCH_INDEX_STATES.FALLBACK,
                });
                return;
              }
              if (ctx.historySearchAbortSignal?.aborted) return;
              const refreshedResponse = await this.historySearchService.search(
                searchRequest,
                workspacePath,
                undefined,
                ctx.historySearchAbortSignal,
                undefined,
                { allowRebuild: false }
              );
              if (ctx.historySearchAbortSignal?.aborted) return;
              ctx.emit({
                type: MESSAGE_TYPES.SEARCH_HISTORY_RESULTS,
                ...listingScope,
                ...refreshedResponse,
              });
            })
            .catch((error: unknown) => {
              if (error instanceof HistorySearchCancelledError) return;
              Log.warn(
                `[DashboardMessageRouter] history search refresh failed: query="${query}" error=${getErrorMessage(error)}`
              );
            })
            .finally(() => releaseFollowUp?.());
        }
      } catch (error) {
        if (error instanceof HistorySearchCancelledError) {
          // A newer search for this client already superseded this one; a
          // late reply here would overwrite the newer query's results in
          // the webview's uiStore. Say nothing.
          Log.debug(
            `[DashboardMessageRouter] history search superseded: clientId=${ctx.clientId} query="${query}"`
          );
          return;
        }
        if (error instanceof InvalidHistorySearchPatternError) {
          ctx.emit({
            type: MESSAGE_TYPES.SEARCH_HISTORY_ERROR,
            query,
            regex: message.regex === true,
            code: SEARCH_HISTORY_ERROR_CODES.INVALID_PATTERN,
            pattern: error.pattern,
            message: error.message,
          });
          return;
        }
        if (error instanceof HistorySearchRegexTimeoutError) {
          ctx.emit({
            type: MESSAGE_TYPES.SEARCH_HISTORY_ERROR,
            query,
            regex: message.regex === true,
            code: SEARCH_HISTORY_ERROR_CODES.REGEX_TIMEOUT,
            pattern: error.pattern,
            message: error.message,
          });
          return;
        }
        throw error;
      }
    });

    table.set(MESSAGE_TYPES.DELETE_RUN_HISTORY, async (message, ctx) => {
      // Phase 2 requires stable refs. Index deletion is intentionally not
      // accepted here; old clients must refresh to the run-address contract.
      if (
        !message.address ||
        message.address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN
      )
        return;
      await this.serializer.handleDeleteRunByAddress(
        message.address,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(
      MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE,
      async (message, ctx) => {
        if (!message.workflowKey) return;
        try {
          await this.serializer.handleDeleteAllRunsForLineage(
            message.workflowKey,
            ctx.postMessage,
            ctx.clientId
          );
        } catch (error) {
          await this.mutationCoordinator.reportActionFailure(
            ctx,
            "delete all runs",
            error
          );
        }
      }
    );
  }

  private registerWorkflowVariants(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.CREATE_WORKFLOW_VARIANT, async (message, ctx) => {
      this.pruneWorkflowVariantRequests();
      const cacheKey = `${ctx.clientId}\u0000${message.requestId}`;
      let entry = this.workflowVariantRequests.get(cacheKey);
      if (!entry) {
        const reply = this.createWorkflowVariantReply(message);
        entry = { reply };
        this.workflowVariantRequests.set(cacheKey, entry);
        reply.then(() => {
          const current = this.workflowVariantRequests.get(cacheKey);
          if (current?.reply === reply) {
            current.completedAt = Date.now();
            this.pruneWorkflowVariantRequests();
          }
        });
      }

      // Always reply through the context captured for this inbound message.
      // Retries from a hosted client must not broadcast or follow another
      // client's transport.
      ctx.postMessage(await entry.reply);
    });

    // These are extension → webview replies. They are registered so the
    // dispatch table remains complete if a transport feeds a reply back into
    // the router; the originating handler above is the only producer.
    table.set(MESSAGE_TYPES.WORKFLOW_VARIANT_CREATED, () => undefined);
    table.set(MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED, () => undefined);
  }

  private async createWorkflowVariantReply(
    message: any
  ): Promise<WorkflowVariantReply> {
    try {
      const address = await new WorkflowVariantService(
        this.getWorkspaceRoot()
      ).createWorkflowVariant({
        source: message.source,
        workflowName: message.workflowName,
        overrides: message.overrides,
      });
      return {
        type: MESSAGE_TYPES.WORKFLOW_VARIANT_CREATED,
        requestId: message.requestId,
        address,
      };
    } catch (error) {
      return {
        type: MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED,
        requestId: message.requestId,
        error: getErrorMessage(error),
      };
    }
  }

  private pruneWorkflowVariantRequests(): void {
    const now = Date.now();
    for (const [key, entry] of this.workflowVariantRequests) {
      if (
        entry.completedAt !== undefined &&
        now - entry.completedAt >= WORKFLOW_VARIANT_REQUEST_CACHE_TTL_MS
      ) {
        this.workflowVariantRequests.delete(key);
      }
    }

    const completed = [...this.workflowVariantRequests.entries()]
      .filter(([, entry]) => entry.completedAt !== undefined)
      .sort(([, left], [, right]) => left.completedAt! - right.completedAt!);
    for (const [key] of completed) {
      if (
        this.workflowVariantRequests.size <=
        WORKFLOW_VARIANT_REQUEST_CACHE_MAX_ENTRIES
      ) {
        break;
      }
      this.workflowVariantRequests.delete(key);
    }
  }

  private registerWorkflowModal(table: DispatchTable): void {
    // ── Dashboard — New Workflow Modal ───────────────────────────────────
    table.set(MESSAGE_TYPES.NEW_WORKFLOW, (_message, ctx) => {
      this.serializer.handleNewWorkflow(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.TEMPLATE_CATALOG_REQUEST, (_message, ctx) => {
      this.serializer.handleTemplateCatalogRequest(ctx.postMessage);
    });

    table.set(
      MESSAGE_TYPES.REQUEST_COMMUNITY_TEMPLATE_INDEX,
      async (message, ctx) => {
        await this.communityTemplates.handleRequestIndex(
          ctx,
          message as RequestCommunityTemplateIndexMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.INSTALL_COMMUNITY_TEMPLATE,
      async (message, ctx) => {
        await this.communityTemplates.handleInstall(
          ctx,
          message as InstallCommunityTemplateMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.UNINSTALL_COMMUNITY_TEMPLATE,
      async (message, ctx) => {
        await this.communityTemplates.handleUninstall(
          ctx,
          message as UninstallCommunityTemplateMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.TEMPLATE_SELECTED, (message, ctx) => {
      this.serializer.handleTemplateSelected(
        message.templateId,
        ctx.postMessage
      );
    });

    table.set(MESSAGE_TYPES.SET_DEFAULT_TEMPLATE, (message, ctx) => {
      return this.serializer.handleSetDefaultTemplate(
        message.templateId,
        message.scope,
        ctx.postMessage
      );
    });

    table.set(
      MESSAGE_TYPES.SET_TEMPLATE_VARIABLE_DEFAULTS,
      async (message, ctx) => {
        await this.serializer.handleSetTemplateVariableDefaults(
          message.templateId,
          message.values,
          message.scope,
          ctx.postMessage
        );
        // The Templates settings tab reads per-scope values from the full
        // settings payload, which GLOBAL_SETTINGS_UPDATED does not carry.
        await this.settingsSync.handleGlobalSettingsLoadRequest(
          ctx.postMessage
        );
      }
    );

    table.set(MESSAGE_TYPES.CREATE_WORKFLOW, async (message, ctx) => {
      // createWorkflowFromTemplateForClient scopes the new instance to clientId,
      // so panel and browser clients share this path without touching each
      // other's viewed workflow.
      const created = await this.serializer.handleCreateWorkflow(
        message,
        ctx.clientId,
        ctx.postMessage
      );

      if (created) {
        // The template path replays workflow state, which clears or retains the
        // previous workflow properties in the webview. Send the newly-created
        // working file's seeded defaults so the properties panel reflects it.
        await this.settingsSync.sendWorkflowPropertiesToSettings(
          ctx.postMessage,
          ctx.clientId
        );
      }
    });

    table.set(MESSAGE_TYPES.CREATE_CUSTOM_TEMPLATE, (message, ctx) => {
      this.serializer
        .handleCreateCustomTemplate(
          message.name,
          message.scope,
          message.format,
          message.baseTemplateId,
          ctx.postMessage
        )
        .catch(() => {
          // handleCreateCustomTemplate reports its own failure to the client.
        });
    });

    table.set(MESSAGE_TYPES.BROWSE_TEMPLATE_FILE, (message, ctx) => {
      this.serializer.handleBrowseTemplateFile(
        message.variable,
        message.fileFilter,
        ctx.postMessage,
        message.selectFolder
      );
    });

    table.set(MESSAGE_TYPES.BROWSE_SAVE_LOCATION, (message, ctx) => {
      this.serializer.handleBrowseSaveLocation(
        ctx.postMessage,
        message.defaultDir
      );
    });
  }

  private registerWorkflowStatus(table: DispatchTable): void {
    // ── Dashboard — Workflow Status ──────────────────────────────────────
    table.set(MESSAGE_TYPES.UPDATE_WORKFLOW_NAME, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (orchestrator) {
        await orchestrator.updateWorkflowName(
          this.mutationCoordinator.asWorkflowDefinitionMutation(message),
          message.workflowName,
          ctx.clientId
        );
        // Renaming a brand-new workflow is what materializes its lineage/draft,
        // so this is often the client's first chance to learn its own address.
        await this.mutationCoordinator.publishViewIdentity(ctx);
        return;
      }
      this.serializer.handleUpdateWorkflowName(
        message,
        this.callbacks.updateWorkflowName,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.GET_RECENT_WORKFLOWS, (_message, ctx) => {
      this.serializer.handleGetRecentWorkflows(ctx.postMessage, true);
    });

    table.set(MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE, async (message) => {
      if (message.address) {
        await this.serializer.handleToggleFavorite(message.address);
      }
    });

    table.set(MESSAGE_TYPES.SET_SCHEDULE, (message, ctx) =>
      this.serializer.handleSetSchedule(
        message.address,
        {
          enabled: message.enabled,
          trigger: message.trigger,
          until: message.until,
          timeZone: message.timeZone,
        },
        ctx.postMessage
      )
    );
    table.set(MESSAGE_TYPES.CLEAR_SCHEDULE, (message, ctx) =>
      this.serializer.handleClearSchedule(message.address, ctx.postMessage)
    );

    table.set(MESSAGE_TYPES.LOAD_WORKFLOW, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (orchestrator) {
        // Two payload shapes reach here and both must be honored: an execution
        // `address` (an existing lineage/run) and a workspace `filePath` (a
        // source workflow file — the standalone "Load from File" picker and the
        // workspace-editor context menu). Dropping the filePath branch made
        // both of those silently no-op with nothing logged.
        if (message.address) {
          await orchestrator.loadRunViewForClient(
            message.address,
            ctx.postMessage,
            ctx.clientId
          );
        } else if (message.filePath) {
          const resolvedPath = this.resolveClientWorkflowFilePath(
            message.filePath
          );
          const bundleDir =
            await this.findRunBundleForWorkflowPath(resolvedPath);
          let workflowPath = resolvedPath;
          if (bundleDir && ctx.clientId === PANEL_CLIENT_ID) {
            const choice =
              await this.hostDependencies.actions.chooseRunBundleLoad?.();
            if (!choice) return;
            if (choice === "import") {
              await this.sendRunImportPreview(
                bundleDir,
                `load-${Date.now()}`,
                ctx
              );
              return;
            }
            workflowPath = path.join(bundleDir, "workflow.ctrlyoke.json");
          }
          await orchestrator.loadPromptFileForClient(
            workflowPath,
            ctx.postMessage,
            ctx.clientId,
            ctx.interactionPort
          );
        } else {
          return;
        }
        // FILE_SELECTED (emitted during replay) calls applyWorkflowChange() which
        // clears workflowProperties. Repopulate them so the PropertiesPanel reflects
        // the loaded workflow's saved configuration — same pattern as SWITCH_WORKFLOW.
        await this.settingsSync.sendWorkflowPropertiesToSettings(
          ctx.postMessage,
          ctx.clientId
        );
        return;
      }
      // Fallback when orchestrator is not yet available
      this.serializer.handleLoadWorkflow(message, ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.CLEAR_WORKFLOW_HISTORY, async (message, ctx) => {
      const request = message as Partial<ClearWorkflowHistoryMessage>;
      const currentWorkflowKey = this.getOrchestrator()?.getQueueState(
        ctx.clientId
      )?.workflowKey;
      const trashedKeys = await this.serializer.handleClearWorkflowHistory(
        request.confirmation,
        ctx.postMessage,
        ctx.clientId
      );
      // Clear the stale working file path only if this client's own lineage
      // was moved; a live one is skipped and keeps its file. Same logic as
      // REMOVE_WORKFLOW_HISTORY — we do NOT call clearWorkflow() to preserve
      // the user's prompts and source file reference.
      if (currentWorkflowKey && trashedKeys.has(currentWorkflowKey)) {
        this.getOrchestrator()?.clearWorkingFilePath(ctx.clientId);
      }
    });
  }

  private registerHistoryTrash(table: DispatchTable): void {
    table.set(
      MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW_REQUEST,
      async (message, ctx) => {
        const request = message as Partial<HistoryClearPreviewRequestMessage>;
        if (typeof request.requestId !== "string") return;
        await this.serializer.handleHistoryClearPreview(
          request.requestId,
          ctx.postMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.HISTORY_TRASH_LIST_REQUEST,
      async (_message, ctx) => {
        await this.serializer.handleHistoryTrashList(ctx.postMessage);
      }
    );

    const trashActions = [
      [MESSAGE_TYPES.HISTORY_TRASH_RESTORE, HISTORY_TRASH_ACTIONS.RESTORE],
      [MESSAGE_TYPES.HISTORY_TRASH_PURGE, HISTORY_TRASH_ACTIONS.PURGE],
      [MESSAGE_TYPES.HISTORY_TRASH_EMPTY, HISTORY_TRASH_ACTIONS.EMPTY],
    ] as const;
    for (const [type, action] of trashActions) {
      table.set(type, async (message, ctx) => {
        const request = message as Partial<
          Pick<HistoryTrashEntryActionMessage, "entryId"> &
            Pick<HistoryTrashEmptyMessage, "confirmation">
        >;
        await this.serializer.handleHistoryTrashAction(
          action,
          { entryId: request.entryId, confirmation: request.confirmation },
          ctx.postMessage,
          ctx.clientId
        );
      });
    }
  }

  private registerSettings(table: DispatchTable): void {
    table.set(MESSAGE_TYPES.RETRY_HARNESS_DETECTION, async (message, ctx) => {
      const request = message as RetryHarnessDetectionMessage;
      if (typeof request.requestId !== "string") {
        return;
      }

      try {
        const orchestrator = this.getOrchestrator();
        if (!orchestrator) {
          throw new Error("ctrlyoke is still starting up — try again shortly");
        }
        const availableHarnesses = await orchestrator.retryHarnessDetection();
        ctx.emit({
          type: MESSAGE_TYPES.HARNESS_DETECTION_RETRY_RESULT,
          requestId: request.requestId,
          success: true,
          availableHarnesses,
        });
      } catch (error) {
        const errorMessage = getErrorMessage(error);
        Log.error(
          "[DashboardMessageRouter] Failed to retry harness detection:",
          errorMessage
        );
        ctx.emit({
          type: MESSAGE_TYPES.HARNESS_DETECTION_RETRY_RESULT,
          requestId: request.requestId,
          success: false,
          error: errorMessage,
        });
      }
    });

    // ── Settings — Harness & Model Selection ─────────────────────────────
    table.set(MESSAGE_TYPES.CHANGE_HARNESS, (message) => {
      this.settingsSync.handleHarnessChange(message.harness);
    });

    table.set(MESSAGE_TYPES.CHANGE_MODEL, (message) => {
      this.settingsSync.handleModelChange(message.model);
    });

    table.set(MESSAGE_TYPES.CHANGE_AGENT, (message) => {
      this.settingsSync.handleAgentChange(message.agent);
    });

    table.set(MESSAGE_TYPES.CHANGE_RESUME_SESSION, (message) => {
      this.settingsSync.handleResumeSessionChange(message.enabled);
    });

    table.set(MESSAGE_TYPES.CHANGE_MCP_SERVERS, (message) => {
      this.settingsSync.handleMcpServersChange(message.servers);
    });

    table.set(MESSAGE_TYPES.OPEN_SETTINGS, () => {
      this.settingsSync.handleOpenSettings();
    });

    table.set(MESSAGE_TYPES.OPEN_VSCODE_MCP_BROWSER, async (_message, ctx) => {
      const browse = this.hostDependencies.actions.browseMcpGallery;
      if (!browse) {
        this.replyHostAction(
          ctx,
          DASHBOARD_HOST_ACTIONS.OPEN_VSCODE_MCP_BROWSER
        );
        return;
      }
      await browse.call(this.hostDependencies.actions);
    });

    table.set(MESSAGE_TYPES.EXECUTE_VSCODE_COMMAND, async (message, ctx) => {
      // Keep this bridge deliberately narrow: dashboard clients may request
      // the native offline-license picker, but never arbitrary commands.
      if (message.command !== VSCODE_COMMANDS.ACTIVATE_OFFLINE_PRO) {
        return;
      }
      const selectPath = this.hostDependencies.actions.selectWorkspacePath;
      if (!selectPath) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.ACTIVATE_OFFLINE_PRO);
        return;
      }
      const selectedPath = await selectPath.call(
        this.hostDependencies.actions,
        {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.IMPORT_OFFLINE_LICENSE,
          openLabel: PATH_SELECTION_TITLES.IMPORT_OFFLINE_LICENSE,
          fileExtensions: ["license", "txt", "json", "lic", "*"],
        }
      );
      if (selectedPath) {
        await this.licenseHandlers.handleImportLicenseFile(
          {
            type: MESSAGE_TYPES.IMPORT_LICENSE_FILE,
            blob: await fs.readFile(selectedPath, "utf8"),
          },
          ctx
        );
      }
    });

    table.set(MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST, (_message, ctx) => {
      this.settingsSync.handleGlobalSettingsLoadRequest(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.RELOAD_WINDOW, async (_message, ctx) => {
      const reload = this.hostDependencies.actions.reloadHost;
      if (!reload) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.RELOAD_WINDOW);
        return;
      }
      await reload.call(this.hostDependencies.actions);
    });

    table.set(MESSAGE_TYPES.UPDATE_GLOBAL_SETTING, async (message, ctx) => {
      await this.settingsSync.handleUpdateGlobalSetting(
        message.path,
        message.value,
        message.scope,
        ctx.postMessage,
        message.replaceWithheld
      );
    });

    table.set(
      MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
      async (message, ctx) => {
        if (
          !isStatusLineHarnessId(message.harnessId) ||
          typeof message.restoreCustomCommand !== "boolean"
        ) {
          Log.warn(
            "[DashboardMessageRouter] Rejected unsupported statusline tracking disable request"
          );
          return;
        }

        await this.settingsSync.handleDisableStatusLineTracking(
          message as DisableStatusLineTrackingMessage,
          ctx.postMessage
        );
      }
    );

    table.set(
      MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE,
      async (message, ctx) => {
        if (typeof message.useDifferentFormatPerHarness !== "boolean") {
          Log.warn(
            "[DashboardMessageRouter] Rejected unsupported statusline format mode request"
          );
          return;
        }

        await this.settingsSync.handleSetStatusLineFormatMode(
          message as SetStatusLineFormatModeMessage,
          ctx.postMessage
        );
      }
    );

    const sendWorktreeManagementState = async (
      refresh: boolean,
      ctx: DashboardClientContext,
      requestId?: string
    ): Promise<void> => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      const state = refresh
        ? await orchestrator.refreshWorktreeManagementState()
        : await orchestrator.getWorktreeManagementState();
      ctx.emit({
        type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_STATE,
        state,
        ...(requestId ? { requestId } : {}),
      });
    };

    const emitWorktreeActionResult = (
      ctx: DashboardClientContext,
      requestId: string | undefined,
      success: boolean,
      resultMessage: string,
      errorMessage: string | undefined
    ): void => {
      if (!requestId && !errorMessage) return;
      const result: WorktreeManagementActionResultMessage = {
        type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
        ...(requestId ? { requestId } : {}),
        success,
        message: resultMessage,
        ...(errorMessage ? { error: errorMessage } : {}),
      };
      ctx.emit(result);
    };

    table.set(
      MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE,
      (message, ctx) => {
        if (message.refresh === true) {
          Log.info("[WorktreeManagement] refresh requested");
        }
        return sendWorktreeManagementState(
          message.refresh === true,
          ctx,
          message.requestId
        );
      }
    );
    table.set(
      MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION,
      async (message, ctx) => {
        const orchestrator = this.getOrchestrator();
        if (!orchestrator) return;
        const target = message.worktreePath ?? message.branchName ?? "";
        Log.info(
          `[WorktreeManagement] ${message.action} requested for "${target}"`
        );
        let success = true;
        let resultMessage: string;
        let errorMessage: string | undefined;
        try {
          await orchestrator.applyWorktreeManagementAction({
            action: message.action,
            worktreePath: message.worktreePath,
            branchName: message.branchName,
            confirmed: message.confirmed,
          });
          resultMessage = describeWorktreeActionSuccess(message.action, target);
          Log.info(
            `[WorktreeManagement] ${message.action} succeeded: ${resultMessage}`
          );
        } catch (error) {
          // Without this, a rejected destructive action (e.g. a stale admin
          // entry that still needs `git worktree repair`) vanished into the
          // log with no feedback in the panel — the button looked like a no-op.
          success = false;
          resultMessage = `Worktree action failed: ${getErrorMessage(error)}`;
          errorMessage = resultMessage;
          Log.error(
            `[WorktreeManagement] ${message.action} failed for "${target}": ${getErrorMessage(error)}`
          );
        }
        emitWorktreeActionResult(
          ctx,
          message.requestId,
          success,
          resultMessage,
          errorMessage
        );
        await sendWorktreeManagementState(true, ctx);
      }
    );
    table.set(MESSAGE_TYPES.SYNC_NAMED_WORKTREE, async (message, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      Log.info(
        `[WorktreeManagement] sync requested for "${message.worktreePath}"`
      );
      let success = true;
      let resultMessage: string;
      let errorMessage: string | undefined;
      try {
        const result = await orchestrator.syncNamedWorktree(
          message.worktreePath
        );
        const succeeded = (direction: typeof result.intoSource) =>
          isWorktreeMergeSuccess(direction.mergeOutcome);
        const describe = (
          label: string,
          direction: typeof result.intoSource
        ): string =>
          succeeded(direction)
            ? `${label} up to date`
            : `${label} ${direction.message ?? direction.mergeOutcome}`;
        const summary = [
          describe(`"${result.sourceBranch}":`, result.intoSource),
          describe(`"${result.worktreeBranch}":`, result.intoWorktree),
        ].join(" — ");
        success =
          succeeded(result.intoSource) && succeeded(result.intoWorktree);
        resultMessage = success
          ? `Worktree synced. ${summary}`
          : `Worktree sync finished with issues. ${summary}`;
        if (success) {
          Log.info(`[WorktreeManagement] sync succeeded: ${summary}`);
        } else {
          // The dashboard toasts and logs `errorMessage`.
          errorMessage = resultMessage;
        }
      } catch (error) {
        success = false;
        resultMessage = `Worktree sync failed: ${getErrorMessage(error)}`;
        errorMessage = resultMessage;
        Log.error(
          `[WorktreeManagement] sync failed for "${message.worktreePath}": ${getErrorMessage(error)}`
        );
      }
      emitWorktreeActionResult(
        ctx,
        message.requestId,
        success,
        resultMessage,
        errorMessage
      );
      await sendWorktreeManagementState(true, ctx);
    });
    table.set(
      MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE,
      async (message, ctx) => {
        const orchestrator = this.getOrchestrator();
        if (!orchestrator) return;
        let success = true;
        let resultMessage: string;
        let errorMessage: string | undefined;
        try {
          const result = await orchestrator.updateNamedWorktreeFromSource(
            message.worktreePath
          );
          success = isWorktreeMergeSuccess(result.mergeOutcome);
          resultMessage = success
            ? `Worktree updated from source. ${result.mergeOutcome}`
            : `Worktree update finished with issues. ${result.message ?? result.mergeOutcome}`;
          if (!success) errorMessage = resultMessage;
        } catch (error) {
          success = false;
          resultMessage = `Worktree update failed: ${getErrorMessage(error)}`;
          errorMessage = resultMessage;
        }
        emitWorktreeActionResult(
          ctx,
          message.requestId,
          success,
          resultMessage,
          errorMessage
        );
        await sendWorktreeManagementState(true, ctx);
      }
    );
    table.set(MESSAGE_TYPES.EXIT_IDLE_TERMINALS, async (rawMessage, ctx) => {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      const message = rawMessage as ExitIdleTerminalsMessage;
      const scope = message.workflowKey ?? "all workflows";
      Log.info(`[ExitIdleTerminals] requested for ${scope}`);
      let success = true;
      let resultMessage: string;
      try {
        const exited = await orchestrator.exitIdleWorkflowTerminals(
          message.workflowKey
        );
        resultMessage =
          exited === 0
            ? "No idle workflow has an open harness terminal."
            : `Exited ${exited} workflow terminal${exited === 1 ? "" : "s"}.`;
        Log.info(`[ExitIdleTerminals] ${resultMessage}`);
      } catch (error) {
        success = false;
        resultMessage = `Exiting terminals failed: ${getErrorMessage(error)}`;
        Log.error(`[ExitIdleTerminals] failed for ${scope}:`, error);
      }
      if (message.requestId) {
        ctx.emit({
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          requestId: message.requestId,
          success,
          message: resultMessage,
          ...(success ? {} : { error: resultMessage }),
        });
      } else {
        ctx.emit({
          type: MESSAGE_TYPES.USER_FEEDBACK,
          id: `exit-idle-terminals-${Date.now()}`,
          severity: success
            ? USER_FEEDBACK_SEVERITY.INFO
            : USER_FEEDBACK_SEVERITY.WARNING,
          message: resultMessage,
        });
      }
      await sendWorktreeManagementState(false, ctx);
    });
    table.set(MESSAGE_TYPES.OPEN_WORKTREE_OWNER, async (message, ctx) => {
      const openFolder = this.hostDependencies.actions.openFolderWindow;
      if (!openFolder) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE_OWNER);
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE_OWNER,
        openFolder.call(this.hostDependencies.actions, message.stateRoot)
      );
    });

    table.set(MESSAGE_TYPES.REQUEST_HARNESS_USAGE, (_message, ctx) => {
      const service = this.getOrchestrator()?.getHarnessUsageService();
      ctx.emit({
        type: MESSAGE_TYPES.HARNESS_USAGE_UPDATED,
        snapshots: service?.getHarnessUsageSnapshots() ?? [],
      });
      // The launch path is cache-only. Provider and observed refreshes happen
      // after the cached response has reached the client.
      void service?.refreshAllHarnessUsage();
    });

    table.set(MESSAGE_TYPES.REFRESH_HARNESS_USAGE, async (_message, ctx) => {
      const service = this.getOrchestrator()?.getHarnessUsageService();
      if (!service) {
        ctx.emit({ type: MESSAGE_TYPES.HARNESS_USAGE_UPDATED, snapshots: [] });
        return;
      }
      const snapshots = await service.refreshAllHarnessUsage();
      ctx.emit({ type: MESSAGE_TYPES.HARNESS_USAGE_UPDATED, snapshots });
    });

    table.set(MESSAGE_TYPES.REQUEST_WORKSPACE_STATS, async (_message, ctx) => {
      const orchestrator = this.getOrchestrator();
      const service = orchestrator?.getWorkspaceStatsService();
      const snapshot = await service?.getSnapshot();
      ctx.emit({ type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED, snapshot });
      // The launch path returns the persisted rollup first. The full backfill
      // then runs in the background and broadcasts its completed snapshot.
      void orchestrator?.refreshWorkspaceStats();
    });

    table.set(MESSAGE_TYPES.REFRESH_WORKSPACE_STATS, async (_message, ctx) => {
      const snapshot = await this.getOrchestrator()?.refreshWorkspaceStats();
      ctx.emit({ type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED, snapshot });
    });

    table.set(MESSAGE_TYPES.ENABLE_SERVER, (_message, ctx) => {
      this.settingsSync.handleEnableServer(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.DISABLE_SERVER, (_message, ctx) => {
      // A browser is connected through the server, so stopping it from there
      // would cut that browser off with no way to start it again.
      if (ctx.clientId !== PANEL_CLIENT_ID) return;
      this.settingsSync.handleDisableServer(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.RESTART_SERVER, (_message, ctx) => {
      void this.settingsSync.handleRestartServer(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.REGENERATE_SERVER_TOKEN, (_message, ctx) => {
      this.settingsSync.handleRegenerateServerToken(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.GENERATE_SERVER_CERT, (message, ctx) => {
      void this.settingsSync.handleGenerateServerCert(
        ctx.postMessage,
        message.scope
      );
    });

    table.set(MESSAGE_TYPES.DOWNLOAD_SERVER_CERT, (_message, ctx) => {
      void this.settingsSync.handleDownloadServerCert(ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.THEME_VARS_CAPTURED, (message, ctx) => {
      // Only the trusted in-panel VS Code webview may update the shared theme
      // snapshot — it gets spliced into server-rendered HTML served to every
      // hosted-dashboard visitor, so accepting it from external browser
      // clients would let anyone holding a server token plant a stored
      // injection that persists for every future visitor.
      if (ctx.clientId === PANEL_CLIENT_ID) {
        this.themeVarsCapturedCallback?.(message.vars);
      }
    });

    // ── Settings — Workflow Properties ───────────────────────────────────
    table.set(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY, (message, ctx) => {
      return this.workflowStepHandlers.handleUpdateWorkflowProperty(
        ctx,
        message
      );
    });

    table.set(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES, (message, ctx) => {
      return this.workflowStepHandlers.handleUpdateWorkflowProperties(
        ctx,
        message
      );
    });

    table.set(MESSAGE_TYPES.SET_AS_DEFAULT, (message, ctx) => {
      return this.settingsSync.handleSetAsDefault(
        message.property,
        message.value,
        message.harness,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.GET_CONFIG, (message, ctx) => {
      this.settingsSync.handleGetConfig(message.key, ctx.postMessage);
    });

    table.set(MESSAGE_TYPES.UPDATE_CONFIG, (message) => {
      this.settingsSync.handleUpdateConfig(message.key, message.value);
    });

    table.set(
      MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
      async (message, ctx) => {
        const request = message as BrowseAndAddExternalRootMessage;
        const changedWorkflow =
          await this.settingsSync.handleBrowseAndAddExternalRoot(
            request.scope,
            ctx.postMessage,
            ctx.clientId,
            request.target
          );
        // The write moved the workflow's revision, or created its draft.
        if (changedWorkflow) {
          await this.mutationCoordinator.publishViewIdentity(ctx);
        }
      }
    );

    table.set(MESSAGE_TYPES.UPDATE_EXTERNAL_ROOT_DECISION, (message, ctx) => {
      const request = message as UpdateExternalRootDecisionMessage;
      return this.settingsSync.handleUpdateExternalRootDecision(
        request.scope,
        request.path,
        request.decision,
        ctx.postMessage
      );
    });

    table.set(MESSAGE_TYPES.SPELLING_ADD_WORD, (message, ctx) => {
      const request = message as SpellingAddWordMessage;
      return this.settingsSync.handleSpellingAddWord(
        request.word,
        request.scope,
        ctx.postMessage
      );
    });

    table.set(MESSAGE_TYPES.LOG_MESSAGE, (message, ctx) => {
      this.handleWebviewLog(ctx, message.level, message.message);
    });
  }

  private registerSaveWorkflow(table: DispatchTable): void {
    // ── Save Workflow ────────────────────────────────────────────────────
    table.set(MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST, async (message, ctx) => {
      await this.serializer.handleSaveWorkflowRequest(
        message.requestId,
        message.address,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.CHECK_SAVE_PATH, async (message, ctx) => {
      await this.serializer.handleCheckSavePath(
        message.requestId,
        message.path,
        message.address,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.SAVE_WORKFLOW, async (message, ctx) => {
      await this.serializer.handleSaveWorkflow(
        message.requestId,
        message.address,
        message.filePath,
        message.format,
        ctx.postMessage,
        ctx.clientId,
        message.planFingerprint,
        message.pathCheckRequestId
      );
    });

    table.set(MESSAGE_TYPES.SAVE_WORKFLOW_AS_TEMPLATE, async (message, ctx) => {
      await this.serializer.handleSaveWorkflowAsTemplate(
        message.requestId,
        message.address,
        message.name,
        message.scope,
        message.format,
        ctx.postMessage,
        ctx.clientId
      );
    });

    // Run storage is addressed by the raw workspace root: `WorkflowPaths`
    // applies the history-location projection itself, so passing an already
    // projected root would project it twice and miss the run.
    table.set(MESSAGE_TYPES.REQUEST_RUN_EXPORT_INFO, async (message, ctx) => {
      const workspaceRoot = this.getWorkspaceRoot();
      try {
        const preview = await getRunBundleExportPreview(
          workspaceRoot,
          workspaceRoot,
          message.address.workflowKey,
          message.address.runRef
        );
        const safeName =
          message.workflowName.trim().replace(/[\\/:*?"<>|]+/g, "-") || "run";
        ctx.emit({
          type: MESSAGE_TYPES.RUN_EXPORT_INFO,
          requestId: message.requestId,
          address: message.address,
          workflowName: message.workflowName,
          defaultPath: path.join(
            workspaceRoot,
            `${safeName}${RUN_BUNDLE_DIR_SUFFIX}`
          ),
          ...preview,
        });
      } catch (error) {
        ctx.emit({
          type: MESSAGE_TYPES.RUN_EXPORT_FAILED,
          requestId: message.requestId,
          error: getErrorMessage(error),
        });
      }
    });

    table.set(MESSAGE_TYPES.EXPORT_RUN, async (message, ctx) => {
      const workspaceRoot = this.getWorkspaceRoot();
      const requestedDir = path.isAbsolute(message.bundleDir)
        ? message.bundleDir
        : path.resolve(workspaceRoot, message.bundleDir);
      const bundleDir = requestedDir.endsWith(RUN_BUNDLE_DIR_SUFFIX)
        ? requestedDir
        : `${requestedDir}${RUN_BUNDLE_DIR_SUFFIX}`;
      try {
        const result = await exportRunBundle(
          buildRunBundleExportOptions({
            stateRoot: workspaceRoot,
            workspaceRoot,
            workflowKey: message.address.workflowKey,
            runRef: message.address.runRef,
            bundleDir,
            exportedByVersion: CTRLYOKE_VERSION,
            includeSnapshots: message.includeSnapshots,
            includeChanges: message.includeChanges,
            includeBookmarks: message.includeBookmarks,
            onWarning: (warning) => Log.warn(`[Run export] ${warning}`),
          })
        );
        ctx.emit({
          type: MESSAGE_TYPES.RUN_EXPORTED,
          requestId: message.requestId,
          bundleDir: result.bundleDir,
          eventCount: result.eventCount,
          continuable: result.continuable,
          changedFiles: result.changedFiles,
          redaction: result.manifest.redaction,
          externalPaths: result.manifest.externalPaths,
          warnings: result.warnings,
        });
      } catch (error) {
        // Shown inside the export dialog rather than as a toast, so the toast
        // path's logging does not cover it.
        Log.error("[Run export] Export failed", error);
        ctx.emit({
          type: MESSAGE_TYPES.RUN_EXPORT_FAILED,
          requestId: message.requestId,
          error: getErrorMessage(error),
        });
      }
    });
  }

  private registerMultiWorkflow(table: DispatchTable): void {
    // ── Multi-workflow coordination ──────────────────────────────────────
    table.set(MESSAGE_TYPES.GET_WORKFLOWS_LIST, (_message, ctx) => {
      const orchestrator = this.getOrchestrator();
      const summaries = orchestrator?.getWorkflowSummaries() ?? [];
      Log.trace(
        `[GET_WORKFLOWS_LIST] returning ${summaries.length} summaries: ${summaries.map((s) => `inst:${s.id.slice(0, 8)}(${s.executionState})`).join(", ") || "(none)"}`
      );
      ctx.emit({
        type: MESSAGE_TYPES.WORKFLOWS_LIST,
        workflows: summaries,
      });
      // The dropdown fetches this when opened; refresh the global active-terminal
      // set at the same time so the per-row terminal icon is accurate for every
      // workflow, not just the one this client is viewing.
      ctx.emit({
        type: MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
        workflows: orchestrator?.getActiveTerminalWorkflowRefs() ?? [],
      });
    });

    table.set(MESSAGE_TYPES.SWITCH_WORKFLOW, async (message, ctx) => {
      const workflowId = (message as any).workflowId as string;
      if (!workflowId) return;
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return;
      try {
        // Include terminal replay so clients switching to a workflow with an active
        // PTY session receive TERMINAL_STARTED and enter view-only mode if another
        // client is the controller. The TERMINAL_STARTED handler is idempotent:
        // if the session is already registered it updates controller state only,
        // avoiding the old "briefly see scrollback then blank" flicker.
        orchestrator.leaveInlineProjectionForSwitch(
          ctx.clientId,
          ctx.postMessage
        );
        await orchestrator.replayWorkflowStateTo(
          workflowId,
          ctx.postMessage,
          ctx.clientId
        );
        // SESSION_RESTORED (sent by the replay) clears workflowProperties via applyWorkflowChange().
        // Repopulate them immediately so the PropertiesPanel shows the correct state.
        await this.settingsSync.sendWorkflowPropertiesToSettings(
          ctx.postMessage,
          ctx.clientId
        );
      } catch (err) {
        Log.warn(
          `[DashboardMessageRouter] SWITCH_WORKFLOW per-client replay failed: ${err}`
        );
      }
    });
  }

  private registerRunLifecycle(table: DispatchTable): void {
    // ── Stable-address run lifecycle controls ──────────────────────────────
    table.set(MESSAGE_TYPES.EXECUTE_DRAFT, (message, ctx) => {
      void this.workflowStepHandlers.handleExecuteDraft(
        ctx,
        message as ExecuteDraftMessage
      );
    });
    table.set(MESSAGE_TYPES.SEED_NEW_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleSeedNewRun(
        ctx,
        message as SeedNewRunMessage
      );
    });
    table.set(MESSAGE_TYPES.PREPARE_NEW_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handlePrepareNewRun(
        ctx,
        message as PrepareNewRunMessage
      );
    });
    table.set(MESSAGE_TYPES.START_NEW_RUN_INSTEAD, (message, ctx) => {
      void this.workflowStepHandlers.handleStartNewRunInstead(
        ctx,
        message as StartNewRunInsteadMessage
      );
    });
    table.set(MESSAGE_TYPES.CONTINUE_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleContinueRun(
        ctx,
        message as ContinueRunMessage
      );
    });
    table.set(MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleAppendAndContinue(
        ctx,
        message as AppendAndContinueRunMessage
      );
    });
    table.set(MESSAGE_TYPES.PAUSE_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleRunExecutionControl(
        ctx,
        message as RunExecutionControlMessage
      );
    });
    table.set(MESSAGE_TYPES.CANCEL_PAUSE_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleRunExecutionControl(
        ctx,
        message as RunExecutionControlMessage
      );
    });
    table.set(MESSAGE_TYPES.RESUME_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleRunExecutionControl(
        ctx,
        message as RunExecutionControlMessage
      );
    });
    table.set(MESSAGE_TYPES.STOP_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleRunExecutionControl(
        ctx,
        message as RunExecutionControlMessage
      );
    });

    table.set(MESSAGE_TYPES.STOP_CHILD_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleStopChildRun(
        ctx,
        message as StopChildRunMessage
      );
    });

    table.set(MESSAGE_TYPES.CONTINUE_CHILD_RUN, (message, ctx) => {
      void this.workflowStepHandlers.handleContinueChildRun(
        ctx,
        message as ContinueChildRunMessage
      );
    });

    table.set(MESSAGE_TYPES.STOP_CLI_RUN, async (message) => {
      const { workflowId } = message;
      if (workflowId) {
        await this.getOrchestrator()?.stopExternalRunSession(workflowId);
      }
    });

    table.set(MESSAGE_TYPES.STOP_SIBLING_RUN, async (message) => {
      const { workflowId } = message;
      if (!workflowId) return;
      const result =
        await this.getOrchestrator()?.requestSiblingStop(workflowId);
      if (result === "timed-out") {
        Log.warn(
          `[DashboardMessageRouter] sibling stop request timed out for "${workflowId}"`
        );
      }
    });

    table.set(MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY, async (message, ctx) => {
      if (message.address) {
        const removed = await this.serializer.handleRemoveWorkflowHistory(
          message.address,
          ctx.postMessage,
          ctx.clientId
        );
        if (!removed) return;
        // Only the instance whose own file was just deleted may be reset. Keying
        // this off the view address instead would clear an unrelated live
        // workflow's path, and its next write would then fork a duplicate
        // lineage while the queue still held the original steps.
        if (
          this.getOrchestrator()?.getQueueState(ctx.clientId)?.workflowKey ===
          message.address.workflowKey
        ) {
          this.getOrchestrator()?.clearWorkingFilePath(ctx.clientId);
        }
      }
    });

    table.set(MESSAGE_TYPES.UPDATE_CONFIRM_DELETE, async (message) => {
      const { value } = message;
      if (typeof value === "boolean") {
        await ConfigurationUtils.setConfirmDeleteOperations(value);
      }
    });

    table.set(MESSAGE_TYPES.UPDATE_CONFIRM_RESET, async (message) => {
      const { value } = message;
      if (typeof value === "boolean") {
        await ConfigurationUtils.setConfirmResetOperations(value);
      }
    });

    table.set(
      MESSAGE_TYPES.UPDATE_CONFIRM_CONTINUATION_DISCARD,
      async (message) => {
        const { value } = message;
        if (typeof value === "boolean") {
          await ConfigurationUtils.setConfirmContinuationDiscardOperations(
            value
          );
        }
      }
    );

    table.set(MESSAGE_TYPES.UPDATE_CONFIRM_RERUN, async (message) => {
      const { value } = message;
      if (isRerunConfirmationMode(value)) {
        await ConfigurationUtils.setRerunConfirmationMode(value);
      }
    });
  }

  private registerUndoRedo(table: DispatchTable): void {
    // ── Prompt Undo ──────────────────────────────────────────────────────────
    table.set(MESSAGE_TYPES.UNDO_PROMPT_CHANGES, async (message, ctx) => {
      await this.undoRedoCoordinator.handleUndoPromptChanges(
        message as UndoPromptChangesMessage,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.REDO_PROMPT_CHANGES, async (message, ctx) => {
      await this.undoRedoCoordinator.handleRedoPromptChanges(
        message as RedoPromptChangesMessage,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES, async (message, ctx) => {
      await this.undoRedoCoordinator.handleUndoWorkflowChanges(
        message as UndoWorkflowChangesMessage,
        ctx.postMessage,
        ctx.clientId
      );
    });

    table.set(MESSAGE_TYPES.REDO_WORKFLOW_CHANGES, async (message, ctx) => {
      await this.undoRedoCoordinator.handleRedoWorkflowChanges(
        message as RedoWorkflowChangesMessage,
        ctx.postMessage,
        ctx.clientId
      );
    });
  }

  private registerTerminal(table: DispatchTable): void {
    // ── Terminal I/O ─────────────────────────────────────────────────────
    table.set(MESSAGE_TYPES.TERMINAL_INPUT, (message, ctx) => {
      this.terminalHandlers.handleInput(ctx, message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_RESIZE, (message, ctx) => {
      this.terminalHandlers.handleResize(ctx, message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_VIEWPORT_HINT, (message, ctx) => {
      this.terminalHandlers.handleViewportHint(ctx, message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_SPAWN_SHELL, (message, ctx) => {
      this.terminalHandlers.handleSpawnShell(ctx, message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_RESTART_SHELL, (message) => {
      this.terminalHandlers.handleRestartShell(message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_CLOSE_SHELL, async (message) => {
      await this.terminalHandlers.handleCloseTab(message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_CLOSE_AI_CLI, async (message) => {
      await this.terminalHandlers.handleCloseTab(message);
    });

    table.set(MESSAGE_TYPES.TERMINAL_CLAIM_CONTROL, (message, ctx) => {
      this.terminalHandlers.handleClaimControl(ctx, message);
    });
  }

  private registerWorkspaceInit(table: DispatchTable): void {
    // ── Workspace initialization ────────────────────────────────────────────
    table.set(MESSAGE_TYPES.INITIALIZE_WORKSPACE, async () => {
      const orchestrator = this.getOrchestrator();
      await orchestrator?.handleInitializeWorkspace();
      // Startup's harness detection skipped this while the workspace was
      // uninitialized, so the MCP server would otherwise have no file at all.
      await this.settingsSync.refreshCapabilitiesFile();
    });

    table.set(MESSAGE_TYPES.OPEN_WORKSPACE_FOLDER, async (message, ctx) => {
      const pickFolder = this.hostDependencies.actions.pickWorkspaceFolder;
      if (!pickFolder) {
        this.replyHostAction(ctx, DASHBOARD_HOST_ACTIONS.OPEN_WORKSPACE_FOLDER);
        return;
      }
      await this.runHostAction(
        ctx,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKSPACE_FOLDER,
        pickFolder.call(this.hostDependencies.actions, message.picker)
      );
    });

    table.set(MESSAGE_TYPES.LAYOUT_TIP_DISMISSED, async () => {
      const orchestrator = this.getOrchestrator();
      await orchestrator?.handleLayoutPreference();
    });
  }

  // ============================================================================
  // Webview Logging
  // ============================================================================

  private handleWebviewLog(
    ctx: DashboardClientContext,
    level: WebviewLogLevel,
    message: string
  ): void {
    const tag = ctx.clientId;
    const prefixed = `[${tag}] ${message}`;
    switch (level) {
      case LOG_LEVELS.TRACE:
        Log.trace(prefixed);
        break;
      case LOG_LEVELS.DEBUG:
        Log.debug(prefixed);
        break;
      case LOG_LEVELS.INFO:
        Log.info(prefixed);
        break;
      case LOG_LEVELS.WARN:
        Log.warn(prefixed);
        break;
      case LOG_LEVELS.ERROR:
        Log.error(prefixed);
        break;
      default:
        Log.debug(prefixed);
        break;
    }
  }

  private getWorkspaceRoot(): string {
    return this.hostDependencies.getNamedRoots()[0]?.fsPath ?? "";
  }

  /**
   * A user shell opened for a workflow starts in that workflow's execution
   * root, so it sits in the worktree its steps run in. A worktree that has
   * since been removed (an unkept managed checkout keeps its path as the
   * execution root after cleanup) falls back to the workspace root.
   */
  private resolveShellCwd(workflowId: string): string | undefined {
    const executionRoot = this.getOrchestrator()
      ?.getWorkflow(workflowId)
      ?.getExecutionRoot();
    if (executionRoot && isExistingDirectory(executionRoot)) {
      return executionRoot;
    }
    return this.getWorkspaceRoot() || undefined;
  }

  private async sendRunImportPreview(
    bundleDir: string,
    requestId: string,
    ctx: DashboardClientContext
  ): Promise<void> {
    try {
      const preview = await new RunImportPreviewService().preview(
        bundleDir,
        this.getWorkspaceRoot()
      );
      ctx.emit({
        type: MESSAGE_TYPES.RUN_IMPORT_PREVIEW,
        requestId,
        bundleDir,
        preview,
      });
    } catch (error) {
      ctx.emit({
        type: MESSAGE_TYPES.RUN_IMPORT_PREVIEW,
        requestId,
        bundleDir,
        error: getErrorMessage(error),
      });
    }
  }

  private async findRunBundleForWorkflowPath(
    workflowPath: string
  ): Promise<string | undefined> {
    let candidate = path.resolve(workflowPath);
    try {
      if ((await fs.stat(candidate)).isFile())
        candidate = path.dirname(candidate);
      if (!candidate.toLowerCase().endsWith(RUN_BUNDLE_DIR_SUFFIX)) return;
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) return candidate;
    } catch {
      return;
    }
    return;
  }

  private async runHostAction(
    ctx: DashboardClientContext,
    action: DashboardHostActionResultMessage["action"],
    result: Promise<ActionResult>
  ): Promise<void> {
    try {
      const outcome = await result;
      if (outcome.status !== DASHBOARD_ACTION_RESULT_STATUSES.OPENED) {
        this.replyHostAction(ctx, action, outcome.status, outcome.message);
      }
    } catch (error) {
      this.replyHostAction(
        ctx,
        action,
        DASHBOARD_ACTION_RESULT_STATUSES.FAILED,
        getErrorMessage(error)
      );
    }
  }

  private replyHostAction(
    ctx: DashboardClientContext,
    action: DashboardHostActionResultMessage["action"],
    status: DashboardHostActionResultMessage["status"] = DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
    message?: string
  ): void {
    const reply: DashboardHostActionResultMessage = {
      type: MESSAGE_TYPES.DASHBOARD_HOST_ACTION_RESULT,
      action,
      status,
      message,
    };
    ctx.emit(reply);
  }
}

/**
 * Callbacks from the router back to the CtrlYokeWebviewProvider.
 * These are methods that remain on the provider because they're part
 * of the public API or touch provider-internal state.
 */
export interface WebviewRouterCallbacks {
  handleClearWorkflow: () => Promise<void>;
  updateWorkflowName: (name: string) => void;
  handleDevAction?: (
    action: DevDashboardAction,
    postMessage: PostMessageFn
  ) => Promise<void>;
  handleDevStatusRequest?: (postMessage: PostMessageFn) => Promise<void>;
  handleNativeFeedback?: (
    feedback: Omit<ShowNativeFeedbackMessage, "type">
  ) => void;
  /**
   * Persist a captured UX snapshot (dev builds only). Receives the payload, the
   * resolved workspace root, and a scoped send so the confirmation reply reaches
   * the originating client (panel or phone). Absent in production builds.
   */
  handleUxSnapshot?: (
    payload: { markdown: string; png?: string },
    workspaceRoot: string,
    postMessage: PostMessageFn
  ) => Promise<void>;
  /**
   * Resolve an absolute, workspace-contained image path to a URI the webview can
   * load in an `<img src>` (VS Code panel: `webview.asWebviewUri`). Absent for
   * transports without a webview URI scheme (e.g. the hosted browser dashboard),
   * in which case inline thumbnails fall back to a plain file-ref.
   */
  resolveImageWebviewUri?: (absolutePath: string) => string | undefined;
  /** Returns the hosted server URL if the server is currently running, undefined otherwise. */
  getServerUrl?: () => string | undefined;
  /** Returns all available LAN IPs (populated when binding to 0.0.0.0). */
  getAvailableIps?: () => string[];
  /** Whether the running server is bound to all interfaces. */
  getAllInterfaces?: () => boolean;
  /** Returns port-fallback info if the running server couldn't bind its configured port. */
  getPortFallback?: () => ServerPortFallbackInfo | undefined;
  /** What the running server started with, sent with SERVER_STARTED. */
  getServerRunningInfo?: () => HostedServerRunningInfo | undefined;
  /**
   * Called synchronously when the VS Code panel sends READY.
   * Used by CtrlYokeWebviewProvider to cancel pending RECONNECT retries
   * so no stale retries fire after the handshake is already complete. Returns
   * false when this webview has already begun its READY handshake *for the same
   * page load* (BootstrapApp's early READY vs. App.tsx's later one), allowing the
   * router to discard that in-page duplicate. `pageLoadId` distinguishes it from
   * a READY sent by a rebuilt page or a watchdog's handshake retry, which must
   * always be handled or that handshake never receives CLIENT_ID_ASSIGNED.
   */
  onPanelReady?: (pageLoadId: string | undefined) => boolean;
  /**
   * Forward the panel's decision for one batch-approval request (see
   * UserInteractionPort) back to the DashboardUserInteractionPort that raised
   * it. `result` is undefined when the request was dismissed with no
   * decision made.
   */
  handleBatchApprovalResponse?: (
    id: string,
    result: { approvedValues: string[]; deniedValues: string[] } | undefined
  ) => void;
  handleChoiceResponse?: (id: string, value: string | undefined) => void;
  /**
   * An Agents & Skills manager op changed agent/skill files on disk. Every
   * client's agent and skill pickers must be re-discovered, not just the one
   * that made the change.
   */
  onHarnessFilesChanged?: () => Promise<void>;
}

export interface WebviewRouteOptions {
  postMessage?: PostMessageFn;
  /** Short label identifying the client for log prefixing, e.g. "panel" or "browser:1" */
  clientTag?: string;
}

export interface WebviewRouterHostDependencies {
  readonly actions: DashboardHostActions;
  readonly getNamedRoots: () => NamedRoot[];
  readonly getTrustedRoots?: () => readonly string[];
  readonly getWorkspaceRoot?: () => string | undefined;
  /** Real package root: `context.extensionPath` or the bundled CLI install root. */
  readonly getExtensionPath?: () => string;
  readonly serverControl?: import("../core/HostPorts").HostedServerControl;
  readonly updateCheck?: import("../core/HostPorts").UpdateCheckControl;
  /** Present only on `ctrlyoke server`; controls the host's update lifecycle. */
  readonly serverUpdate?: import("../core/HostPorts").ServerUpdateControl;
  /** Broadcast host-owned state to every connected dashboard client. */
  readonly broadcastMessage?: PostMessageFn;
  readonly fileWatcherFactory?: import("../core/HostPorts").FileWatcherFactory;
  readonly completionCore?: import("../completions/CompletionCore").CompletionCore;
}
