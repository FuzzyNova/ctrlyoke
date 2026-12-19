import type { INotificationMonitor } from "./INotificationMonitor";
import type {
  IToolPermissionMapper,
  PermissionContext,
  ToolPermissionApplication,
  ToolPermissionConfig,
} from "./IToolPermissionMapper";
import type { ISandboxMapper } from "./ISandboxMapper";
import type { IReasoningEffortMapper } from "./IReasoningEffortMapper";
import type { HarnessAdapterPreparation } from "./PreparedMutation";
import type {
  HeadlessControlChannelOptions,
  IHeadlessControlChannel,
} from "../IHeadlessControlChannel";
export type { HarnessAdapterPreparation } from "./PreparedMutation";
import type { BaseCliEvent, ILogParser } from "./ILogParser";
import type { HarnessVersionPolicy } from "../../../../utils/HarnessVersion";
import type {
  HookEvent,
  PromptFile,
  PromptStep,
  WorkflowStep,
  McpServerConfig,
  UserHookConfig,
} from "../../../../types/CtrlYokeTypes";
import type { ResolvedProperties } from "../../../../utils/SettingsPropertyResolver";
import type { UniversalCliOutput } from "../../../../types/CliOutputTypes";
import type {
  HarnessId,
  HeadlessPromptDelivery,
  HeadlessSourceMode,
  TempFileCategory,
} from "../../../../types/DashboardConstants";
import type { HarnessCapabilityFacts } from "../../../../types/CompatibilityTypes";
import type { CliEvent } from "../../../../types/CliOutputTypes";
import type { HarnessQuotaSnapshot } from "../../../../types/UsageTypes";
import type { StatuslineInstallResult } from "../StatuslineManager";
import type { SessionProbeResult } from "../../../../types/DashboardConstants";
import type { ReasoningEffortApplication } from "./IReasoningEffortMapper";

/** Timeout for CLI version/help-check subprocesses. */
export const CLI_VERSION_CHECK_TIMEOUT_MS = 30_000;

/** Disposable sidecar that runs for the lifetime of one CLI execution. */
export interface CliExecutionSidecar {
  stop(): void;
  /**
   * Keep running after an interactive step ends, for as long as its PTY stays
   * open, so output the user's own follow-up turns produce in that terminal
   * is still read. `CliIntegration` stops it when the PTY exits or is
   * retired, or the integration is disposed. Only a sidecar whose callbacks
   * are not tied to the step may opt in: provider quota is account-wide, but
   * streaming events and context-window updates belong to a running step.
   */
  readonly outlivesInteractiveStep?: boolean;
}

/** Host callbacks and execution metadata supplied to a provider sidecar. */
export interface CliExecutionSidecarDeps {
  workspaceRoot: string;
  model: string;
  onStreamingEvents: (events: CliEvent[]) => void;
  onContextWindowUpdate: (used: number, size: number) => void;
  /** Optional injected port for provider-live usage signals. */
  onProviderUsageUpdate?: (quota: HarnessQuotaSnapshot) => void;
}

/**
 * Harness configuration (static metadata)
 */
export interface HarnessConfig {
  /** Harness name (e.g., "copilot", "claude", "codex") */
  name: string;

  /** Canonical harness ID from HARNESS_IDS (e.g., HARNESS_IDS.CLAUDE_CLI) */
  harnessId: HarnessId;

  /** Display name for status messages */
  displayName: string;

  /** Short name for VS Code terminal tab (e.g., "Claude", "Copilot", "Codex") */
  terminalName: string;

  /** Bare, ready-to-paste install command for this host OS (`installCommandFor`) */
  installCommand: string;

  /**
   * npm package that publishes this CLI, when there is one. It is not the
   * recommended install (see `installCommand`); `scripts/harness-version-floors.mjs`
   * reads its publish dates to suggest a support-window minimum.
   */
  npmPackage?: string;

  /**
   * Supported CLI version window. Only `minimum` has any effect: a CLI below it
   * is still launched, with a warning (`CliIntegration.initialize()` logs it and
   * a failed step repeats it). `testedWith` is informational.
   */
  versionPolicy: HarnessVersionPolicy;

