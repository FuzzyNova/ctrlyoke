import { create } from "zustand";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import {
  HARNESS_IDS,
  HARNESS_STATUS_STRINGS,
  EXECUTION_MODES,
  type HarnessId,
  type HarnessStatusInfo,
  type PriorContext,
  type ExecutionMode,
  type ToolPermissionMode,
  type HeadlessApprovalPolicy,
  type ServerPortFallbackInfo,
  type LicenseAccessState,
  type LicenseActionResultMessage,
  type LicenseMachineSummary,
  type LicenseSeatUsage,
} from "../types/messages";
import {
  CLAUDE_CLI_MODELS as CLAUDE_CLI_MODEL_LIST,
  CODEX_CLI_MODELS as CODEX_CLI_MODEL_LIST,
  ANTIGRAVITY_CLI_MODELS as ANTIGRAVITY_CLI_MODEL_LIST,
  DEFAULT_MODELS,
  HARNESS_DISPLAY_ORDER,
  PERMISSION_MODES,
  HEADLESS_APPROVAL_POLICIES,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  COMPARE_SOURCES,
  TOAST_LEVEL_MODES,
  SETTING_SCOPES,
  PROMPT_PROPERTIES,
  WORKFLOW_PAYLOAD_PROPERTY_KEYS,
  type WorkflowReadOnlyPropertyKey,
  WORKTREE_MODE_SELECTIONS,
  type EditorFontSize,
  type SettingWriteScope,
  type StepColorMode,
  type ToastLevelMode,
  type PriorContextDetail,
  type RerunConfirmationMode,
  type SandboxMode,
  type SandboxRequest,
  type DefaultTrustedExternalRoots,
} from "@root/types/DashboardConstants";
import type {
  CommitMessageGenerationRecord,
  DevStatus,
  DiscoveredFileLocationInfo,
  ExternalFileRootsByScope,
  FullGlobalSettings,
  HostedServerRunningInfo,
  ServerRestartingMessage,
  WithheldWorkspaceSetting,
  InlineProjectionInheritedLayer,
  InlineProjectionSettingsDefaults,
  PreCondition,
  StepPresetLibrary,
  TerminalSettings,
  WorktreeManagementState,
} from "@root/types/WebviewMessageTypes";
import type {
  ConditionPreset,
  StepPreset,
  ConditionPresetReference,
  EndCondition,
  ErrorBehavior,
  UserHookConfig,
  WorktreeConfig,
  WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import { inheritsWorkflowHarnessScopedValues } from "@root/types/ExecutionPropertyResolver";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  cloneDefaultTerminalSettings,
  DEFAULT_COLLAPSED_TOOL_OUTPUT_LINE_COUNT,
  type HarnessColorSettings,
  type SpellingSettings,
  type UiAccessibilitySettings,
  type WorktreeDefaultConfig,
} from "@root/types/CtrlYokeSettings";
import type {
  WorkflowUsageGuard,
  WorktreeObjectConfig,
} from "@root/types/CtrlYokeTypes";
import { effectiveWorktreeObjectConfig } from "@root/utils/WorktreeConfigShape";
import {
  isWorktreePresetReference,
  resolveWorktreeConfig,
} from "@root/types/WorktreePresetResolver";
import { resolveDefaultWorktree } from "@root/types/SettingsDefaultWorktree";
import type { CapabilitiesModel } from "@root/types/CapabilitiesTypes";

/**
 * Model option for dropdowns: the same shape the host builds and writes to
 * capabilities.json, including the harness's `hidden` flag.
 */
export type ModelOption = CapabilitiesModel;

/**
 * Agent option for dropdowns
 */
export interface AgentOption extends DiscoveredFileLocationInfo {
  name: string;
  /** User-facing name from agent metadata, or a formatted filename fallback. */
  displayName?: string;
  path: string;
  description?: string;
}

/**
 * Skill option for multi-select dropdowns
 */
export interface SkillOption extends DiscoveredFileLocationInfo {
  name: string;
  path: string;
  description?: string;
}

/** Harness status information (shape owned by WebviewMessageTypes). */
export type HarnessStatus = HarnessStatusInfo;

export interface DevBuildState {
  isBuilding: boolean;
  script: "compile:extension" | "compile:webview" | "compile" | "test" | null;
  command: string | null;
  output: string;
  lastResult: {
    success: boolean;
    exitCode: number | null;
    signal?: string | null;
    durationMs: number;
    errorSummary?: string;
  } | null;
}

/**
 * Global settings (from VS Code settings, read-only in webview)
 */
