/**
 * Shared webview message types and data structures
 * SINGLE SOURCE OF TRUTH for all types shared between extension and React webview
 *
 * This file consolidates:
 * - CLI output data types (CliOutput)
 * - Prompt item types (PromptStep, ExecutionProperties)
 * - Message payload interfaces (InitMessageData, FileSelectedMessage, etc.)
 * - CLI event data interfaces (re-exported from CliOutputTypes for consistency)
 * - Retry and status types (RetryState, StatusMessage, etc.)
 *
 * Used by:
 * - Extension: src/ui/CtrlYokeWebviewProvider.ts
 * - React webview: src/ui/webview-react/store/workflowStore.ts
 * - React webview: src/ui/webview-react/components/**
 */

import type {
  ChildRunAddress,
  ChildRunPath,
  RunAddress,
} from "./SubWorkflowTypes";
import type {
  AddOutputBookmark,
  OutputBookmarkList,
  UpdateOutputBookmark,
} from "./OutputBookmarkTypes";
import type {
  ServerUpdateOperation,
  ServerUpdatePreflight,
  ServerUpdateState,
} from "./ServerUpdateTypes";
import {
  type ResolvedWorkflowSourceState,
  ExecutionState,
  FinalStepPhase,
  StepStatus,
  HarnessId,
  AnyTargetId,
  PromptEditorInsertMode,
  MESSAGE_TYPES,
  DASHBOARD_ACTION_RESULT_STATUSES,
  SEARCH_HISTORY_ERROR_CODES,
  TRUST_DECISIONS,
  STATUS_MESSAGE_SEVERITY,
  EXECUTION_MODES,
  STEP_TYPES,
  PREVIEW_SCOPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type TokenTotalConfidence,
  type ApprovalDecision,
  type ScriptOutputSource,
  type ExecutionPhase,
  type UndoFileAction,
  type NotificationSeverity,
  type UserFeedbackSeverity,
  type DashboardHostAction,
  type DashboardHostCapability,
  type HostKind,
  type EndConditionScriptType,
  type DerivedNotificationEvent,
  type HookEvent,
  type McpTransport,
  type NotificationKind,
  type SettingScope,
  type SettingWriteScope,
  type SkillAuditStatus,
  type SETTING_SOURCE_CLI,
  type SkillUpdateStatus,
  type TemplateVariableDefaultSource,
  type LspExportTargetId,
  type SecretRegistryActionState,
  type SecretRegistryState,
  type StatusLineHarnessId,
  type SessionKind,
  type ShellKind,
  type TerminalEndReason,
  type TerminalSessionStatus,
  type WorktreeManagementAction,
  type WorkflowFileFormat,
  type StepColorMode,
  type RerunConfirmationMode,
  type EditorFontSize,
  type HarnessStatusString,
  type WorkflowFileKind,
  type PriorContextDetail,
  type WorkspaceFolderPicker,
  type RunDefinitionChange,
  type RunDefinitionDecision,
  type SandboxMode,
  type SandboxRequest,
  type HeadlessSteerDelivery,
  type InlineProjectionCommitFailureReason,
  type InlineProjectionReadOnlyReason,
  type InlineFrameMode,
  type InlineTestRunConfirmationKind,
  type InlineTestRunRefusalReason,
  type InlineTestRunResultStatus,
  type InlineCopyRefusalCode,
  type InlineCopyProvenanceAction,
  type InlineExtractPhase,
  type InlineExtractRefusalCode,
  type DefaultTrustedExternalRoots,
  SETTING_PATHS,
  PROMPT_PROPERTIES,
} from "./DashboardConstants";
import type {
  InlineCopyProvenance,
  ReasoningEffortRuntime,
  ScriptRuntimeOutput,
  SubWorkflowOutput,
  SubWorkflowRuntimeMetadata,
  WorktreePreset,
  WorktreePresets,
} from "./CtrlYokeTypes";
import type {
  OptionalOutputAttempt,
  OutputExecutionTarget,
} from "./OutputHistoryTypes";
import type { HarnessVersionAssessment } from "../utils/HarnessVersion";
import type { DashboardAboutInfo } from "../utils/CliAboutInfo";
import type {
  UpdateAutomaticSetting,
  UpdateCheckAction,
  UpdateCheckSnapshot,
} from "./UpdateCheckTypes";
import type { GitWorkingTreeCounts } from "../utils/GitUtils";
import type {
  LanguageServerDefinition,
  PartialCtrlYokeSettings,
} from "./CtrlYokeSettings";
import type { LanguageServerCatalogEntry } from "../server/lsp/LanguageServerCatalog";
import type { LanguageServerStatusChange } from "../server/lsp/ManagedLanguageServerBackend";
export type { LanguageServerCatalogEntry } from "../server/lsp/LanguageServerCatalog";
import type {
  ConditionPresetReference,
  EndCondition,
  ErrorBehavior,
  StepPreset,
  EXECUTION_PROPERTY_KEYS,
  WorkflowSummary,
  WorkspaceWorktreeOwnership,
  McpServerConfig,
  PreCondition,
  PriorContext,
  ToolPermissionsOverride,
  UserHookConfig,
  WorkflowStep,
  ScriptStep,
  QueueState,
  WorkflowViewAddress,
  InlinePath,
  InlinePathSegment,
  InlinePendingWrapper,
  WorkflowKey,
  AuthoredInlineWorkflowDefinition,
  InlineCopyReport,
  InlineExtractReport,
  RunRef,
  PromptFile,
  WorkflowLineageViewAddress,
  WorkingFile,
  WorkflowRunNavigationSummary,
  WorkflowRunAddress,
  WorkflowTokenTotals,
  WorktreeRunProjection,
  ScriptVerdict,
  ParallelGroupDefinition,
  StepDisplayProperties,
  CoordinationScopeSnapshot,
  WorkflowValidationWarning,
  WorkflowStopReason,
  WorkflowPauseReason,
  WorkflowSchedule,
  ExecutionProperties,
  PromptResult,
  FinalStepRuntimeState,
} from "./CtrlYokeTypes";
import type {
  AppendMode,
  QueuePosition,
  WorkflowDocumentIssueSeverity,
} from "./DashboardConstants";
import type {
  CtrlYokeGlobalSettings,
  HarnessColorSettings,
  SpellingSettings,
  TerminalSettings,
  UiAccessibilitySettings,
} from "./CtrlYokeSettings";
import type {
  CliEvent as CliOutputEvent,
  UniversalCliOutput,
  ToolResult,
  UnifiedDiffHunk,
} from "./CliOutputTypes";
import type {
  WorkspaceSnapshot,
  UndoExecutionTarget,
  PromptChangeType,
  UndoRecord,
} from "./OutputHistoryTypes";
import type {
  HistorySearchQuery,
  HistorySearchResponse,
  RunSummary,
} from "./WorkflowTimelineTypes";
import type { WorkflowOutputHistory } from "./OutputHistoryTypes";
import type { CapabilitiesModel } from "./CapabilitiesTypes";
import type { ScriptCompletionItem } from "../completions/ScriptCommandCompletionHelpers";
import type { PermissionCompletionItem } from "../completions/PermissionListCompletionHelpers";
import type { PlainCompletionItem } from "../completions/CompletionCore";
import type { HarnessFlagCompletion } from "../core/harness/shared/HarnessFlagHelpParser";
import type { HarnessCapabilityRegistrySnapshot } from "./CompatibilityTypes";
import type { WorkflowExecutionPreview } from "./ExecutionPreviewTypes";
import type {
  HarnessUsageSnapshot,
  WorkspaceStatsSnapshot,
} from "./UsageTypes";
import type { CommitMessageGenerationRecord } from "../git/CommitMessageGenerationTracker";
import type { RunImportPreview } from "./RunImportPreviewTypes";
export type { CommitMessageGenerationRecord } from "../git/CommitMessageGenerationTracker";
import type {
  HistoryTrashEntryKind,
  McpLocalSource,
  STEER_ORIGIN_KINDS,
  WorkflowActionFailureReason,
  InsertStepSource,
  WithheldSettingState,
} from "./DashboardConstants";
import type {
  HistoryClearPreview,
  HistoryTrashEntrySummary,
  HistoryTrashItem,
  HistoryTrashOutcome,
} from "./HistoryTrashTypes";
export type {
  HistoryClearPreview,
  HistoryTrashEntrySummary,
} from "./HistoryTrashTypes";
import type {
  AttemptCostEstimate,
  AttemptCostUnavailableReason,
} from "./CtrlYokeTypes";
import type { ActionType } from "./DashboardConstants";
import type { PresetsPatch } from "./PresetsPatch";
import type {
  LicenseMachineSummary,
  LicenseSeatUsage,
} from "../license/LicenseService";
import type { LicenseSource } from "../license/LicenseSources";
export type {
  LicenseMachineSummary,
  LicenseSeatUsage,
} from "../license/LicenseService";

// ============================================================================
// IMPORT TYPES FROM DASHBOARDCONSTANTS
// ============================================================================

export {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  STEP_STATUS,
  STATUS_MESSAGE_SEVERITY,
  EXECUTION_MODES,
  ACTION_TYPES,
  HARNESS_IDS,
  CLI_EVENT_TYPES,
  OPERATION_STATUS,
  SETTING_SCOPES,
  type MessageType,
  type StatusMessageSeverity,
  type ActionType,
  type AnyTargetId,
  type McpLocalSource,
  type SettingScope,
  type SettingWriteScope,
  type SecretRegistryActionState,
  type SecretRegistryState,
} from "./DashboardConstants";

// Re-export WorkflowSummary, WorkflowStep, and PreCondition for webview consumers
export type {
  ExternalExecutionOwnerSummary,
  WorkflowSummary,
  WorkflowStep,
  ScriptStep,
  PreCondition,
} from "./CtrlYokeTypes";

// ============================================================================
// MESSAGE TYPE HELPERS - Extract literal types from MESSAGE_TYPES constants
// ============================================================================

/** Severity level type (single source from STATUS_MESSAGE_SEVERITY) */
type StatusSeverity =
  (typeof STATUS_MESSAGE_SEVERITY)[keyof typeof STATUS_MESSAGE_SEVERITY];

/** Execution mode type (single source from EXECUTION_MODES) */
type ExecutionMode = (typeof EXECUTION_MODES)[keyof typeof EXECUTION_MODES];

// ============================================================================
// CLI OUTPUT DATA TYPES
// ============================================================================

/**
 * Token statistics for a CLI response
 */
export interface TokenStats {
  prompt: number;
  completion: number;
  /** Cache-read tokens (billed at reduced rate). */
  cached?: number;
  /** Cache-creation tokens — Claude only. */
  cacheCreated?: number;
  /** Cumulative reasoning output tokens, when reported separately. */
  reasoning?: number;
  /**
   * Normalized cumulative total for the attempt (provider-reported or parser
   * accumulated, as described by `totalConfidence`). Prefer this over
   * `prompt + completion`: whether cache tokens are already inside `prompt`
   * varies by harness, so the sum is wrong for at least half of them.
   */
  total?: number;
  /** Total input tokens occupying the context window (last API turn). */
  contextWindowUsed?: number;
  /** Model's total context window capacity in tokens. */
  contextWindowSize?: number;
  /** Compaction events observed during this attempt. Context, not a total source. */
  compactionCount?: number;
  /** Sum of known pre-compaction token counts. Best effort, display only. */
  compactedContextTokens?: number;
  /** Where `total` came from. Drives whether the UI may compare it as exact. */
  totalConfidence?: TokenTotalConfidence;
  /** Cost estimate for this attempt. Absent when unpriceable. */
  cost?: AttemptCostEstimate;
  /** Why `cost` is absent when token totals exist. */
  costUnavailableReason?: AttemptCostUnavailableReason;
}

/**
 * CLI output for a step (unified across extension and webview)
 * May have multiple outputs for retries (stored in array by attemptIndex)
 * Single source of truth for CLI output metadata and structured events
 */
export interface CliOutput {
  /** Wire-only display source for script completions; never persisted in the timeline. */
  scriptOutput?: ScriptRuntimeOutput;
  /** Structured output with tool calls, thinking blocks, and metadata (CLI only) */
  structured?: StructuredOutput;
  /** Execution time in seconds */
  elapsed: number;
  /** Token usage statistics */
  tokens?: TokenStats;
  /**
   * Context window observed after this attempt recorded its own usage, by a
   * post-completion follow-up turn. Never written to the timeline aggregate:
   * the live store and the history readers fold it in from the follow-up.
   * Read it through `getOutputContextWindow`, which prefers it over `tokens`.
   */
  contextWindow?: { used: number; size: number };
  /** Whether the response is still streaming */
  isStreaming: boolean;
  /** The CLI command executed (for debugging) */
  cliCommand?: string;
  /**
   * When true, `cliCommand` is the exact prompt text sent to a running
   * terminal session rather than a spawned harness command line.
   */
  cliCommandSentToRunningTerminal?: boolean;
  /** The working directory where the command was executed */
  workingDirectory?: string;
  /** Timestamp when the output was created (milliseconds since epoch) */
  timestampMs?: number;
  /** Explicit attempt index: 0 = initial attempt, 1+ = retry
   * @default 0
   */
  attemptIndex?: number;
  /**
   * Manual re-run index for this execution target. 0 = first run ever; increments
   * when a previously-run step or finalStep loop is executed again.
   * @default 0
   */
  runIndex?: number;
  /**
   * When true, the harness emits pre-formatted plain text (no markdown).
   * Set from provider config; carried on every CliOutput (streaming and final) so
   * the UI can skip the Streamdown pipeline even before the final parse completes.
   */
  rawTextOutput?: boolean;
  /**
   * Error message when the step failed before or during execution
   * (e.g., prompt send failure, session log not found).
   * When set, the UI renders this with a red border below the CLI command.
   */
  errorMessage?: string;
  /**
   * Source of this output — when "script", the output comes from a script step
   * (shell command, no AI interaction). The UI renders script output as plain
   * stdout/stderr text with an exit code summary rather than structured events.
   */
  source?: ScriptOutputSource;
  /**
   * Exit code from the script step (source: "script" only).
   * 0 = success, non-zero = failure.
   */
  exitCode?: number;
  /** Structured comparison/action details for script and condition output. */
  scriptVerdict?: ScriptVerdict;
}

// ============================================================================
// CLI EVENT DATA TYPES (Re-exported from CliOutputTypes for consistency)
// ============================================================================

/**
 * Re-export CLI event types from CliOutputTypes (single source of truth for CLI structures)
 * These types are used throughout the codebase for structured CLI output handling.
 */

// Re-export event data types
export type {
  CliEventData,
  TextData,
  BashCommandData,
  FileReadData,
  FileWriteData,
  FileEditData,
  FileDeleteData,
  McpToolCallData,
  WebSearchData,
  ThinkingBlock,
  ToolCall,
  ToolResultData,
  CompactionData,
  UserSteerData,
  FollowUpResumedData,
  BackgroundWorkHoldData,
  BackgroundWorkAbandonedData,
  BackgroundTaskSummary,
  ContextWindowSyncData,
  UniversalCliOutput,
  UnifiedDiffHunk,
  AskUserQuestionData,
  AskUserQuestionEntry,
  AskUserQuestionOption,
  AskUserQuestionDeclined,
} from "./CliOutputTypes";

// Alias for the detailed CliEvent type from CliOutputTypes
export type CliEvent = CliOutputEvent;

// Alias for tool result (from CliOutputTypes)
export type { ToolResult };

/**
 * Structured output with events (compatible with UniversalCliOutput)
 */
export type StructuredOutput = UniversalCliOutput;

/**
 * Reported alongside SERVER_STARTED when the hosted server couldn't bind the
 * configured `server.port` (EADDRINUSE) and fell back to an OS-assigned port
 * instead. `requestedPort` is the configured value at the time listen() ran;
 * `actualPort` is what it actually bound to.
 */
export interface ServerPortFallbackInfo {
  requestedPort: number;
  actualPort: number;
}

/**
 * The server settings a running hosted server was started with. A saved
 * setting that differs takes effect only when the server restarts.
 */
export interface RunningServerSettings {
  port: number;
  fallbackPorts: number[];
  bindAddress: string;
  tls: { enabled: boolean; certPath: string; keyPath: string };
}

/** Sent with SERVER_STARTED: what is running, and on which host. */
export interface HostedServerRunningInfo {
  hostKind: HostKind;
  /** Epoch ms of the start. A certificate generated later needs a restart. */
  startedAt: number;
  settings: RunningServerSettings;
}

/**
 * Hosted server -> one browser client, on READY. Only a browser on another
 * device can lock itself out by changing the server's settings.
 */
export interface HostedClientInfoMessage {
  type: typeof MESSAGE_TYPES.HOSTED_CLIENT_INFO;
  clientIsLocal: boolean;
  /** Version of the server currently serving the hosted page. */
  serverVersion?: string;
}

/**
 * Host -> every browser client, just before the server restarts. Carries no
 * token: a regenerated token exists to cut off whoever holds the old link, so
 * connected clients never receive it.
 */
export interface ServerRestartingMessage {
  type: typeof MESSAGE_TYPES.SERVER_RESTARTING;
  /** The first port the restarted server tries. Fallback ports may differ. */
  port: number;
  https: boolean;
  /** True when the server will listen only on this machine's loopback. */
  loopbackOnly: boolean;
  tokenChanged: boolean;
  /** Set when the server is restarting to run this newer version. */
  updatingToVersion?: string;
}

/**
 * Status message for output display
 */
export interface OutputStatusMessage {
  message: string;
  severity: StatusSeverity;
  timestamp: string;
  timestampMs: number;
}

// ============================================================================
// PROMPT & WORKFLOW TYPES
// ============================================================================

/** End condition configuration — the schema-backed core `EndCondition` shape. */
export type EndConditionConfig = EndCondition;

/**
 * Prompt item shape (used in workflowStore and throughout webview)
 * Matches CtrlYokeTypes.PromptStep
 */
export interface PromptStep extends StepDisplayProperties {
  /** Step type discriminant — defaults to "prompt" when absent */
  type?: typeof STEP_TYPES.PROMPT;
  prompt: string;
  harness?: string;
  model?: string;
  executionMode?: ExecutionMode;
  agent?: string | null;
  skills?: string[] | null;
  secrets?: string[] | null;
  resumeSession?: boolean;
  sessionId?: string | number;
  mcpServers?: (string | McpServerConfig)[] | null;
  hooks?: UserHookConfig[] | null;
  endCondition?: EndConditionConfig | ConditionPresetReference | null;
  preCondition?: PreCondition | ConditionPresetReference | null;
  priorContext?: PriorContext;
  priorContextDetail?: PriorContextDetail;
  additionalArgs?: string | null;
  toolPermissions?: ToolPermissionsOverride | null;
  sandbox?: SandboxRequest;
  sandboxMode?: SandboxMode;
  reasoningEffort?: string | null;
  errorBehavior?: ErrorBehavior | null;
  _runtime?: Pick<
    ExecutionProperties,
    "harness" | "model" | "executionMode" | "agent" | "skills" | "secrets"
  > &
    ReasoningEffortRuntime & {
      /** Step identity — present on every persisted step, executed or not. */
      stepId?: string;
      sessionId?: string;
      startedAt?: number;
      completedAt?: number;
      retryCount?: number;
      isRetry?: boolean;
      responseText?: string;
      elapsed?: number;
      contextWindowUsed?: number;
      contextWindowSize?: number;
      failureMessage?: string;
      failureSource?: import("./DashboardConstants").FailureSource;
    };
  // Status for UI display
  status?: StepStatus;
}

/**
 * Retry state for a step
 */
export interface RetryState {
  currentRetry: number;
  maxRetries: number;
}

/**
 * Status message for a step
 */
export interface StatusMessage {
  message: string;
  severity: StatusSeverity;
  timestamp: number;
}

// ============================================================================
// MESSAGE PAYLOAD TYPES
// ============================================================================

/** Extension-owned Pro/trial state exposed to dashboard clients. */
export interface LicenseAccessState {
  isPro: boolean;
  hasRemoteAccess: boolean;
  trialEndsAt: number | null;
  /** Present for an active entitlement; omitted by older callers/tests. */
  source?: LicenseSource | null;
  /** Unix epoch milliseconds, or null for a perpetual entitlement. */
  expiresAt?: number | null;
  /** True when the active Pro entitlement was issued under the Enterprise policy. */
  isEnterprise?: boolean;
}

/** Page global the hosted server injects for the license activation page. */
export interface LicenseGateBootstrap {
  /** False over plain HTTP to another device: the page accepts no license. */
  acceptsCredentials: boolean;
}

/** Server → activation page: the license state it shows. */
export interface LicenseGateStateMessage {
  type: typeof MESSAGE_TYPES.LICENSE_GATE_STATE;
  licenseAccess: LicenseAccessState;
  acceptsCredentials: boolean;
}

/** Server → activation page: remote access is allowed now; load the dashboard. */
export interface LicenseGateEntitledMessage {
  type: typeof MESSAGE_TYPES.LICENSE_GATE_ENTITLED;
}

/** Webview → Extension: activate this machine with an online license key. */
export interface ActivateLicenseKeyMessage {
  type: typeof MESSAGE_TYPES.ACTIVATE_LICENSE_KEY;
  key: string;
}

/** Webview → Extension: import and verify an offline license file. */
export interface ImportLicenseFileMessage {
  type: typeof MESSAGE_TYPES.IMPORT_LICENSE_FILE;
  blob: string;
}

/** Webview → Extension: deactivate this machine's active license. */
export interface DeactivateLicenseMessage {
  type: typeof MESSAGE_TYPES.DEACTIVATE_LICENSE;
}

/** Webview → Extension: request the machines attached to the stored license. */
export interface RequestLicenseMachinesMessage {
  type: typeof MESSAGE_TYPES.REQUEST_LICENSE_MACHINES;
}

/** Webview → host: request the current host and harness version facts. */
export interface RequestAboutInfoMessage {
  type: typeof MESSAGE_TYPES.REQUEST_ABOUT_INFO;
}

/** Host → requesting webview: current host and adapter-declared version facts. */
export interface AboutInfoUpdatedMessage extends DashboardAboutInfo {
  type: typeof MESSAGE_TYPES.ABOUT_INFO_UPDATED;
}

/** Webview → `ctrlyoke server`: contact npm now, even with checks off. */
export interface CheckForUpdatesMessage {
  type: typeof MESSAGE_TYPES.CHECK_FOR_UPDATES;
}

/** Webview → `ctrlyoke server`: the user's answer to the update question. */
export interface AnswerUpdateCheckConsentMessage {
  type: typeof MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT;
  enabled: boolean;
}

/**
 * `ctrlyoke server` → every browser, on connect and on change. Other hosts
 * never send it.
 */
export interface UpdateCheckStatusMessage extends UpdateCheckSnapshot {
  type: typeof MESSAGE_TYPES.UPDATE_CHECK_STATUS_UPDATED;
  runningVersion: string;
  automaticSetting: UpdateAutomaticSetting;
  askConsent: boolean;
}