  /** Whether to stream headless output in real-time */
  shouldStreamHeadlessOutput: boolean;

  /**
   * How a headless launch hands over the prompt. Defaults to `ARGUMENT`.
   * With `STDIN`, `buildHeadlessArgs()` must leave the prompt out of argv and
   * the transport writes it to the child's stdin, then closes it. Use it for
   * a CLI that rewrites its positional message (OpenCode's `run` quote-wraps
   * every argument containing a space) but reads piped stdin verbatim.
   */
  headlessPromptDelivery?: HeadlessPromptDelivery;

  /** Inline ctrlyoke-generated prompt sections for headless stdin delivery. */
  inlinesGeneratedPromptOnStdin?: boolean;

  /** Override the shared inline generated-prompt limit for this CLI. */
  maxInlineGeneratedPromptChars?: number;

  /**
   * Whether this provider uses notification-based completion detection in interactive mode.
   * When true, CliIntegration will use log file monitoring for completion detection.
   * When false or undefined, only fallback completion detection is used.
   *
   * - Claude: true (monitors JSONL log files for completion events)
   * - Copilot: true (monitors process log files for sessionEnd events)
   * - Codex: true (monitors JSONL log files for turn.completed events)
   */
  usesInteractiveNotificationMonitor?: boolean;

  /**
   * When true, the harness emits pre-formatted plain text rather than markdown.
   * The UI must skip the markdown rendering pipeline to avoid double-rendering
   * artifacts (e.g., garbled table syntax, double-escaped symbols).
   *
   * Set to true for harnesses with no --json/structured-output mode that
   * pre-render headings, tables, and chrome themselves (currently: copilot-cli).
   */
  rawTextOutput?: boolean;
}

/**
 * Main CLI harness adapter - each CLI harness must implement this
 *
 * This is the core contract for CLI integration. All harness-specific logic
 * is encapsulated in implementations of this interface.
 *
 * @example
 * ```typescript
 * class CopilotHarnessAdapter implements IHarnessAdapter {
 *   readonly config: HarnessConfig = { ... };
 *   readonly notificationMonitor = new CopilotNotificationMonitor();
 *   readonly toolPermissionMapper = new CopilotToolPermissionMapper();
 *
 *   buildHeadlessArgs(baseArgs: string[], promptFileRef: string): string[] {
 *     return [...baseArgs, promptFileRef];
 *   }
 *   buildInteractiveArgs(baseArgs: string[], promptText: string): string[] {
 *     return ["--prompt", promptText, ...baseArgs];
 *   }
 *   // ... implement other methods
 * }
 * ```
 */
export interface IHarnessAdapter {
  /**
   * The per-launch run ID and notification directory, exactly as given to the
   * harness process in CTRLYOKE_RUN_ID / CTRLYOKE_NOTIFY_DIR. Called before
   * every launch, headless and interactive alike.
   */
  setRunId?(runId: string, notifyDir: string | undefined): void;
  /** Static harness configuration */
  readonly config: HarnessConfig;

  /** Harness-owned compatibility facts exposed to the shared registry. */
  readonly capabilities: HarnessCapabilityFacts;

  /** Notification monitor component */
  readonly notificationMonitor: INotificationMonitor;

  /** Tool permission mapper component */
  readonly toolPermissionMapper: IToolPermissionMapper;
  /**
   * Maps the step's \`sandbox\` request. Every shipped harness has one; a
   * provider without one is treated as unable to sandbox.
   */
  readonly sandboxMapper?: ISandboxMapper;
  /**
   * Maps the step's `reasoningEffort` level. A provider without one passes no
   * effort, and `reasoning.effort` is declared `unsupported` for it.
   */
  readonly reasoningEffortMapper?: IReasoningEffortMapper;
  /**
   * The model the launch really uses for `resolvedModel`, when the adapter can
   * substitute one (OpenCode falls back to the configured default). The effort
   * is validated against this model, so the level checked is the model it is
   * sent to. Undefined when no model reaches the launch.
   */
  reasoningEffortModel?(resolvedModel: string | undefined): string | undefined;