export interface GlobalSettings {
  harness: HarnessId;
  model: string;
  harnessDefaultModels: Record<string, string>;
  harnessDefaultAdditionalArgs: Record<string, string>;
  /** Each harness's default reasoning effort; absent or null is None. */
  harnessDefaultReasoningEfforts: Record<string, string | null>;
  agent: string;
  skills: string[];
  secrets?: string[];
  executionMode: ExecutionMode;
  /** Raw global workflow step cap; -1 means unlimited. */
  maxSteps: number;
  /** Effective queue fan-out width, available before the settings drawer opens. */
  effectiveParallelGroupWidth: number;
  resumeSession: boolean;
  mcpServers: (string | object)[];
  hooks: UserHookConfig[];
  autoFocusOutputOnExecution: boolean;
  toolPermissions: {
    mode: ToolPermissionMode;
    allowedTools: string[];
    deniedTools: string[];
    headlessApprovals?: HeadlessApprovalPolicy;
    headlessApprovalTimeoutSec?: number;
  };
  sandbox: SandboxRequest;
  sandboxMode: SandboxMode;
  respectGitignore: boolean;
  autoExpandEditorWhenTyping: boolean;
  atomicContextReferences: boolean;
  outputVirtualizationRowThreshold: number;
  collapsedToolOutputLineCount: number;
  stepColorMode?: StepColorMode;
  harnessColors?: HarnessColorSettings;
  /** Mirrored `ui.accessibility`; read it through `selectUiAccessibility`. */
  accessibility?: UiAccessibilitySettings;
  /** Mirrored `spelling`; read it through `selectSpellingSettings`. */
  spelling?: SpellingSettings;
  confirmDeleteOperations: boolean;
  confirmResetOperations: boolean;
  confirmContinuationDiscardOperations: boolean;
  /** Mirrored `ui.confirmRerunOperations`. */
  confirmRerunOperations: RerunConfirmationMode;
  hideGitIgnoredFiles: boolean;
  wordWrap: boolean;
  /** Mirrored `ui.outputHiddenEventKinds`; read it through `useOutputEventKindFilter`. */
  outputHiddenEventKinds: HistoryEventKind[];
  /** Mirrored `ui.outputFontSize`. */
  outputFontSize: number;
  /** Mirrored `ui.editorFontSize`. */
  editorFontSize: EditorFontSize;
  isMultiRoot: boolean;
  priorContext: string;
  workspaceRoot: string;
  defaultErrorBehavior: ErrorBehavior | null;
  worktreePresets: WorktreePresets;
  defaultWorktreePresets: string[];
  defaultStepPresets: string[];
  conditionPresets: Record<string, ConditionPreset>;
  stepPresets: Record<string, StepPreset>;
  /**
   * The step preset library by scope for the Add step menu. The workspace map
   * is empty until the user trusts the workspace's sensitive settings.
   */
  stepPresetLibrary?: StepPresetLibrary;
  defaultConditions: string[];
  defaultEndCondition: EndCondition | null;
  defaultPreCondition: PreCondition | null;
  /**
   * The stored defaults, which may name a built-in or library preset.
   * `defaultEndCondition`/`defaultPreCondition` are the resolved conditions.
   * Absent means the same as the resolved value.
   */
  defaultEndConditionSetting?: EndCondition | ConditionPresetReference | null;
  defaultPreConditionSetting?: PreCondition | ConditionPresetReference | null;
  /** Mirrored `defaults.usageGuard`; null = off. */
  defaultUsageGuard: WorkflowUsageGuard | null;
  worktree?: WorktreeDefaultConfig;
  externalFileRootsByScope?: ExternalFileRootsByScope;
  /** Mirrored `defaults.trustedExternalRoots`; absent means `"all"`. */
  defaultTrustedExternalRoots?: DefaultTrustedExternalRoots;
  terminal?: TerminalSettings;
  /** Minimum severity for operational toast; mirrored from `notifications.toastLevel`. */
  toastLevel: ToastLevelMode;
  /** Per-leaf-path source map: "workspace" if a workspace file owns the setting, "user" if a user file does, absent if at default */
  settingSources: Record<string, string>;
}

/**
 * Workflow properties (from working file, can override global settings)
 */
export interface WorkflowProperties {
  usageGuard?: WorkflowUsageGuard | null;
  maxSteps?: number;
  harness?: string;
  model?: string;
  executionMode?: ExecutionMode;
  agent?: string | null;
  skills?: string[] | null;
  secrets?: string[] | null;
  vars?: Record<string, string>;
  resumeSession?: boolean;
  sessionId?: string | number; // UUID string or prompt number reference
  mcpServers?: (string | object)[] | null;
  hooks?: UserHookConfig[] | null;
  errorBehavior?: ErrorBehavior | null;
  // Both conditions use the canonical shapes. This one used to be an inline
  // copy and had drifted badly: it still carried the removed `returns` field
  // and knew nothing about the comparison set (`compareSource`, `operator`,
  // `expected`, `ignoreCase`, `shell`), so every one of those was untypeable
  // at the call sites that write them.
  endCondition?: EndCondition | ConditionPresetReference | null;
  preCondition?: PreCondition | ConditionPresetReference | null;
  /** The workflow’s own condition presets, including in inline projections. */
  conditions?: Record<string, ConditionPreset>;
  priorContext?: PriorContext;
  priorContextDetail?: PriorContextDetail;
  additionalArgs?: string | null;
  toolPermissions?: {
    mode?: ToolPermissionMode;
    allowedTools?: string[];
    deniedTools?: string[];
    headlessApprovals?: HeadlessApprovalPolicy;
    headlessApprovalTimeoutSec?: number;
  } | null;
  sandbox?: SandboxRequest;
  sandboxMode?: SandboxMode;
  reasoningEffort?: string | null;
  worktree?: WorktreeConfig;
  worktreePresets?: WorktreePresets;
  /** The workflow's own step presets (written through `SET_WORKFLOW_STEP_PRESET`, not the generic editors; see `WORKFLOW_READ_ONLY_PROPERTY_KEYS`). */
  stepPresets?: Record<string, StepPreset>;
  trustedExternalRoots?: string[] | null;
}

/**
 * The workflow properties the Properties panel edits, reset and undoes: every
 * one except the read-only carried keys (`WORKFLOW_READ_ONLY_PROPERTY_KEYS`).
 */
export type EditableWorkflowProperties = Omit<
  WorkflowProperties,
  WorkflowReadOnlyPropertyKey
>;

/**
 * Settings state - Harness/model configuration and global settings
 */
interface SettingsState {
  // Model options per harness (populated from ModelRegistry)
  modelOptions: Record<HarnessId, ModelOption[]>;

  // Available agents (from workspace discovery)
  availableAgents: AgentOption[];

  // Available skills (from workspace and user discovery)
  availableSkills: SkillOption[];

  // Harness status (checking/available/unavailable)
  harnessStatus: Record<HarnessId, HarnessStatus>;

  // Global settings (from VS Code)
  globalSettings: GlobalSettings;

  // Workflow-level properties (can override global settings)
  workflowProperties: WorkflowProperties;

  /**
   * Inside an inline projection only: what its root inherits from its
   * ancestors (design §3), the middle layer every `getEffective*` resolver
   * reads between `workflowProperties` and `globalSettings`. Null outside a
   * projection, where resolution is workflow → settings as before.
   */
  inheritedWorkflowProperties: InlineProjectionInheritedLayer | null;

  /**
   * Inside an inline projection only: the catalog its root `worktree: { use }`
   * resolves against (the containing workflow's, or a file child's own).
   * Undefined when that workflow declares none, and outside a projection.
   * Cleared together with `inheritedWorkflowProperties`.
   */
  containingWorktreePresets: WorktreePresets | undefined;

  /**
   * Inside a started run tree's projection or run-mode frame only: what the
   * child runs with for a key nothing sets, from the run's settings snapshot.
   * The effective-value getters read it before `globalSettings`. Null
   * everywhere else, where they fall back to the live global settings.
   */
  inheritedSettingsDefaults: InlineProjectionSettingsDefaults | null;

  // Whether workflow is loaded (enables settings panel)
  workflowLoaded: boolean;
  workflowExternalRootsApprovalRequired: boolean;