/** `ctrlyoke server` → requesting webview: its update request failed. */
export interface UpdateCheckActionFailedMessage {
  type: typeof MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED;
  action: UpdateCheckAction;
  error: string;
}

export interface StartServerUpdateMessage {
  type: typeof MESSAGE_TYPES.START_SERVER_UPDATE;
  operation: ServerUpdateOperation;
  whenIdle: boolean;
}
export interface CancelServerUpdateWaitMessage {
  type: typeof MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT;
}
export interface DismissServerUpdateFailureMessage {
  type: typeof MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE;
}
export interface RequestServerUpdateDetailsMessage {
  type: typeof MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS;
  requestId: string;
  /** Only the counts are wanted anew; the host may reuse its last preflight. */
  reusePreflight?: boolean;
}
export interface ServerUpdateStateUpdatedMessage {
  type: typeof MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED;
  state: ServerUpdateState;
}
export interface ServerUpdateDetailsMessage {
  type: typeof MESSAGE_TYPES.SERVER_UPDATE_DETAILS;
  requestId: string;
  preflight: ServerUpdatePreflight;
  canRestart: boolean;
  runningWorkflows: number;
  openTerminals: number;
}

/** Webview → Extension: request the stored license's machine count and cap. */
export interface RequestLicenseSeatUsageMessage {
  type: typeof MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE;
}

/** Webview → Extension: deactivate one machine attached to the stored license. */
export interface DeactivateLicenseMachineMessage {
  type: typeof MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE;
  machineId: string;
}

/** Extension → Webview: current machines attached to the active license. */
export interface LicenseMachinesUpdatedMessage {
  type: typeof MESSAGE_TYPES.LICENSE_MACHINES_UPDATED;
  machines: LicenseMachineSummary[];
}

/** Extension → Webview: the stored license's machine count and cap. */
export interface LicenseSeatUsageUpdatedMessage {
  type: typeof MESSAGE_TYPES.LICENSE_SEAT_USAGE_UPDATED;
  usage: LicenseSeatUsage;
}

/** Extension → Webview: result of a license-management action. */
export interface LicenseActionResultMessage {
  type: typeof MESSAGE_TYPES.LICENSE_ACTION_RESULT;
  action: string;
  status: "success" | "error";
  message: string;
}

/**
 * Initial state message (extension -> webview on ready)
 */
export interface InitMessageData {
  hostCapabilities: DashboardHostCapability[];
  fileName: string;
  workflowName: string;
  steps: WorkflowStep[];
  executionState: ExecutionState;
  stopReason?: WorkflowStopReason;
  pauseReason?: WorkflowPauseReason;
  currentIndex: number;
  results: any[];
  finalStep?: WorkflowStep | null;
  finalStepStatus?: StepStatus | null;
  finalStepLoopCount?: number;
  finalStepPhase?: FinalStepPhase | null;
  activeStepIndices?: number[];
  globalSettings: {
    harness: HarnessId;
    model: string;
    agent: string;
    executionMode: ExecutionMode;
    /** Raw global workflow step cap; -1 means unlimited. */
    maxSteps: number;
    effectiveParallelGroupWidth?: number;
    resumeSession: boolean;
    mcpServers: (string | McpServerConfig)[];
    hooks: UserHookConfig[];
    autoFocusOutputOnExecution?: boolean;
    respectGitignore?: boolean;
    autoExpandEditorWhenTyping?: boolean;
    atomicContextReferences?: boolean;
    outputVirtualizationRowThreshold?: number;
    collapsedToolOutputLineCount?: number;
    confirmDeleteOperations?: boolean;
    confirmResetOperations?: boolean;
    confirmRerunOperations?: RerunConfirmationMode;
    hideGitIgnoredFiles?: boolean;
    wordWrap?: boolean;
    outputFontSize?: number;
    editorFontSize?: EditorFontSize;
    stepColorMode?: StepColorMode;
    harnessColors?: HarnessColorSettings;
    accessibility?: UiAccessibilitySettings;
    spelling?: SpellingSettings;
    externalFileRootsByScope?: ExternalFileRootsByScope;
    /** Mirrored `defaults.trustedExternalRoots`. */
    defaultTrustedExternalRoots?: DefaultTrustedExternalRoots;
    /** Whether standalone prompt paths use folder-qualified multi-root syntax. */
    isMultiRoot: boolean;
    terminal?: TerminalSettings;
  };
  /** The host terminal's font family; "" means use the editor font. */
  terminalFontFamily?: string;
  workflowProperties: Record<string, any>;
  modelOptions: Record<HarnessId, CapabilitiesModel[]>;
  harnessStatus: Record<string, HarnessStatusInfo>;
  coordinationScope?: CoordinationScopeSnapshot;
  availableAgents: Array<{
    name: string;
    displayName?: string;
    path: string;
    description?: string;
  }>;
  licenseAccess?: LicenseAccessState;
  dev?: DevStatus;
}

/** Extension → Webview: live output from a CLI-managed workflow's step. */
export interface CliWatchOutputMessage {
  type: typeof MESSAGE_TYPES.CLI_WATCH_OUTPUT;
  workflowId: string;
  stepIndex: number;
  output: CliOutput;
  prompt?: string;
}

/** Extension → Webview: refreshed execution-root coordination activity. */
export interface CoordinationScopeUpdatedMessage {
  type: typeof MESSAGE_TYPES.COORDINATION_SCOPE_UPDATED;
  scope: CoordinationScopeSnapshot;
}

export interface DevStatus {
  enabled: boolean;
  buildDate: string;
  commands: {
    reloadWindow: boolean;
    restartExtensionHost: boolean;
  };
}

export type DevDashboardAction =
  | "buildExtension"
  | "buildWebview"
  | "buildAll"
  | "reloadWindow"
  | "restartExtensionHost"
  | "buildExtensionAndReload"
  | "buildWebviewAndReload"
  | "buildAllAndReload"
  | "runTests"
  | "sendTestNotification";

export interface DevStatusMessage {
  type: typeof MESSAGE_TYPES.DEV_STATUS;
  dev: DevStatus;
}

export interface DevBuildStartedMessage {
  type: typeof MESSAGE_TYPES.DEV_BUILD_STARTED;
  script: "compile:extension" | "compile:webview" | "compile" | "test";
  command: string;
}

export interface DevBuildOutputMessage {
  type: typeof MESSAGE_TYPES.DEV_BUILD_OUTPUT;
  stream: "stdout" | "stderr";
  chunk: string;
}

export interface DevBuildCompletedMessage {
  type: typeof MESSAGE_TYPES.DEV_BUILD_COMPLETED;
  success: boolean;
  exitCode: number | null;
  signal?: string | null;
  durationMs: number;
  errorSummary?: string;
}

export interface DevRestartingMessage {
  type: typeof MESSAGE_TYPES.DEV_RESTARTING;
  command:
    "workbench.action.reloadWindow" | "workbench.action.restartExtensionHost";
}

export interface DevCommandUnavailableMessage {
  type: typeof MESSAGE_TYPES.DEV_COMMAND_UNAVAILABLE;
  command: string;
  reason?: string;
}

/**
 * Webview → Extension: a captured UX snapshot to persist under
 * .ctrlyoke/snapshots/. `markdown` is the self-describing text dump
 * (HTML + computed styles + matched author rules); `png` is reserved for a
 * future visual companion (not written in v1).
 */
export interface UxSnapshotCaptureMessage {
  type: typeof MESSAGE_TYPES.UX_SNAPSHOT_CAPTURE;
  markdown: string;
  png?: string;
}

/**
 * Extension → Webview: result of persisting a UX snapshot. On success `path`
 * is the workspace-relative file path; on failure `error` describes why.
 */
export interface UxSnapshotSavedMessage {
  type: typeof MESSAGE_TYPES.UX_SNAPSHOT_SAVED;
  path?: string;
  error?: string;
}

export interface CommitMessageGenerationUpdatedMessage {
  type: typeof MESSAGE_TYPES.COMMIT_MESSAGE_GENERATION_UPDATED;
  record: CommitMessageGenerationRecord | null;
}

/**
 * File selected message (extension -> webview)
 */
export interface FileSelectedMessage {
  type: typeof MESSAGE_TYPES.FILE_SELECTED;
  fileName: string;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  workflowName?: string;
  workingFilePath?: string | null;
  finalStep?: WorkflowStep | null;
  finalStepStatus?: StepStatus | null;
  finalStepLoopCount?: number;
  finalStepPhase?: FinalStepPhase | null;
  workflowProperties?: Record<string, any>;
  activeStepIndices?: number[];
  schemaWarnings?: WorkflowValidationWarning[];
}

/**
 * Session restored message (extension -> webview)
 */
export interface SessionRestoredMessage {
  type: typeof MESSAGE_TYPES.SESSION_RESTORED;
  fileName: string;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  results: any[];
  executionState: ExecutionState;
  stopReason?: WorkflowStopReason;
  pauseReason?: WorkflowPauseReason;
  currentIndex: number;
  workflowName?: string;
  workingFilePath?: string | null;
  finalStep?: WorkflowStep | null;
  finalStepStatus?: StepStatus | null;
  finalStepLoopCount?: number;
  finalStepPhase?: FinalStepPhase | null;
  workflowProperties?: Record<string, any>;
  /** The definition head that produced `steps`; absent for legacy producers. */
  definitionRevision?: number;
  schemaWarnings?: WorkflowValidationWarning[];
}

/**
 * Execution started message (extension -> webview)
 */
export interface ExecutionStartedMessage {
  type: typeof MESSAGE_TYPES.EXECUTION_STARTED;
  /** Workflow instance UUID — used to clear the correct workflow's ai-cli sessions */
  workflowId: string;
  fileName: string;
  totalSteps: number;
  /**
   * When true, this execution continues a previously completed run (prompts were appended).
   * The webview should preserve existing output for steps 0..preserveStepCount-1.
   */
  isContinuation?: boolean;
  /**
   * Number of steps from the previous run whose output should be preserved.
   * Only meaningful when isContinuation=true.
   */
  preserveStepCount?: number;
  /**
   * When true, this run reuses the existing PTY via terminal reuse.
   * The webview must NOT clear the existing ai-cli terminal session — it should
   * unfreeze and resume it instead so the same xterm instance shows the new output.
   */
  reusesRunningTerminal?: boolean;
  /** Resolved execution mode for the step that started this execution. */
  executionMode?: ExecutionMode;
  /** Queue step indices with an active attempt. */
  activeStepIndices?: number[];
}

/**
 * Execution state changed message (extension -> webview)
 */
export interface ExecutionStateChangedMessage {
  type: typeof MESSAGE_TYPES.EXECUTION_STATE_CHANGED;
  state: ExecutionState;
  /** Structured reason when the run stopped because a guardrail fired. */
  stopReason?: WorkflowStopReason | null;
  pauseReason?: WorkflowPauseReason | null;
  /** Queue step indices with an active attempt. */
  activeStepIndices?: number[];
}

/** Extension → Webview: active queue targets changed. */
export interface ActiveStepIndicesChangedMessage {
  type: typeof MESSAGE_TYPES.ACTIVE_STEP_INDICES_CHANGED;
  activeStepIndices: number[];
  workflowId?: string;
}

/**
 * Progress update message (extension -> webview)
 */
export interface ProgressUpdateMessage {
  type: typeof MESSAGE_TYPES.PROGRESS_UPDATE;
  current: number;
  total: number;
  /** Queue step indices with an active attempt. */
  activeStepIndices?: number[];
}

/**
 * Step status changed message (extension -> webview)
 */
export interface StepStatusChangedMessage {
  type: typeof MESSAGE_TYPES.STEP_STATUS_CHANGED;
  stepIndex: number;
  status: StepStatus;
  details?: any;
  /** Queue step indices with an active attempt. */
  activeStepIndices?: number[];
}

/**
 * Retry attempt changed message (extension -> webview)
 */
export interface RetryAttemptChangedMessage {
  type: typeof MESSAGE_TYPES.RETRY_ATTEMPT_CHANGED;
  stepIndex: number;
  currentRetry: number;
  maxRetries: number;
}

/**
 * CLI output message (extension -> webview)
 */
export interface CliOutputMessage {
  type: typeof MESSAGE_TYPES.CLI_OUTPUT;
  stepIndex: number;
  output: CliOutput;
  /** The attempt's prompt; sent when known and kept by updates that omit it. */
  prompt?: string;
}

/** Settled child metadata for one parent workflow step. */
export interface SubWorkflowSettledMessage {
  type: typeof MESSAGE_TYPES.SUB_WORKFLOW_SETTLED;
  target: OutputExecutionTarget;
  runIndex: number;
  attemptIndex: number;
  timestampMs: number;
  sequence: number;
  output: SubWorkflowOutput;
  workflowId?: string;
}

/**
 * CLI streaming chunk message (extension -> webview)
 */
export interface CliStreamingChunkMessage {
  type: typeof MESSAGE_TYPES.CLI_STREAMING_CHUNK;
  stepIndex: number;
  chunk: string;
  phase?: ExecutionPhase;
  attemptIndex?: number;
  runIndex?: number;
  timestampMs?: number;
  sequence?: number;
}

/**
 * CLI streaming events message (extension -> webview)
 */
export interface CliStreamingEventsMessage {
  type: typeof MESSAGE_TYPES.CLI_STREAMING_EVENTS;
  stepIndex: number;
  events: CliEvent[];
  attemptIndex?: number;
  runIndex?: number;
  phase?: ExecutionPhase;
  timestampMs?: number;
  sequence?: number;
}

/**
 * Live context window update message (extension → webview).
 * Fired per-event during prompt execution; used to animate the context bar.
 */
export interface ContextWindowUpdateMessage {
  type: typeof MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE;
  stepIndex: number;
  used: number;
  size: number;
}

/** Live context window usage for an in-flight final-step pass. */
export interface FinalStepContextWindowUpdateMessage {
  type: typeof MESSAGE_TYPES.FINAL_STEP_CONTEXT_WINDOW_UPDATE;
  loopIndex: number;
  used: number;
  size: number;
}

/**
 * PTY session metadata (extension -> webview).
 *
 * `stepIndex` is zero-based for queue steps, signed negative for final-step
 * attempts, and -1 for standalone shell sessions. A parallel group id keeps
 * same-harness sibling sessions distinct during webview reconciliation.
 *
 * Replay also uses it for a tab whose process has already exited: `status` is
 * then that session's end status (with its `endReason`), so the client opens
 * the tab ended instead of running. Omitted for a running session.
 */
export interface TerminalStartedMessage {
  type: typeof MESSAGE_TYPES.TERMINAL_STARTED;
  workflowId: string;
  sessionId: string;
  stepName: string;
  stepIndex: number;
  kind: SessionKind;
  promptNumber?: number;
  harnessId?: string;
  shellKind?: ShellKind;
  parallelGroupId?: string;
  controllerClientId?: string;
  status?: TerminalSessionStatus;
  endReason?: TerminalEndReason;
}

/**
 * PTY session ended (extension -> webview).
 *
 * `status` is authoritative — resolved on the extension from the exit code and
 * any `endReason` ctrlyoke recorded before killing the process — so the webview
 * must not re-derive it from `exitCode`.
 */
export interface TerminalEndedMessage {
  type: typeof MESSAGE_TYPES.TERMINAL_ENDED;
  workflowId: string;
  sessionId: string;
  kind: SessionKind;
  exitCode: number;
  status: TerminalSessionStatus;
  endReason?: TerminalEndReason;
}

/**
 * Terminal tab closed for every client (extension -> webview). Sent when any
 * client closes a tab, and when a newly spawned process continues the AI
 * session this terminal held, so the same conversation is not shown twice.
 */
export interface TerminalRemovedMessage {
  type: typeof MESSAGE_TYPES.TERMINAL_REMOVED;
  workflowId: string;
  sessionId: string;
}

/**
 * Every terminal tab still open (extension -> one webview), running or ended.
 * Sent at the end of each terminal replay, after the TERMINAL_STARTED messages,
 * so a client that missed a TERMINAL_REMOVED while its connection was down (a
 * backgrounded browser tab) drops the tabs it should no longer show.
 *
 * Scoped to `workflowId` when set; otherwise it covers every workflow.
 */
export interface TerminalOpenTabsMessage {
  type: typeof MESSAGE_TYPES.TERMINAL_OPEN_TABS;
  workflowId?: string;
  sessionIds: string[];
}

/**
 * Status message (extension -> webview)
 */
export type StatusMessageMessage = OptionalOutputAttempt & {
  type: typeof MESSAGE_TYPES.STATUS_MESSAGE;
  stepIndex: number;
  message: string;
  severity: StatusSeverity;
  workflowId?: string;
  /** Origination time on the extension-host clock. The webview must sort by
   *  this value rather than its own receipt-time Date.now() — a receive-time
   *  stamp races the CLI/script row this status message is ordered against. */
  timestampMs?: number;
};

/**
 * Steps extended message (extension -> webview)
 */
export interface StepsExtendedMessage {
  type: typeof MESSAGE_TYPES.STEPS_EXTENDED;
  /** Set for a CLI-managed workflow's queue, so inactive workflows ignore it. */
  workflowId?: string;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  finalStep?: WorkflowStep | null;
  /** The definition head that produced `steps`. Lets a following edit target
   *  the append immediately, without waiting for long-running execution to end. */
  definitionRevision?: number;
  /** Runtime promotion echoes must not create a webview undo entry. */
  runtimePromotionUndoSuppressed?: boolean;
}

/** A narrow addressed update for the only currently cosmetic step field. */
export interface StepColorUpdatedMessage {
  type: typeof MESSAGE_TYPES.STEP_COLOR_UPDATED;
  indices: number[];
  /** `null` removes the authored override and restores inherited color. */
  color: string | null;
  definitionRevision?: number;
  workflowId?: string;
}

/**
 * Prompt deleted message (extension -> webview)
 */
export interface PromptDeletedMessage {
  type: typeof MESSAGE_TYPES.PROMPT_DELETED;
  workflowId?: string;
  fileName: string;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  finalStep?: WorkflowStep | null;
  /** See `ReorderPromptsConfirmedMessage.definitionRevision`. */
  definitionRevision?: number;
}

/**
 * Update finalStep message (extension -> webview OR webview -> extension)
 */
export interface UpdateFinalStepMessage extends PresetsPatch {
  type: typeof MESSAGE_TYPES.UPDATE_FINAL_PROMPT;
  finalStep: WorkflowStep | null;
  workflowId?: string;
  /** Webview -> extension only: the copy source of the inline workflow this save writes (I6). */
  inlineCopy?: InlineCopyProvenanceChange;
  /**
   * See `ReorderPromptsConfirmedMessage.definitionRevision`. Set only on the
   * extension -> webview direction; the webview's own edits carry a
   * `WorkflowDefinitionMutation` instead.
   */
  definitionRevision?: number;
}

/**
 * The runtime facts a finalStep status push merges into its `_runtime`: the
 * child run a workflow step has launched, before that child settles.
 */
export type FinalStepStatusDetails = Pick<
  SubWorkflowRuntimeMetadata,
  "childRun" | "childRunsByPass"
>;

/**
 * finalStep runtime status changed message (extension -> webview)
 */
export interface FinalStepStatusChangedMessage {
  type: typeof MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED;
  status: StepStatus | null;
  loopCount: number;
  phase: FinalStepPhase | null;
  /** Runtime facts to merge into the finalStep's `_runtime` (a workflow step's child run). */
  details?: FinalStepStatusDetails;
}

/**
 * finalStep CLI output message (extension -> webview)
 */
export interface FinalStepOutputMessage {
  type: typeof MESSAGE_TYPES.FINAL_PROMPT_OUTPUT;
  loopIndex: number;
  output: CliOutput;
  /** The pass's prompt; sent when known and kept by updates that omit it. */
  prompt?: string;
}

/**
 * finalStep streaming chunk message (extension -> webview)
 */
export interface FinalStepStreamingChunkMessage {
  type: typeof MESSAGE_TYPES.FINAL_PROMPT_STREAMING_CHUNK;
  loopIndex: number;
  chunk: string;
  phase?: ExecutionPhase;
  attemptIndex?: number;
  runIndex?: number;
  timestampMs?: number;
  sequence?: number;
}

/**
 * finalStep streaming events message (extension -> webview)
 */
export interface FinalStepStreamingEventsMessage {
  type: typeof MESSAGE_TYPES.FINAL_PROMPT_STREAMING_EVENTS;
  loopIndex: number;
  events: CliEvent[];
  attemptIndex?: number;
  runIndex?: number;
  phase?: ExecutionPhase;
  timestampMs?: number;
  sequence?: number;
}

/**
 * Model options update message (extension -> webview)
 */
export interface ModelOptionsUpdateMessage {
  type: typeof MESSAGE_TYPES.MODEL_OPTIONS_UPDATE;
  data: {
    modelOptions: Record<HarnessId, CapabilitiesModel[]>;
  };
}

/**
 * What a detected harness integration publishes about itself (extension side).
 * `installCommand` and `version.updateCommand` come from the provider, so no
 * dashboard surface keeps its own copy of a harness command.
 */
export interface HarnessAvailabilityReport {
  available: boolean;
  installCommand: string;
  /** Absent until a CLI is found; an unavailable CLI has no version. */
  version?: HarnessVersionAssessment;
}

/** One harness's status as the dashboard receives it. */
export interface HarnessStatusInfo {
  available: boolean;
  status: HarnessStatusString;
  message?: string;
  installCommand?: string;
  version?: HarnessVersionAssessment;
}

/**
 * Harness status update message (extension -> webview)
 */
export interface HarnessStatusUpdateMessage {
  type: typeof MESSAGE_TYPES.HARNESS_STATUS_UPDATE;
  data: {
    harnessStatus: Record<string, HarnessStatusInfo>;
  };
}

/** Normalized provider quota and workspace-local observed usage. */
export interface HarnessUsageUpdatedMessage {
  type: typeof MESSAGE_TYPES.HARNESS_USAGE_UPDATED;
  snapshots: HarnessUsageSnapshot[];
}

/** Workspace-local lifetime totals and backfill progress. */
export interface WorkspaceStatsUpdatedMessage {
  type: typeof MESSAGE_TYPES.WORKSPACE_STATS_UPDATED;
  snapshot?: WorkspaceStatsSnapshot;
}

/** Installed-version-aware harness capability facts (extension -> webview). */
export interface HarnessCapabilitySnapshotMessage {
  type: typeof MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT;
  data: {
    snapshot: HarnessCapabilityRegistrySnapshot;
  };
}

/**
 * Another on-disk copy of a discovered agent or skill. Workflows reference
 * agents and skills by bare name and the first copy in discovery order wins,
 * so a same-named copy elsewhere is never the one that runs.
 */
export interface ShadowedDiscoveryCopy {
  /** Workspace-relative, `~/`-prefixed, or absolute path, with `/` separators. */
  displayPath: string;
  /** True when this copy's file text exactly matches the copy that runs. */
  identical: boolean;
}