  /** Log parser component (for log file monitoring in interactive mode) */
  readonly logParser?: ILogParser;

  /**
   * Select the event source for headless execution.
   *
   * An explicit value wins over inference from the hooks below, so a provider
   * that can parse its own stdout may still pin itself to the richer session
   * log. Resolved in one place by `resolveHeadlessSourceMode()`.
   */
  readonly headlessSource?: HeadlessSourceMode;

  /**
   * Select the headless source for one permission mode when protocol choice
   * changes the CLI output channel (for example Copilot ACP versus JSONL).
   */
  getHeadlessSourceMode?(
    permissionMode?: ToolPermissionConfig["mode"]
  ): HeadlessSourceMode | undefined | Promise<HeadlessSourceMode | undefined>;

  /**
   * Convert one complete headless stdout record into the event vocabulary
   * understood by this provider's log parser. CliTransportCoordinator buffers
   * raw transport chunks, so this pure hook is never given a partial record.
   *
   * A provider implementing this method is stdout-sourced: the returned
   * events are passed through the log parser's response mapping. This method
   * must not return CliEvent[] directly or introduce a second event mapping.
   */
  parseHeadlessStdout?(stdout: string): BaseCliEvent[];

  /**
   * Extract a session ID from complete headless stdout records. HeadlessLogTail
   * owns transport-chunk accumulation and flushes one unterminated tail at
   * process exit before calling this hook.
   *
   * This is a narrow session-ID lookup, not a response parser. A provider
   * implementing only this method is log-sourced: stdout supplies the
   * session-ID carrier while the session log supplies the events. Providers
   * implementing parseHeadlessStdout() may also implement this method when
   * their stdout carries the session ID.
   */
  extractSessionIdFromStdout?(chunk: string): string | undefined;

  /**
   * The CLI's own reason for a failed headless run, read from complete stdout.
   * For providers whose stdout carries a fatal error event (an unknown model,
   * a rejected request) that the session log does not, so the user sees that
   * reason instead of a bare exit code. Some CLIs report these errors with a
   * zero exit code, so the collector also checks this hook on clean exits.
   */
  extractErrorFromStdout?(stdout: string): string | undefined;

  /**
   * Observe raw headless stdout for narrow provider-specific enrichment.
   * This must not become a second event-mapping path; headless events still
   * come from the provider's selected stdout or session-log source.
   */
  observeHeadlessStdout?(chunk: string): void;

  /**
   * Headless stdout has ended. Providers implementing
   * observeHeadlessStdout() use this to flush an unterminated final record
   * before the post-exit log read produces final output.
   */
  finishHeadlessStdout?(): void;

  /**
   * Looks `sessionId` up in this harness's local session store **by ID only**
   * (never by prompt-text fallback), for the workspace the step runs in.
   * `UNKNOWN` means the store could not be probed; the caller treats it as
   * available and leaves rejection to `isRecoverableSessionError`.
   */
  probeResumableSession?(
    sessionId: string,
    workspaceRoot: string
  ): Promise<SessionProbeResult> | SessionProbeResult;

  /** Input accepted by provider-specific invalid-session classifiers. */
  isRecoverableSessionError?(
    input: string | Error | { stderr?: string }
  ): boolean;