  // Full global settings (from configService, loaded on demand)
  fullGlobalSettings: FullGlobalSettings | null;
  globalSettingsReadOnly: boolean;
  withheldWorkspaceSettings: WithheldWorkspaceSetting[];

  // Server running state (toggled by ENABLE_SERVER / DISABLE_SERVER)
  serverRunning: boolean;

  // Pro entitlement and remote-access trial state from the extension host
  licenseAccess: LicenseAccessState;

  // Client-scoped license-management replies consumed by the License tab.
  licenseMachines: LicenseMachineSummary[];
  licenseSeatUsage: LicenseSeatUsage | null;
  licenseActionResult: Omit<LicenseActionResultMessage, "type"> | null;

  // Server URL (set when server starts, cleared when stopped)
  serverUrl: string | null;

  // Available LAN IPs when binding to 0.0.0.0 (empty when binding to localhost)
  availableIps: string[];

  /** Whether the running server listens on all IPv4 interfaces. */
  serverBoundToAllInterfaces: boolean;

  // The IP currently selected for display in the URL/QR code (null = use serverUrl as-is)
  selectedDisplayIp: string | null;

  // Set when the last server start couldn't bind the configured server.port
  // (EADDRINUSE) and fell back to an OS-assigned port instead. Cleared on
  // SERVER_STOPPED or once a start succeeds on the configured port.
  portFallback: ServerPortFallbackInfo | null;

  // What the running server started with, and on which host. Saved settings
  // that differ take effect at the next restart.
  serverRunningInfo: HostedServerRunningInfo | null;
  // False only for a browser on another device, which a change to the
  // server's address can lock out. The VS Code panel is always local.
  clientIsLocal: boolean;
  // Set when the server announced a restart to this browser; cleared by the
  // SERVER_STARTED it sends once this browser reconnects.
  serverRestart: Omit<ServerRestartingMessage, "type"> | null;
  /** New hosted server version waiting for the user to reload around edits. */
  serverUpdateVersion: string | null;

  // Last generated self-signed cert metadata (generatedAt/expiresAt are ISO strings)
  lastCertGenerated: {
    generatedAt: string;
    expiresAt: string;
    sans: string[];
  } | null;

  // Incremented each time a cert is actually generated — drives the flash without triggering on settings load
  certFlashCount: number;

  // Timestamp (ms) of the last server token regeneration — persists until server restarts
  lastTokenRegenerated: number | null;

  // Incremented each time the token is regenerated — drives the flash without triggering on remount
  tokenFlashCount: number;

  // Whether the last completed cert-download round trip (VS Code panel's
  // native Save dialog flow) actually wrote a file — false if the user
  // cancelled the dialog or the write failed.
  lastCertDownloadSaved: boolean;

  // Incremented each time a cert-download round trip finishes (saved or
  // cancelled) — drives the download button's pending-clear.
  certDownloadFlashCount: number;

  // Developer dashboard controls (dev builds only)
  dev: DevStatus | null;
  devBuild: DevBuildState;
  lastCommitMessageGeneration: CommitMessageGenerationRecord | null;
  worktreeManagement: WorktreeManagementState | null;

  // Round-trip results for worktree management actions/sync/refresh requests,
  // keyed by the requestId the webview generated when it sent the request.
  // Consumers clear their own entry once they've displayed it.
  worktreeActionResults: Record<string, { success: boolean; message: string }>;
}

/**
 * Settings actions
 */
interface SettingsActions {
  // Model options
  setModelOptions: (options: Record<string, ModelOption[]>) => void;
  getModelsForHarness: (harness: HarnessId) => ModelOption[];

  // Agents
  setAvailableAgents: (agents: AgentOption[]) => void;

  // Skills
  setAvailableSkills: (skills: SkillOption[]) => void;
  getEffectiveSkills: () => string[];
  getEffectiveSecrets: () => string[];

  // Harness status
  setHarnessStatus: (harness: HarnessId, status: HarnessStatus) => void;
  setAllHarnessStatuses: (statuses: Record<string, HarnessStatus>) => void;
  isHarnessAvailable: (harness: HarnessId) => boolean;

  // Global settings
  setGlobalSettings: (settings: GlobalSettings) => void;
  updateGlobalSetting: <K extends keyof GlobalSettings>(
    key: K,
    value: GlobalSettings[K]
  ) => void;

  // Workflow properties
  setWorkflowProperties: (properties: WorkflowProperties) => void;
  /** `containingPresets` replaces the containing catalog; omit it to clear. */
  setInheritedWorkflowProperties: (
    layer: InlineProjectionInheritedLayer | null,
    containingPresets?: WorktreePresets
  ) => void;
  /** Cleared with the inherited layer (`setInheritedWorkflowProperties(null)`). */
  setInheritedSettingsDefaults: (
    defaults: InlineProjectionSettingsDefaults | null
  ) => void;
  updateWorkflowProperty: <K extends keyof WorkflowProperties>(
    key: K,
    value: WorkflowProperties[K]
  ) => void;
  clearWorkflowProperties: () => void;

  // Workflow loaded state
  setWorkflowLoaded: (loaded: boolean) => void;
  setWorkflowExternalRootsApprovalRequired: (required: boolean) => void;

  // Full global settings
  setFullGlobalSettings: (settings: FullGlobalSettings) => void;
  setWithheldWorkspaceSettings: (settings: WithheldWorkspaceSetting[]) => void;
  setGlobalSettingsReadOnly: (readOnly: boolean) => void;

  // Server running state
  setServerRunning: (running: boolean) => void;

  // Pro entitlement and remote-access trial state
  setLicenseAccess: (access: LicenseAccessState) => void;
  setLicenseMachines: (machines: LicenseMachineSummary[]) => void;
  setLicenseSeatUsage: (usage: LicenseSeatUsage) => void;
  setLicenseActionResult: (
    result: Omit<LicenseActionResultMessage, "type">
  ) => void;
  clearLicenseActionResult: () => void;

  // Server URL
  setServerUrl: (url: string | null) => void;

  // Available IPs + selected display IP
  setAvailableIps: (ips: string[]) => void;
  setServerBoundToAllInterfaces: (value: boolean) => void;
  setSelectedDisplayIp: (ip: string | null) => void;