/** Location fields every discovered agent or skill carries to the dashboard. */
export interface DiscoveredFileLocationInfo {
  /** Where the copy that runs is saved (same format as `ShadowedDiscoveryCopy.displayPath`). */
  displayPath?: string;
  /** Other same-named copies, in discovery order. Absent when there are none. */
  shadowedCopies?: ShadowedDiscoveryCopy[];
}

/**
 * Agents update message (extension -> webview)
 */
export interface AgentsUpdateMessage {
  type: typeof MESSAGE_TYPES.AGENTS_UPDATE;
  data: {
    availableAgents: Array<
      {
        name: string;
        displayName?: string;
        path: string;
        description?: string;
      } & DiscoveredFileLocationInfo
    >;
  };
}

/**
 * Skills update message (extension -> webview)
 */
export interface SkillsUpdateMessage {
  type: typeof MESSAGE_TYPES.SKILLS_UPDATE;
  data: {
    availableSkills: Array<
      {
        name: string;
        path: string;
        description?: string;
      } & DiscoveredFileLocationInfo
    >;
  };
}

/**
 * Workflow properties update message (extension -> webview)
 */
export interface WorkflowPropertiesUpdateMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE;
  workflowProperties: Record<string, any>;
  /** A joined child's authored settings before this client committed the edit. */
  previousWorkflowProperties?: Record<string, unknown>;
  /** The projection that owns the undo entry, when one is included. */
  address?: WorkflowViewAddress;
  /**
   * Inside an inline projection: what its root inherits from its ancestors,
   * the middle layer between its own properties and settings. Absent outside
   * a projection.
   */
  inheritedLayer?: InlineProjectionInheritedLayer;
  /** See {@link InlineProjectionViewMessage.settingsDefaults}. */
  settingsDefaults?: InlineProjectionSettingsDefaults;
  /** See {@link InlineProjectionViewMessage.containingWorktreePresets}. */
  containingWorktreePresets?: WorktreePresets;
}

/** One template as listed to the webview by every template-catalog message. */
export interface TemplateCatalogItem {
  id: string;
  name: string;
  description: string;
  variables?: Record<string, any>;
  isBuiltIn: boolean;
  /** Where a custom template was discovered; undefined for built-ins. */
  source?: "user" | "workspace";
  /** Community catalog filename identifying an installed community template. */
  communityInstallFile?: string;
}

/**
 * Open new workflow modal message (extension -> webview)
 */
export interface OpenNewWorkflowModalMessage {
  type: typeof MESSAGE_TYPES.OPEN_NEW_WORKFLOW_MODAL;
  templates: TemplateCatalogItem[];
  defaultTemplateId?: string;
  defaultTemplateSource: TemplateVariableDefaultSource;
  /** Open the inline custom-template form when the modal is first shown. */
  openCreateTemplateForm?: boolean;
}

/** Webview -> Extension: load template metadata without opening the modal. */
export interface TemplateCatalogRequestMessage {
  type: typeof MESSAGE_TYPES.TEMPLATE_CATALOG_REQUEST;
}

/** Extension -> Webview: available templates for settings and other catalogs. */
export interface TemplateCatalogLoadedMessage {
  type: typeof MESSAGE_TYPES.TEMPLATE_CATALOG_LOADED;
  templates: OpenNewWorkflowModalMessage["templates"];
}

/** Webview → Extension: save or clear pinned values for one template. */
export interface SetTemplateVariableDefaultsMessage {
  type: typeof MESSAGE_TYPES.SET_TEMPLATE_VARIABLE_DEFAULTS;
  templateId: string;
  values: Record<string, string | null>;
  scope: SettingWriteScope;
}

/** Extension → Webview: refreshed templates after saving pinned values. */
export interface TemplateVariableDefaultsSetMessage {
  type: typeof MESSAGE_TYPES.TEMPLATE_VARIABLE_DEFAULTS_SET;
  templates: OpenNewWorkflowModalMessage["templates"];
  templateId: string;
  /** Only these fields may be re-seeded; preserve the user's other edits. */
  variableNames: string[];
  scope: SettingWriteScope;
}

/** Webview → Extension: clone the selected base into a custom template. */
export interface CreateCustomTemplateMessage {
  type: typeof MESSAGE_TYPES.CREATE_CUSTOM_TEMPLATE;
  name: string;
  scope: "user" | "workspace";
  format: WorkflowFileFormat;
  baseTemplateId: string;
}

/** One lineage's row in the workflow dropdown, as `RecentWorkflowCatalog` builds it. */
export interface RecentWorkflowEntry {
  address: WorkflowViewAddress;
  runDirectory?: string;
  workflowName: string;
  executionState: QueueState["status"];
  stopReason?: WorkflowStopReason;
  lastModifiedAt?: number;
  startedAt?: number;
  isFavorite?: boolean;
  /**
   * Absolute path of the source file a favorite lineage was started from, set
   * only for a favorite whose file still exists. Absent for a draft-only
   * favorite (no source file, or the file is gone).
   */
  originalFile?: string;
  schedule?: WorkflowSchedule;
  scheduleNextRunAt?: number;
  scheduleLastMissedAt?: number;
  scheduleOnOtherHost?: boolean;
  totalSteps?: number;
  harness?: HarnessId;
  /** The primary address is a run prepared but never executed (`isUnstartedRun`). */
  unstarted?: boolean;
  runNav?: WorkflowRunNavigationSummary;
  tokenTotals?: WorkflowTokenTotals;
  /** Primary run's pause-aware run time, once its clock has stopped (`frozenActiveExecutionMs`). */
  activeExecutionMs?: number;
  worktree?: Pick<WorktreeRunProjection, "branchName" | "worktreePath">;
}

export interface SetScheduleMessage {
  type: typeof MESSAGE_TYPES.SET_SCHEDULE;
  address: WorkflowViewAddress;
  enabled: boolean;
  trigger: WorkflowSchedule["trigger"];
  until?: string;
  /** Preserve the schedule's wall-clock zone when another host edits it. */
  timeZone?: string;
}

export interface ClearScheduleMessage {
  type: typeof MESSAGE_TYPES.CLEAR_SCHEDULE;
  address: WorkflowViewAddress;
}

/**
 * Recent workflows message (extension -> webview)
 */
export interface RecentWorkflowsMessage {
  type: typeof MESSAGE_TYPES.RECENT_WORKFLOWS;
  workflows: RecentWorkflowEntry[];
  /**
   * The host's IANA time zone. Schedule times are the host's wall clock, so a
   * dashboard in a browser on another machine previews and shows them in it.
   */
  hostTimeZone?: string;
  /**
   * `nextRecentWorkflowsSequence()` taken before the scan read anything. A
   * `RECENT_WORKFLOW_UPDATED` with a higher sequence is newer than this list's
   * row for that lineage, however late the list arrives.
   */
  seq?: number;
}

/**
 * One lineage's dropdown row changed (extension -> webview, broadcast).
 * Pushed so a new or changed lineage shows without the full multi-second
 * `GET_RECENT_WORKFLOWS` rescan.
 */
export interface RecentWorkflowUpdatedMessage {
  type: typeof MESSAGE_TYPES.RECENT_WORKFLOW_UPDATED;
  workflow: RecentWorkflowEntry;
  /** `nextRecentWorkflowsSequence()` taken before the row was read. */
  seq: number;
}

/**
 * Reference to a workflow that currently has at least one running PTY session.
 * Broadcast globally so every client (panel + browser tabs) can render the
 * dropdown terminal icon for any workflow, not just the one it is viewing.
 * The stable execution address lets recent-list rows match without relying on
 * a mutable working-file path or a client having hydrated the workflow.
 */
export interface ActiveTerminalWorkflowRef {
  /** In-memory identity used only to attach to an existing PTY session. */
  workflowId: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
}

/**
 * Active terminal workflows broadcast (extension -> all clients).
 * Replaces the previous per-client terminal-store inference, which left
 * non-viewed workflows without an icon on hosted/browser clients.
 */
export interface ActiveTerminalWorkflowsMessage {
  type: typeof MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS;
  workflows: ActiveTerminalWorkflowRef[];
}

/**
 * Save workflow dialog data message (extension -> webview)
 * Sent when the user clicks the Save button; provides the default path / format.
 */
export interface SaveWorkflowDialogDataMessage {
  type: typeof MESSAGE_TYPES.SAVE_WORKFLOW_DIALOG_DATA;
  /** Correlates this dialog with its request and all later save responses. */
  requestId: string;
  /** The exact viewed definition this export is allowed to snapshot. */
  address: WorkflowViewAddress;
  /** User-facing framing for the addressed draft/run — the workflow's display name. */
  title: string;
  /** Run number/date (or pending-continuation note) shown under the title; undefined for a draft. */
  subtitle?: string;
  defaultPath: string;
  defaultFormat: WorkflowFileFormat;
}

export interface RequestRunExportInfoMessage {
  type: typeof MESSAGE_TYPES.REQUEST_RUN_EXPORT_INFO;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  workflowName: string;
}

export interface RunExportInfoMessage {
  type: typeof MESSAGE_TYPES.RUN_EXPORT_INFO;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  workflowName: string;
  defaultPath: string;
  continuable: boolean;
  hasBookmarks: boolean;
  changedFiles: string[];
}

export interface ExportRunMessage {
  type: typeof MESSAGE_TYPES.EXPORT_RUN;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  bundleDir: string;
  includeSnapshots: boolean;
  includeChanges: boolean;
  includeBookmarks: boolean;
}

export interface RunExportedMessage {
  type: typeof MESSAGE_TYPES.RUN_EXPORTED;
  requestId: string;
  bundleDir: string;
  eventCount: number;
  continuable: boolean;
  changedFiles: string[];
  redaction: {
    removedCount: number;
    byRule: Record<string, number>;
    byFile?: Record<string, number>;
  };
  externalPaths: string[];
  warnings: string[];
}

export interface RunExportFailedMessage {
  type: typeof MESSAGE_TYPES.RUN_EXPORT_FAILED;
  requestId: string;
  error: string;
}

/** Webview → Extension: non-mutating overwrite/security preflight for an export path. */
export interface CheckSavePathMessage {
  type: typeof MESSAGE_TYPES.CHECK_SAVE_PATH;
  requestId: string;
  path: string;
  address: WorkflowViewAddress;
}

export interface SaveBundleDiagnostic {
  code: string;
  message: string;
  fieldPath?: string;
  token?: string;
}

export interface SaveWorkflowBundlePreview {
  copyCount: number;
  inlineCount: number;
  pruneCount: number;
  assetsDirectoryName?: string;
  warnings: SaveBundleDiagnostic[];
  blockers: SaveBundleDiagnostic[];
  planFingerprint: string;
}

/** Extension → Webview: addressed result of a save-path preflight. */
export interface SavePathCheckedMessage {
  type: typeof MESSAGE_TYPES.SAVE_PATH_CHECKED;
  requestId: string;
  path: string;
  address: WorkflowViewAddress;
  exists: boolean;
  bundlePreview?: SaveWorkflowBundlePreview;
  planChanged?: boolean;
  error?: string;
}

/** Webview → Extension: open an addressed Save workflow dialog. */
export interface SaveWorkflowRequestMessage {
  type: typeof MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST;
  requestId: string;
  address: WorkflowViewAddress;
}

/** Webview → Extension: write an addressed workflow export. */
export interface SaveWorkflowMessage {
  type: typeof MESSAGE_TYPES.SAVE_WORKFLOW;
  requestId: string;
  address: WorkflowViewAddress;
  filePath: string;
  format: WorkflowFileFormat;
  planFingerprint?: string;
  pathCheckRequestId?: string;
}

export interface RequestRunImportPreviewMessage {
  type: typeof MESSAGE_TYPES.REQUEST_RUN_IMPORT_PREVIEW;
  requestId: string;
  bundleDir: string;
}
export interface RunImportPreviewMessage {
  type: typeof MESSAGE_TYPES.RUN_IMPORT_PREVIEW;
  requestId: string;
  bundleDir: string;
  preview?: RunImportPreview;
  error?: string;
}
export interface ImportRunMessage {
  type:
    | typeof MESSAGE_TYPES.IMPORT_RUN
    | typeof MESSAGE_TYPES.IMPORT_RUN_AND_CONTINUE;
  requestId: string;
  bundleDir: string;
  changes?: "worktree" | "checkout" | "skip";
  again?: boolean;
}
export interface RunImportResultMessage {
  type: typeof MESSAGE_TYPES.RUN_IMPORT_RESULT;
  requestId: string;
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
  error?: string;
}
export interface OpenImportedRunMessage {
  type: typeof MESSAGE_TYPES.OPEN_IMPORTED_RUN;
  workflowKey: WorkflowKey;
  runRef?: RunRef;
}

/**
 * Workflow saved message (extension -> webview)
 */
export interface WorkflowSavedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_SAVED;
  requestId: string;
  filePath: string;
  warnings?: string[];
}

/**
 * Workflow save failed message (extension -> webview)
 */
export interface WorkflowSaveFailedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_SAVE_FAILED;
  requestId?: string;
  error: string;
}

/**
 * Save workflow as template message (webview -> extension)
 */
export interface SaveWorkflowAsTemplateMessage {
  type: typeof MESSAGE_TYPES.SAVE_WORKFLOW_AS_TEMPLATE;
  requestId: string;
  address: WorkflowViewAddress;
  name: string;
  scope: "user" | "workspace";
  format: WorkflowFileFormat;
}

/**
 * Workflow saved as template message (extension -> webview).
 * Failure reuses WorkflowSaveFailedMessage rather than a dedicated failure message.
 */
export interface WorkflowSavedAsTemplateMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_SAVED_AS_TEMPLATE;
  requestId: string;
  templates: Array<{
    id: string;
    name: string;
    description: string;
    variables?: Record<string, any>;
    isBuiltIn: boolean;
  }>;
  templateId?: string;
}

/** Webview → Extension: create a new lineage from an explicitly addressed definition. */
export interface CreateWorkflowVariantRequest {
  type: typeof MESSAGE_TYPES.CREATE_WORKFLOW_VARIANT;
  requestId: string;
  source: WorkflowViewAddress;
  workflowName: string;
  overrides?: {
    harness?: HarnessId;
    model?: string;
  };
}

/** Extension → Webview: addressed workflow variant creation succeeded. */
export interface WorkflowVariantCreatedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_VARIANT_CREATED;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "draft" }>;
}

/** Extension → Webview: addressed workflow variant creation failed. */
export interface WorkflowVariantFailedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED;
  requestId: string;
  error: string;
}

/**
 * Workflows list message (extension -> webview, multi-workflow coordination)
 */
export interface WorkflowsListMessage {
  type: typeof MESSAGE_TYPES.WORKFLOWS_LIST;
  workflows: WorkflowSummary[];
}

/**
 * Workflow added message (extension -> webview, multi-workflow coordination)
 */
export interface WorkflowAddedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_ADDED;
  summary: WorkflowSummary;
}

/**
 * Workflow dismissed message (extension -> webview, multi-workflow coordination)
 */
export interface WorkflowDismissedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_DISMISSED;
  workflowId: string;
}

/**
 * Workflow summary updated message (extension -> webview, multi-workflow coordination)
 */
export interface WorkflowSummaryUpdatedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED;
  summary: WorkflowSummary;
}

/**
 * Active workflow changed message (extension -> webview, multi-workflow coordination)
 */
export interface ActiveWorkflowChangedMessage {
  type: typeof MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED;
  workflowId: string;
  workingFilePath?: string | null;
  /**
   * Present when this announcement is part of answering a client's own
   * LOAD_RUN_VIEW request. The client must not treat it as a backend-initiated
   * switch that cancels the in-flight request — the addressed RUN_VIEW_LOADED
   * carrying this same requestId follows immediately.
   */
  requestId?: string;
}

export interface PromptEditorInsertRequest {
  requestId: string;
  references: string[];
  mode: PromptEditorInsertMode;
  surroundWithNewlines?: boolean;
}

export interface PromptEditorInsertMessage {
  type: typeof MESSAGE_TYPES.INSERT_PROMPT_REFERENCES;
  data: PromptEditorInsertRequest;
}

/** Webview -> Extension: request completions for a script command field. */
export interface ScriptCompletionsRequestMessage {
  type: typeof MESSAGE_TYPES.SCRIPT_COMPLETIONS_REQUEST;
  text: string;
  position: number;
  seq: number;
}

/** Extension -> Webview: script command field completion results. */
export interface ScriptCompletionsResponseMessage {
  type: typeof MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE;
  items: ScriptCompletionItem[];
  from: number;
  seq: number;
}

/** Webview -> Extension: request completions for a harness Additional Args field. */
export interface HarnessFlagCompletionsRequestMessage {
  type: typeof MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_REQUEST;
  harnessId: HarnessId;
  text: string;
  position: number;
  seq: number;
}

/** Extension -> Webview: harness flag completion results. */
export interface HarnessFlagCompletionsResponseMessage {
  type: typeof MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_RESPONSE;
  items: HarnessFlagCompletion[];
  from: number;
  seq: number;
}

/** Webview -> Extension: request completions for a tool permission list field. */
export interface PermissionCompletionsRequestMessage {
  type: typeof MESSAGE_TYPES.PERMISSION_COMPLETIONS_REQUEST;
  text: string;
  position: number;
  seq: number;
}

/** Extension -> Webview: tool permission list completion results. */
export interface PermissionCompletionsResponseMessage {
  type: typeof MESSAGE_TYPES.PERMISSION_COMPLETIONS_RESPONSE;
  items: PermissionCompletionItem[];
  from: number;
  seq: number;
}

/**
 * Webview -> Extension: the workspace viewer was refused an external file that
 * needs approval. `path` is the viewer path it asked for.
 */
export interface ExternalFileAccessRequestMessage {
  type: typeof MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS;
  requestId: string;
  path: string;
}

/** Extension -> Webview: whether to load the refused file again. */
export interface ExternalFileAccessResultMessage {
  type: typeof MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT;
  requestId: string;
  granted: boolean;
}

/** Webview -> Extension: request local Git branch completions. */
export interface BranchListRequestMessage {
  type: typeof MESSAGE_TYPES.BRANCH_LIST_REQUEST;
  filterText: string;
  seq: number;
}

/** Extension -> Webview: local Git branch completion results. */
export interface BranchListResponseMessage {
  type: typeof MESSAGE_TYPES.BRANCH_LIST_RESPONSE;
  items: PlainCompletionItem[];
  seq: number;
}

/** Webview -> Extension: request named worktree directory completions. */
export interface WorktreeDirectoryListRequestMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_REQUEST;
  filterText: string;
  seq: number;
}

/** Extension -> Webview: named worktree directory completion results. */
export interface WorktreeDirectoryListResponseMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_RESPONSE;
  items: PlainCompletionItem[];
  seq: number;
}

/** Webview → Extension: validate a lone prompt-file reference. */
export interface ValidateFileRefMessage {
  type: typeof MESSAGE_TYPES.VALIDATE_FILE_REF;
  filePath: string;
  seq?: number;
  address?: WorkflowViewAddress;
}

/** Webview → Extension: count the tokens each attachment reference expands to. */
export interface RequestAttachmentTokenCountsMessage {
  type: typeof MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS;
  references: string[];
  /**
   * Viewer path of the file the references belong to, which then serves as
   * the `./`/`../` base instead of the displayed workflow's source file (e.g.
   * a `.prompt.md` open in the workspace viewer, counted as if run alone).
   */
  sourceDefinitionPath?: string;
}

/** Extension → Webview: addressed validation result for a prompt-file reference. */
export interface FileRefValidationMessage {
  type: typeof MESSAGE_TYPES.FILE_REF_VALIDATION;
  filePath: string;
  exists: boolean;
  isEmpty: boolean;
  resolvedPath?: string;
  /** The prompt text execution would send (frontmatter-stripped for `.prompt.md`). */
  content?: string;
  seq?: number;
}

/** Webview → Extension: write the current prompt text to a prompt file. */
export interface ConvertPromptToFileMessage {
  type: typeof MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE;
  text: string;
  suggestedName?: string;
  seq?: number;
}

/** Extension → Webview: result of a prompt-file conversion. */
export interface PromptFileCreatedMessage {
  type: typeof MESSAGE_TYPES.PROMPT_FILE_CREATED;
  reference?: string;
  resolvedPath?: string;
  error?: string;
  seq?: number;
}

/** Webview → Extension: create a starter end-condition script. */
export interface CreateEndConditionScriptMessage {
  type: typeof MESSAGE_TYPES.CREATE_END_CONDITION_SCRIPT;
  requestId: string;
  scriptType: EndConditionScriptType;
  /** Workspace-relative filename to use for the new script. */
  scriptName?: string;
}

/** Webview → Extension: retry detection of the installed harness CLIs. */
export interface RetryHarnessDetectionMessage {
  type: typeof MESSAGE_TYPES.RETRY_HARNESS_DETECTION;
  requestId: string;
}

/** Extension → Webview: result of a client-scoped harness detection retry. */
export interface HarnessDetectionRetryResultMessage {
  type: typeof MESSAGE_TYPES.HARNESS_DETECTION_RETRY_RESULT;
  requestId: string;
  success: boolean;
  /** On success: every harness whose CLI answered the re-detection. */
  availableHarnesses?: HarnessId[];
  error?: string;
}

/** Extension → Webview: starter end-condition script creation succeeded. */
export interface EndConditionScriptCreatedMessage {
  type: typeof MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATED;
  requestId: string;
  scriptPath: string;
}

/** Extension → Webview: starter end-condition script creation failed. */
export interface EndConditionScriptCreationFailedMessage {
  type: typeof MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED;
  requestId: string;
  error: string;
}

/** Webview → Extension: open a prompt-file reference in the editor. */
export interface OpenPromptFileMessage {
  type: typeof MESSAGE_TYPES.OPEN_PROMPT_FILE;
  path: string;
}

/** Webview → Extension: open the recorded worktree checkout in a new window. */
export interface OpenWorktreeMessage {
  type: typeof MESSAGE_TYPES.OPEN_WORKTREE;
  worktreePath: string;
}

/** Webview → Extension: view the recorded branch against its recorded base. */
export interface ViewWorktreeDiffMessage {
  type: typeof MESSAGE_TYPES.VIEW_WORKTREE_DIFF;
  sourceCheckoutRoot: string;
  baseCommit: string;
  branchName: string;
}

/** Webview → Extension: merge a persisted managed run into its source checkout. */
export interface MergeWorktreeMessage {
  type: typeof MESSAGE_TYPES.MERGE_WORKTREE;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
}

/** Extension → Webview: the persisted result of a managed-worktree merge. */
export interface WorktreeMergeResultMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_MERGE_RESULT;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  worktree: import("./CtrlYokeTypes").WorktreeRunProjection;
}