  /**
   * Build complete CLI arguments array for execution
   *
   * This is the main method for constructing CLI-specific arguments including:
   * - Model selection
   * - Tool permissions
   * - Session management
   * - Workspace directories
   * - Harness-specific flags (e.g., -p, --output-format for Claude)
   * - Hooks/notifications for interactive mode
   *
   * @param prompt The prompt item with model/agent/session settings
   * @param isInteractive Whether this is interactive TUI or headless mode
   * @param context Extension context for accessing scripts/paths
   * @param workspaceRoot Workspace root directory
   * @param sessionId Current session ID for resumption (if any)
   * @param workflowContext Optional workflow context for MCP configuration
   * @param workspaceRoots Every open workspace-folder root. This is distinct
   *   from workspaceRoot, which remains the primary root for cwd and
   *   workspace-scoped artifacts. Providers that support --add-dir must add
   *   every supplied root.
   * @returns Complete CLI arguments array (without prompt - that's handled separately)
   */
  buildCliArgs(
    prompt: PromptStep,
    isInteractive: boolean,
    extensionPath: string,
    workspaceRoot: string | undefined,
    sessionId: string | undefined,
    workflowContext?: {
      promptIndex: number;
      allPrompts: WorkflowStep[];
      filePath?: string;
      stateRoot?: string;
      workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
    },
    workspaceRoots?: readonly string[],
    approvedExternalRoots?: readonly string[]
  ): Promise<string[]>;

  /**
   * Assemble provider arguments and deferred provider-owned mutations without
   * touching the workspace or process state.
   */
  planCliArgs?(
    prompt: PromptStep,
    isInteractive: boolean,
    extensionPath: string,
    workspaceRoot: string | undefined,
    sessionId: string | undefined,
    workflowContext?: {
      promptIndex: number;
      allPrompts: WorkflowStep[];
      filePath?: string;
      resolvedProperties?: ResolvedProperties;
      workingFilePath?: string;
      stateRoot?: string;
      /** What the step's reasoning effort asks of this launch; absent when nothing is sent. */
      reasoningEffort?: ReasoningEffortApplication;
      workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
    },
    workspaceRoots?: readonly string[],
    approvedExternalRoots?: readonly string[]
  ): Promise<HarnessAdapterPreparation>;

  /**
   * Build CLI arguments for headless mode
   * Handles both direct prompts and file references identically. When
   * `config.headlessPromptDelivery` is `STDIN`, the prompt is not an argv
   * element: return the arguments without it.
   * @param baseArgs Base arguments array
   * @param prompt Prompt text or file reference (e.g., "@.ctrlyoke/temp/prompt.md")
   * @returns Complete arguments array
   */
  buildHeadlessArgs(baseArgs: string[], prompt: string): string[];

  /** Escape harness syntax in generated content embedded in a headless prompt. */
  transformInlinedGeneratedPrompt?(text: string): string;

  /** Prefix a safe character when the harness treats a leading slash as a command. */
  requiresNonSlashInlinePromptPrefix?: boolean;

  /**
   * Build CLI arguments for interactive TUI mode
   * @param baseArgs Base arguments array
   * @param promptText The prompt text to include in command arguments
   * @returns Complete arguments array
   */
  buildInteractiveArgs(baseArgs: string[], promptText: string): string[];

  /**
   * Start a provider-specific sidecar for one execution.
   *
   * The sidecar is started for both interactive and headless executions at
   * their shared integration boundary and is stopped when that execution
   * branch completes, unless it sets `outlivesInteractiveStep` and the
   * interactive PTY is still open.
   */
  startExecutionSidecar?(
    deps: CliExecutionSidecarDeps
  ): CliExecutionSidecar | undefined;

  /** Consume the result of the statusline install mutation for host feedback. */
  consumeStatuslineInstallResult?(): StatuslineInstallResult | undefined;

  /**
   * Consume the workspace-located harness config files the last plan apply
   * wrote without a `workspaceHarnessConfig` mutation of their own (a
   * fallback chosen during apply). The host warns about them like tagged
   * mutations when the workspace is the home directory.
   */
  consumeLateWorkspaceConfigWrites?(): readonly string[];

  /**
   * True when the CLI's model must be given absolute file references, even in
   * a single-root workspace without `ui.useAbsolutePathReferences`.
   */
  readonly requiresAbsoluteFileReferences?: boolean;