  // Port-fallback warning (null clears it)
  setPortFallback: (info: ServerPortFallbackInfo | null) => void;
  setServerRunningInfo: (info: HostedServerRunningInfo | null) => void;
  setClientIsLocal: (isLocal: boolean) => void;
  setServerRestart: (
    restart: Omit<ServerRestartingMessage, "type"> | null
  ) => void;
  setServerUpdateVersion: (version: string | null) => void;

  // Cert / token feedback signals
  setLastCertGenerated: (
    info: { generatedAt: string; expiresAt: string; sans: string[] } | null
  ) => void;
  bumpCertFlashCount: () => void;
  setLastTokenRegenerated: (timestamp: number | null) => void;
  bumpTokenFlashCount: () => void;
  setLastCertDownloadSaved: (saved: boolean) => void;
  bumpCertDownloadFlashCount: () => void;

  // Developer dashboard
  setDevStatus: (dev: DevStatus | null) => void;
  startDevBuild: (
    script: "compile:extension" | "compile:webview" | "compile" | "test",
    command: string
  ) => void;
  appendDevBuildOutput: (stream: "stdout" | "stderr", chunk: string) => void;
  completeDevBuild: (result: DevBuildState["lastResult"]) => void;
  clearDevBuildOutput: () => void;

  // Commit message generation
  setLastCommitMessageGeneration: (
    record: CommitMessageGenerationRecord | null
  ) => void;
  setWorktreeManagement: (state: WorktreeManagementState | null) => void;
  setWorktreeActionResult: (
    requestId: string,
    result: { success: boolean; message: string }
  ) => void;
  clearWorktreeActionResult: (requestId: string) => void;

  // Effective value resolution (workflow > global)
  getEffectiveHarness: () => HarnessId;
  /**
   * The model a step inherits. Pass the step's harness to apply the
   * harness-scoped rule: a step on another harness than the workflow's gets
   * that harness's settings default, not the workflow model.
   */
  getEffectiveModel: (stepHarness?: HarnessId) => string;
  getEffectiveExecutionMode: () => ExecutionMode;
  /**
   * The reasoning effort a workflow, or a step on `harness` that sets none,
   * runs at. Harness-scoped like the model: the workflow's own value (or what
   * an inline projection inherits) applies only on the workflow's harness;
   * otherwise that harness's `defaults.reasoningEfforts` entry. `harness`
   * defaults to the workflow's. Never undefined: `null` is None.
   */
  getEffectiveReasoningEffort: (harness?: string) => string | null;
  /**
   * Inside an inline projection an omitted `worktree` is not the settings
   * default: the child runs in its parent's checkout, reported as
   * `WORKTREE_MODE_SELECTIONS.INHERIT`.
   */
  getEffectiveWorktree: () =>
    WorktreeObjectConfig | false | typeof WORKTREE_MODE_SELECTIONS.INHERIT;
  /**
   * The worktree as the editor shows it: `value` is the authored `worktree`
   * unchanged (a `{ use }` reference stays one; undefined selects Inherit) and
   * `effective` is what it resolves to. A dangling reference has no effective
   * worktree (`undefined`), never the plain checkout. The one place a
   * reference is resolved for display.
   */
  getEffectiveWorktreeSelection: () => EffectiveWorktreeSelection;
  /**
   * The workflow's trusted external roots. Inside an inline projection this is
   * always the parent's set (I2), whatever the projection's own root says;
   * undefined means the settings-level roots apply.
   */
  getEffectiveTrustedExternalRoots: () => string[] | null | undefined;
  getEffectiveAgent: () => string;
  getEffectiveResumeSession: () => boolean;
  getEffectiveMcpServers: () => (string | object)[] | null;
  getEffectiveHooks: () => UserHookConfig[] | null;
  getEffectivePriorContext: () => PriorContext;
  /**
   * The workflow's step cap: its own `maxSteps` (or what an inline projection
   * inherits), else `queue.maxSteps`. `-1` is unlimited; a `{{name}}`
   * placeholder comes back unchanged.
   */
  getEffectiveMaxSteps: () => number;
  /** The additional args a step inherits; harness-scoped like `getEffectiveModel`. */
  getEffectiveAdditionalArgs: (stepHarness?: HarnessId) => string;
  getEffectiveToolPermissions: () => WorkflowProperties["toolPermissions"];

  // Reset
  resetSettings: () => void;
}

// Model lists imported from DashboardConstants (single source of truth)
const CLAUDE_CLI_MODELS: ModelOption[] = [...CLAUDE_CLI_MODEL_LIST];
const CODEX_CLI_MODELS: ModelOption[] = [...CODEX_CLI_MODEL_LIST];
const ANTIGRAVITY_CLI_MODELS: ModelOption[] = [...ANTIGRAVITY_CLI_MODEL_LIST];