export interface WorktreeManagementStateMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_MANAGEMENT_STATE;
  state: WorktreeManagementState;
  /** Echoed back when this state was sent in reply to a specific request, so the requester can resolve its own pending/spinner UI. */
  requestId?: string;
}

export interface WorktreeManagementLeaseOwner {
  lease: { workflowKey: string; runRef: string; stateRoot: string };
  ageMs: number;
  /** The owning run has ended; only its open harness terminal keeps the worktree reserved. */
  heldByOpenTerminal?: boolean;
}

export interface WorktreeManagementEntry {
  worktreePath: string;
  headCommit: string;
  branchName?: string;
  ownership: "managed" | "user";
  lifecycleState?: string;
  directoryState?: string;
  branchState: "present" | "missing" | "deleted";
  createdAt?: number;
  ageMs?: number;
  inUse: boolean;
  leaseOwners: WorktreeManagementLeaseOwner[];
  stale: boolean;
  prunableReason?: string;
  targetBranch?: string;
  branchCleanupEligible: boolean;
  branchCleanupReason?: string;
  divergence?: {
    comparisonLabel: string;
    comparisonCommit: string;
    ahead: number;
    behind: number;
    calculatedAt: number;
  };
  /** Uncommitted changes in the worktree; absent when its directory is unavailable. */
  workingTree?: GitWorkingTreeCounts;
  /** Commit counts against `WorktreeManagementState.sourceCheckoutBranch`; absent for the source checkout. */
  sourceComparison?: { ahead: number; behind: number };
  upstream?: {
    label: string;
    gone: boolean;
    ahead?: number;
    behind?: number;
    resolvable?: boolean;
  };
}

export interface WorktreeManagementState {
  resolvedRoot: string;
  sourceCheckoutRoot: string;
  sourceCheckoutBranch: string | null;
  sourceCheckoutUpstream?: string;
  entries: WorktreeManagementEntry[];
  staleManagedRecords: unknown[];
  generatedAt: number;
}

export interface RequestWorktreeManagementStateMessage {
  type: typeof MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE;
  refresh?: boolean;
  /** Present when a UI control wants to correlate the reply for its own pending/spinner state. */
  requestId?: string;
}

export interface OpenWorktreeOwnerMessage {
  type: typeof MESSAGE_TYPES.OPEN_WORKTREE_OWNER;
  stateRoot: string;
}

export interface WorktreeManagementActionMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION;
  action: WorktreeManagementAction;
  worktreePath?: string;
  branchName?: string;
  confirmed?: boolean;
  /** Echoed back on WorktreeManagementActionResultMessage so the requesting button can resolve its pending state. */
  requestId?: string;
}

export interface SyncNamedWorktreeMessage {
  type: typeof MESSAGE_TYPES.SYNC_NAMED_WORKTREE;
  worktreePath: string;
  /** Echoed back on WorktreeManagementActionResultMessage so the requesting button can resolve its pending state. */
  requestId?: string;
}

export interface UpdateNamedWorktreeFromSourceMessage {
  type: typeof MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE;
  worktreePath: string;
  requestId?: string;
}

/**
 * Webview → Extension: exit the harness terminals that idle workflows kept
 * open after their run ended. Executing and paused workflows are skipped.
 */
export interface ExitIdleTerminalsMessage {
  type: typeof MESSAGE_TYPES.EXIT_IDLE_TERMINALS;
  /** Only this lineage's terminals; absent exits every idle workflow's. */
  workflowKey?: string;
  /** Present when sent from the worktree panel: the reply is a WorktreeManagementActionResultMessage instead of a toast. */
  requestId?: string;
}

/** Extension -> Webview: round-trip result for a worktree management action, sync, or refresh request. */
export interface WorktreeManagementActionResultMessage {
  type: typeof MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT;
  requestId?: string;
  success: boolean;
  message: string;
  error?: string;
}

/** Extension -> Webview: outcome of a host-native dashboard action. */
export interface DashboardHostActionResultMessage {
  type: typeof MESSAGE_TYPES.DASHBOARD_HOST_ACTION_RESULT;
  action: DashboardHostAction;
  status: (typeof DASHBOARD_ACTION_RESULT_STATUSES)[keyof typeof DASHBOARD_ACTION_RESULT_STATUSES];
  message?: string;
  requestId?: string;
}

/**
 * The step preset library by scope, for the Add step menu's lookup order
 * (workflow, workspace, user, built-in). Unlike `stepPresetsByScope` it rides
 * the regular settings payloads, and the workspace map holds only what the
 * user has trusted: an untrusted workspace's entries are withheld, as for
 * every sensitive workspace setting.
 */
export interface StepPresetLibrary {
  user: NonNullable<CtrlYokeGlobalSettings["stepPresets"]>;
  workspace: NonNullable<CtrlYokeGlobalSettings["stepPresets"]>;
}

/**
 * Global settings updated message (extension -> webview)
 */
export interface GlobalSettingsUpdatedMessage {
  type: typeof MESSAGE_TYPES.GLOBAL_SETTINGS_UPDATED;
  globalSettings: {
    harness: HarnessId;
    model: string;
    harnessDefaultModels?: Record<HarnessId, string>;
    harnessDefaultAdditionalArgs?: Record<HarnessId, string>;
    /** `defaults.reasoningEfforts`: each harness's default effort, null for None. */
    harnessDefaultReasoningEfforts?: Record<HarnessId, string | null>;
    agent: string;
    skills?: string[];
    executionMode: ExecutionMode;
    /** Raw global workflow step cap; -1 means unlimited. */
    maxSteps: number;
    effectiveParallelGroupWidth?: number;
    resumeSession: boolean;
    mcpServers: (string | McpServerConfig)[];
    hooks: UserHookConfig[];
    autoFocusOutputOnExecution?: boolean;
    respectGitignore?: boolean;
    autoExpandEditorWhenTyping?: boolean;
    atomicContextReferences?: boolean;
    outputVirtualizationRowThreshold?: number;
    collapsedToolOutputLineCount?: number;
    confirmDeleteOperations?: boolean;
    confirmResetOperations?: boolean;
    confirmRerunOperations?: RerunConfirmationMode;
    hideGitIgnoredFiles?: boolean;
    wordWrap?: boolean;
    outputFontSize?: number;
    editorFontSize?: EditorFontSize;
    stepColorMode?: StepColorMode;
    harnessColors?: HarnessColorSettings;
    accessibility?: UiAccessibilitySettings;
    spelling?: SpellingSettings;
    worktreePresets?: CtrlYokeGlobalSettings["worktreePresets"];
    defaultWorktreePresets?: string[];
    defaultStepPresets?: string[];
    conditionPresets?: CtrlYokeGlobalSettings["conditionPresets"];
    stepPresets?: CtrlYokeGlobalSettings["stepPresets"];
    stepPresetLibrary?: StepPresetLibrary;
    defaultConditions?: string[];
    worktree?: CtrlYokeGlobalSettings["defaults"]["worktree"];
    worktrees?: CtrlYokeGlobalSettings["worktrees"];
    externalFileRootsByScope?: ExternalFileRootsByScope;
    defaultTrustedExternalRoots?: DefaultTrustedExternalRoots;
    terminal?: TerminalSettings;
  };
  /** The host terminal's font family; "" means use the editor font. */
  terminalFontFamily?: string;
  licenseAccess?: LicenseAccessState;
  withheldWorkspaceSettings?: WithheldWorkspaceSetting[];
}

// ============================================================================
// GLOBAL SETTINGS DRAWER TYPES
// ============================================================================

export type SettingSource = SettingScope | typeof SETTING_SOURCE_CLI;

export type ExternalRootDecision =
  (typeof TRUST_DECISIONS)[keyof typeof TRUST_DECISIONS];

export interface ExternalRootEntry {
  path: string;
  decision?: ExternalRootDecision;
}

export interface ExternalFileRootsByScope {
  user: string[];
  workspace: ExternalRootEntry[];
}

export interface FullGlobalSettings {
  settings: CtrlYokeGlobalSettings;
  sources: Record<string, SettingSource>;
  /** Active leaf paths supplied by the CLI overlay. */
  cliOverlayPaths?: string[];
  worktreePresetsByScope?: Record<
    SettingWriteScope,
    CtrlYokeGlobalSettings["worktreePresets"]
  >;
  defaultWorktreePresetsByScope?: Record<SettingWriteScope, string[]>;
  defaultStepPresetsByScope?: Record<SettingWriteScope, string[]>;
  stepPresetsByScope?: Record<
    SettingWriteScope,
    NonNullable<CtrlYokeGlobalSettings["stepPresets"]>
  >;
  conditionPresetsByScope?: Record<
    SettingWriteScope,
    NonNullable<CtrlYokeGlobalSettings["conditionPresets"]>
  >;
  defaultConditionsByScope?: Record<SettingWriteScope, string[]>;
  modelPricingByScope?: Record<
    SettingWriteScope,
    CtrlYokeGlobalSettings["modelPricing"]
  >;
  templateVariableDefaultsByScope?: Record<
    SettingWriteScope,
    Record<string, Record<string, string>>
  >;
  externalFileRootsByScope?: ExternalFileRootsByScope;
  /** Each scope's own `spelling.words` list (the merged value is their union). */
  spellingWordsByScope?: Record<SettingWriteScope, string[]>;
  /**
   * Each scope's own raw settings, not merged with the other scope or the
   * defaults. The settings drawer shows a scope's own value from this; a key
   * absent from a layer means that layer inherits it. Workspace values are the
   * trust-filtered ones, and the workspace layer is empty when it is the user
   * file (`workspaceLayerSharedWithUser`). Additive: consumers that ignore it
   * keep using `settings` and `sources`.
   */
  settingsByScope?: Record<SettingWriteScope, PartialCtrlYokeSettings>;
  licenseAccess?: LicenseAccessState;
  /** Canonical absolute `.runs` directory for the current workspace. */
  runHistoryPath?: string | null;
  /**
   * Whether the current VS Code window has more than one workspace folder
   * open. When true, `ui.useAbsolutePathReferences` is forced on regardless
   * of its stored value — the settings UI shows the toggle as forced-on.
   */
  isMultiRoot: boolean;
  /**
   * True when the workspace's `.ctrlyoke/settings.json` is the user's own
   * (ctrlyoke opened in the home directory). There is no separate workspace
   * layer, so the settings UI offers only the user scope.
   */
  workspaceLayerSharedWithUser?: boolean;
}

/** Workspace sensitive values hidden by the trust filter; never includes values. */
export interface WithheldWorkspaceSetting {
  settingPath: string;
  state: WithheldSettingState;
  /** Present for withheld entries in a map setting. */
  entryNames?: string[];
}

export type { TerminalSettings } from "./CtrlYokeSettings";

/** Webview → Extension: request full settings payload */
export interface GlobalSettingsLoadRequestMessage {
  type: typeof MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST;
}

/** Extension -> Webview: open the global settings drawer on a named tab. */
export interface OpenGlobalSettingsTabMessage {
  type: typeof MESSAGE_TYPES.OPEN_GLOBAL_SETTINGS_TAB;
  tab: "secrets";
}

/** Extension → Webview: full settings payload + sources */
export interface GlobalSettingsLoadedMessage {
  type: typeof MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED;
  settings: FullGlobalSettings;
  withheldWorkspaceSettings?: WithheldWorkspaceSetting[];
  readOnly?: boolean;
  commitMessageGeneration?: CommitMessageGenerationRecord | null;
}

/** Webview → Extension: update a single setting */
export interface UpdateGlobalSettingMessage {
  type: typeof MESSAGE_TYPES.UPDATE_GLOBAL_SETTING;
  path: string;
  value: unknown;
  scope: SettingWriteScope;
  replaceWithheld?: boolean;
}

/**
 * Webview -> Extension: add one word to a scope's `spelling.words`. The host
 * appends it to the list it reads itself, so two dashboards adding words at
 * once cannot overwrite each other's additions.
 */
export interface SpellingAddWordMessage {
  type: typeof MESSAGE_TYPES.SPELLING_ADD_WORD;
  word: string;
  scope: SettingWriteScope;
}

/** Webview -> Extension: pick a folder and add it to an external-root list. */
export interface BrowseAndAddExternalRootMessage {
  type: typeof MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT;
  scope: SettingWriteScope;
  /**
   * Add to this workflow's list, or to the default agent list, instead of the
   * folders you can open.
   */
  target?:
    | typeof PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS
    | typeof SETTING_PATHS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS;
}

/** Webview -> Extension: change a workspace-scope external-root decision. */
export interface UpdateExternalRootDecisionMessage {
  type: typeof MESSAGE_TYPES.UPDATE_EXTERNAL_ROOT_DECISION;
  path: string;
  decision: ExternalRootDecision;
  scope: SettingWriteScope;
}

/** Webview → Extension: disable global statusline tracking for one harness. */
export interface DisableStatusLineTrackingMessage {
  type: typeof MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING;
  harnessId: StatusLineHarnessId;
  restoreCustomCommand: boolean;
}

/** Webview → Extension: set the shared/per-harness statusline format mode. */
export interface SetStatusLineFormatModeMessage {
  type: typeof MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE;
  useDifferentFormatPerHarness: boolean;
}

/** Webview → Extension: generate a self-signed server cert for the active scope */
export interface GenerateServerCertMessage {
  type: typeof MESSAGE_TYPES.GENERATE_SERVER_CERT;
  scope: SettingWriteScope;
}

/** Extension → Webview: self-signed cert was written and settings updated */
export interface ServerCertGeneratedMessage {
  type: typeof MESSAGE_TYPES.SERVER_CERT_GENERATED;
  generatedAt: string;
  expiresAt: string;
  sans: string[];
}

/**
 * Webview → Extension: save the configured TLS cert via a native VS Code
 * Save dialog (panel only — the webview has no way to download an HTTP
 * response through the VS Code webview host).
 */
export interface DownloadServerCertMessage {
  type: typeof MESSAGE_TYPES.DOWNLOAD_SERVER_CERT;
}

/** Extension → Webview: save dialog flow finished; `saved` is false if the user cancelled or the write failed */
export interface ServerCertDownloadedMessage {
  type: typeof MESSAGE_TYPES.SERVER_CERT_DOWNLOADED;
  saved: boolean;
  error?: string;
}

/** Extension → Webview: acknowledge a setting update */
export interface GlobalSettingUpdatedMessage {
  type: typeof MESSAGE_TYPES.GLOBAL_SETTING_UPDATED;
  path: string;
  value: unknown;
  source: string;
}

export interface CompletionNotificationEventPayload {
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  workflowId: string;
  stepIndex?: number;
  title: string;
  body: string;
  tag: string;
  url?: string;
  hookEvent?: HookEvent;
  /** See `CtrlYokeNotificationEvent.derivedEvent`. */
  derivedEvent?: DerivedNotificationEvent;
  harnessId?: string;
  toolName?: string;
}

export interface NotificationEventMessage {
  type: typeof MESSAGE_TYPES.NOTIFICATION_EVENT;
  event: CompletionNotificationEventPayload;
}

/** Webview -> Extension: display operational feedback through the native host. */
export interface ShowNativeFeedbackMessage {
  type: typeof MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK;
  severity: UserFeedbackSeverity;
  message: string;
  detail?: string;
}

/** Extension/hosted server -> Webview: transient operational feedback. */
export interface UserFeedbackMessage {
  type: typeof MESSAGE_TYPES.USER_FEEDBACK;
  id: string;
  severity: UserFeedbackSeverity;
  message: string;
  detail?: string;
  dedupeKey?: string;
}

export interface SearchHistoryMessage extends Partial<HistorySearchQuery> {
  type: typeof MESSAGE_TYPES.SEARCH_HISTORY;
  query: string;
  /** Stable client listing scope echoed by every page response. */
  listingId: string;
}

export interface SearchHistoryResultsMessage extends HistorySearchResponse {
  type: typeof MESSAGE_TYPES.SEARCH_HISTORY_RESULTS;
  listingId: string;
}

/**
 * Extension -> Webview: interim matches pushed while a SEARCH_HISTORY scan is
 * still running, so results can render as they're found instead of only once
 * the whole page is ready (see HistorySearchIndexService's early-termination
 * scan — this is for the queries it can't help: a rare term whose few hits
 * still cost a long scan). Always carries `countState: "atLeast"` and
 * `hasMore: true` since the scan that produced it hasn't finished. Superseded
 * by the eventual SEARCH_HISTORY_RESULTS for the same request, and by nothing
 * else — a push for a since-superseded query must be dropped the same way the
 * final response is (see DashboardMessageRouter's SEARCH_HISTORY handler).
 */
export interface SearchHistoryPartialResultsMessage extends HistorySearchResponse {
  type: typeof MESSAGE_TYPES.SEARCH_HISTORY_PARTIAL_RESULTS;
  listingId: string;
}

/** Extension -> Webview: the current history query needs user correction. */
export interface SearchHistoryErrorMessage {
  type: typeof MESSAGE_TYPES.SEARCH_HISTORY_ERROR;
  query: string;
  regex: boolean;
  code: (typeof SEARCH_HISTORY_ERROR_CODES)[keyof typeof SEARCH_HISTORY_ERROR_CODES];
  pattern?: string;
  message: string;
}

/**
 * Extension -> Webview: pushed while a SEARCH_HISTORY request is blocked on
 * a full, synchronous search-index rebuild (no cached index, or the cached
 * one is stale). Lets the UI show real progress instead of an indefinite
 * spinner for what can be a multi-second rebuild on a large run history.
 */
export interface SearchIndexRebuildProgressMessage {
  type: typeof MESSAGE_TYPES.SEARCH_INDEX_REBUILD_PROGRESS;
  processedRuns: number;
  totalRuns: number;
}

/**
 * Output history loaded message (extension -> webview)
 * NOTE: Uses `any` for `history` to avoid circular dependency with OutputHistoryTypes.
 */
export interface OutputHistoryLoadedMessage {
  type: typeof MESSAGE_TYPES.OUTPUT_HISTORY_LOADED;
  history: unknown;
  availableRuns: number;
  currentRunIndex: number;
  workflowId?: string;
}

/**
 * The tail of a child run's output, projected like a run's whole history
 * (`OutputHistoryTimelineAdapter.project`) but from only its last few output
 * events, plus the response before the child's last step. The parent builds
 * the output under the child's summary from it.
 */
export interface ChildRunLatestOutput {
  orderedEntries: WorkflowOutputHistory["orderedEntries"];
  activityEntries: NonNullable<WorkflowOutputHistory["activityEntries"]>;
  /**
   * Attempts (`cliEntryIdentityKey`) whose script output the host cut to its
   * tail, with the affected streams. The parent says so above the kept tail.
   */
  cutScriptOutput?: Array<{ key: string; stdout: boolean; stderr: boolean }>;
}

/** Host projection of one child attempt; rows are ordered by step, pass, then attempt ascending. */
export interface ChildRunRowData {
  /** Earlier attempts were omitted by the host limit. */
  attemptsTruncated: boolean;
  child: import("./SubWorkflowTypes").ChildRunPathEntry;
  stepId: string;
  pass?: number;
  name: string;
  executionState: import("./DashboardConstants").ExecutionState;
  stepsRun: number;
  stepCount: number;
  followUps?: number;
  startedAt?: number;
  completedAt?: number;
  activeExecutionMs?: number;
  tokenTotals?: import("./CtrlYokeTypes").WorkflowTokenTotals;
  failureMessage?: string;
  /** The child's latest output; absent before it has produced any. */
  latestOutput?: ChildRunLatestOutput;
  worktree?: SubWorkflowOutput["worktree"];
  /**
   * The harness and model the child's latest started prompt step records,
   * read from its run file while it runs (a settled child's settlement
   * otherwise). Lets the parent's lane row show them before it settles.
   */
  ranWith?: import("./SubWorkflowTypes").SubWorkflowRanWith;
  changeCount?: { total: number; undone: number };
  descendantCount: number;
}

export interface ChildRunRowsUpdatedMessage {
  type: typeof MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED;
  run: RunAddress;
  rows: ChildRunRowData[];
}

/**
 * Fresh summary and/or warnings for the run a client is showing (a top-level
 * run or a run-mode inline child), pushed when it settles, pauses, or its
 * warnings change without reloading the full view. Applied only while `run` is
 * still the run on screen.
 */
export interface ShownRunSummaryUpdatedMessage {
  type: typeof MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED;
  run: import("./SubWorkflowTypes").RunAddress;
  /** Present when the run's summary changed (settled, paused, etc.). */
  summary?: RunSummary;
  /** Present when warnings were refreshed with the summary or changed live. */
  runWarnings?: import("./CtrlYokeTypes").RunWarning[];
}

/** Client to host: bookmark one output event of `run`. */
export interface AddOutputBookmarkMessage extends AddOutputBookmark {
  type: typeof MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK;
  run: RunAddress;
}

/** Client to host: rename or recolor a bookmark of `run`. */
export interface UpdateOutputBookmarkMessage extends UpdateOutputBookmark {
  type: typeof MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK;
  run: RunAddress;
  id: string;
}

/** Client to host: remove a bookmark of `run`. */
export interface RemoveOutputBookmarkMessage {
  type: typeof MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK;
  run: RunAddress;
  id: string;
}

export type OutputBookmarkRequestMessage =
  | AddOutputBookmarkMessage
  | UpdateOutputBookmarkMessage
  | RemoveOutputBookmarkMessage;

/** Host to client: the full current bookmark list of `run`. */
export interface OutputBookmarksUpdatedMessage extends OutputBookmarkList {
  type: typeof MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED;
  run: RunAddress;
}