  /**
   * Format a file path reference for this CLI.
   * The shared formatter quote-wraps paths with spaces before calling this
   * hook. The default is `@path` or `@"path with spaces"`.
   * Override when the CLI needs different quoting or a different prefix.
   * @param quotedFilePath Path formatted by the shared CLI integration
   * @returns Formatted file reference (e.g., "@path" or "path")
   */
  formatFileReference?(
    quotedFilePath: string,
    options?: { tempFileCategory?: TempFileCategory }
  ): string;

  /**
   * Build native CLI arguments for resolved image attachments. Providers that
   * do not expose a verified native image-input mechanism leave this unset.
   */
  buildImageAttachmentArgs?(
    imageFilePaths: readonly string[],
    isInteractive: boolean
  ): string[];

  /**
   * Build native CLI arguments that attach ctrlyoke's generated prompt files
   * (prompt, agent, skills, context, excerpts, secrets), so the CLI puts
   * their contents into the first message and the model needs no read tool
   * call. The prompt text still names each file. Workspace files the prompt
   * references are not passed. Providers without a verified mechanism leave
   * this unset.
   */
  buildPromptFileAttachmentArgs?(
    promptFilePaths: readonly string[],
    isInteractive: boolean
  ): string[];

  /** Plan MCP arguments and deferred mutations without touching the filesystem. */
  planMcpConfigArgs?(
    mcpServerPath: string | undefined,
    workspaceRoot: string,
    workingFilePath?: string,
    additionalEnv?: Record<string, string>,
    userServers?: McpServerConfig[],
    stateRoot?: string,
    secretEnvironment?: Readonly<Record<string, string>>
  ): Promise<HarnessAdapterPreparation>;

  /**
   * Return the path of the MCP config file this provider writes (optional).
   *
   * Used by CliIntegration to delete the file after the workflow finishes.
   * Only providers that write a file-based config need to implement this
   * (Copilot, Claude). Providers that embed config inline (Codex) do not.
   *
   * Must use CliMcpConfigGenerator.getConfigFilePath() so the path always
   * matches what planMcpConfigArgs() wrote.
   *
   * @param workingFilePath Active working file path used when the config was created
   * @param workspaceRoot Workspace root directory
   * @param stepTarget Step target the config was written for, when it had one
   * @returns Absolute path to the config file, or null if no file is used
   */
  getMcpConfigFilePath?(
    workingFilePath: string | undefined,
    workspaceRoot: string,
    stepTarget?: string
  ): string | null;

  /**
   * Return additional file paths to delete after workflow cleanup.
   *
   * Used by providers that write interactive-mode setup files that are
   * not covered by getMcpConfigFilePath() (e.g., OpenCode plugin file).
   * CliIntegration.cleanupWorkflowArtifacts() deletes all returned paths.
   *
   * @param workspaceRoot Workspace root directory
   * @returns Array of absolute file paths to delete (empty array = nothing to clean up)
   */
  getAdditionalCleanupFilePaths?(workspaceRoot: string): string[];

  /**
   * Cleanup paths the most recently spawned CLI process keeps writing for its
   * whole lifetime (e.g. Copilot's OTel export file, opened once at startup).
   *
   * While that process is a live, reusable PTY, CliIntegration defers deleting
   * these paths until the PTY exits: deleting a file the process holds open
   * silently discards everything it writes for later sent turns.
   * Every returned path must also be returned by getAdditionalCleanupFilePaths().
   */
  getLiveProcessFilePaths?(): string[];

  /**
   * Re-create the hook registration the live PTY depends on, called before a
   * prompt is typed into a reused terminal. Providers whose running TUI re-reads
   * hook files per event, but which delete them when a run settles (Copilot),
   * implement this instead of retaining idle hook files. The restored files must
   * stay registered for the next cleanup.
   */
  restoreLiveProcessHookFiles?(): Promise<void>;

  /** Identity of external permission configuration fixed at process spawn. */
  getExternalPermissionIdentity?(): string;