// Placeholder until the host sends the effective (possibly auto-detected)
// default harness.
const initialGlobalSettings: GlobalSettings = {
  harness: HARNESS_DISPLAY_ORDER[0],
  model: DEFAULT_MODELS[HARNESS_DISPLAY_ORDER[0]],
  harnessDefaultModels: {},
  harnessDefaultAdditionalArgs: {},
  harnessDefaultReasoningEfforts: {},
  agent: "",
  skills: [],
  secrets: [],
  executionMode: EXECUTION_MODES.INTERACTIVE,
  maxSteps: CTRLYOKE_SETTINGS_DEFAULTS.queue.maxSteps,
  effectiveParallelGroupWidth:
    CTRLYOKE_SETTINGS_DEFAULTS.queue.maxParallelSteps,
  resumeSession: CTRLYOKE_SETTINGS_DEFAULTS.defaults.resumeSession,
  mcpServers: [],
  hooks: [],
  autoFocusOutputOnExecution: true,
  toolPermissions: {
    mode: PERMISSION_MODES.ALLOW_ALL,
    allowedTools: [],
    deniedTools: [],
    headlessApprovals:
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions?.headlessApprovals ??
      HEADLESS_APPROVAL_POLICIES.DENY,
    headlessApprovalTimeoutSec:
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions
        ?.headlessApprovalTimeoutSec ?? HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  },
  sandbox: CTRLYOKE_SETTINGS_DEFAULTS.defaults.sandbox,
  sandboxMode: CTRLYOKE_SETTINGS_DEFAULTS.defaults.sandboxMode,
  respectGitignore: true,
  autoExpandEditorWhenTyping: true,
  atomicContextReferences: false,
  outputVirtualizationRowThreshold: 200,
  collapsedToolOutputLineCount: DEFAULT_COLLAPSED_TOOL_OUTPUT_LINE_COUNT,
  stepColorMode: CTRLYOKE_SETTINGS_DEFAULTS.ui.stepColorMode,
  harnessColors: CTRLYOKE_SETTINGS_DEFAULTS.ui.harnessColors,
  confirmDeleteOperations: true,
  confirmResetOperations: true,
  confirmContinuationDiscardOperations: true,
  confirmRerunOperations: CTRLYOKE_SETTINGS_DEFAULTS.ui.confirmRerunOperations,
  hideGitIgnoredFiles: false,
  wordWrap: CTRLYOKE_SETTINGS_DEFAULTS.ui.wordWrap,
  outputHiddenEventKinds: CTRLYOKE_SETTINGS_DEFAULTS.ui.outputHiddenEventKinds,
  outputFontSize: CTRLYOKE_SETTINGS_DEFAULTS.ui.outputFontSize,
  editorFontSize: CTRLYOKE_SETTINGS_DEFAULTS.ui.editorFontSize,
  isMultiRoot: false,
  priorContext: "none",
  workspaceRoot: "",
  defaultErrorBehavior: null,
  worktreePresets: {},
  defaultWorktreePresets: [],
  defaultStepPresets: [],
  conditionPresets: {},
  stepPresets: {},
  stepPresetLibrary: { user: {}, workspace: {} },
  defaultConditions: [],
  defaultEndCondition: null,
  defaultEndConditionSetting: null,
  defaultPreConditionSetting: null,
  defaultPreCondition: null,
  defaultUsageGuard: null,
  worktree: false,
  terminal: cloneDefaultTerminalSettings(),
  toastLevel: TOAST_LEVEL_MODES.ALL,
  settingSources: {},
};