/** One coherent, client-local view of either a lineage draft or a promoted run. */
export interface RunViewLoadedMessage {
  type: typeof MESSAGE_TYPES.RUN_VIEW_LOADED;
  requestId?: string;
  address: WorkflowViewAddress;
  runDirectory?: string;
  workingFile: WorkingFile;
  workflowName?: string;
  /** Lineage provenance when the addressed run was imported. */
  importedFrom?: import("./CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"];
  history: WorkflowOutputHistory | null;
  /**
   * The shown run's output bookmarks; absent for a draft. Beside `history`,
   * never inside it: that is cached by timeline state, which a bookmark does
   * not change.
   */
  bookmarks?: OutputBookmarkList["bookmarks"];
  bookmarksReadOnly?: OutputBookmarkList["bookmarksReadOnly"];
  pagedHistory: boolean;
  /** Manifest watermark; zero for drafts and runs whose manifest cannot be read. */
  nextSequence: number;
  pageTable?: import("../utils/RunViewPagedHistory").RunViewPageTableEntry[];
  initialPages?: import("../utils/RunViewPagedHistory").RunViewPages;
  runSummaries: RunSummary[];
  childRunRows?: ChildRunRowData[];
  /**
   * Warnings the addressed run finished with, such as a final step whose last
   * pass was refused when it tried to queue more work. Absent when there are none.
   */
  runWarnings?: import("./CtrlYokeTypes").RunWarning[];
  /**
   * How each file wrapper's recorded copy compares with its file now, keyed by
   * the wrapper's step key (its stable id, or `finalStep`). Only wrappers that
   * hold a copy appear. Display only (design phase 5 §6).
   */
  resolvedWorkflowSources?: Record<string, ResolvedWorkflowSourceState>;
  /**
   * A run-mode inline frame's own run summary (the child run it shows); the
   * `runSummaries` above stay the root lineage's. Absent for any other address.
   */
  shownRunSummary?: RunSummary;
  workflowProperties: Record<string, unknown>;
  /** The exact run currently bound to execution, if the lineage is active. */
  executionRunRef?: import("./CtrlYokeTypes").RunRef;
  /**
   * Step index(es) currently executing, sourced live from the bound
   * `WorkflowInstance` — never persisted, so absent when the address has no
   * live instance bound (a completed/idle run has none). Omitted rather than
   * `[]` in that case so the client's own default stays the single source of
   * "nothing is running" instead of two representations meaning the same thing.
   */
  activeStepIndices?: number[];
  /** Authoritative in-memory state for the live addressed instance. */
  liveState?: {
    executionState: string;
    pauseReason?: WorkflowPauseReason;
    currentIndex: number;
    steps: WorkflowStep[];
    results: PromptResult[];
    parallelGroups: ParallelGroupDefinition[];
    finalStep: WorkflowStep | null;
    finalStepRuntime?: FinalStepRuntimeState;
    workflowProperties: Record<string, unknown>;
    schemaWarnings: WorkflowValidationWarning[];
  };
  /** Durable continuation marker for the addressed run, if it is being rewound. */
  pendingRewind?: {
    fromStepIndex: number;
    baseDefinitionRevision: number;
  };
  /** Descriptor revision paired with this snapshot for optimistic mutations. */
  descriptorRevision: number;
  /**
   * Present when the addressed definition was changed outside ctrlyoke
   * (`src/utils/RunDefinitionAnchor.ts`). Every write to it is refused until
   * the user answers with `RESOLVE_RUN_DEFINITION_CHANGE`.
   */
  definitionChangedOutside?: {
    changes: RunDefinitionChange[];
    /**
     * ctrlyoke has no record of writing this run at all (created outside it,
     * or copied in), so there is no earlier definition to restore.
     */
    unrecorded?: boolean;
  };
  /**
   * True for internal lineages the extension creates for itself (e.g. commit
   * message generation) — mirrors `WorkflowLineageDescriptor.isSystemGenerated`.
   * Drives read-only lockdown of workflow-mutating controls in the dashboard.
   */
  isSystemGenerated: boolean;
  /**
   * Identifies an intentional definition rollback, such as discarding a
   * pending continuation. Requestless snapshots normally may not replace a
   * newer definition revision; this marker authorizes only the exact
   * fromRevision -> restored revision transition.
   */
  definitionRollback?: {
    fromRevision: number;
  };
}

/** Webview → Extension: fetch captured content for one indexed snapshot file. */
export interface RequestWorkspaceSnapshotContentMessage {
  type: typeof MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT;
  requestId: string;
  /** `child` names a sub-workflow attempt under the run; absent for the run itself. */
  address: Pick<WorkflowRunAddress, "workflowKey" | "runRef"> & {
    child?: ChildRunPath;
  };
  target: OutputExecutionTarget;
  path: string;
}

/** Extension → Webview: the requested content, if it was captured. */
export interface WorkspaceSnapshotContentMessage {
  type: typeof MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT;
  requestId: string;
  address: Pick<WorkflowRunAddress, "workflowKey" | "runRef"> & {
    child?: ChildRunPath;
  };
  target: OutputExecutionTarget;
  path: string;
  beforeContent?: string;
  contentToRestore?: string;
  contentCaptureSkipped?: boolean;
}

/**
 * Authoritative address and revisions for the client's own editing target,
 * published after every definition write. `RUN_VIEW_LOADED` also carries these,
 * but it is a full snapshot; this message exists so the cheap paths that only
 * advance `definitionRevision` (queueing a step, renaming, creating a lineage's
 * first draft) still leave the client able to address its next mutation.
 */
export interface WorkflowViewIdentityMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY;
  address: WorkflowViewAddress;
  runDirectory?: string;
  definitionRevision: number;
  descriptorRevision: number;
  isSystemGenerated?: boolean;
}

/**
 * An addressed view load, definition mutation, or run action was rejected.
 *
 * Failures used to be reported only through `vscode.window.showErrorMessage`,
 * which a hosted browser client never sees — a rejected Run looked like a dead
 * button. Worse, a rejected `LOAD_RUN_VIEW` left that client's in-flight
 * run-view request pending forever, and a pending request suppresses both
 * `RUN_VIEW_LOADED` replays and `WORKFLOW_VIEW_IDENTITY`, so the client stayed
 * wedged on a superseded `definitionRevision`. Carrying `requestId` back lets
 * the client retire the request it actually issued.
 */
export interface WorkflowActionFailedMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_ACTION_FAILED;
  /** Human-readable action name, e.g. "run draft" or "load run". */
  action: string;
  error: string;
  /** Present when the failed action was a client-issued run-view request. */
  requestId?: string;
  /**
   * Present when the outcome is an expected one rather than an error. With
   * `RUN_UNAVAILABLE`, `error` is the calm notice to show as it is.
   */
  reason?: WorkflowActionFailureReason;
}

export type ExecutionPreviewScope =
  | { kind: typeof PREVIEW_SCOPES.WORKFLOW }
  | { kind: typeof PREVIEW_SCOPES.STEP; stepIndex: number };

/**
 * Unsaved editor state to overlay on the addressed working definition for a
 * single preview request. The dashboard owns this snapshot; it is never
 * persisted or reused after the request is answered.
 */
export interface ExecutionPreviewEditorSnapshot {
  step: WorkflowStep;
  /** Queue index when the editor is showing a queue step or new queue draft. */
  stepIndex?: number;
  /** True when the editor is showing the workflow's final step. */
  isFinalStep?: boolean;
}

/** Webview → Extension: compute one side-effect-free execution snapshot. */
export interface RequestExecutionPreviewMessage {
  type: typeof MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW;
  scope: ExecutionPreviewScope;
  editorSnapshot?: ExecutionPreviewEditorSnapshot;
  /** Monotonic only within the webview; used to discard late modal responses. */
  requestToken: number;
}

/** Extension/hosted server → Webview: the redacted snapshot for one request. */
export interface ExecutionPreviewResultMessage {
  type: typeof MESSAGE_TYPES.EXECUTION_PREVIEW_RESULT;
  scope: ExecutionPreviewScope;
  requestToken: number;
  /** Null for a preview of an inline chain under a new, unaddressed workflow. */
  address: WorkflowViewAddress | null;
  displayedDefinitionRevision: number;
  preview: WorkflowExecutionPreview;
}