  /**
   * Restore workspace files modified during interactive hook setup.
   *
   * Used by providers that write (and must restore) workspace-level config files
   * for hook registration (e.g., Qwen writes .qwen/settings.json). Called by
   * CliIntegration.cleanupWorkflowArtifacts()
   * after the workflow completes.
   *
   * Providers that only delete temp files should use getAdditionalCleanupFilePaths()
   * instead — this method is specifically for backup-and-restore patterns.
   *
   * @param workspaceRoot Workspace root directory
   * @param workingFilePath The working file path for this workflow run (unique key)
   */
  cleanupWorkspaceArtifacts?(
    workspaceRoot: string,
    workingFilePath?: string
  ): Promise<void>;

  /**
   * Whether workspace artifacts must remain registered while a reusable CLI
   * process is retained between executions. Most CLIs load hooks at process
   * startup and should use the default eager cleanup. Providers whose injected
   * turns re-read hook/config files opt into deferred cleanup.
   */
  shouldRetainWorkflowArtifactsForReuse?(): boolean;

  /**
   * Whether prompt text is safe to type into this harness's reused TUI.
   * Providers use this for native input bindings that differ by harness.
   */
  canSendPromptToRunningTerminal?(promptText: string): boolean;

  /** Wrap reused-terminal input in the harness's native bracketed-paste protocol. */
  wrapTerminalPromptForPaste?(promptText: string): string;

  /**
   * Delete hook artifacts written for the previous prompt before building hooks for the next.
   * Called by CliIntegration at the start of each prompt's hook setup phase.
   *
   * Providers that write per-prompt hook files (Copilot: .github/hooks/*.json,
   * Claude: .ctrlyoke/temp/claude-hook-settings-*.json) implement this to prevent
   * files from previous prompts accumulating and firing unintended hooks.
   *
   * Providers that use ref-counted settings.json (Codex, Qwen) do not need
   * this — registerWorkflow() replaces the workflow's entry on each call.
   */
  cleanupPreviousPromptHooks?(workspaceRoot: string): Promise<void>;

  /**
   * Prepare permission arguments, workspace mutations, and compatibility
   * diagnostics before the harness process starts.
   *
   * Providers may add harness-specific preparation around their mapper (for
   * example OpenCode's process-local inline configuration), but all permission
   * outputs must be returned through this application contract.
   */
  prepareToolPermissions?(
    toolPermissions: ToolPermissionConfig | null | undefined,
    context: PermissionContext
  ): Promise<ToolPermissionApplication>;

  /** Pure permission preparation for shared execution-plan assembly. */
  planToolPermissions?(
    toolPermissions: ToolPermissionConfig | null | undefined,
    context: PermissionContext
  ): Promise<ToolPermissionApplication>;

  /**
   * Set up ctrlyoke notification hooks for interactive mode completion detection.
   * Called only in interactive mode (when workspaceRoot is defined).
   * Returns additional CLI args to append to baseArgs (e.g. ["--settings", path]).
   * Replaces the interactive-mode hook block that was previously inside buildCliArgs().
   */
  buildNotificationHookArgs?(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]>;

  /** Plan notification-hook arguments and deferred mutations without side effects. */
  planNotificationHookArgs?(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[],
    sandboxSettings?: Record<string, unknown>,
    /** The reasoning effort's `systemSettings` (Qwen), when one is sent. */
    reasoningSettings?: Record<string, unknown>
  ): Promise<HarnessAdapterPreparation>;

  /**
   * Set up user-defined hooks for headless execution.
   * Called only in headless mode when userHooks are defined and workspaceRoot is set.
   * Returns additional CLI args to prepend to baseArgs (empty if hooks are file-based).
   * Replaces the headless user-hook block that was previously inside buildCliArgs().
   */
  buildHeadlessUserHookArgs?(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]>;

  /** Plan headless hook arguments and deferred mutations without side effects. */
  planHeadlessUserHookArgs?(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[],
    sandboxSettings?: Record<string, unknown>,
    /** The reasoning effort's `systemSettings` (Qwen), when one is sent. */
    reasoningSettings?: Record<string, unknown>
  ): Promise<HarnessAdapterPreparation>;

  /**
   * Check if CLI is available on the system
   * @returns True if CLI executable found
   */
  checkAvailability(): Promise<boolean>;