const initialHarnessStatus: Record<HarnessId, HarnessStatus> = {
  [HARNESS_IDS.COPILOT_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
  [HARNESS_IDS.CLAUDE_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
  [HARNESS_IDS.CODEX_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
  [HARNESS_IDS.OPENCODE_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
  [HARNESS_IDS.QWEN_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
  [HARNESS_IDS.ANTIGRAVITY_CLI]: {
    available: false,
    status: HARNESS_STATUS_STRINGS.CHECKING,
  },
};

const initialState: SettingsState = {
  modelOptions: {
    [HARNESS_IDS.COPILOT_CLI]: [],
    [HARNESS_IDS.CLAUDE_CLI]: CLAUDE_CLI_MODELS,
    [HARNESS_IDS.CODEX_CLI]: CODEX_CLI_MODELS,
    [HARNESS_IDS.OPENCODE_CLI]: [],
    [HARNESS_IDS.QWEN_CLI]: [],
    [HARNESS_IDS.ANTIGRAVITY_CLI]: ANTIGRAVITY_CLI_MODELS,
  },
  availableAgents: [],
  availableSkills: [],
  harnessStatus: initialHarnessStatus,
  globalSettings: initialGlobalSettings,
  workflowProperties: {},
  inheritedWorkflowProperties: null,
  containingWorktreePresets: undefined,
  inheritedSettingsDefaults: null,
  workflowLoaded: false,
  workflowExternalRootsApprovalRequired: false,
  fullGlobalSettings: null,
  globalSettingsReadOnly: false,
  withheldWorkspaceSettings: [],
  serverRunning: false,
  licenseAccess: { isPro: false, hasRemoteAccess: false, trialEndsAt: null },
  licenseMachines: [],
  licenseSeatUsage: null,
  licenseActionResult: null,
  serverUrl: null,
  availableIps: [],
  serverBoundToAllInterfaces: false,
  selectedDisplayIp: null,
  portFallback: null,
  serverRunningInfo: null,
  clientIsLocal: true,
  serverRestart: null,
  serverUpdateVersion: null,
  lastCertGenerated: null,
  certFlashCount: 0,
  lastTokenRegenerated: null,
  tokenFlashCount: 0,
  lastCertDownloadSaved: false,
  certDownloadFlashCount: 0,
  dev: null,
  devBuild: {
    isBuilding: false,
    script: null,
    command: null,
    output: "",
    lastResult: null,
  },
  lastCommitMessageGeneration: null,
  worktreeManagement: null,
  worktreeActionResults: {},
};

/** What {@link SettingsActions.getEffectiveWorktreeSelection} returns. */
export interface EffectiveWorktreeSelection {
  /**
   * What the editor shows: the authored `worktree` (a reference stays one),
   * the effective one when the workflow sets none, or undefined for Inherit.
   */
  value: WorktreeConfig | undefined;
  effective:
    | WorktreeObjectConfig
    | false
    | typeof WORKTREE_MODE_SELECTIONS.INHERIT
    | undefined;
  /** The catalog a reference in `value` resolves against. */
  presets: Readonly<WorktreePresets>;
}

/**
 * The catalog the workflow's own root `worktree: { use }` resolves against:
 * its own `worktreePresets`, or inside an inline projection the containing
 * workflow's (decision 4 of the worktree presets plan).
 */
export function worktreeReferenceCatalog(
  state: Pick<
    SettingsState,
    | "workflowProperties"
    | "inheritedWorkflowProperties"
    | "containingWorktreePresets"
  >
): Readonly<WorktreePresets> {
  return (
    (state.inheritedWorkflowProperties
      ? state.containingWorktreePresets
      : state.workflowProperties.worktreePresets) ?? {}
  );
}

/**
 * The settings `defaults.worktree` with a preset reference resolved against the
 * settings library and built-ins (decision 13). A reference naming no preset
 * stays a reference: nothing applies, and a run would refuse it.
 */
export function resolvedGlobalWorktree(
  globalSettings: Pick<GlobalSettings, "worktree" | "worktreePresets">
): WorktreeConfig | undefined {
  return resolveDefaultWorktree(
    globalSettings.worktree,
    globalSettings.worktreePresets
  ).value;
}

/**
 * The worktree the properties panel and header show, resolving a preset
 * reference once (see {@link SettingsActions.getEffectiveWorktreeSelection}).
 */
export function effectiveWorktreeSelection(
  state: Pick<
    SettingsState,
    | "workflowProperties"
    | "inheritedWorkflowProperties"
    | "containingWorktreePresets"
    | "globalSettings"
  >
): EffectiveWorktreeSelection {
  const presets = worktreeReferenceCatalog(state);
  const value = state.workflowProperties.worktree;
  // Never inherited and never the settings default inside a projection: an
  // omitted worktree runs in the parent's execution checkout.
  if (state.inheritedWorkflowProperties && value === undefined) {
    return { value, effective: WORKTREE_MODE_SELECTIONS.INHERIT, presets };
  }
  if (isWorktreePresetReference(value)) {
    const resolution = resolveWorktreeConfig(value, presets);
    return {
      value,
      effective: resolution.resolved
        ? effectiveWorktreeObjectConfig(resolution.value, undefined)
        : undefined,
      presets,
    };
  }
  // A settings default that names a preset resolves against the settings
  // library and built-ins; a dangling one leaves no effective worktree.
  const globalWorktree = resolvedGlobalWorktree(state.globalSettings);
  if (
    value === undefined &&
    isWorktreePresetReference(state.globalSettings.worktree)
  ) {
    // The editor keeps showing Inherit (named for the preset); a dangling
    // default has no effective worktree.
    return {
      value,
      effective: isWorktreePresetReference(globalWorktree)
        ? undefined
        : effectiveWorktreeObjectConfig(undefined, globalWorktree),
      presets,
    };
  }
  // Otherwise the root shows the effective worktree, the settings default
  // when it sets none.
  const effective = effectiveWorktreeObjectConfig(value, globalWorktree);
  return { value: value === undefined ? effective : value, effective, presets };
}

/**
 * The workflow properties as the effective-value resolvers read them: the
 * workflow's own values, with an inline projection's inherited layer filling
 * every key the projection leaves undefined. Outside a projection this is
 * `workflowProperties` itself. `trustedExternalRoots` is never filled here
 * (see `getEffectiveTrustedExternalRoots`), and the layer never carries
 * `worktree`.
 */
export function layeredWorkflowProperties(
  state: Pick<
    SettingsState,
    "workflowProperties" | "inheritedWorkflowProperties"
  >
): WorkflowProperties {
  const { workflowProperties, inheritedWorkflowProperties } = state;
  if (!inheritedWorkflowProperties) return workflowProperties;
  const layered: Record<string, unknown> = { ...workflowProperties };
  for (const [key, inherited] of Object.entries(inheritedWorkflowProperties)) {
    if (key === PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS || !inherited)
      continue;
    if (layered[key] === undefined) layered[key] = inherited.value;
  }
  return layered as WorkflowProperties;
}

function snapshotDefaults(
  state: Pick<SettingsState, "inheritedSettingsDefaults">
): InlineProjectionSettingsDefaults | null {
  return state.inheritedSettingsDefaults;
}

/**
 * The run's snapshot default for a workflow key, or undefined when the view
 * has none (a draft, a tree not yet started, a top-level run), which sends
 * the caller on to the live global settings as before.
 */
function snapshotDefault<T>(
  state: Pick<SettingsState, "inheritedSettingsDefaults">,
  key: string
): T | undefined {
  return state.inheritedSettingsDefaults?.values[key] as T | undefined;
}

/**
 * The full workflow-property record from a message's (possibly partial)
 * properties: every shared key present, so a property the extension persisted
 * cannot be dropped on the way into the stores.
 */
export function normalizeWorkflowProperties(
  workflowProperties?: Partial<WorkflowProperties>
): WorkflowProperties {
  return Object.fromEntries(
    WORKFLOW_PAYLOAD_PROPERTY_KEYS.map((key) => [
      key,
      workflowProperties?.[key],
    ])
  ) as WorkflowProperties;
}

export const useSettingsStore = create<SettingsState & SettingsActions>(
  (set, get) => ({
    ...initialState,

    // ============================================================================
    // MODEL OPTIONS
    // ============================================================================

    setModelOptions: (options) =>
      set((state) => ({
        modelOptions: {
          ...state.modelOptions,
          ...options,
        } as Record<HarnessId, ModelOption[]>,
      })),

    getModelsForHarness: (harness) => {
      const { modelOptions } = get();
      return modelOptions[harness] ?? [];
    },

    // ============================================================================
    // AGENTS
    // ============================================================================

    setAvailableAgents: (agents) => set({ availableAgents: agents }),

    // ============================================================================
    // SKILLS
    // ============================================================================

    setAvailableSkills: (skills) => set({ availableSkills: skills }),

    getEffectiveSkills: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return workflowProperties.skills === undefined
        ? (globalSettings.skills ?? [])
        : (workflowProperties.skills ?? []);
    },

    getEffectiveSecrets: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return workflowProperties.secrets === undefined
        ? (globalSettings.secrets ?? [])
        : (workflowProperties.secrets ?? []);
    },

    // ============================================================================
    // HARNESS STATUS
    // ============================================================================

    setHarnessStatus: (harness, status) =>
      set((state) => ({
        harnessStatus: {
          ...state.harnessStatus,
          [harness]: status,
        },
      })),

    setAllHarnessStatuses: (statuses) =>
      set((state) => ({
        harnessStatus: {
          ...state.harnessStatus,
          ...statuses,
        } as Record<HarnessId, HarnessStatus>,
      })),

    isHarnessAvailable: (harness) => {
      const { harnessStatus: harnessStatus } = get();
      return harnessStatus[harness]?.available ?? false;
    },

    // ============================================================================
    // GLOBAL SETTINGS
    // ============================================================================

    setGlobalSettings: (settings) => set({ globalSettings: settings }),

    updateGlobalSetting: (key, value) =>
      set((state) => ({
        globalSettings: { ...state.globalSettings, [key]: value },
      })),

    // ============================================================================
    // WORKFLOW PROPERTIES
    // ============================================================================

    setWorkflowProperties: (properties) =>
      set({ workflowProperties: properties }),

    setInheritedWorkflowProperties: (layer, containingPresets) =>
      set({
        inheritedWorkflowProperties: layer,
        containingWorktreePresets: layer ? containingPresets : undefined,
        ...(layer ? {} : { inheritedSettingsDefaults: null }),
      }),

    setInheritedSettingsDefaults: (defaults) =>
      set({ inheritedSettingsDefaults: defaults }),

    updateWorkflowProperty: (key, value) =>
      set((state) => ({
        workflowProperties: { ...state.workflowProperties, [key]: value },
      })),

    clearWorkflowProperties: () => set({ workflowProperties: {} }),

    // ============================================================================
    // WORKFLOW LOADED STATE
    // ============================================================================

    setWorkflowLoaded: (loaded) => set({ workflowLoaded: loaded }),

    setWorkflowExternalRootsApprovalRequired: (required) =>
      set({ workflowExternalRootsApprovalRequired: required }),

    setFullGlobalSettings: (settings) => set({ fullGlobalSettings: settings }),
    setWithheldWorkspaceSettings: (settings) =>
      set({ withheldWorkspaceSettings: settings }),
    setGlobalSettingsReadOnly: (globalSettingsReadOnly) =>
      set({ globalSettingsReadOnly }),

    setServerRunning: (running) => set({ serverRunning: running }),

    setLicenseAccess: (access) =>
      set((state) => ({
        licenseAccess: access,
        fullGlobalSettings: state.fullGlobalSettings
          ? { ...state.fullGlobalSettings, licenseAccess: access }
          : state.fullGlobalSettings,
      })),

    setLicenseMachines: (machines) => set({ licenseMachines: machines }),
    setLicenseSeatUsage: (usage) => set({ licenseSeatUsage: usage }),
    setLicenseActionResult: (result) => set({ licenseActionResult: result }),
    clearLicenseActionResult: () => set({ licenseActionResult: null }),

    setServerUrl: (url) => set({ serverUrl: url }),

    setAvailableIps: (ips) => set({ availableIps: ips }),
    setServerBoundToAllInterfaces: (value) =>
      set({ serverBoundToAllInterfaces: value }),

    setSelectedDisplayIp: (ip) => set({ selectedDisplayIp: ip }),

    setPortFallback: (info) => set({ portFallback: info }),
    setServerRunningInfo: (info) => set({ serverRunningInfo: info }),
    setClientIsLocal: (isLocal) => set({ clientIsLocal: isLocal }),
    setServerRestart: (restart) => set({ serverRestart: restart }),
    setServerUpdateVersion: (version) => set({ serverUpdateVersion: version }),

    setLastCertGenerated: (info) => set({ lastCertGenerated: info }),
    bumpCertFlashCount: () =>
      set((s) => ({ certFlashCount: s.certFlashCount + 1 })),
    setLastTokenRegenerated: (timestamp) =>
      set({ lastTokenRegenerated: timestamp }),
    bumpTokenFlashCount: () =>
      set((s) => ({ tokenFlashCount: s.tokenFlashCount + 1 })),
    setLastCertDownloadSaved: (saved) => set({ lastCertDownloadSaved: saved }),
    bumpCertDownloadFlashCount: () =>
      set((s) => ({ certDownloadFlashCount: s.certDownloadFlashCount + 1 })),

    setDevStatus: (dev) => set({ dev }),

    startDevBuild: (script, command) =>
      set({
        devBuild: {
          isBuilding: true,
          script,
          command,
          output: "",
          lastResult: null,
        },
      }),

    appendDevBuildOutput: (stream, chunk) =>
      set((state) => ({
        devBuild: {
          ...state.devBuild,
          output: `${state.devBuild.output}${stream === COMPARE_SOURCES.STDERR ? "[stderr] " : ""}${chunk}`,
        },
      })),

    completeDevBuild: (result) =>
      set((state) => ({
        devBuild: {
          ...state.devBuild,
          isBuilding: false,
          lastResult: result,
        },
      })),

    clearDevBuildOutput: () =>
      set((state) => ({
        devBuild: {
          ...state.devBuild,
          output: "",
          lastResult: null,
        },
      })),

    setLastCommitMessageGeneration: (record) =>
      set({ lastCommitMessageGeneration: record }),
    setWorktreeManagement: (state) => set({ worktreeManagement: state }),
    setWorktreeActionResult: (requestId, result) =>
      set((state) => ({
        worktreeActionResults: {
          ...state.worktreeActionResults,
          [requestId]: result,
        },
      })),
    clearWorktreeActionResult: (requestId) =>
      set((state) => {
        if (!(requestId in state.worktreeActionResults)) return state;
        const next = { ...state.worktreeActionResults };
        delete next[requestId];
        return { worktreeActionResults: next };
      }),

    // ============================================================================
    // EFFECTIVE VALUE RESOLUTION (Workflow > Global)
    // ============================================================================

    getEffectiveHarness: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return (
        (workflowProperties.harness as HarnessId) ??
        snapshotDefault<HarnessId>(get(), PROMPT_PROPERTIES.HARNESS) ??
        globalSettings.harness
      );
    },

    getEffectiveModel: (stepHarness) => {
      const { globalSettings, getEffectiveHarness } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      const workflowHarness = getEffectiveHarness();
      if (
        stepHarness !== undefined &&
        !inheritsWorkflowHarnessScopedValues(stepHarness, workflowHarness)
      ) {
        return (
          snapshotDefaults(get())?.harnessDefaultModels[stepHarness] ??
          globalSettings.harnessDefaultModels[stepHarness] ??
          ""
        );
      }
      return (
        workflowProperties.model ??
        snapshotDefault<string>(get(), PROMPT_PROPERTIES.MODEL) ??
        snapshotDefaults(get())?.harnessDefaultModels[workflowHarness] ??
        globalSettings.harnessDefaultModels[workflowHarness] ??
        globalSettings.model
      );
    },

    getEffectiveExecutionMode: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return (
        workflowProperties.executionMode ??
        snapshotDefault<ExecutionMode>(
          get(),
          PROMPT_PROPERTIES.EXECUTION_MODE
        ) ??
        globalSettings.executionMode
      );
    },

    getEffectiveReasoningEffort: (stepHarness) => {
      const { globalSettings, getEffectiveHarness } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      const workflowHarness = getEffectiveHarness();
      const harness = (stepHarness ?? workflowHarness) as HarnessId;
      if (
        inheritsWorkflowHarnessScopedValues(harness, workflowHarness) &&
        workflowProperties.reasoningEffort !== undefined
      ) {
        return workflowProperties.reasoningEffort;
      }
      // Resolved at launch from live settings, so no run snapshot applies.
      return globalSettings.harnessDefaultReasoningEfforts[harness] ?? null;
    },

    getEffectiveWorktreeSelection: () => effectiveWorktreeSelection(get()),

    getEffectiveWorktree: () =>
      get().getEffectiveWorktreeSelection().effective ?? false,

    getEffectiveAgent: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return workflowProperties.agent === undefined
        ? (snapshotDefault<string>(get(), PROMPT_PROPERTIES.AGENT) ??
            globalSettings.agent)
        : (workflowProperties.agent ?? "");
    },

    getEffectiveResumeSession: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return (
        workflowProperties.resumeSession ??
        snapshotDefault<boolean>(get(), PROMPT_PROPERTIES.RESUME_SESSION) ??
        globalSettings.resumeSession
      );
    },

    getEffectiveMcpServers: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return workflowProperties.mcpServers !== undefined
        ? workflowProperties.mcpServers
        : (snapshotDefault<(string | object)[]>(
            get(),
            PROMPT_PROPERTIES.MCP_SERVERS
          ) ?? globalSettings.mcpServers);
    },

    getEffectiveHooks: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return workflowProperties.hooks !== undefined
        ? workflowProperties.hooks
        : (snapshotDefault<UserHookConfig[]>(get(), PROMPT_PROPERTIES.HOOKS) ??
            globalSettings.hooks);
    },

    getEffectivePriorContext: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return (
        (workflowProperties.priorContext as PriorContext) ??
        snapshotDefault<PriorContext>(get(), PROMPT_PROPERTIES.PRIOR_CONTEXT) ??
        (globalSettings.priorContext as PriorContext)
      );
    },

    getEffectiveMaxSteps: () => {
      const { globalSettings } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      return (
        workflowProperties.maxSteps ??
        snapshotDefault<number>(get(), PROMPT_PROPERTIES.MAX_STEPS) ??
        globalSettings.maxSteps
      );
    },

    getEffectiveAdditionalArgs: (stepHarness) => {
      const { globalSettings, getEffectiveHarness } = get();
      const workflowProperties = layeredWorkflowProperties(get());
      const workflowHarness = getEffectiveHarness();
      const harness = stepHarness ?? workflowHarness;
      if (
        inheritsWorkflowHarnessScopedValues(harness, workflowHarness) &&
        workflowProperties.additionalArgs !== undefined
      ) {
        return workflowProperties.additionalArgs ?? "";
      }
      return (
        snapshotDefaults(get())?.harnessDefaultAdditionalArgs[harness] ??
        globalSettings.harnessDefaultAdditionalArgs[harness] ??
        ""
      );
    },

    getEffectiveToolPermissions: () => {
      return (
        layeredWorkflowProperties(get()).toolPermissions ??
        snapshotDefault<WorkflowProperties["toolPermissions"]>(
          get(),
          PROMPT_PROPERTIES.TOOL_PERMISSIONS
        )
      );
    },

    getEffectiveTrustedExternalRoots: () => {
      const { workflowProperties, inheritedWorkflowProperties } = get();
      if (inheritedWorkflowProperties) {
        return inheritedWorkflowProperties.trustedExternalRoots?.value as
          string[] | null | undefined;
      }
      return workflowProperties.trustedExternalRoots;
    },

    // ============================================================================
    // RESET
    // ============================================================================

    resetSettings: () =>
      set({
        workflowProperties: {},
        inheritedWorkflowProperties: null,
        containingWorktreePresets: undefined,
        inheritedSettingsDefaults: null,
        workflowLoaded: false,
        // Keep model options, agents, and harness status (they're global)
      }),
  })
);