/** Stable target and optimistic revisions required for a definition mutation. */
export interface WorkflowDefinitionMutation {
  address: WorkflowViewAddress;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/**
 * Push one inline-projection frame for this client (design §1). `from` must be
 * the client's current address; `segment` names an existing inline workflow
 * step in the definition `from` shows (its `stepId`, a positional key below
 * level 1, or `finalStep`). Opening writes nothing.
 */
export interface OpenInlineProjectionMessage {
  type: typeof MESSAGE_TYPES.OPEN_INLINE_PROJECTION;
  /** The client's current address; null for a new workflow that has none yet. */
  from: WorkflowViewAddress | null;
  /** An existing wrapper to open. Exactly one of `segment` and `pending`. */
  segment?: InlinePathSegment;
  /**
   * A step-editor draft to open as a new, empty inline workflow (lazy
   * creation): nothing is written until the first edit inside it.
   */
  pending?: InlinePendingWrapper;
  requestId?: string;
}

/**
 * Navigate to an INLINE address, or to a child run named by its directory
 * address: closes this client's stack and restores the chain. Exactly one of
 * `address` and `child`; a `child` is converted by the host (only it can resolve
 * a level-1 segment against the root run's definition).
 */
export interface OpenInlineAddressMessage {
  type: typeof MESSAGE_TYPES.OPEN_INLINE_ADDRESS;
  address?: Extract<WorkflowViewAddress, { kind: "inline" }>;
  child?: ChildRunAddress;
  requestId?: string;
}

/**
 * "Edit in a new run": reopen the inline path `address` names editable in an
 * unstarted run of the same lineage. The host reuses the newest unstarted run
 * when its wrapper holds the definition on screen, otherwise it seeds a new run
 * from `address.base` (which must be a run), then opens the path there without
 * `levels`. Refused while the lineage executes.
 */
export interface EditInlineInNewRunMessage {
  type: typeof MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  requestId?: string;
}

/** Pop this client's inline-projection frames down to `toDepth` (0 returns to the base). */
export interface CloseInlineProjectionMessage {
  type: typeof MESSAGE_TYPES.CLOSE_INLINE_PROJECTION;
  toDepth: number;
  requestId?: string;
}

export interface InlineProjectionActionRefusedMessage {
  type: typeof MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED;
  action: string;
  requestId?: string;
}

/**
 * An inline-projection edit was not committed to its parent. The projection
 * has been reloaded from the parent; the client keeps the rejected input
 * visible and never re-applies it on its own.
 */
export interface InlineProjectionCommitFailedMessage {
  type: typeof MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED;
  requestId?: string;
  reason: InlineProjectionCommitFailureReason;
  error: string;
  /** The frame the edit was made in; null while its chain hangs from an unaddressed workflow. */
  address: WorkflowViewAddress | null;
}

/**
 * A first edit inside uncommitted inline frames wrote their wrappers to the
 * parent in one mutation. Each newly committed frame, outermost first, has its
 * real address now; `depth` is 1-based within the client's stack.
 */
export interface InlineProjectionFramesCommittedMessage {
  type: typeof MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED;
  requestId?: string;
  frames: Array<{
    depth: number;
    address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  }>;
  definitionRevision: number;
}

/**
 * Webview → Extension: launch the Test run (I4) of the inline workflow
 * `address` names. The host tests the version the parent has committed, never
 * the session: `expectedDefinitionRevision` is the base revision the client
 * last saw committed, and a mismatch refuses (a commit failed or is in
 * flight). Answered with exactly one `INLINE_TEST_RUN_RESULT`.
 *
 * Two things need the user's yes before anything launches. The host asks the
 * first through the client's interaction port when it can prompt; otherwise,
 * and for the second, it answers `needsConfirmation` and the client re-sends
 * this message with the matching flag set. Both flags only ever widen what the
 * user already agreed to for this one launch; neither is remembered.
 */
export interface RunInlineTestMessage {
  type: typeof MESSAGE_TYPES.RUN_INLINE_TEST;
  requestId?: string;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  expectedDefinitionRevision: number;
  /** The user agreed to run in the workspace checkout (`WORKSPACE_CHECKOUT`). */
  confirmWorkspaceCheckout?: boolean;
  /** The user agreed to run although steps read the parent's output (`PARENT_OUTPUT_READS`). */
  acknowledgeParentOutputReads?: boolean;
}

/** A Test run the dashboard can open: its test lineage and run. */
export interface InlineTestRunRef {
  workflowKey: WorkflowKey;
  runRef: RunRef;
}

/** The answer to `RUN_INLINE_TEST`; `requestId` echoes the request's. */
export type InlineTestRunResultMessage = {
  type: typeof MESSAGE_TYPES.INLINE_TEST_RUN_RESULT;
  requestId?: string;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
} & (
  | {
      status: Extract<InlineTestRunResultStatus, "launched">;
      /** The started run; open it as `{ workflowKey, kind: "run", runRef }`. */
      testRun: InlineTestRunRef;
    }
  | {
      status: Extract<InlineTestRunResultStatus, "refused">;
      reason: InlineTestRunRefusalReason;
      /** Text for the user. */
      error: string;
    }
  | {
      status: Extract<InlineTestRunResultStatus, "needsConfirmation">;
      /** Which acknowledgement flag to set when re-sending. */
      confirmation: InlineTestRunConfirmationKind;
      /** The question, naming the checkout or the steps involved. */
      message: string;
      /** For `parentOutputReads`: each step and the token it reads. */
      details?: string[];
    }
);

/**
 * Webview → Extension: list the Test runs of one inline path, for the
 * projection's run panel. Read-only; registers no view and starts nothing.
 */
export interface LoadInlineTestRunsMessage {
  type: typeof MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
}

/** One Test run in the projection's run panel. */
export interface InlineTestRunEntry {
  summary: RunSummary;
  /** Always "Test run": what the panel shows in place of a run's own name. */
  label: string;
  /** Breadcrumb text when the run is opened as a frame: "Test run #N". */
  crumbLabel: string;
}

/**
 * Extension → Webview: the Test runs of one inline path, newest first.
 * `workflowKey` is absent when the path has never been test-run. Open a run
 * with `LOAD_RUN_VIEW` on `{ workflowKey, kind: "run", runRef }`; it is an
 * ordinary run to view, edit and continue.
 */
export interface InlineTestRunsLoadedMessage {
  type: typeof MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED;
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  workflowKey?: WorkflowKey;
  descriptorRevision?: number;
  runs: InlineTestRunEntry[];
  /** The exact run currently bound to execution, if the test lineage is active. */
  executionRunRef?: RunRef;
}

/** A live or paused Test run at or below a wrapper row. */
export interface InlineTestRunBadgeRun extends InlineTestRunRef {
  /** The path of the inline workflow the run tests, from the root lineage. */
  inlinePath: InlinePath;
  /** Its latest run's state: a live or paused one (`ACTIVE_EXECUTION_STATES`). */
  executionState: ExecutionState;
  /** Breadcrumb text when opened as a frame: "Test run #N". */
  crumbLabel: string;
}

/** One wrapper row of the viewed definition that has a Test run at or below it. */
export interface InlineTestRunBadge {
  /**
   * The row: the `stepId` of a queue wrapper (or `finalStep`) when viewing a
   * draft or run, a positional key (or `finalStep`) when viewing an inline
   * definition. The same segment grammar as `InlinePathSegment`.
   */
  segment: InlinePathSegment;
  /**
   * Shallowest test first: the badge opens `testRuns[0]`, the test of this
   * very wrapper when one is active, otherwise the nearest one beneath it.
   * A grandchild's test appears here on the level-1 wrapper's row.
   */
  testRuns: InlineTestRunBadgeRun[];
}

/**
 * Extension → Webview: which wrapper rows of `address`'s definition have a
 * live or paused Test run at or below them. Pushed to every client viewing the
 * parent: when the client's view address changes (so it follows each run view
 * or projection view) and whenever a Test run of that lineage starts, pauses
 * or settles. It replaces the client's previous badges for the same `address`;
 * an empty list clears them. Ignore it when `address` is not the current view.
 */
export interface InlineTestRunBadgesMessage {
  type: typeof MESSAGE_TYPES.INLINE_TEST_RUN_BADGES;
  address: WorkflowViewAddress;
  badges: InlineTestRunBadge[];
}

/** What a `COPY_INLINE_DEFINITION` copies from (and what Refresh records). */
export type InlineCopyRequestSource = InlineCopyProvenance;

/**
 * Webview → Extension: build an inline copy of an existing workflow (**Copy
 * from existing…**, `source.kind` lineage) or of the workflow file the step
 * names (**Inline a copy**, `source.kind` file) for the parent `address`
 * names. `address` must be the view the client has open (a draft, a run, or an
 * inline workflow's address); the copy's `./`/`../` references are re-spelled
 * for that parent's top-level source file. Writes nothing: the webview puts
 * the answer's `definition` into the step editor draft so Save and undo go
 * through the normal commit path. Answered with exactly one
 * `INLINE_DEFINITION_COPIED`.
 */
export interface CopyInlineDefinitionMessage {
  type: typeof MESSAGE_TYPES.COPY_INLINE_DEFINITION;
  requestId: string;
  address: WorkflowViewAddress;
  source: InlineCopyRequestSource;
}

/** The answer to `COPY_INLINE_DEFINITION`; `requestId` and `address` echo the request's. */
export type InlineDefinitionCopiedMessage = {
  type: typeof MESSAGE_TYPES.INLINE_DEFINITION_COPIED;
  requestId: string;
  address: WorkflowViewAddress;
} & (
  | {
      ok: true;
      /** The authored inline definition, ready to store as the step's `workflow`. */
      definition: AuthoredInlineWorkflowDefinition;
      /** What the confirmation must tell the user (see `InlineCopyReport`). */
      report: InlineCopyReport;
    }
  | {
      ok: false;
      code: InlineCopyRefusalCode;
      /** Text for the user. */
      message: string;
    }
);

/**
 * The copy source a step save reports for the inline workflow it writes (I6).
 * `record`: the definition came from a confirmed copy or refresh of `source`.
 * `clear`: the save replaced the definition without a copy. A save without
 * the field leaves the recorded source alone (edits inside the projection).
 */
export type InlineCopyProvenanceChange =
  | {
      action: Extract<InlineCopyProvenanceAction, "record">;
      source: InlineCopyProvenance;
    }
  | { action: Extract<InlineCopyProvenanceAction, "clear"> };

/**
 * One wrapper step of the definition a client is viewing: a queue step by its
 * index, or the `finalStep`. The host turns it into the wrapper's inline path
 * key (I10), so the webview never builds one.
 */
export type InlineWrapperTarget =
  | { phase: Extract<FinalStepPhase, "queue">; index: number }
  | { phase: Extract<FinalStepPhase, "finalStep"> };

/**
 * Webview → Extension: where is the inline workflow of this wrapper step
 * copied from, and does that source still exist? Read-only; answered with
 * exactly one `INLINE_COPY_SOURCE_LOADED`.
 */
export interface LoadInlineCopySourceMessage {
  type: typeof MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE;
  requestId: string;
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
}

/**
 * The answer to `LOAD_INLINE_COPY_SOURCE`; `requestId`, `address` and `target`
 * echo the request's. `source` is absent when nothing is recorded, the step is
 * not an inline workflow, or the record cannot be verified for this view (an
 * unaddressed workflow, a stale address).
 */
export interface InlineCopySourceLoadedMessage {
  type: typeof MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED;
  requestId: string;
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  source?: {
    provenance: InlineCopyProvenance;
    /** The lineage's descriptor is present (not trashed) / the file exists. */
    exists: boolean;
    /** The source's display name: the lineage's workflow name, or the file path as written. */
    label: string;
  };
}

/**
 * Webview → Extension: **Extract to file…** (I12) for the inline workflow of
 * one wrapper step of the definition the client is viewing (`address`; inside
 * a projection, its INLINE address). `preview` builds the file and its report
 * and writes nothing. `commit` writes a new file at `targetPath` (never over
 * an existing one), then replaces the wrapper's `workflow` with the file's
 * path through the same revision-checked write as a step save (inside a
 * projection, the projection commit), so Undo of that edit restores the
 * inline definition and leaves the file. Answered with exactly one
 * `INLINE_DEFINITION_EXTRACTED`.
 */
export interface ExtractInlineDefinitionMessage {
  type: typeof MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION;
  requestId: string;
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  phase: InlineExtractPhase;
  /**
   * The new file, workspace-relative (`/` separators), ending in
   * `.ctrlyoke.yaml`, `.ctrlyoke.yml` or `.ctrlyoke.json`; the extension picks
   * the format. Optional on `preview`, where the host proposes a free path
   * beside the parent's file; required on `commit`.
   */
  targetPath?: string;
  /** `commit` only: the revisions of the definition the edit is based on, as a step save sends them. */
  mutation?: WorkflowDefinitionMutation;
}

/**
 * The answer to `EXTRACT_INLINE_DEFINITION`; `requestId`, `address`, `target`
 * and `phase` echo the request's. On `ok: false` from a `commit` whose file
 * was already written, `createdFile` says whether it was removed (it was still
 * exactly what this operation wrote) or left in place (it changed meanwhile).
 */
export type InlineDefinitionExtractedMessage = {
  type: typeof MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED;
  requestId: string;
  address: WorkflowViewAddress;
  target: InlineWrapperTarget;
  phase: InlineExtractPhase;
} & (
  | {
      ok: true;
      /** What the confirmation must tell the user; `report.filePath` is the (proposed) target. */
      report: InlineExtractReport;
      /** The file's content, exactly as `commit` writes it. */
      content: string;
    }
  | {
      ok: false;
      code: InlineExtractRefusalCode;
      /** Text for the user. */
      message: string;
      createdFile?: {
        /** Workspace-relative, `/` separators. */
        path: string;
        removed: boolean;
      };
    }
);

/** One level of a client's inline-projection stack, as its breadcrumb shows it. */
export interface InlineProjectionViewFrame {
  /** 1-based position in the client's stack. */
  depth: number;
  /**
   * The frame's INLINE address. Null for an uncommitted frame (its wrapper is
   * not written yet) and for any frame under an unaddressed new workflow.
   */
  address: Extract<WorkflowViewAddress, { kind: "inline" }> | null;
  /** Whether the frame's wrapper exists in the parent. */
  committed: boolean;
  /** Set on a frame opened from a step-editor draft that has not been written yet. */
  pending?: true;
  /** Breadcrumb text: the wrapper's name, else its position ("Step 3", "Final Step"). */
  label: string;
  /** "Inline workflow: 2 steps", for a tooltip or summary card. */
  summary: string;
  /**
   * What the frame shows: its projected definition, or the child run its level
   * resolved to. The host always sends it; a missing value means definition
   * (additive within the current message version).
   */
  mode?: InlineFrameMode;
  /** The level runs a workflow file: its definition is this run's copy of that file. */
  fileChild?: true;
  /**
   * The level is an inline single-step shorthand (a lone prompt or script,
   * not a queue). It can't declare `worktreePresets`, so the panel hides the
   * presets section. Absent for a queue, a file level and a run-mode frame's
   * file copy (additive within the current message version).
   */
  singleStep?: true;
  /** A file level's file, as the run read it (additive; present with a recorded copy). */
  sourcePath?: string;
  /** When the run read that file, epoch milliseconds (additive; present exactly when `sourcePath` is). */
  loadedAt?: number;
  /** How that file compares with the run's copy now; absent without a recorded copy. */
  sourceState?: ResolvedWorkflowSourceState;
  /**
   * A run-mode frame whose attempt the parent has already settled (its step
   * ended with this attempt, or the parent step records another one): an edit
   * here changes the parent's next run, not what the parent used. Absent
   * while the parent step still waits on this child, and in definition mode.
   */
  parentContinued?: true;
  /** The pass/attempt the frame effectively shows (absent while it shows a definition). */
  selection?: { pass?: number; attempt?: number };
  /** Every attempt of this level's step on disk, ascending; present when the level resolved against a run. */
  attempts?: number[];
  /** Every recorded pass of a finalStep level, ascending. */
  passes?: number[];
}

/** Why the stack cannot be edited. */
export interface InlineProjectionReadOnlyState {
  reason: InlineProjectionReadOnlyReason;
  /** Banner text for `reason`. */
  message: string;
}

/** A root property an inline workflow inherits, and the ancestor that supplies it. */
export interface InlineInheritedValue {
  value: unknown;
  /**
   * The level that supplies the value: 0 is the top-level workflow the stack
   * hangs from, n is the inline workflow of the stack's frame at depth n.
   * For `vars`, the deepest level that contributes any variable.
   */
  fromDepth: number;
}

/** The root properties an inline workflow can inherit from its ancestors. */
export type InlineInheritableKey =
  | (typeof EXECUTION_PROPERTY_KEYS)[number]
  | "maxSteps"
  | "vars"
  | "trustedExternalRoots";

/**
 * What the innermost frame's inline workflow inherits from its ancestors
 * (design §3, inherited-values panel): the values a launch would layer under
 * its own root, before settings. A key absent here falls through to settings,
 * including a parent value that was itself only backfilled from settings.
 * `trustedExternalRoots` is always the top-level workflow's own set, and
 * `worktree` is never inherited (omitted means the parent's checkout).
 */
export type InlineProjectionInheritedLayer = Readonly<
  Partial<Record<InlineInheritableKey, InlineInheritedValue>>
>;

/**
 * The settings defaults a started run tree's child runs with, for the key no
 * level sets: what the resolver fills from the root run's settings snapshot
 * (the innermost level's `settingsDefaultedKeys`), not the current global
 * settings. The panel's effective-value getters read these before
 * `globalSettings`. Sent only for a frame whose base run holds a snapshot;
 * absent for drafts, trees not yet started and top-level runs.
 */
export interface InlineProjectionSettingsDefaults {
  /** The defaulted workflow keys (`harness`, `model`, `mcpServers`, ...) and their values. */
  readonly values: Readonly<Record<string, unknown>>;
  /** The snapshot's default model per harness, for a step on another harness. */
  readonly harnessDefaultModels: Readonly<Record<string, string>>;
  /** The snapshot's default additional arguments per harness. */
  readonly harnessDefaultAdditionalArgs: Readonly<Record<string, string>>;
}

/**
 * Extension → Webview: this client's inline-projection stack (design §1). Sent
 * on open, close, every successful commit and every re-resolution, and only to
 * the client whose current address is the stack's innermost frame. An empty
 * `frames` means the client has left the projection.
 */
export interface InlineProjectionViewMessage {
  type: typeof MESSAGE_TYPES.INLINE_PROJECTION_VIEW;
  requestId?: string;
  /** Outermost first. */
  frames: InlineProjectionViewFrame[];
  /** The draft or run the stack hangs from; null under an unaddressed new workflow. */
  base: WorkflowLineageViewAddress | null;
  /** The client's address after this view: the innermost frame's, or the base with no frames. */
  address: WorkflowViewAddress | null;
  /** The innermost frame's projected definition (only keys the author wrote). Absent with no frames. */
  definition?: PromptFile;
  /** The base's revisions: a projection has none of its own. */
  definitionRevision?: number;
  descriptorRevision?: number;
  /** The breadcrumb's root crumb: `<workflow name> — Run <runId>` for a run base, the bare name for a draft. */
  baseLabel?: string;
  readOnly?: InlineProjectionReadOnlyState;
  /** Set when re-resolution closed frames; says why. */
  notice?: string;
  /**
   * The client is switching to another workflow, whose state follows: drop
   * the frames without returning to `base`. Always with no frames.
   */
  leftForSwitch?: boolean;
  inheritedLayer?: InlineProjectionInheritedLayer;
  /**
   * The snapshot defaults the innermost frame's child runs with for keys no
   * level sets (see {@link InlineProjectionSettingsDefaults}). Absent unless
   * the frame's base run holds a settings snapshot.
   */
  settingsDefaults?: InlineProjectionSettingsDefaults;
  /**
   * The `worktreePresets` the innermost frame's root `worktree: { use }`
   * resolves against: the containing workflow's (the top-level root at depth
   * 1, the enclosing frame's below it), or the frame's own for a file child.
   * Absent when that workflow declares none.
   */
  containingWorktreePresets?: WorktreePresets;
  /**
   * Set only on the view that follows a successful commit (an edit, or an
   * undo/redo): what every level above the innermost frame now holds, so the
   * client can append one undo entry to each ancestor's stashed history
   * (design §3). Lowest level first; level 0 is the base.
   */
  ancestors?: InlineProjectionAncestorDefinition[];
}

/**
 * One ancestor level's definition after a commit. The design names the new
 * wrapper; the whole level is sent instead because a lazily created wrapper
 * has no step to replace in the client's stashed copy, and inserting it there
 * would repeat the queue's parallel-group index shifting.
 */
export interface InlineProjectionAncestorDefinition {
  /** 0 is the base definition; n is the inline workflow of the frame at depth n. */
  level: number;
  steps: PromptFile["steps"];
  parallelGroups?: PromptFile["parallelGroups"];
  finalStep?: PromptFile["finalStep"];
}

export interface LoadRunViewMessage {
  type: typeof MESSAGE_TYPES.LOAD_RUN_VIEW;
  address: WorkflowViewAddress;
  requestId?: string;
}

/**
 * Webview → Extension: fetch the bodies of a paged run view
 * (`RunViewLoadedMessage.pagedHistory`). `pageIds` come from the `pageTable` of
 * the `RUN_VIEW_LOADED` the client holds and `nextSequence` is that message's
 * watermark. Served from the host's run-history cache by slicing; the history
 * is never reloaded from disk for a current request.
 *
 * Answered with `RUN_VIEW_PAGES_LOADED` when the watermark is still current.
 * When it is not (events were appended, the manifest or a redaction secret
 * changed, or the cache entry is gone or no longer paged), the host instead
 * sends this client a fresh `RUN_VIEW_LOADED` for the address, **without a
 * `requestId`**: the webview drops a requestful `RUN_VIEW_LOADED` whose id does
 * not match its pending navigation, so a requestless one is the only form it
 * applies as a backend push. The client must treat that snapshot as
 * replacing its page table and keep loaded pages whose ids still match. A
 * request for an address the client no longer views is dropped silently.
 */
export interface LoadRunViewPagesMessage {
  type: typeof MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES;
  address: WorkflowViewAddress;
  requestId: string;
  pageIds: string[];
  nextSequence: number;
}

/**
 * Extension → Webview: page bodies for a current `LOAD_RUN_VIEW_PAGES`.
 * `pages` holds only the requested ids the host knows; unknown ids are absent.
 * Bodies are already redacted. A stale request gets a requestless
 * `RUN_VIEW_LOADED` instead (see `LoadRunViewPagesMessage`), never this message.
 */
export interface RunViewPagesLoadedMessage {
  type: typeof MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED;
  requestId: string;
  address: WorkflowViewAddress;
  nextSequence: number;
  pages: import("../utils/RunViewPagedHistory").RunViewPages;
}

/** Search extracted bodies at the client's paged-history watermark. */
export interface FindInRunViewMessage {
  type: typeof MESSAGE_TYPES.FIND_IN_RUN_VIEW;
  address: WorkflowViewAddress;
  requestId: string;
  nextSequence: number;
  query: string;
  caseSensitive: boolean;
}

export interface FindInRunViewResultMessage {
  type: typeof MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT;
  requestId: string;
  address: WorkflowViewAddress;
  nextSequence: number;
  candidates: { pageId: string; bodyId: string; count: number }[];
  truncated: boolean;
}

/**
 * Webview → Extension: fetch another lineage's run list for the run-navigation
 * dropdown's drill-in panel. Summary-only — unlike `LoadRunViewMessage`, this never
 * registers a client view, switches the active instance, or loads a working file.
 */
export interface LoadRunSummariesMessage {
  type: typeof MESSAGE_TYPES.LOAD_RUN_SUMMARIES;
  requestId: string;
  workflowKey: WorkflowKey;
}

/** Extension → Webview: manifest-only run listing for one lineage, request-correlated. */
export interface RunSummariesLoadedMessage {
  type: typeof MESSAGE_TYPES.RUN_SUMMARIES_LOADED;
  requestId: string;
  workflowKey: WorkflowKey;
  descriptorRevision: number;
  lastModifiedAt: number;
  runSummaries: RunSummary[];
  /** The exact run currently bound to execution, if the lineage is active. */
  executionRunRef?: RunRef;
}

/**
 * Webview → Extension: delete every non-executing run of an explicit lineage —
 * the run-navigation panel's "Delete all runs" footer action. Targets
 * `workflowKey` directly rather than the client's own active queue, and has no
 * native confirm dialog (the client gates confirmation itself, per
 * `confirmDeleteOperations`).
 */
export interface DeleteAllRunsForLineageMessage {
  type: typeof MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE;
  workflowKey: WorkflowKey;
}

/**
 * Webview → Extension: Clear all history. The host refuses it unless
 * `confirmation` is exactly `CLEAR_HISTORY_CONFIRMATION_PHRASE`.
 */
export interface ClearWorkflowHistoryMessage {
  type: typeof MESSAGE_TYPES.CLEAR_WORKFLOW_HISTORY;
  confirmation: string;
}

/** Webview → Extension: count what Clear all history would move. */
export interface HistoryClearPreviewRequestMessage {
  type: typeof MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW_REQUEST;
  requestId: string;
}

/** Extension → Webview: request-correlated Clear all history preview. */
export interface HistoryClearPreviewMessage {
  type: typeof MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW;
  requestId: string;
  preview?: HistoryClearPreview;
  error?: string;
}

/**
 * Extension → Webview: a delete moved history into Recently deleted. Sent
 * only to the client that asked, which offers Undo for `entryId`.
 */
export interface HistoryTrashedMessage {
  type: typeof MESSAGE_TYPES.HISTORY_TRASHED;
  entryId: string;
  kind: HistoryTrashEntryKind;
  message: string;
  skippedLive: WorkflowKey[];
  /**
   * Lineages this entry removed entirely. A run-only delete leaves its lineage
   * in place, so it is not listed here and never locks the view.
   */
  trashedLineages: Pick<HistoryTrashItem, "workflowKey" | "workflowName">[];
}

/** Webview → Extension: list Recently deleted. */
export interface HistoryTrashListRequestMessage {
  type: typeof MESSAGE_TYPES.HISTORY_TRASH_LIST_REQUEST;
}

/** Extension → Webview: Recently deleted entries, newest first. */
export interface HistoryTrashListMessage {
  type: typeof MESSAGE_TYPES.HISTORY_TRASH_LIST;
  entries: HistoryTrashEntrySummary[];
  retentionDays: number;
  totalBytes: number;
}

/** Webview → Extension: restore or permanently delete one trashed entry. */
export interface HistoryTrashEntryActionMessage {
  type:
    | typeof MESSAGE_TYPES.HISTORY_TRASH_RESTORE
    | typeof MESSAGE_TYPES.HISTORY_TRASH_PURGE;
  entryId: string;
}

/**
 * Webview → Extension: permanently delete everything in Recently deleted.
 * Refused unless `confirmation` is `EMPTY_TRASH_CONFIRMATION_PHRASE`.
 */
export interface HistoryTrashEmptyMessage {
  type: typeof MESSAGE_TYPES.HISTORY_TRASH_EMPTY;
  confirmation: string;
}

/** Extension → Webview: outcome of a restore/purge/empty action. */
export interface HistoryTrashResultMessage extends HistoryTrashOutcome {
  type: typeof MESSAGE_TYPES.HISTORY_TRASH_RESULT;
  /** Lineages restored by a successful restore action. */
  workflowKeys?: WorkflowKey[];
}

/** Start the currently viewed draft through its explicit address. */
export interface ExecuteDraftMessage {
  type: typeof MESSAGE_TYPES.EXECUTE_DRAFT;
  address: Extract<WorkflowViewAddress, { kind: "draft" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/** Seed and execute a fresh RunRef from the addressed promoted run. */
export interface SeedNewRunMessage {
  type: typeof MESSAGE_TYPES.SEED_NEW_RUN;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/**
 * Prepare a fresh RunRef from the addressed run without executing it, and
 * switch the sender to it. Unlike Re-run, the source need not be the sender's
 * viewed run (it comes from any workflow/run context menu), and an addressed
 * run that is itself unstarted is reopened instead of copied.
 */
export interface PrepareNewRunMessage {
  type: typeof MESSAGE_TYPES.PREPARE_NEW_RUN;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
}

/** Discard a pending rewind and seed a new RunRef without exposing an intermediate state. */
export interface StartNewRunInsteadMessage {
  type: typeof MESSAGE_TYPES.START_NEW_RUN_INSTEAD;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
  /** Set only after the caller has confirmed suffix edits will be lost. */
  confirmEditedSuffix?: boolean;
}

/** Continue the exact addressed promoted run without inferring the latest run. */
export interface ContinueRunMessage {
  type: typeof MESSAGE_TYPES.CONTINUE_RUN;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/** Append runtime-free tail steps and continue the exact addressed promoted run. */
export interface AppendAndContinueRunMessage {
  type: typeof MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  tail: WorkflowStep[];
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/** Runtime controls always identify the executing promoted run. */
export interface RunExecutionControlMessage {
  type:
    | typeof MESSAGE_TYPES.PAUSE_RUN
    | typeof MESSAGE_TYPES.CANCEL_PAUSE_RUN
    | typeof MESSAGE_TYPES.RESUME_RUN
    | typeof MESSAGE_TYPES.STOP_RUN;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
}

/**
 * Webview -> Extension: stop the live sub-workflow run a run-mode inline frame
 * shows. `address` is that frame's INLINE address; the host stops only that
 * child through its root instance and refuses unless this client is bound to it.
 */
export interface StopChildRunMessage {
  type: typeof MESSAGE_TYPES.STOP_CHILD_RUN;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
}

/**
 * Webview -> Extension: continue the joined sub-workflow run a run-mode inline
 * frame shows, directly under its root's tree lock (design §7.2). `address`
 * is that frame's INLINE address and `expectedDefinitionRevision` the root
 * run's revision the frame was shown at. Refused while the root run executes.
 */
export interface ContinueChildRunMessage {
  type: typeof MESSAGE_TYPES.CONTINUE_CHILD_RUN;
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  expectedDefinitionRevision: number;
}

/** Webview -> Extension: ask a sibling VS Code or server owner to stop without touching its lock. */
export interface StopSiblingRunMessage {
  type: typeof MESSAGE_TYPES.STOP_SIBLING_RUN;
  workflowId: string;
}

/** Extension -> Webview: current workspace is a discovered managed worktree. */
export interface WorkspaceWorktreeOwnershipMessage {
  type: typeof MESSAGE_TYPES.WORKSPACE_WORKTREE_OWNERSHIP;
  ownership: WorkspaceWorktreeOwnership;
}

/**
 * Set start position message (webview -> extension)
 */
export interface SetStartPositionMessage {
  type: typeof MESSAGE_TYPES.SET_START_POSITION;
  toIndex: number;
  /**
   * A `run` address rewinds/re-seeds that promoted run. A `draft` address
   * repositions the draft itself — no run is created, the steps before
   * `toIndex` are marked skipped, and the lineage's first execution promotes
   * that position into run 1.
   */
  address: WorkflowViewAddress;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/** Restore a run from its durable pending-rewind base snapshot. */
export interface DiscardContinuationMessage {
  type: typeof MESSAGE_TYPES.DISCARD_CONTINUATION;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
  /** Set only after the caller has confirmed suffix edits will be lost. */
  confirmEditedSuffix?: boolean;
}

/**
 * Webview → Extension: the user's answer to `definitionChangedOutside` on the
 * addressed run view. `accept` trusts the file as it is; `restore` puts back
 * the definition ctrlyoke last wrote.
 */
export interface ResolveRunDefinitionChangeMessage {
  type: typeof MESSAGE_TYPES.RESOLVE_RUN_DEFINITION_CHANGE;
  address: WorkflowViewAddress;
  decision: RunDefinitionDecision;
}

/**
 * Sent when a `DiscardContinuationMessage`/`StartNewRunInsteadMessage` request
 * hit unsaved edits to the rewound suffix. Rendered as an in-app confirmation
 * modal — never a native OS/VS Code dialog — so hosted browser clients (which
 * never see VS Code's own UI) can see and act on it too. Confirming resends
 * the original message with `confirmEditedSuffix: true`.
 */
export interface SuffixEditConfirmationRequiredMessage {
  type: typeof MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED;
  action: "discardContinuation" | "startNewRunInstead";
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/**
 * Append a prompt file's steps to the queue (webview -> extension). A `"run"`-kind
 * `mutation` re-addresses this through the append-and-continue contract instead of
 * the legacy instance-bound queue append; a draft/ephemeral target keeps the
 * original queue-only behavior.
 */
export interface AppendFileMessage {
  type: typeof MESSAGE_TYPES.APPEND_FILE;
  filePath?: string;
  mutation?: WorkflowDefinitionMutation;
  /** `subWorkflow` queues the file as one workflow step; default `steps`. */
  appendMode?: AppendMode;
  /**
   * Where the tail goes; default `end`. `parallelWithCurrent` (sub-workflow
   * mode only) runs the file beside the step that is running now.
   */
  position?: QueuePosition;
}

/**
 * Webview → Extension: queue one sub-workflow step whose `workflow` is
 * `definition`, an inline copy of an existing workflow (`COPY_INLINE_DEFINITION`
 * answers with it). The step is named after the definition and goes where
 * `AppendFileMessage`'s sub-workflow mode would put a file: `position` end or
 * next, or `parallelWithCurrent` beside the running step; a `"run"`-kind
 * `mutation` continues a settled run. The host validates the definition as a
 * saved inline step is, and a refusal queues nothing and records nothing.
 */
export interface AppendInlineSubWorkflowMessage {
  type: typeof MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW;
  definition: AuthoredInlineWorkflowDefinition;
  position: QueuePosition;
  mutation?: WorkflowDefinitionMutation;
  /** The copy source, recorded for the new step once the append commits (I6). */
  inlineCopy?: InlineCopyProvenanceChange;
}

/**
 * Webview → Extension: open the native picker for the step editor's Workflow
 * mode (VS Code panel only). Answered by `SubWorkflowStepFileSelectedMessage`,
 * or by `WorkflowActionFailedMessage` when the launch would refuse the file.
 */
export interface SelectSubWorkflowStepFileMessage {
  type: typeof MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE;
  /**
   * The editor target the pick was asked for (`editorTargetKey`), echoed on
   * the reply so a pick that returns after the editor moved on is dropped.
   */
  targetKey?: string;
}

/**
 * Webview → Extension: a file the hosted `WorkflowFilePickerModal` picked for
 * the step editor's Workflow mode (absolute, or workspace-relative from its
 * manual field), built into a `workflow` reference and checked exactly as the
 * native pick is. Answered the same way.
 */
export interface NormalizeSubWorkflowStepFileMessage {
  type: typeof MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE;
  filePath: string;
  /** Echoed on the reply, as `SelectSubWorkflowStepFileMessage.targetKey`. */
  targetKey?: string;
  /** When set, check the path without normalizing it into the editor field. */
  validationOnly?: boolean;
  /** Correlates advisory validation replies with the current typed value. */
  requestId?: string;
}

/** Extension -> Webview: advisory result for a typed workflow path. */
export interface SubWorkflowStepFileValidatedMessage {
  type: typeof MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED;
  requestId: string;
  filePath: string;
  error?: string;
}

/**
 * Extension → Webview: the picked file as the `workflow` reference a step
 * stores: relative to the workspace root (folder-name prefixed outside the
 * primary folder of a multi-root workspace), else absolute.
 */
export interface SubWorkflowStepFileSelectedMessage {
  type: typeof MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED;
  path: string;
  /** The request's `targetKey`, when it named one. */
  targetKey?: string;
}

/** Context-menu origin carried back only when a queued-step steer fails. */
export interface QueuedStepSteerOrigin {
  kind: typeof STEER_ORIGIN_KINDS.QUEUED_STEP;
  stepIndex: number;
  /** The step as the dashboard held it, with any unsaved prompt edit applied. */
  step: PromptStep | ScriptStep;
}

/** Webview → Extension: `sessionId` names a PTY session or headless control channel. */
export interface SendSteerMessage {
  type: typeof MESSAGE_TYPES.SEND_STEER_MESSAGE;
  workflowId: string;
  sessionId: string;
  text: string;
  /** Present for queued-step context-menu steers so failures can restore safely. */
  origin?: QueuedStepSteerOrigin;
}

/** Extension → Webview: a prompt or steer dispatch failed. */
export interface ExecutePromptErrorMessage {
  type: typeof MESSAGE_TYPES.EXECUTE_PROMPT_ERROR;
  text: string;
  origin?: QueuedStepSteerOrigin;
}

/** Webview → Extension: interrupt a live headless turn without stopping its step. */
export interface InterruptHeadlessTurnMessage {
  type: typeof MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN;
  workflowId: string;
  sessionId: string;
}

/** Extension → Webview: a headless channel that can receive steers opened or closed. */
export interface HeadlessControlTargetMessage {
  type: typeof MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED;
  workflowId: string;
  controlSessionId: string;
  stepIndex: number;
  harnessId: HarnessId;
  steerDelivery: HeadlessSteerDelivery;
  canInterruptTurn?: boolean;
  isOpen: boolean;
}

/** Extension → Webview: a pending headless tool-approval request or its removal. */
export interface HeadlessApprovalRequestMessage {
  type: typeof MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED;
  approvalId: string;
  requestId: string;
  workflowId: string;
  controlSessionId: string;
  stepIndex: number;
  harnessId: HarnessId;
  toolName: string;
  inputSummary: string;
  deadline: number;
  isPending: boolean;
}

/** Webview → Extension: allow one tool call or deny it with an optional message. */
export interface HeadlessApprovalResponseMessage {
  type: typeof MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL;
  workflowId: string;
  controlSessionId: string;
  approvalId: string;
  decision: ApprovalDecision;
  message?: string;
}

/**
 * Messages that write a step may also carry `conditions`, `worktreePresets`
 * and (on insert) `stepPresets` as top-level fields (`PresetsPatch`): library
 * or built-in presets the saved step refers to that the target definition
 * lacks. The host writes them into the target definition's own maps in the
 * same mutation as the step (one undo): a missing name is added, an identical
 * one skipped, a different one refuses the whole save and writes nothing. The
 * target is the mutation's definition: the workflow for a top-level step, the
 * inline definition for a step inside an inline projection, and the
 * containing workflow for an inline child's root `worktree` reference.
 *
 * Update an existing queue step. When a completed step is edited,
 * `rewindCompletedStep` asks the backend to do what Set Start Position does
 * (a durable pending continuation, or a new unstarted run for the first step)
 * before applying the edit. The backend coordinates both writes so the edit
 * uses the resulting revisions.
 */
export interface UpdatePromptMessage extends PresetsPatch {
  type: typeof MESSAGE_TYPES.UPDATE_PROMPT;
  index: number;
  text: string;
  properties: unknown;
  clearProperties?: string[];
  promptName?: string;
  rewindCompletedStep?: boolean;
  /** The copy source of the inline workflow this save writes (I6). */
  inlineCopy?: InlineCopyProvenanceChange;
  mutation?: WorkflowDefinitionMutation;
}

/**
 * Send or queue a composer step (webview -> extension). The properties panel's
 * Send, Queue and Run actions all use it; `action` says which.
 */
export interface ExecutePromptMessage extends PresetsPatch {
  type: typeof MESSAGE_TYPES.EXECUTE_PROMPT;
  text: string;
  properties?: unknown;
  action: ActionType;
  promptName?: string;
  /** The copy source of the inline workflow this save writes (I6). */
  inlineCopy?: InlineCopyProvenanceChange;
  mutation?: WorkflowDefinitionMutation;
}

/**
 * Update only a step's authored identity color. This intentionally cannot
 * carry prompt content or execution properties, so a cosmetic edit cannot
 * bypass completed-step rewind classification.
 */
export interface UpdateStepColorMessage {
  type: typeof MESSAGE_TYPES.UPDATE_STEP_COLOR;
  indices: number[];
  /** `null` removes the authored override and restores inherited color. */
  color: string | null;
  mutation?: WorkflowDefinitionMutation;
}

/** Apply one property patch to several editable steps. */
export interface UpdateStepsMessage extends PresetsPatch {
  type: typeof MESSAGE_TYPES.UPDATE_STEPS;
  indices: number[];
  properties: Record<string, unknown>;
  clearProperties?: string[];
  mutation?: WorkflowDefinitionMutation;
}

export interface DeletePromptMessage {
  type: typeof MESSAGE_TYPES.DELETE_PROMPT;
  indices: number[];
  mutation?: WorkflowDefinitionMutation;
}

/**
 * Insert workflow step message (webview -> extension)
 * `afterIndex` is the existing queue index after which the pasted step should be inserted.
 */
export interface InsertWorkflowStepMessage extends PresetsPatch {
  type: typeof MESSAGE_TYPES.INSERT_WORKFLOW_STEP;
  afterIndex: number;
  step: WorkflowStep;
  /** What inserted the step; absent means a clipboard paste. */
  source?: InsertStepSource;
  mutation?: WorkflowDefinitionMutation;
}

/**
 * Set or delete one entry of the workflow's own `stepPresets` map, or replace
 * the whole map (webview -> extension). The host validates the name and the preset, writes
 * the map as one definition mutation, and re-sends the workflow properties.
 */
export type SetWorkflowStepPresetMessage = {
  type: typeof MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET;
  mutation?: WorkflowDefinitionMutation;
} & (
  | {
      name: string;
      /** The preset to store; `null` deletes the named entry. */
      preset: StepPreset | null;
      /**
       * `true` requires the name to exist (a confirmed replace), `false`
       * requires it to be absent; omitted, the write does not care.
       */
      expectExisting?: boolean;
      /** Existing name to rename in the same definition write. */
      renameFrom?: string;
      presets?: undefined;
    }
  | {
      /**
       * The workflow's whole `stepPresets` map, replacing the current one in
       * one write and one undo entry. An empty object removes the map.
       */
      presets: Record<string, StepPreset>;
      name?: undefined;
    }
);

/**
 * Reorder prompts message (webview -> extension)
 * newPendingOrder is an array of 0-based positions within the current pending
 * slice (not absolute indices into the full prompts array). Using slice-relative
 * positions avoids stale-index bugs after successive reorders.
 */
export interface ReorderPromptsMessage {
  type: typeof MESSAGE_TYPES.REORDER_PROMPTS;
  newPendingOrder: number[];
  pendingGroups: Array<{
    id?: string;
    start: number;
    end: number;
    failFast: boolean;
  }>;
  mutation?: WorkflowDefinitionMutation;
}

/** Extension -> webview confirmation of a pending-tail reorder. */
export interface ReorderPromptsConfirmedMessage {
  type: typeof MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  workflowId?: string;
  /**
   * The revision the reorder write produced. Carried for the same reason
   * `StepsExtendedMessage` carries it: this message hands the client the new
   * steps without a snapshot, so the applied definition head has to move with
   * them or the `RUN_VIEW_LOADED` invalidation that follows every
   * run-addressed write is read as a new view and wipes runtime/undo state
   * the client already holds.
   */
  definitionRevision?: number;
}

/** Webview -> extension: restore the complete normalized workflow topology. */
export interface UndoRedoSyncMessage {
  type: typeof MESSAGE_TYPES.UNDO_REDO_SYNC;
  steps: WorkflowStep[];
  parallelGroups?: ParallelGroupDefinition[];
  finalStep: WorkflowStep | null;
  workflowProperties: Record<string, unknown>;
  /**
   * Property keys the restored snapshot does not have. JSON drops `undefined`
   * members, so this is the only way an undo can ask for a property to be
   * removed rather than overwritten — see `utils/WorkflowPropertyPatch.ts`.
   */
  clearedWorkflowProperties?: string[];
  workflowName?: string;
  /**
   * Inside an inline projection: the containing workflow's worktree presets
   * this undo or redo takes back (`null` entries) or restores, so it reverts
   * the copy a pick made together with the pick. Same field as
   * `UpdateWorkflowPropertiesMessage`'s patch; `mergePresetsPatch` applies it.
   */
  worktreePresets?: Record<string, WorktreePreset | null>;
  mutation?: WorkflowDefinitionMutation;
}

// ============================================================================
// PROMPT UNDO TYPES
// ============================================================================

// Re-export for webview consumers
export type {
  WorkspaceSnapshot,
  SnapshotFileChange,
  PromptChangeType,
  UndoExecutionTarget,
  UndoDialogScope,
  UndoRecord,
} from "./OutputHistoryTypes";

export type { UndoFileAction } from "./DashboardConstants";

export interface UndoFileInstruction {
  /** Workspace-relative POSIX path */
  path: string;
  action: UndoFileAction;
  /** Required when action === "restore-content" */
  contentToRestore?: string;
  /**
   * Required when action === "reverse-patch".
   * The forward-direction diff hunks applied in reverse to restore the file.
   * For prompt-level undo this is the full before→after snapshot patch.
   * For single-event undo this is the per-edit patch from the CLI event.
   */
  structuredPatch?: UnifiedDiffHunk[];
  /**
   * Original line ending style of the file before the edit.
   * When 'crlf', the reverse-patch result is converted from LF back to CRLF
   * to restore the file's original line endings.
   */
  lineEnding?: "crlf";
}

export interface UndoResult {
  restoredFiles: string[];
  failedFiles: Array<{ path: string; error: string }>;
  /** Instructions to re-apply the AI's changes (redo). Populated after a successful undo. */
  redoInstructions: UndoFileInstruction[];
}

/**
 * Attribution tier for undo candidates shown in the dialog.
 * tier1: event-attributed (high confidence — from CliOutput structured events)
 * tier2: snapshot-only (lower confidence — may include parallel workflow changes)
 */
export type UndoCandidateTier = "tier1" | "tier2";

export interface UndoFileCandidate {
  path: string;
  changeType: PromptChangeType;
  tier: UndoCandidateTier;
  /** Resolved undo instruction (null if non-undoable) */
  instruction: UndoFileInstruction | null;
  /** True if content capture was skipped — row shown as disabled */
  contentCaptureSkipped?: boolean;
  /** SHA-256 hash of content after prompt completed (for drift detection) */
  afterHash?: string;
  /** Old file content (before the AI edit) — for diff display in undo dialog */
  oldContent?: string;
  /** New file content (after the AI edit) — for diff display in undo dialog */
  newContent?: string;
  /** Structured diff hunks (Claude CLI) — for diff display in undo dialog */
  structuredPatch?: Array<{
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
  }>;
}

/**
 * Extension → Webview: emitted after a prompt target completes with live snapshot
 */
export interface StepUndoDataUpdatedMessage {
  type: typeof MESSAGE_TYPES.STEP_UNDO_DATA_UPDATED;
  target: UndoExecutionTarget;
  workspaceSnapshot?: WorkspaceSnapshot;
  workflowId?: string;
}

/**
 * Webview → Extension: request to restore selected files
 */
export interface UndoPromptChangesMessage {
  type: typeof MESSAGE_TYPES.UNDO_PROMPT_CHANGES;
  data: {
    requestId: string;
    target: UndoExecutionTarget;
    workflowKey: WorkflowKey;
    runRef: RunRef;
    /** Names a sub-workflow child attempt under `runRef`; absent for the run itself. */
    child?: ChildRunPath;
    files: UndoFileInstruction[];
  };
}

/**
 * Extension → Webview: result of the restore operation
 */
export interface UndoPromptResultMessage {
  type: typeof MESSAGE_TYPES.UNDO_PROMPT_RESULT;
  data: {
    requestId: string;
    target: UndoExecutionTarget;
    restoredFiles: string[];
    failedFiles: Array<{ path: string; error: string }>;
  };
}

/** One ordinary extension → webview message, as carried inside a batch. */
export interface BatchedDashboardMessage {
  type: string;
  [key: string]: unknown;
}

/**
 * Extension → Webview: an ordered burst of ordinary messages delivered as one
 * event, so the dashboard applies them in one render. The webview dispatches
 * each member exactly as if it had arrived alone, in array order.
 */
export interface MessageBatchMessage {
  type: typeof MESSAGE_TYPES.MESSAGE_BATCH;
  messages: BatchedDashboardMessage[];
}

/** Extension → Webview: undo record updated (after undo/redo applied or on history load) */
export interface UndoRecordUpdatedMessage {
  type: typeof MESSAGE_TYPES.UNDO_RECORD_UPDATED;
  target: OutputExecutionTarget;
  undoRecord: UndoRecord;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** Set when the record belongs to a sub-workflow child attempt under `runRef`. */
  child?: ChildRunPath;
}

/** Webview → Extension: read one child attempt's history for its changes dialog. */
export interface LoadChildRunChangesMessage {
  type: typeof MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES;
  requestId: string;
  run: ChildRunAddress;
}

/**
 * Extension → Webview: a child attempt's redacted history (snapshot contents
 * stripped, like a run view's). `history` is absent when the attempt's
 * timeline cannot be read.
 */
export interface ChildRunChangesMessage {
  type: typeof MESSAGE_TYPES.CHILD_RUN_CHANGES;
  requestId: string;
  run: ChildRunAddress;
  history?: WorkflowOutputHistory;
}

/**
 * What a "Runs of this step" request is made against: the run on screen (a
 * root run, or a child run in a run-mode frame, which has a `child` path) or
 * a draft lineage address.
 */
export type StepChildRunsParent =
  | import("./SubWorkflowTypes").RunAddress
  | { workflowKey: WorkflowKey; kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };

/** Webview → Extension: list the child runs of one workflow step. */
export interface ListStepChildRunsMessage {
  type: typeof MESSAGE_TYPES.LIST_STEP_CHILD_RUNS;
  requestId: string;
  parent: StepChildRunsParent;
  /** The step's `stepId` (positional below level 1), or `finalStep` for the final-step slot. */
  stepKey: string;
  /** A final-step pass; absent lists every pass. */
  pass?: number;
}

/** One attempt of a step, in this run or (level 1 only) another run of the lineage. */
export interface StepChildRunEntry {
  runRef: RunRef;
  runId: number;
  /** The attempt's path below `runRef`. */
  child: ChildRunPath;
  pass?: number;
  attempt: number;
  executionState: ExecutionState;
  startedAt?: number;
  completedAt?: number;
  /** This is the attempt the step's runtime records in the run on screen, which the view opens by default. */
  current: boolean;
  /** The attempt belongs to the run on screen rather than another run. */
  inThisRun: boolean;
}

/** Extension → Webview: a step's child runs, newest first (this run, then other runs). */
export interface StepChildRunsMessage {
  type: typeof MESSAGE_TYPES.STEP_CHILD_RUNS;
  requestId: string;
  stepKey: string;
  pass?: number;
  entries: StepChildRunEntry[];
}

/** Webview → Extension: permanently delete one child attempt. */
export interface DeleteChildRunMessage {
  type: typeof MESSAGE_TYPES.DELETE_CHILD_RUN;
  requestId: string;
  run: ChildRunAddress;
}

/** Extension → Webview: the attempt of a `DELETE_CHILD_RUN` was deleted. */
export interface ChildRunDeletedMessage {
  type: typeof MESSAGE_TYPES.CHILD_RUN_DELETED;
  requestId: string;
  run: ChildRunAddress;
}

/** Webview → Extension: request to redo previously undone changes */
export interface RedoPromptChangesMessage {
  type: typeof MESSAGE_TYPES.REDO_PROMPT_CHANGES;
  data: {
    requestId: string;
    target: OutputExecutionTarget;
    workflowKey: WorkflowKey;
    runRef: RunRef;
    /** Names a sub-workflow child attempt under `runRef`; absent for the run itself. */
    child?: ChildRunPath;
    files: UndoFileInstruction[];
  };
}

/** Webview → Extension: undo changes across multiple workflow steps */
export interface UndoWorkflowChangesMessage {
  type: typeof MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES;
  data: {
    requestId: string;
    workflowKey: WorkflowKey;
    runRef: RunRef;
    /** Names a sub-workflow child attempt under `runRef`; absent for the run itself. */
    child?: ChildRunPath;
    entries: Array<{
      target: UndoExecutionTarget;
      files: UndoFileInstruction[];
    }>;
  };
}

/** Webview → Extension: redo changes across multiple workflow steps */
export interface RedoWorkflowChangesMessage {
  type: typeof MESSAGE_TYPES.REDO_WORKFLOW_CHANGES;
  data: {
    requestId: string;
    workflowKey: WorkflowKey;
    runRef: RunRef;
    /** Names a sub-workflow child attempt under `runRef`; absent for the run itself. */
    child?: ChildRunPath;
    entries: Array<{
      target: OutputExecutionTarget;
      files: UndoFileInstruction[];
    }>;
  };
}

// ============================================================================
// MCP Discovery Types
// ============================================================================

/**
 * A single MCP server entry discovered from a local config file.
 */
export interface LocalMcpServerEntry {
  id: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  transport?: McpTransport;
  headers?: Record<string, string>;
  /** Absolute path to the config file where this entry was discovered */
  path: string;
  /** Where this entry was discovered from */
  source: McpLocalSource;
}

/**
 * A single MCP server entry from the MCP registry (registry.modelcontextprotocol.io).
 */
export interface RegistryMcpEntry {
  /** Registry-assigned server identifier (qualified name, e.g. "agency.lona/trading") */
  id: string;
  name: string;
  description: string;
  /** npm package name (if available), used to build an install command */
  packageName?: string;
  /** Ready-to-paste install command (e.g. "npx -y @package/name") */
  installCommand?: string;
  /** Environment variables required by this server */
  envVars?: Array<{ name: string; description?: string }>;
  /** Whether this server is officially listed in the registry */
  verified?: boolean;
  /** ISO 8601 timestamp of when this server entry was last updated — used for "Recently Updated" sort */
  updatedAt?: string;
  // ── Remote transport (streamable-http / SSE servers) ──────────────────────
  /** Endpoint URL for remote servers (when no stdio package is available) */
  remoteUrl?: string;
  /** Transport protocol for remote servers */
  remoteTransport?: McpTransport;
  /** Required HTTP headers for remote servers (e.g. Authorization) */
  remoteHeaders?: Array<{
    name: string;
    description?: string;
    isRequired?: boolean;
    isSecret?: boolean;
  }>;
}

export interface ManagedMcpServerLocation {
  targetId: AnyTargetId;
  scope: SettingWriteScope;
  path: string;
}

export interface ManagedMcpServer {
  id: string;
  displayName: string;
  config: McpServerConfig;
  locations: ManagedMcpServerLocation[];
}

export interface RequestMcpRegistryServersMessage {
  type: typeof MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SERVERS;
}

export interface SaveMcpRegistryServerMessage {
  type: typeof MESSAGE_TYPES.SAVE_MCP_REGISTRY_SERVER;
  server: McpServerConfig;
  scope: SettingWriteScope;
  previousId?: string;
}

export interface DeleteMcpRegistryServerMessage {
  type: typeof MESSAGE_TYPES.DELETE_MCP_REGISTRY_SERVER;
  id: string;
  scope: SettingWriteScope;
}

export interface RequestMcpLocalScanMessage {
  type: typeof MESSAGE_TYPES.REQUEST_MCP_LOCAL_SCAN;
}

export interface RequestMcpRegistrySearchMessage {
  type: typeof MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SEARCH;
  requestId: number;
  query: string;
  cursor?: string;
  updatedSince?: string;
}

export interface ExportMcpToHarnessMessage {
  type: typeof MESSAGE_TYPES.EXPORT_MCP_TO_HARNESS;
  servers: McpServerConfig[];
  targetId: AnyTargetId;
  scope: SettingWriteScope;
}

export interface DeleteMcpFromHarnessMessage {
  type: typeof MESSAGE_TYPES.DELETE_MCP_FROM_HARNESS;
  ids: string[];
  targetId: AnyTargetId;
  scope: SettingWriteScope;
  filePath?: string;
}

export interface McpRegistryServersUpdateMessage {
  type: typeof MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE;
  servers: ManagedMcpServer[];
  /** One message per registry file that couldn't be read. */
  errors?: string[];
}

export interface McpLocalScanResultMessage {
  type: typeof MESSAGE_TYPES.MCP_LOCAL_SCAN_RESULT;
  servers: LocalMcpServerEntry[];
  error?: string;
  /**
   * Display path of each harness's user-scope MCP config file, resolved the
   * way the harness resolves it (an environment variable can move it).
   */
  userConfigPaths?: Partial<Record<AnyTargetId, string>>;
}

export interface McpRegistrySearchResultMessage {
  type: typeof MESSAGE_TYPES.MCP_REGISTRY_SEARCH_RESULT;
  requestId: number;
  servers: RegistryMcpEntry[];
  nextCursor?: string;
  error?: string;
}

/** One template listed in the community library's generated `index.json`. */
export interface CommunityTemplateEntry {
  /** The file's basename (such as `review-branch`); also the installed template's name. */
  id: string;
  name: string;
  description: string;
  author?: string;
  tags: string[];
  /** File name inside the library's `templates/` folder. */
  file: string;
}

/** Webview → Extension: list the community library. */
export interface RequestCommunityTemplateIndexMessage {
  type: typeof MESSAGE_TYPES.REQUEST_COMMUNITY_TEMPLATE_INDEX;
  /** Download the index again instead of answering from this session's copy. */
  refresh?: boolean;
}

/** Extension → Webview: the community library, or why it could not be read. */
export interface CommunityTemplateIndexResultMessage {
  type: typeof MESSAGE_TYPES.COMMUNITY_TEMPLATE_INDEX_RESULT;
  templates: CommunityTemplateEntry[];
  error?: string;
}

/** Webview → Extension: download, validate and install one community template. */
export interface InstallCommunityTemplateMessage {
  type: typeof MESSAGE_TYPES.INSTALL_COMMUNITY_TEMPLATE;
  id: string;
  scope: SettingWriteScope;
}

/** Extension → Webview: how a community template install ended. */
export interface CommunityTemplateInstallResultMessage {
  type: typeof MESSAGE_TYPES.COMMUNITY_TEMPLATE_INSTALL_RESULT;
  id: string;
  scope: SettingWriteScope;
  success: boolean;
  error?: string;
  /** The installed template's id (`custom:<scope>:<id>`), on success. */
  localTemplateId?: string;
}

/** Webview → Extension: delete an installed community template from one scope. */
export interface UninstallCommunityTemplateMessage {
  type: typeof MESSAGE_TYPES.UNINSTALL_COMMUNITY_TEMPLATE;
  id: string;
  scope: SettingWriteScope;
  /** Also clear the template's saved variable values, in both settings scopes. */
  clearSavedValues: boolean;
}

/** Extension → Webview: how a community template uninstall ended. */
export interface CommunityTemplateUninstallResultMessage {
  type: typeof MESSAGE_TYPES.COMMUNITY_TEMPLATE_UNINSTALL_RESULT;
  id: string;
  scope: SettingWriteScope;
  success: boolean;
  error?: string;
}

export interface RequestMcpConfigPreviewMessage {
  type: typeof MESSAGE_TYPES.REQUEST_MCP_CONFIG_PREVIEW;
  mcpServerName: string;
}

export interface McpConfigPreviewResultMessage {
  type: typeof MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT;
  mcpServerName: string;
  content: string;
  found: boolean;
}

// ============================================================================
// LANGUAGE SERVER MANAGER
// ============================================================================

export interface LocalLanguageServerEntry {
  id: string;
  definition: LanguageServerDefinition;
  source: string;
  path: string;
}

export interface ManagedLanguageServerDefinition {
  id: string;
  definition: LanguageServerDefinition;
  scope: SettingWriteScope;
}

export interface LanguageServerProbeResult {
  id: string;
  detected: boolean;
  resolvedPath?: string;
}

export interface RequestLspServersMessage {
  type: typeof MESSAGE_TYPES.REQUEST_LSP_SERVERS;
}

export interface CloseLspManagerMessage {
  type: typeof MESSAGE_TYPES.CLOSE_LSP_MANAGER;
}

export interface RequestLspLocalScanMessage {
  type: typeof MESSAGE_TYPES.REQUEST_LSP_LOCAL_SCAN;
}

export interface SaveLspDefinitionMessage {
  type: typeof MESSAGE_TYPES.SAVE_LSP_DEFINITION;
  id: string;
  definition: LanguageServerDefinition;
  scope: SettingWriteScope;
}

export interface ExportLspDefinitionMessage {
  type: typeof MESSAGE_TYPES.EXPORT_LSP_DEFINITION;
  id: string;
  targetId: LspExportTargetId;
  scope: SettingWriteScope;
}

export interface LspExportResultMessage {
  type: typeof MESSAGE_TYPES.LSP_EXPORT_RESULT;
  id: string;
  targetId: LspExportTargetId;
  scope: SettingWriteScope;
  success: boolean;
  error?: string;
}

export interface DeleteLspDefinitionMessage {
  type: typeof MESSAGE_TYPES.DELETE_LSP_DEFINITION;
  id: string;
  scope: SettingWriteScope;
}

export interface InstallLspServerMessage {
  type: typeof MESSAGE_TYPES.INSTALL_LSP_SERVER;
  id: string;
}

export interface RestartLspServerMessage {
  type: typeof MESSAGE_TYPES.RESTART_LSP_SERVER;
  id: string;
}

export interface LspServersUpdateMessage {
  type: typeof MESSAGE_TYPES.LSP_SERVERS_UPDATE;
  hostPlatform?: "win32" | "darwin" | "linux";
  definitions: ManagedLanguageServerDefinition[];
  catalog: readonly LanguageServerCatalogEntry[];
  probes: LanguageServerProbeResult[];
  statuses: LanguageServerStatusChange[];
  detectedLanguages?: string[];
  approvedWorkspaceDefinitionIds?: string[];
}

export interface LspLocalScanResultMessage {
  type: typeof MESSAGE_TYPES.LSP_LOCAL_SCAN_RESULT;
  servers: LocalLanguageServerEntry[];
  error?: string;
  /**
   * Display path of each user-scope LSP export target, resolved the way the
   * harness resolves it (an environment variable can move it).
   */
  userConfigPaths?: Partial<Record<LspExportTargetId, string>>;
}

export interface LspInstallProgressMessage {
  type: typeof MESSAGE_TYPES.LSP_INSTALL_PROGRESS;
  id: string;
  output?: string;
  complete?: boolean;
  error?: string;
  copyableCommand?: string;
}

// ============================================================================
// SECRET REGISTRY TYPES
// ============================================================================

/** Names of MCP servers and workflows that reference a secret name. */
export interface SecretRegistryUsage {
  mcpServers: string[];
  workflows: string[];
}

/** Safe-to-send secret metadata. This type intentionally has no value field. */
export interface SecretRegistryEntry {
  name: string;
  scope: SettingWriteScope;
  state: SecretRegistryState;
  description?: string;
  lastUpdated?: number;
  usedBy: SecretRegistryUsage;
}

/** Webview -> Extension: request names and metadata for one scope. */
export interface RequestSecretRegistryMessage {
  type: typeof MESSAGE_TYPES.REQUEST_SECRET_REGISTRY;
  scope: SettingWriteScope;
  /**
   * Names the caller already knows are actively granted (e.g. unsaved inline
   * `!NAME` references or a `secrets:` array in the open editor) that may not
   * yet be discoverable by scanning saved workflow files on disk. Included so
   * the registry can classify their real resolvable state instead of the
   * caller having to guess from a stale/incomplete list.
   */
  additionalKnownNames?: string[];
}

/** Webview -> Extension: write-only secret value submission. */
export interface SetSecretMessage {
  type: typeof MESSAGE_TYPES.SET_SECRET;
  name: string;
  scope: SettingWriteScope;
  value: string;
  description?: string;
}

/** Webview -> Extension: delete one managed secret. */
export interface DeleteSecretMessage {
  type: typeof MESSAGE_TYPES.DELETE_SECRET;
  name: string;
  scope: SettingWriteScope;
}

/** Extension -> Webview: safe registry listing; never contains a secret value. */
export interface SecretRegistryUpdateMessage {
  type: typeof MESSAGE_TYPES.SECRET_REGISTRY_UPDATE;
  scope: SettingWriteScope;
  secrets: SecretRegistryEntry[];
}

/** Extension -> Webview: write-only confirmation; intentionally no value/metadata echo. */
export interface SecretSetMessage {
  type: typeof MESSAGE_TYPES.SECRET_SET;
  name: string;
  scope: SettingWriteScope;
  state: Extract<SecretRegistryActionState, "set">;
}

/** Extension -> Webview: deletion confirmation; intentionally no value echo. */
export interface SecretDeletedMessage {
  type: typeof MESSAGE_TYPES.SECRET_DELETED;
  name: string;
  scope: SettingWriteScope;
  state: Extract<SecretRegistryActionState, "deleted">;
}

// ============================================================================
// BATCH APPROVAL INTERACTION PORT TYPES
// ============================================================================

/** One checklist row in a batch-approval request. */
export interface BatchApprovalItemPayload {
  value: string;
  label: string;
  detail?: string;
  checked: boolean;
}

/** Extension -> Webview: ask the connected client to approve/deny a batch of named items. */
export interface ShowBatchApprovalRequestMessage {
  type: typeof MESSAGE_TYPES.SHOW_BATCH_APPROVAL_REQUEST;
  request: {
    id: string;
    title: string;
    description: string;
    items: BatchApprovalItemPayload[];
  };
}

/**
 * Webview -> Extension: the user's decision for one batch-approval request.
 * `result: null` means the request was dismissed with no decision made (the
 * extension asks again later, same as a QuickPick Escape).
 */
export interface BatchApprovalResponseMessage {
  type: typeof MESSAGE_TYPES.BATCH_APPROVAL_RESPONSE;
  id: string;
  result: { approvedValues: string[]; deniedValues: string[] } | null;
}

/** Extension -> Webview: ask the connected client to choose one option. */
export interface ShowChoiceRequestMessage {
  type: typeof MESSAGE_TYPES.SHOW_CHOICE_REQUEST;
  request: {
    id: string;
    title: string;
    detail: string;
    choices: { value: string; label: string }[];
  };
}

/** Webview -> Extension: the selected option, or null when dismissed. */
export interface ChoiceResponseMessage {
  type: typeof MESSAGE_TYPES.CHOICE_RESPONSE;
  id: string;
  value: string | null;
}

export interface WorkflowExternalRootsApprovalRequiredMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_EXTERNAL_ROOTS_APPROVAL_REQUIRED;
  workflowId: string;
  pendingRoots: string[];
}

// ============================================================================
// HARNESS FILE MANAGER TYPES
// ============================================================================

/** A single location where an agent or skill file exists on disk */
export interface ManagedFileLocation {
  /** The target ID for this location (harness ID or special dir like "ctrlyoke", "agents", "vscode") */
  harnessId: AnyTargetId;
  /** Whether this copy lives in a workspace dir or a user-level (~/) dir */
  scope: SettingWriteScope;
  /** Absolute path to the file (agent) or directory (skill) on disk */
  path: string;
  /** Set on a ctrlyoke skill folder that was installed from a registry. */
  origin?: SkillOriginInfo;
}

/** Where an installed skill came from, read from its origin record. */
export interface SkillOriginInfo {
  /** Host of the registry it was found on, e.g. `skills.sh`. */
  registry: string;
  /** The publishing GitHub repository, `<owner>/<repo>`. */
  source: string;
  slug: string;
  /** The commit its files were downloaded from. */
  commitSha: string;
  skillMdPath: string;
  installedAt: string;
}

/** A discovered agent or skill, with all known on-disk locations */
export interface ManagedFile {
  /** Agent/skill name without extension or dir suffix */
  name: string;
  /** Formatted display name for the UI */
  displayName: string;
  type: "agent" | "skill";
  locations: ManagedFileLocation[];
  /** Immutable bundled source available for export when no editable copy exists. */
  builtInSourcePath?: string;
  /** Description parsed from the file's frontmatter, if present. */
  description?: string;
}

/** A target directory shown in the Agent/Skills manager UI */
export interface ManagedTargetDirectory {
  harnessId: AnyTargetId;
  scope: SettingWriteScope;
  path: string;
}

/** Webview → Extension: enumerate all agents or skills */
export interface RequestHarnessFilesMessage {
  type: typeof MESSAGE_TYPES.REQUEST_HARNESS_FILES;
  fileType: "agent" | "skill";
}

/** Extension → Webview: result of enumeration */
export interface HarnessFilesResultMessage {
  type: typeof MESSAGE_TYPES.HARNESS_FILES_RESULT;
  files: ManagedFile[];
  targetDirectories?: ManagedTargetDirectory[];
}

/** Webview → Extension: copy a file to a target dir */
export interface ExportToHarnessMessage {
  type: typeof MESSAGE_TYPES.EXPORT_TO_HARNESS;
  sourcePath: string;
  harnessId: AnyTargetId;
  fileType: "agent" | "skill";
  overwrite?: boolean;
  scope: SettingWriteScope;
}

/** Webview → Extension: copy a file into .ctrlyoke/agents or .ctrlyoke/skills */
export interface ImportToCtrlYokeMessage {
  type: typeof MESSAGE_TYPES.IMPORT_TO_CTRLYOKE;
  sourcePath: string;
  fileType: "agent" | "skill";
  overwrite?: boolean;
}

/** Webview → Extension: delete a file from a specific target dir */
export interface DeleteFromHarnessMessage {
  type: typeof MESSAGE_TYPES.DELETE_FROM_HARNESS;
  name: string;
  harnessId: AnyTargetId;
  fileType: "agent" | "skill";
  scope: SettingWriteScope;
}

/** Webview → Extension: copy all files to a single target dir */
export interface SyncAllToHarnessMessage {
  type: typeof MESSAGE_TYPES.SYNC_ALL_TO_HARNESS;
  /** List of { sourcePath, name } for each file to sync */
  files: Array<{ sourcePath: string; name: string }>;
  targetHarnessId: AnyTargetId;
  fileType: "agent" | "skill";
  scope: SettingWriteScope;
}

/** Webview → Extension: delete all discovered files from a specific target dir */
export interface DeleteAllFromHarnessMessage {
  type: typeof MESSAGE_TYPES.DELETE_ALL_FROM_HARNESS;
  harnessId: AnyTargetId;
  fileType: "agent" | "skill";
  scope: SettingWriteScope;
}

/** Extension → Webview: result of a file operation (export/import/delete/sync) */
export interface HarnessFileOpResultMessage {
  type: typeof MESSAGE_TYPES.HARNESS_FILE_OP_RESULT;
  success: boolean;
  error?: string;
  /** Updated file list after the operation (re-broadcast for convenience) */
  files?: ManagedFile[];
  targetDirectories?: ManagedTargetDirectory[];
}

/** Webview → Extension: open target directory in Explorer/Finder */
export interface OpenHarnessDirMessage {
  type: typeof MESSAGE_TYPES.OPEN_HARNESS_DIR;
  harnessId: AnyTargetId;
  fileType: "agent" | "skill";
  scope: SettingWriteScope;
}

/** Extension → Webview: result of an open-folder request */
export interface OpenHarnessDirResultMessage {
  type: typeof MESSAGE_TYPES.OPEN_HARNESS_DIR_RESULT;
  success: boolean;
  /** Browser fallback target when the host cannot reveal a directory in the OS. */
  path?: string;
  error?: string;
}

/** One skills.sh search result. All text is sanitized by the extension. */
export interface RegistrySkillEntry {
  /** `<owner>/<repo>/<slug>`, unique across skills.sh. */
  id: string;
  /** The publishing GitHub repository, `<owner>/<repo>`. */
  source: string;
  /** skills.sh's slug for the skill; also the folder name it installs as. */
  slug: string;
  name: string;
  /** Deduplicated install count reported by skills.sh. */
  installs: number;
}

/** One provider's skills.sh security audit of a skill. */
export interface RegistrySkillAudit {
  provider: string;
  /** Path segment of the provider's skills.sh audit page. */
  providerSlug: string;
  status: SkillAuditStatus;
  riskLevel?: string;
  summary?: string;
  auditedAt?: string;
}

/** The audits for one skill: `null` when skills.sh has not audited it yet. */
export interface RegistrySkillAuditResult {
  source: string;
  slug: string;
  audits: RegistrySkillAudit[] | null;
  error?: string;
}

/** Where a registry skill's files live on GitHub, pinned to one commit. */
export interface RegistrySkillLocation {
  source: string;
  slug: string;
  commitSha: string;
  /** Repository-relative folder holding SKILL.md (empty for a root skill). */
  folderPath: string;
  skillMdPath: string;
  /** The `name` from SKILL.md's frontmatter, sanitized. */
  name: string;
  description?: string;
}

/**
 * Webview → Extension: search skills.sh. An empty `query` asks for the top
 * skills snapshot bundled with ctrlyoke instead, which sends nothing.
 */
export interface RequestSkillsRegistrySearchMessage {
  type: typeof MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_SEARCH;
  requestId: number;
  query: string;
}

/** Extension → Webview: skills.sh search results. */
export interface SkillsRegistrySearchResultMessage {
  type: typeof MESSAGE_TYPES.SKILLS_REGISTRY_SEARCH_RESULT;
  requestId: number;
  skills: RegistrySkillEntry[];
  /** ISO date of the snapshot, set only when `skills` is the top skills list. */
  topSnapshotDate?: string;
  error?: string;
}

/** Webview → Extension: fetch the security audits of several skills. */
export interface RequestSkillsRegistryAuditsMessage {
  type: typeof MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_AUDITS;
  skills: Array<{ source: string; slug: string }>;
}

/** Extension → Webview: security audits, one result per requested skill. */
export interface SkillsRegistryAuditsResultMessage {
  type: typeof MESSAGE_TYPES.SKILLS_REGISTRY_AUDITS_RESULT;
  results: RegistrySkillAuditResult[];
}

/** Webview → Extension: find a skill's folder in its GitHub repository. */
export interface RequestRegistrySkillLocationMessage {
  type: typeof MESSAGE_TYPES.REQUEST_REGISTRY_SKILL_LOCATION;
  source: string;
  slug: string;
}

/** Extension → Webview: the resolved GitHub location, or why it failed. */
export interface RegistrySkillLocationResultMessage {
  type: typeof MESSAGE_TYPES.REGISTRY_SKILL_LOCATION_RESULT;
  source: string;
  slug: string;
  location?: RegistrySkillLocation;
  error?: string;
}

/** Webview → Extension: install the reviewed commit of a registry skill. */
export interface InstallRegistrySkillMessage {
  type: typeof MESSAGE_TYPES.INSTALL_REGISTRY_SKILL;
  location: RegistrySkillLocation;
  scope: SettingWriteScope;
  /**
   * Replace the scope's copy of this skill (an update). Only a copy installed
   * from the same `source`/`slug` may be replaced.
   */
  replace?: boolean;
}

/** Extension → Webview: outcome of a registry skill install. */
export interface RegistrySkillInstallResultMessage {
  type: typeof MESSAGE_TYPES.REGISTRY_SKILL_INSTALL_RESULT;
  source: string;
  slug: string;
  success: boolean;
  error?: string;
}

/** Webview → Extension: check every skills.sh skill installed in either scope for updates. */
export interface RequestSkillsRegistryUpdateCheckMessage {
  type: typeof MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_UPDATE_CHECK;
}

/** One installed skill's update check. */
export interface SkillUpdateCheckResult {
  /** The installed skill folder, as `ManagedFileLocation.path`. */
  path: string;
  scope: SettingWriteScope;
  source: string;
  slug: string;
  status: SkillUpdateStatus;
  /** The repository's current commit, when it was reached. */
  latestCommitSha?: string;
  /**
   * Files edited, added or removed locally since install, folder-relative.
   * An update replaces them.
   */
  localChanges: string[];
  error?: string;
}

/** Extension → Webview: update check results, one per installed skill. */
export interface SkillsRegistryUpdateCheckResultMessage {
  type: typeof MESSAGE_TYPES.SKILLS_REGISTRY_UPDATE_CHECK_RESULT;
  results: SkillUpdateCheckResult[];
}

/** Webview → Extension: validate the current unsaved ctrlyoke document. */
export interface ValidateWorkflowDocumentMessage {
  type: typeof MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT;
  text: string;
  kind: WorkflowFileKind;
  seq: number;
}

/** Extension → Webview: schema findings for one unsaved document version. */
export interface WorkflowDocumentDiagnosticsMessage {
  type: typeof MESSAGE_TYPES.WORKFLOW_DOCUMENT_DIAGNOSTICS;
  seq: number;
  issues: Array<{
    path: string;
    message: string;
    severity: WorkflowDocumentIssueSeverity;
    position?: { line: number; column: number };
  }>;
}

/**
 * Union type for all incoming messages from extension to webview
 */
export type IncomingMessage =
  | RunImportPreviewMessage
  | RunImportResultMessage
  | { type: typeof MESSAGE_TYPES.INIT; data: InitMessageData }
  | CoordinationScopeUpdatedMessage
  | OpenGlobalSettingsTabMessage
  | FileSelectedMessage
  | SessionRestoredMessage
  | ExecutionStartedMessage
  | ExecutionStateChangedMessage
  | ActiveStepIndicesChangedMessage
  | ProgressUpdateMessage
  | SearchIndexRebuildProgressMessage
  | WorkspaceSnapshotContentMessage
  | StepStatusChangedMessage
  | RetryAttemptChangedMessage
  | CliOutputMessage
  | SubWorkflowSettledMessage
  | CliStreamingChunkMessage
  | CliStreamingEventsMessage
  | HeadlessControlTargetMessage
  | HeadlessApprovalRequestMessage
  | ContextWindowUpdateMessage
  | FinalStepContextWindowUpdateMessage
  | StatusMessageMessage
  | UpdateFinalStepMessage
  | FinalStepStatusChangedMessage
  | FinalStepOutputMessage
  | FinalStepStreamingChunkMessage
  | FinalStepStreamingEventsMessage
  | { type: typeof MESSAGE_TYPES.EXECUTION_COMPLETED }
  | StepsExtendedMessage
  | StepColorUpdatedMessage
  | PromptDeletedMessage
  | ReorderPromptsConfirmedMessage
  | ModelOptionsUpdateMessage
  | HarnessStatusUpdateMessage
  | HarnessUsageUpdatedMessage
  | WorkspaceStatsUpdatedMessage
  | HarnessCapabilitySnapshotMessage
  | AgentsUpdateMessage
  | SkillsUpdateMessage
  | WorkflowPropertiesUpdateMessage
  | { type: typeof MESSAGE_TYPES.WORKFLOW_LOADED }
  | { type: typeof MESSAGE_TYPES.WORKFLOW_UNLOADED }
  | OpenNewWorkflowModalMessage
  | {
      type: typeof MESSAGE_TYPES.WORKFLOW_NAME_UPDATED;
      workflowName: string;
      workflowId?: string;
      /** See `ReorderPromptsConfirmedMessage.definitionRevision`. */
      definitionRevision?: number;
    }
  | RecentWorkflowsMessage
  | RecentWorkflowUpdatedMessage
  | RunSummariesLoadedMessage
  | ShownRunSummaryUpdatedMessage
  | { type: typeof MESSAGE_TYPES.TEMPLATE_INFO; template: any }
  | TemplateCatalogLoadedMessage
  | {
      type: typeof MESSAGE_TYPES.DEFAULT_TEMPLATE_SET;
      templateId: string;
      defaultTemplateId: string;
      defaultTemplateSource: TemplateVariableDefaultSource;
      scope: SettingWriteScope;
    }
  | TemplateVariableDefaultsSetMessage
  | { type: typeof MESSAGE_TYPES.WORKFLOW_CREATED; filePath: string }
  | EndConditionScriptCreatedMessage
  | EndConditionScriptCreationFailedMessage
  | HarnessDetectionRetryResultMessage
  | {
      type: typeof MESSAGE_TYPES.COMPLETIONS_RESPONSE;
      completions: any[];
      trigger: string;
    }
  | ScriptCompletionsResponseMessage
  | HarnessFlagCompletionsResponseMessage
  | PermissionCompletionsResponseMessage
  | BranchListResponseMessage
  | ExternalFileAccessResultMessage
  | WorktreeDirectoryListResponseMessage
  | {
      type: typeof MESSAGE_TYPES.CONTEXT_REFS_VALIDATION;
      results: Array<{
        id: string;
        exists: boolean;
        message?: string;
        /** CompletionItemKind, resolved live for #sym: refs so the dashboard chip can show the real symbol-kind icon. */
        symbolKind?: number;
      }>;
      seq?: number;
    }
  | WorkflowDocumentDiagnosticsMessage
  | {
      type: typeof MESSAGE_TYPES.ATTACHMENT_TOKEN_COUNTS_RESPONSE;
      /** Map from requested raw reference to token count */
      counts: Record<string, number>;
      /** Echo of the request's `sourceDefinitionPath`, which scopes relative refs. */
      sourceDefinitionPath?: string;
    }
  | SaveWorkflowDialogDataMessage
  | RunExportInfoMessage
  | RunExportedMessage
  | RunExportFailedMessage
  | SavePathCheckedMessage
  | WorkflowSavedMessage
  | WorkflowSaveFailedMessage
  | WorkflowSavedAsTemplateMessage
  | WorkflowVariantCreatedMessage
  | WorkflowVariantFailedMessage
  | WorkflowsListMessage
  | WorkflowAddedMessage
  | WorkflowDismissedMessage
  | WorkflowSummaryUpdatedMessage
  | ActiveWorkflowChangedMessage
  | ExecutionPreviewResultMessage
  | PromptEditorInsertMessage
  | FileRefValidationMessage
  | PromptFileCreatedMessage
  | GlobalSettingsUpdatedMessage
  | SearchHistoryResultsMessage
  | SearchHistoryPartialResultsMessage
  | SearchHistoryErrorMessage
  | OutputHistoryLoadedMessage
  | StepUndoDataUpdatedMessage
  | UndoPromptResultMessage
  | UndoRecordUpdatedMessage
  | SecretRegistryUpdateMessage
  | SecretSetMessage
  | SecretDeletedMessage
  | ShowBatchApprovalRequestMessage
  | ShowChoiceRequestMessage
  | WorkflowExternalRootsApprovalRequiredMessage
  | McpRegistryServersUpdateMessage
  | McpLocalScanResultMessage
  | McpRegistrySearchResultMessage
  | CommunityTemplateIndexResultMessage
  | CommunityTemplateInstallResultMessage
  | CommunityTemplateUninstallResultMessage
  | LspServersUpdateMessage
  | LspLocalScanResultMessage
  | LspInstallProgressMessage
  | LspExportResultMessage
  | GlobalSettingsLoadedMessage
  | WorktreeManagementStateMessage
  | WorktreeManagementActionResultMessage
  | DashboardHostActionResultMessage
  | WorkspaceWorktreeOwnershipMessage
  | GlobalSettingUpdatedMessage
  | LicenseMachinesUpdatedMessage
  | AboutInfoUpdatedMessage
  | UpdateCheckStatusMessage
  | UpdateCheckActionFailedMessage
  | LicenseSeatUsageUpdatedMessage
  | LicenseActionResultMessage
  | NotificationEventMessage
  | UserFeedbackMessage
  | DevStatusMessage
  | DevBuildStartedMessage
  | DevBuildOutputMessage
  | DevBuildCompletedMessage
  | DevRestartingMessage
  | DevCommandUnavailableMessage
  | UxSnapshotSavedMessage
  | CommitMessageGenerationUpdatedMessage
  | HarnessFilesResultMessage
  | HarnessFileOpResultMessage
  | OpenHarnessDirResultMessage
  | SkillsRegistrySearchResultMessage
  | SkillsRegistryAuditsResultMessage
  | RegistrySkillLocationResultMessage
  | RegistrySkillInstallResultMessage
  | SkillsRegistryUpdateCheckResultMessage
  | { type: typeof MESSAGE_TYPES.STARTUP_COMPLETE }
  | { type: typeof MESSAGE_TYPES.WORKSPACE_INIT_REQUIRED }
  | { type: typeof MESSAGE_TYPES.WORKSPACE_FOLDER_REQUIRED }
  | { type: typeof MESSAGE_TYPES.INITIALIZE_WORKSPACE }
  | {
      type: typeof MESSAGE_TYPES.OPEN_WORKSPACE_FOLDER;
      picker: WorkspaceFolderPicker;
    }
  | { type: typeof MESSAGE_TYPES.SHOW_LAYOUT_TIP }
  | { type: typeof MESSAGE_TYPES.LAYOUT_TIP_DISMISSED };