  /**
   * Get CLI version string
   * @returns Version string if available
   */
  getVersion?(): Promise<string | undefined>;

  /**
   * Return environment variable overrides for interactive spawning.
   * Use this to unset variables that conflict with the child process
   * (e.g., CLAUDECODE blocks nested Claude CLI sessions).
   * If not defined, CliIntegration defaults to HarnessAdapterUtils.buildProcessEnv().
   */
  getInteractiveSpawnEnv?(): NodeJS.ProcessEnv;

  /**
   * Return headless-only environment overrides.
   * Use this when a harness must see specific variables on the parent process
   * at spawn time as well as on the spawned child.
   */
  getHeadlessSpawnEnv?(): NodeJS.ProcessEnv;

  /** Create the optional stdin control protocol for one headless execution. */
  createHeadlessControlChannel?(
    promptText: string,
    options: HeadlessControlChannelOptions
  ):
    | IHeadlessControlChannel
    | undefined
    | Promise<IHeadlessControlChannel | undefined>;
  /** Clamp a configured approval timeout to this CLI's protocol limit. */
  resolveHeadlessApprovalTimeoutMs?(
    requestedTimeoutMs: number
  ): Promise<number>;

  /**
   * Receive the sandbox mapper's process environment for the next launch
   * (\`SandboxApplication.env\`), always called with \`{}\` when there is none.
   * A provider that implements it merges the values into both spawn envs.
   */
  setSandboxSpawnEnv?(env: Readonly<Record<string, string>>): void;

  /**
   * Extract session ID from log files (optional)
   *
   * For CLIs that don't include session ID in their output (like Copilot),
   * this method provides an alternative way to extract session IDs from
   * log files written by the CLI.
   *
   * Called by CliIntegration after execution if:
   * - parsed.sessionId is undefined (no session ID in output)
   * - This method is implemented by the provider
   *
   * @param promptText The prompt text that was sent (used to match the correct session log)
   * @param startTime When execution started (used to filter recently modified logs)
   * @param workspaceRoot The workspace root the CLI was run against (used by providers whose
   *   session-log cache is keyed by workspace path, e.g. Antigravity's `last_conversations.json`)
   * @returns Session ID if found in logs, undefined otherwise
   */
  extractSessionIdFromLogs?(
    promptText: string,
    startTime: Date,
    workspaceRoot?: string
  ): Promise<string | undefined>;

  /**
   * Augment headless output after event mapping (optional).
   *
   * Use for post-parse data enrichment that requires async work the event mapper
   * cannot do (e.g., reading Copilot's OTel export for context-window data).
   *
   * Return the same or a modified UniversalCliOutput. Must not throw.
   *
   * @param output - Output from the provider's log parser
   * @returns Enriched output (or same object if no changes needed)
   */
  augmentParsedOutput?(output: UniversalCliOutput): Promise<UniversalCliOutput>;

  /**
   * Build CLI arguments that must appear AFTER all other args (hooks, permissions, etc.).
   *
   * Use this for CLI subcommands that must be the last positional token in the assembled
   * command — specifically Codex's `resume <session-id>`, which is a subcommand rather
   * than a flag. Placing it before global flags (`--enable hooks`, `-c hooks.state=...`)
   * causes those flags to be parsed as subcommand args instead of global config, breaking
   * hook trust-state injection.
   *
   * Called by CliIntegration after hook args and permission args are pushed onto baseArgs.
   * Other providers leave this unimplemented (returns undefined → treated as []).
   *
   * @param sessionId Resolved session ID for resumption (if any)
   * @param workflowContext Optional workflow context (resolvedProperties.resumeSession used)
   * @returns Args to append last, or undefined (treated as empty)
   */
  buildCliSuffix?(
    sessionId: string | undefined,
    workflowContext?: {
      promptIndex: number;
      allPrompts: WorkflowStep[];
      filePath?: string;
      resolvedProperties?: { resumeSession?: boolean };
      workingFilePath?: string;
    }
  ): string[];
}