/**
 * The scope a quick control (outside the settings drawer) writes `path` to:
 * the workspace when a workspace file already owns it, otherwise the user.
 * Returns a primitive, so it is safe as a `useSettingsStore` selector.
 */
export function selectSettingWriteScope(
  state: { globalSettings: Pick<GlobalSettings, "settingSources"> },
  path: string
): SettingWriteScope {
  return state.globalSettings.settingSources[path] === SETTING_SCOPES.WORKSPACE
    ? SETTING_SCOPES.WORKSPACE
    : SETTING_SCOPES.USER;
}

/**
 * Resolve the operational-toast severity threshold.
 *
 * `fullGlobalSettings` is only populated once the global settings drawer has
 * been opened (and is refreshed on every save from it), so it is preferred
 * when present but cannot be relied on alone — after a reload it is `null`.
 * `globalSettings.toastLevel` is mirrored into the `INIT` payload and every
 * `GLOBAL_SETTINGS_UPDATED` push, so it is available from panel load onward.
 * Falls back to `ALL` (fail open) so toasts are never silently swallowed
 * before any settings have arrived.
 */
/**
 * Resolve the dashboard's screen-reader settings (`ui.accessibility`) with
 * the same precedence as `selectToastLevel`. Usable as a store selector: every
 * branch returns a stored or constant reference.
 */
export function selectUiAccessibility(
  state: Pick<SettingsState, "fullGlobalSettings" | "globalSettings">
): UiAccessibilitySettings {
  return (
    state.fullGlobalSettings?.settings.ui.accessibility ??
    state.globalSettings.accessibility ??
    CTRLYOKE_SETTINGS_DEFAULTS.ui.accessibility
  );
}

/**
 * Resolve the prompt editor's spell check settings (`spelling`) with the same
 * precedence as `selectToastLevel`. Usable as a store selector: every branch
 * returns a stored or constant reference.
 */
export function selectSpellingSettings(
  state: Pick<SettingsState, "fullGlobalSettings" | "globalSettings">
): SpellingSettings {
  return (
    state.fullGlobalSettings?.settings.spelling ??
    state.globalSettings.spelling ??
    CTRLYOKE_SETTINGS_DEFAULTS.spelling
  );
}

/**
 * The displayed target's own step presets (the inline definition's inside an
 * inline projection). Stored references, so safe as a store selector.
 */
export function selectOwnStepPresets(
  state: Pick<SettingsState, "workflowProperties">
): WorkflowProperties["stepPresets"] {
  return state.workflowProperties.stepPresets;
}

/**
 * One scope of the step preset library. The workspace scope is empty until the
 * host trusts it. Returns a stored reference or undefined.
 */
export function selectStepPresetScope(
  state: Pick<SettingsState, "globalSettings">,
  scope: keyof StepPresetLibrary
): StepPresetLibrary[keyof StepPresetLibrary] | undefined {
  return state.globalSettings.stepPresetLibrary?.[scope];
}

export function selectToastLevel(): ToastLevelMode {
  const state = useSettingsStore.getState();
  return (
    state.fullGlobalSettings?.settings.notifications.toastLevel ??
    state.globalSettings.toastLevel ??
    TOAST_LEVEL_MODES.ALL
  );
}
