import { reasoningEffortCapabilities } from "../shared/ReasoningCapabilities";
import * as path from "path";
import { pathsEqual } from "../../../utils/PathCasing";
import {
  IHarnessAdapter,
  HarnessConfig,
} from "../shared/interfaces/IHarnessAdapter";
import { installCommandFor } from "../shared/HarnessInstallCommand";
import {
  HOOK_CONFIG_TYPES,
  INotificationMonitor,
} from "../shared/interfaces/INotificationMonitor";
import {
  IToolPermissionMapper,
  PermissionContext,
  ToolPermissionApplication,
  ToolPermissionConfig,
} from "../shared/interfaces/IToolPermissionMapper";
import { CliParseUtils } from "../shared/CliParseUtils";
import {
  CODEX_APP_SERVER_METHODS,
  CODEX_STDOUT_EVENT_TYPES,
} from "./CodexProtocolConstants";
import { CodexNotificationMonitor } from "./CodexNotificationMonitor";
import {
  CODEX_FOLD_EXCLUDED_SERVER_IDS,
  CodexToolPermissionMapper,
} from "./CodexToolPermissionMapper";
import { CodexSandboxMapper, codexSandboxFlag } from "./CodexSandboxMapper";
import {
  CodexReasoningEffortMapper,
  buildCodexReasoningEffortArgs,
} from "./CodexReasoningEffortMapper";
import type { ReasoningEffortApplication } from "../shared/interfaces/IReasoningEffortMapper";
import { gitWritableAdminDirs } from "../../../utils/GitUtils";
import { CODEX_SANDBOX_MODES } from "../../../types/DashboardConstants";
import { foldMcpToolDenialsIntoServers } from "../../../utils/ToolPermissionUtils";
import { CodexLogParser } from "./CodexLogParser";
import {
  CliMcpConfigGenerator,
  sanitizeCodexConfigKeySegment,
} from "../shared/CliMcpConfigGenerator";
import { quoteTomlBasicString } from "../shared/InlineToml";
import { createCodexCommandHookGroup } from "./CodexHookUtils";
import {
  buildCodexInlineHooks,
  type CodexInlineHooksArgs,
} from "./CodexInlineHooksBuilder";
import { ConfigurationUtils } from "../../../utils/ConfigurationUtils";
import { isKnownCodexModel } from "../../../utils/ModelRegistry";
import { resolveCliModelFlag } from "../shared/CliModelSelection";
import { Log } from "../../../utils/Log";
import { HarnessAdapterUtils } from "../shared/HarnessAdapterUtils";
import { moveGreedyOptionArgsAfterPrompt } from "../shared/CliArgumentUtils";
import {
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HARNESS_IDS,
  HEADLESS_APPROVAL_POLICIES,
  HEADLESS_PROMPT_DELIVERIES,
  HEADLESS_SOURCE_MODES,
  HOOK_EVENT_NAMES,
  MCP_SERVER_IDS,
  MCP_TRANSPORTS,
  PERMISSION_MODES,
} from "../../../types/DashboardConstants";
import { parseArgString } from "../../../utils/CliArgParser";
import { isRecord } from "../../../utils/JsonTypeGuards";
import type {
  HookEvent,
  PromptFile,
  PromptStep,
  WorkflowStep,
  McpServerConfig,
  UserHookConfig,
} from "../../../types/CtrlYokeTypes";
import type { HarnessQuotaSnapshot } from "../../../types/UsageTypes";
import {
  capabilitySuiteVerification,
  HEADLESS_STEERING_SUITE_REFERENCE,
  type CompatibilityDiagnostic,
  type HarnessCapabilityFacts,
} from "../../../types/CompatibilityTypes";
import type { ResolvedProperties } from "../../../utils/SettingsPropertyResolver";
import {
  applyPreparedMutations,
  type HarnessAdapterPreparation,
} from "../shared/interfaces/PreparedMutation";
import { type SessionProbeResult } from "../../../types/DashboardConstants";
import { getErrorMessage } from "../../../utils/ErrorUtils";
import {
  CODEX_APP_SERVER_ARGS,
  buildCodexAppServerArgs,
  getCodexAppServerAdditionalWritableRoots,
} from "./CodexAppServerArgs";
import { isCodexAppServerVersionSupported } from "./CodexAppServerClient";
import { CodexAppServerHeadlessControlChannel } from "./CodexAppServerHeadlessControlChannel";
import type { HeadlessControlChannelOptions } from "../shared/IHeadlessControlChannel";

export interface CodexHarnessAdapterOptions {
  getVersion?: () => Promise<string | undefined>;
}

const CODEX_MCP_FILTERING_CAPABILITY = {
  fidelity: "exact",
  mechanism: "native",
  verification: capabilitySuiteVerification([">=0.129.0"]),
} as const;

const CODEX_IMAGE_INPUT_CAPABILITY = {
  fidelity: "exact",
  mechanism: "native",
  verification: capabilitySuiteVerification([">=0.129.0"]),
} as const;

const CODEX_HEADLESS_STEERING_CAPABILITY = {
  fidelity: "exact",
  mechanism: "native",
  verification: capabilitySuiteVerification(
    [">=0.146.0"],
    HEADLESS_STEERING_SUITE_REFERENCE
  ),
} as const;

/**
 * `{"type":"error","status":400,"error":{"message":"…"}}` → its inner
 * message; anything that isn't such a body is returned unchanged.
 */
function unwrapApiErrorMessage(message: string): string {
  try {
    const body = JSON.parse(message) as { error?: { message?: unknown } };
    const inner = body?.error?.message;
    return typeof inner === "string" && inner.trim() ? inner.trim() : message;
  } catch {
    return message;
  }
}

const CODEX_HOOK_ARGS = ["--enable", "hooks"] as const;
const CODEX_NOTIFICATION_SCRIPT_NAME = "ctrlyoke-codex-notify.js";
// Without this override, interactive Codex sessions hang waiting for an update
// confirmation prompt on startup. Headless is unaffected but the flag is harmless there.
const CODEX_SKIP_UPDATE_CHECK_ARGS = [
  "-c",
  "check_for_update_on_startup=false",
] as const;
// Codex's reasoning is encrypted, so its summary is the only readable trace of
// it; without this, rollouts carry an empty `summary`. "concise" over "auto"
// or "detailed": the summary is a progress hint in the dashboard, not a
// transcript. A user can still override it through `additionalArgs`, which
// are appended later, and Codex lets the last `-c` for a key win.
const CODEX_REASONING_SUMMARY_ARGS = [
  "-c",
  `model_reasoning_summary=${quoteTomlBasicString("concise")}`,
] as const;

const CODEX_SECRET_REFERENCE_PATTERN = /^\$\{secret:([A-Z][A-Z0-9_]*)\}$/u;

/**
 * Return `workflowContext` with its tool-permission MCP denials folded into the
 * attached servers' `deniedTools`, which `planMcpConfigArgs` emits as Codex
 * `disabled_tools`. `CodexToolPermissionMapper` reports what can't be folded.
 */
function withMcpToolDenialsOnServers<
  T extends { resolvedProperties?: ResolvedProperties },
>(workflowContext: T): T {
  const resolved = workflowContext.resolvedProperties;
  if (!resolved) return workflowContext;
  const { mcpServers } = foldMcpToolDenialsIntoServers(
    ConfigurationUtils.resolveSpawnToolPermissions(resolved.toolPermissions),
    resolved.mcpServers,
    CODEX_FOLD_EXCLUDED_SERVER_IDS
  );
  return mcpServers === resolved.mcpServers
    ? workflowContext
    : {
        ...workflowContext,
        resolvedProperties: {
          ...resolved,
          mcpServers: mcpServers ? [...mcpServers] : mcpServers,
        },
      };
}

function splitCodexEnvironment(env: Record<string, string> | undefined): {
  staticValues: Record<string, string>;
  envVars: string[];
} {
  const staticValues: Record<string, string> = {};
  const envVars: string[] = [];
  for (const [key, value] of Object.entries(env ?? {})) {
    const reference = CODEX_SECRET_REFERENCE_PATTERN.exec(value);
    if (reference) {
      envVars.push(reference[1]);
    } else if (value.includes("${secret:")) {
      throw new Error(
        `Codex cannot represent a composite secret interpolation for MCP env "${key}"`
      );
    } else {
      staticValues[key] = value;
    }
  }
  return { staticValues, envVars };
}

function splitCodexHeaders(headers: Record<string, string> | undefined): {
  staticValues: Record<string, string>;
  envHttpHeaders: Record<string, string>;
  bearerTokenEnvVar?: string;
} {
  const staticValues: Record<string, string> = {};
  const envHttpHeaders: Record<string, string> = {};
  let bearerTokenEnvVar: string | undefined;
  for (const [key, value] of Object.entries(headers ?? {})) {
    const bearerReference = /^Bearer \$\{secret:([A-Z][A-Z0-9_]*)\}$/u.exec(
      value
    );
    const reference = CODEX_SECRET_REFERENCE_PATTERN.exec(value);
    if (bearerReference && key.toLowerCase() === "authorization") {
      bearerTokenEnvVar = bearerReference[1];
    } else if (reference) {
      envHttpHeaders[key] = reference[1];
    } else if (value.includes("${secret:")) {
      throw new Error(
        `Codex cannot represent a composite secret interpolation for MCP header "${key}"`
      );
    } else {
      staticValues[key] = value;
    }
  }
  return { staticValues, envHttpHeaders, bearerTokenEnvVar };
}

/**
 * Codex CLI Harness
 *
 * Implements all Codex-specific logic using composition pattern:
 * - hook monitoring and hooks system for completion detection
 * - Session-log event parsing with event-based streaming
 * - Mode-based permissions (no granular tool patterns)
 * - MCP server configuration with inline TOML format
 *
 * This provider aggregates three specialized components:
 * - CodexNotificationMonitor: Monitors hook notifications
 * - CodexToolPermissionMapper: Converts permissions to CLI arguments
 * - CliMcpConfigGenerator: Generates MCP configuration (shared)
 *
 * Codex CLI-specific features:
 * - Uses Codex's rollout log for headless events; app-server JSON-RPC is only
 *   the control and session-ID transport on supported versions
 * - Hook-based completion via --enable hooks + inline config overrides
 * - OpenAI token format in usage metadata
 * - Completion detection via {"type": "turn.completed"} events
 * - Supports --resume flag for session continuation
 * - Mode-based approval (-a), with containment (-s) from the sandbox mapper
 *
 * Usage:
 * ```typescript
 * const provider = new CodexHarnessAdapter();
 * const integration = new CliIntegration(provider, context);
 * ```
 */
export class CodexHarnessAdapter implements IHarnessAdapter {
  private static readonly CLI_COMMAND = "codex";
  static readonly CLI_VERSION_COMMAND = `${CodexHarnessAdapter.CLI_COMMAND} --version`;
  static readonly CLI_HELP_COMMAND = `${CodexHarnessAdapter.CLI_COMMAND} --help`;

  readonly logParser: CodexLogParser;
  private readonly versionProbe?: () => Promise<string | undefined>;
  private versionPromise?: Promise<string | undefined>;
  private appServerSupportPromise?: Promise<boolean>;

  probeResumableSession(
    sessionId: string,
    _workspaceRoot: string
  ): SessionProbeResult {
    return this.logParser.probeSessionId(sessionId);
  }

  isRecoverableSessionError(
    input: string | Error | { stdout?: string; stderr?: string }
  ): boolean {
    const message =
      typeof input === "string"
        ? input
        : input instanceof Error
          ? input.message
          : `${input.stdout ?? ""}\n${input.stderr ?? ""}`;
    return /thread (?:[^\s:]+ )?not found\b/i.test(message);
  }

  constructor(
    onProviderUsageUpdate?: (quota: HarnessQuotaSnapshot) => void,
    options: CodexHarnessAdapterOptions = {}
  ) {
    this.logParser = new CodexLogParser(onProviderUsageUpdate);
    this.versionProbe = options.getVersion;
  }

  private buildToolApprovalOverrideArgs(server: McpServerConfig): string[] {
    if (!Array.isArray(server.autoApprove) || server.autoApprove.length === 0) {
      return [];
    }

    const serverKey = sanitizeCodexConfigKeySegment(server.id);
    return server.autoApprove.flatMap((toolName) => {
      if (toolName.includes(".")) {
        Log.warn(
          `[CodexHarnessAdapter] Codex MCP server "${server.id}" tool "${toolName}" contains a dot and cannot be auto-approved. Skipping override.`
        );
        return [];
      }
      // Tool names are server-defined: renaming one would target a tool that
      // doesn't exist, so only the server key (ours to choose) is sanitized.
      return [
        "-c",
        `mcp_servers.${serverKey}.tools.${toolName}.approval_mode='approve'`,
      ];
    });
  }

  readonly config: HarnessConfig = {
    name: "codex",
    harnessId: HARNESS_IDS.CODEX_CLI,
    displayName: "Codex CLI",
    terminalName: "Codex",
    installCommand: installCommandFor({
      posix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      windows:
        'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
    }),
    npmPackage: "@openai/codex",
    versionPolicy: {
      // 0.129.0 renamed the `codex_hooks` feature to `hooks` (ctrlyoke passes
      // `--enable hooks`, which older releases reject at startup) and added
      // the `hooks.state` trust hash CodexInlineHooksBuilder writes.
      minimum: "0.129.0",
      testedWith: "0.179.0",
      updateCommand: "codex update",
    },
    shouldStreamHeadlessOutput: true,
    headlessPromptDelivery: HEADLESS_PROMPT_DELIVERIES.STDIN,
    inlinesGeneratedPromptOnStdin: true,

    // Codex uses hooks system for reliable completion detection in interactive mode
    usesInteractiveNotificationMonitor: true,
  };

  readonly notificationMonitor: INotificationMonitor =
    new CodexNotificationMonitor();
  readonly toolPermissionMapper: IToolPermissionMapper =
    new CodexToolPermissionMapper();
  readonly sandboxMapper = new CodexSandboxMapper();
  readonly reasoningEffortMapper = new CodexReasoningEffortMapper();
  get capabilities(): HarnessCapabilityFacts {
    return {
      permissions: this.toolPermissionMapper.capabilities,
      sandbox: this.sandboxMapper.capabilities,
      reasoning: reasoningEffortCapabilities("codex-cli"),
      hooks: CodexNotificationMonitor.CAPABILITIES,
      mcp: {
        perServerToolFiltering: CODEX_MCP_FILTERING_CAPABILITY,
      },
      promptInputs: { images: CODEX_IMAGE_INPUT_CAPABILITY },
      headlessControl: {
        steering: CODEX_HEADLESS_STEERING_CAPABILITY,
      },
    };
  }
  readonly headlessSource = HEADLESS_SOURCE_MODES.LOG;

  /**
   * Extract Codex's session ID from a complete headless JSONL record.
   * HeadlessLogTail accumulates transport chunks and only calls this hook with
   * complete records, plus one flush of an unterminated tail at process exit,
   * so this hook stays pure and stateless.
   */
  extractSessionIdFromStdout(chunk: string): string | undefined {
    for (const candidate of CliParseUtils.parseJsonLines(chunk)) {
      if (
        candidate.type === CODEX_STDOUT_EVENT_TYPES.THREAD_STARTED &&
        typeof candidate.thread_id === "string" &&
        candidate.thread_id.length > 0
      ) {
        return candidate.thread_id;
      }

      if (!isRecord(candidate)) continue;
      const thread =
        isRecord(candidate.result) && isRecord(candidate.result.thread)
          ? candidate.result.thread
          : candidate.method === CODEX_APP_SERVER_METHODS.THREAD_STARTED &&
              isRecord(candidate.params) &&
              isRecord(candidate.params.thread)
            ? candidate.params.thread
            : undefined;
      if (typeof thread?.id === "string" && thread.id.length > 0) {
        return thread.id;
      }
    }
    return undefined;
  }

  /**
   * Codex reports a rejected request (an unknown model, for example) only on
   * stdout, as `turn.failed` / `error` events whose message is often the API's
   * JSON error body; the session log never records it. Codex also emits
   * non-fatal `error` events while retrying a dropped stream ("Reconnecting…"),
   * so an error followed by `turn.completed` is not a failure.
   */
  extractErrorFromStdout(stdout: string): string | undefined {
    const events = CliParseUtils.parseJsonLines(stdout);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (
        isRecord(event) &&
        event.method === CODEX_APP_SERVER_METHODS.TURN_COMPLETED
      ) {
        return undefined;
      }
      if (event.type === CODEX_STDOUT_EVENT_TYPES.TURN_COMPLETED) {
        return undefined;
      }
      if (
        isRecord(event) &&
        isRecord(event.error) &&
        typeof event.error.message === "string" &&
        event.error.message.trim()
      ) {
        return unwrapApiErrorMessage(event.error.message.trim());
      }
      const message =
        event.type === CODEX_STDOUT_EVENT_TYPES.TURN_FAILED
          ? (event.error as { message?: unknown } | undefined)?.message
          : event.type === CODEX_STDOUT_EVENT_TYPES.ERROR
            ? event.message
            : undefined;
      if (typeof message === "string" && message.trim()) {
        return unwrapApiErrorMessage(message.trim());
      }
    }
    return undefined;
  }

  /**
   * Build complete CLI arguments array for Codex CLI execution
   *
   * Handles all Codex-specific arguments including:
   * - MCP configuration (when dynamic queue extension enabled)
   * - Exec mode and output format (--json for headless)
   * - Model selection (with validation and fallback)
   * - Workspace directories (--add-dir)
   * - Session management (resume subcommand with session ID)
   * - Tool permissions (approval flag; the sandbox flag comes from the sandbox mapper)
   * - Hook settings (interactive mode only: --enable hooks + inline overrides)
   *
   * @param prompt The prompt item with model/agent/session settings
   * @param isInteractive Whether this is interactive TUI or headless mode
   * @param context Extension context for accessing scripts/paths
   * @param workspaceRoot Workspace root directory
   * @param sessionId Current session ID for resumption (if any)
   * @param workflowContext Optional workflow context for MCP configuration
   * @returns Complete CLI arguments array (without prompt - that's handled separately)
   */
  async buildCliArgs(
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
      reasoningEffort?: ReasoningEffortApplication;
      workingFilePath?: string;
      stateRoot?: string;
      secretEnvironment?: Readonly<Record<string, string>>;
      workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
    },
    workspaceRoots?: readonly string[],
    approvedExternalRoots?: readonly string[]
  ): Promise<string[]> {
    const preparation = await this.planCliArgs(
      prompt,
      isInteractive,
      extensionPath,
      workspaceRoot,
      sessionId,
      workflowContext,
      workspaceRoots,
      approvedExternalRoots
    );
    await applyPreparedMutations(preparation.mutations);
    return preparation.cliArgs;
  }

  async planCliArgs(
    _prompt: PromptStep,
    isInteractive: boolean,
    extensionPath: string,
    workspaceRoot: string | undefined,
    sessionId: string | undefined,
    workflowContext?: {
      promptIndex: number;
      allPrompts: WorkflowStep[];
      filePath?: string;
      resolvedProperties?: ResolvedProperties;
      reasoningEffort?: ReasoningEffortApplication;
      workingFilePath?: string;
      stateRoot?: string;
      secretEnvironment?: Readonly<Record<string, string>>;
      workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
    },
    workspaceRoots?: readonly string[],
    approvedExternalRoots?: readonly string[]
  ): Promise<HarnessAdapterPreparation> {
    const args: string[] = [];

    args.push(...CODEX_SKIP_UPDATE_CHECK_ARGS);
    args.push(...CODEX_REASONING_SUMMARY_ARGS);

    // Use resolved properties if available (from SettingsPropertyResolver three-tier precedence)
    const resolvedModel = workflowContext?.resolvedProperties?.model;
    // Agent handling is done via buildPromptSections() → createCategorizedPromptFiles().
    // No provider-specific agent flags needed.
    const resolvedResumeSession =
      workflowContext?.resolvedProperties?.resumeSession;

    // MCP configuration (when dynamic queue extension is enabled). Codex
    // filters MCP tools in each server's config, so `mcp__<server>__<tool>`
    // denials travel as that server's `disabled_tools`.
    const mcpPreparation = await HarnessAdapterUtils.planMcpConfigBlock(
      workflowContext && withMcpToolDenialsOnServers(workflowContext),
      workspaceRoot,
      extensionPath,
      (serverPath, wsRoot, workingFile, additionalEnv, userServers) =>
        this.planMcpConfigArgs(
          serverPath,
          wsRoot,
          workingFile,
          additionalEnv,
          userServers,
          workflowContext?.stateRoot,
          workflowContext?.secretEnvironment
        )
    );
    if (
      mcpPreparation.cliArgs.length > 0 ||
      mcpPreparation.mutations.length > 0
    ) {
      args.push(...mcpPreparation.cliArgs);
      Log.debug(
        "[CodexHarnessAdapter] MCP server config added for dynamic queue extension"
      );
    }

    // Headless mode uses app-server when its control protocol is supported.
    if (!isInteractive) {
      if (await this.supportsHeadlessAppServer()) {
        args.push(...CODEX_APP_SERVER_ARGS);
      } else {
        args.push("exec");
        const effort = workflowContext?.reasoningEffort?.turnParams?.effort;
        if (effort) args.push(...buildCodexReasoningEffortArgs(effort));
        args.push("--json");
        args.push("--skip-git-repo-check"); // Allow headless/CI use outside git repos
      }
    }

    // Model selection with validation - use resolved property if available
    const model = this.validateAndGetModel(resolvedModel);
    if (model) {
      args.push("--model", model);
    }

    // Add workspace directories
    if (workspaceRoot) {
      // Interactive read-only Codex exits on any --add-dir ("Error adding
      // directories", 0.163-0.166; `codex exec` ignores it), and only
      // workspace-write needs the git admin dirs. Under `sandbox: null`
      // config.toml decides the mode, so only the external roots are passed;
      // a read-only config.toml then fails launch (documented limitation).
      const resolvedSandboxMode = codexSandboxFlag(
        workflowContext?.resolvedProperties?.sandbox,
        workflowContext?.resolvedProperties?.sandboxMode ??
          ConfigurationUtils.getDefaultSandboxMode()
      );
      const workspaceDirs =
        resolvedSandboxMode === CODEX_SANDBOX_MODES.READ_ONLY
          ? []
          : HarnessAdapterUtils.getWorkspaceDirs(
              workspaceRoot,
              workspaceRoots,
              approvedExternalRoots,
              workflowContext
            ).filter((dir) => {
              const resolvedDir = path.resolve(dir);
              const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
              return !pathsEqual(resolvedDir, resolvedWorkspaceRoot);
            });
      if (resolvedSandboxMode === CODEX_SANDBOX_MODES.WORKSPACE_WRITE) {
        for (const adminDir of await gitWritableAdminDirs(workspaceRoot)) {
          if (
            !workspaceDirs.some((dir) =>
              pathsEqual(path.resolve(dir), path.resolve(adminDir))
            )
          ) {
            workspaceDirs.push(adminDir);
          }
        }
      }
      workspaceDirs.forEach((dir) => {
        args.push("--add-dir", dir);
      });
    }

    // Extra CLI flags from additionalArgs (injected before tool permission args)
    const appendTokens = parseArgString(
      workflowContext?.resolvedProperties?.additionalArgs ?? ""
    );
    if (appendTokens.length > 0) {
      args.push(...appendTokens);
      Log.info(
        `[CodexHarnessAdapter] Extra CLI args applied (${appendTokens.length} tokens)`
      );
    }

    if (!isInteractive && args.includes("app-server")) {
      const toolPermissions =
        workflowContext?.resolvedProperties?.toolPermissions;
      const askForEscalations =
        toolPermissions?.headlessApprovals === HEADLESS_APPROVAL_POLICIES.ASK &&
        (toolPermissions.mode === PERMISSION_MODES.CUSTOM ||
          toolPermissions.mode === PERMISSION_MODES.AUTO);
      args.push(
        "-c",
        `approval_policy=${quoteTomlBasicString(askForEscalations ? "on-request" : "never")}`
      );
    }

    // Hook setup (interactive notification hooks) is dispatched by
    // CliIntegration.runExecutionSession() via buildNotificationHookArgs() — not here.
    // buildNotificationHookArgs() returns ["--enable", "hooks"] for interactive mode.

    // Session management
    const shouldResume = HarnessAdapterUtils.shouldResumeSession(
      resolvedResumeSession,
      sessionId
    );
    if (resolvedResumeSession && !sessionId) {
      Log.warn(
        "[CodexHarnessAdapter] Resume requested but no session ID available"
      );
    } else if (!shouldResume) {
      Log.info("[CodexHarnessAdapter] Starting new session");
    }

    // Note: Prompt is NOT included here; buildHeadlessArgs or the app-server
    // control channel owns its transport.
    // Note: "resume <session-id>" is NOT added here — it must appear AFTER all global
    // flags (hooks, permissions). See buildCliSuffix().

    return {
      cliArgs: args,
      mutations: mcpPreparation.mutations,
      diagnostics: mcpPreparation.diagnostics,
    };
  }

  async createHeadlessControlChannel(
    _promptText: string,
    options: HeadlessControlChannelOptions
  ): Promise<CodexAppServerHeadlessControlChannel | undefined> {
    if (!(await this.supportsHeadlessAppServer())) return undefined;
    return new CodexAppServerHeadlessControlChannel({
      context: options.context,
      additionalWritableRoots: getCodexAppServerAdditionalWritableRoots(
        options.context?.launchArgs ?? []
      ),
      isRecoverableSessionError: (message) =>
        this.isRecoverableSessionError(message),
      turnParams: options.context?.turnParams,
    });
  }

  /**
   * Append "resume <session-id>" after all global args in the assembled command.
   *
   * Codex's "resume" is a CLI subcommand (not a flag), so it must come AFTER all global
   * flags such as "--enable hooks" and "-c hooks.state=...". buildInteractiveArgs()
   * then moves the prompt after the session ID so Codex receives:
   * codex [global flags] resume <session-id> <prompt>.
   */
  buildCliSuffix(
    sessionId: string | undefined,
    workflowContext?: {
      resolvedProperties?: { resumeSession?: boolean };
    }
  ): string[] {
    const resolvedResumeSession =
      workflowContext?.resolvedProperties?.resumeSession;
    const shouldResume = HarnessAdapterUtils.shouldResumeSession(
      resolvedResumeSession,
      sessionId
    );
    if (shouldResume) {
      Log.info(`[CodexHarnessAdapter] Resuming session: ${sessionId}`);
      return ["resume", sessionId!];
    }
    return [];
  }

  /**
   * Set up ctrlyoke notification hooks (SessionStart + Stop + user hooks) for interactive mode.
   * Enables the Codex hook system and supplies hooks plus trusted hashes inline.
   *
   * @returns Hook activation args plus trust config overrides.
   */
  async buildNotificationHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    _promptIndex: number,
    _workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]> {
    const preparation = await this.planNotificationHookArgs(
      extensionPath,
      workspaceRoot,
      _promptIndex,
      _workingFilePath,
      userHooks,
      enabledNotificationHookEvents
    );
    await applyPreparedMutations(preparation.mutations);
    return preparation.cliArgs;
  }

  async planNotificationHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    _promptIndex: number,
    _workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<HarnessAdapterPreparation> {
    const hookEvents = [
      ...new Set<HookEvent>([
        "sessionStart",
        "stop",
        ...enabledNotificationHookEvents,
      ]),
    ];
    const { hookArgs, trustArgs } = this.writeCodexHooks(
      extensionPath,
      workspaceRoot,
      userHooks,
      hookEvents
    );
    Log.debug(
      `[CodexHarnessAdapter] Configured SessionStart + Stop hooks for Codex completion detection`
    );
    return {
      cliArgs: [...CODEX_HOOK_ARGS, ...hookArgs, ...trustArgs],
      mutations: [],
      diagnostics: [],
    };
  }

  /**
   * Set up user-only hooks for headless execution.
   * No ctrlyoke notification hooks are included since headless uses process-exit for completion.
   * Returns hook activation args plus trust config overrides so Codex activates
   * its hook system without prompting during automation.
   */
  async buildHeadlessUserHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    _promptIndex: number,
    _workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]> {
    const preparation = await this.planHeadlessUserHookArgs(
      extensionPath,
      workspaceRoot,
      _promptIndex,
      _workingFilePath,
      userHooks,
      enabledNotificationHookEvents
    );
    await applyPreparedMutations(preparation.mutations);
    return preparation.cliArgs;
  }

  async planHeadlessUserHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    _promptIndex: number,
    _workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<HarnessAdapterPreparation> {
    const { hookArgs, trustArgs } = this.writeCodexHooks(
      extensionPath,
      workspaceRoot,
      userHooks,
      enabledNotificationHookEvents
    );
    Log.debug(
      `[CodexHarnessAdapter] Configured user hooks for Codex headless mode`
    );
    return {
      cliArgs: [...CODEX_HOOK_ARGS, ...hookArgs, ...trustArgs],
      mutations: [],
      diagnostics: [],
    };
  }

  /**
   * Build CLI arguments for tool permissions.
   * Called for both interactive and headless modes by CliIntegration.runExecutionSession().
   * Uses Codex-specific permission mapper with sandbox/approval settings.
   *
   * Note: --ask-for-approval / -a is only valid in interactive mode (not `codex exec`).
   * isInteractive is forwarded to the mapper so it can omit unsupported flags.
   */
  async prepareToolPermissions(
    toolPermissions: ToolPermissionConfig | null | undefined,
    context: PermissionContext
  ): Promise<ToolPermissionApplication> {
    const config =
      ConfigurationUtils.resolveSpawnToolPermissions(toolPermissions);
    if (config === null) {
      // none mode — skip permission flags entirely
      return { cliArgs: [], diagnostics: [] };
    }
    const permissionContext =
      config.mode === PERMISSION_MODES.AUTO && !context.cliVersion
        ? { ...context, cliVersion: await this.getVersion() }
        : context;
    return this.toolPermissionMapper.prepare(config, permissionContext);
  }

  /**
   * Build ctrlyoke and user hooks as inline Codex config overrides.
   * Shared implementation for interactive and headless hook setup.
   */
  private writeCodexHooks(
    extensionPath: string,
    workspaceRoot: string,
    userHooks?: UserHookConfig[],
    ctrlyokeEvents?: HookEvent[]
  ): CodexInlineHooksArgs {
    const scriptPath = path.join(
      extensionPath,
      "out",
      "scripts",
      CODEX_NOTIFICATION_SCRIPT_NAME
    );
    const notifyDir =
      this.notificationMonitor.getNotificationDirectory(workspaceRoot);

    // Build hooks section via the notification monitor (single source of truth).
    const hookConfig = this.notificationMonitor.buildHookConfig(
      scriptPath,
      notifyDir,
      workspaceRoot,
      userHooks,
      ctrlyokeEvents
    );
    if (hookConfig.type !== HOOK_CONFIG_TYPES.JSON) {
      throw new Error("Unexpected hook config type for Codex CLI");
    }

    const ctrlyokeHooksSection = (hookConfig.config as Record<string, unknown>)[
      "hooks"
    ] as Record<string, unknown[]>;

    const workflowUserHooks = this.buildUserHooksSection(
      userHooks,
      ctrlyokeEvents
    );

    const hooks: Record<string, unknown[]> = { ...ctrlyokeHooksSection };
    for (const [event, groups] of Object.entries(workflowUserHooks)) {
      hooks[event] = [...(hooks[event] ?? []), ...groups];
    }

    return buildCodexInlineHooks(hooks);
  }

  /**
   * Convert ctrlyoke user hooks to the Codex inline hooks section format.
   * Codex uses matcher-based entries: { matcher: "", hooks: [{type, command}] }
   */
  private buildUserHooksSection(
    userHooks?: UserHookConfig[],
    wrappedCtrlYokeEvents: HookEvent[] = []
  ): Record<string, unknown[]> {
    const section: Record<string, unknown[]> = {};
    for (const uh of userHooks ?? []) {
      if (
        uh.event === HOOK_EVENT_NAMES.PERMISSION_REQUEST &&
        wrappedCtrlYokeEvents.includes(HOOK_EVENT_NAMES.PERMISSION_REQUEST)
      ) {
        continue;
      }
      const nativeEvent = CodexNotificationMonitor.EVENT_MAP[uh.event];
      if (!nativeEvent) continue;
      if (!section[nativeEvent]) section[nativeEvent] = [];
      section[nativeEvent].push(
        createCodexCommandHookGroup(nativeEvent, uh.command, uh)
      );
    }
    return section;
  }

  /** The `--model` value for a step, or `undefined` for no flag. */
  private validateAndGetModel(requestedModel?: string): string | undefined {
    return resolveCliModelFlag(requestedModel, {
      logLabel: "CodexHarnessAdapter",
      defaultModel: ConfigurationUtils.getCodexCliModel(),
      // Discovered models (hidden ones included), or the static list.
      recognize: (model) => (isKnownCodexModel(model) ? model : undefined),
    });
  }

  /**
   * Build CLI arguments for headless mode
   *
   * Older Codex versions expect: codex exec [OPTIONS] [PROMPT]
   * App-server versions send the prompt over JSON-RPC instead.
   *
   * Handles both direct prompts and file references (e.g., ".ctrlyoke/temp/prompt.md")
   *
   * @param baseArgs Base arguments array
   * @param prompt Prompt text or file reference
   * @returns Complete arguments array
   */
  buildHeadlessArgs(baseArgs: string[], _prompt: string): string[] {
    if (baseArgs.includes("app-server")) {
      return buildCodexAppServerArgs(baseArgs);
    }
    // `-` tells Codex to read the prompt from stdin. Keep it in the positional
    // prompt slot (after `resume <session-id>` when present) so greedy --image
    // values are still moved after it.
    return moveGreedyOptionArgsAfterPrompt(baseArgs, "-", "--image");
  }

  /**
   * Build CLI arguments for interactive TUI mode
   *
   * Codex interactive mode:
   * - New session: codex [OPTIONS] [PROMPT]
   * - Resumed session: codex [OPTIONS] resume <SESSION_ID> [PROMPT]
   *
   * Global flags must precede the resume subcommand. In particular, hook trust
   * overrides (`-c hooks.state=...`) must be parsed before resume starts or Codex
   * will prompt for hook approval during resumed sessions.
   *
   * @param baseArgs Base arguments array (from buildCliArgs with isInteractive=true)
   * @param promptText The prompt text to include
   * @returns Complete arguments array
   */
  buildInteractiveArgs(baseArgs: string[], promptText: string): string[] {
    const resumeIndex = baseArgs.lastIndexOf("resume");
    if (resumeIndex >= 0 && resumeIndex === baseArgs.length - 2) {
      return [
        ...baseArgs.slice(0, resumeIndex),
        "resume",
        baseArgs[resumeIndex + 1],
        promptText,
      ];
    }

    return [...baseArgs, promptText];
  }

  /**
   * Format a file path reference for Codex CLI
   *
   * Codex does NOT support @ symbol file references - it interprets them literally.
   * Returns the file path without the @ prefix.
   *
   * @param relativeFilePath Relative file path
   * @returns File path without @ prefix (e.g., ".ctrlyoke/temp/prompt.md")
   */
  formatFileReference(relativeFilePath: string): string {
    // Codex CLI doesn't support @ prefix - just return the path as-is
    return relativeFilePath;
  }

  buildImageAttachmentArgs(
    imageFilePaths: readonly string[],
    _isInteractive: boolean
  ): string[] {
    return imageFilePaths.flatMap((filePath) => ["--image", filePath]);
  }

  /**
   * Plan MCP server configuration arguments for Codex CLI
   *
   * Codex CLI uses repeated -c/--config overrides in inline TOML format.
   * Supports the built-in ctrlyoke server and user-defined stdio servers.
   *
   * @param mcpServerPath Absolute path to MCP server executable
   * @param workspaceRoot Workspace root directory
   * @param workingFilePath Active working file for this workflow (sets CTRLYOKE_WORKING_FILE)
   * @returns CLI arguments and deferred mutations
   */
  async planMcpConfigArgs(
    mcpServerPath: string | undefined,
    workspaceRoot: string,
    workingFilePath?: string,
    additionalEnv?: Record<string, string>,
    userServers?: McpServerConfig[],
    stateRoot?: string,
    _secretEnvironment?: Readonly<Record<string, string>>
  ): Promise<HarnessAdapterPreparation> {
    if (!mcpServerPath && (!userServers || userServers.length === 0)) {
      return { cliArgs: [], mutations: [], diagnostics: [] };
    }

    const configArgs: string[] = [];
    const diagnostics: CompatibilityDiagnostic[] = [];

    if (mcpServerPath) {
      configArgs.push(
        "-c",
        CliMcpConfigGenerator.generateInlineTomlConfig(
          MCP_SERVER_IDS.CTRLYOKE,
          mcpServerPath,
          workspaceRoot,
          workingFilePath,
          additionalEnv,
          stateRoot
        )
      );

      configArgs.push(
        "-c",
        `mcp_servers.${MCP_SERVER_IDS.CTRLYOKE}.default_tools_approval_mode=${quoteTomlBasicString("approve")}`
      );
    }

    const usedServerKeys = new Set<string>(
      mcpServerPath
        ? [sanitizeCodexConfigKeySegment(MCP_SERVER_IDS.CTRLYOKE)]
        : []
    );
    for (const server of userServers ?? []) {
      const serverKey = sanitizeCodexConfigKeySegment(server.id);
      if (server.url && server.transport === MCP_TRANSPORTS.SSE) {
        Log.warn(
          `[CodexHarnessAdapter] Codex CLI does not support SSE MCP server "${server.id}". Skipping.`
        );
        continue;
      }

      if (!server.url && !server.command) {
        Log.warn(
          `[CodexHarnessAdapter] Codex CLI MCP server "${server.id}" is missing a command or URL. Skipping.`
        );
        continue;
      }

      if (usedServerKeys.has(serverKey)) {
        Log.warn(
          `[CodexHarnessAdapter] Codex MCP server ID "${server.id}" collides after key sanitization as "${serverKey}". Skipping server.`
        );
        continue;
      }
      usedServerKeys.add(serverKey);

      try {
        const serverArgs: string[] = [];
        if (server.url) {
          const headers = splitCodexHeaders(server.headers);
          serverArgs.push(
            "-c",
            CliMcpConfigGenerator.generateInlineTomlRemoteServerConfig(
              server.id,
              server.url,
              headers.staticValues,
              {
                defaultToolsApprovalMode:
                  server.autoApprove === true ? "approve" : undefined,
                disabledTools: server.deniedTools,
                envHttpHeaders: headers.envHttpHeaders,
                bearerTokenEnvVar: headers.bearerTokenEnvVar,
              }
            )
          );
        } else {
          const codexEnvironment = splitCodexEnvironment(server.env);

          serverArgs.push(
            "-c",
            CliMcpConfigGenerator.generateInlineTomlStdioServerConfig(
              server.id,
              server.command!,
              server.args,
              codexEnvironment.staticValues,
              {
                defaultToolsApprovalMode:
                  server.autoApprove === true ? "approve" : undefined,
                disabledTools: server.deniedTools,
                envVars: codexEnvironment.envVars,
              }
            )
          );
        }

        serverArgs.push(...this.buildToolApprovalOverrideArgs(server));
        configArgs.push(...serverArgs);
      } catch (error) {
        const reason = getErrorMessage(error);
        Log.warn(
          `[CodexHarnessAdapter] Failed to generate MCP config for server "${server.id}": ${reason}`
        );
        diagnostics.push({
          code: "mcp.server.skipped",
          severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
          harnessId: HARNESS_IDS.CODEX_CLI,
          capability: "mcp.server",
          state: {
            fidelity: "partial",
            mechanism: "native",
            verification: CAPABILITY_VERIFICATION_STATUSES.UNKNOWN,
          },
          message: `Codex CLI skipped MCP server "${server.id}": ${reason}`,
        });
      }
    }

    if (configArgs.length > 0) {
      Log.debug(
        `[CodexHarnessAdapter] Codex MCP config overrides added for ${configArgs.length / 2} server(s)`
      );
    }

    return {
      cliArgs: configArgs,
      mutations: [],
      diagnostics,
    };
  }

  /**
   * Check if Codex CLI is available on the system
   *
   * @returns True if CLI executable found
   */
  async checkAvailability(): Promise<boolean> {
    return HarnessAdapterUtils.checkCliAvailability(
      CodexHarnessAdapter.CLI_VERSION_COMMAND
    );
  }

  /**
   * Get Codex CLI version string
   *
   * @returns Version string if available
   */
  async getVersion(): Promise<string | undefined> {
    if (!this.versionPromise) {
      this.versionPromise = this.versionProbe
        ? this.versionProbe()
        : HarnessAdapterUtils.getCliVersion(
            CodexHarnessAdapter.CLI_VERSION_COMMAND,
            {
              parseVersion: (stdout) => {
                // Extract versions from both "codex version 0.1.2" and "codex-cli 0.1.2".
                const match = stdout.match(
                  /codex(?:-cli)?(?: version)?\s+([\d.]+)/i
                );
                return match ? match[1] : stdout;
              },
            }
          );
    }
    return this.versionPromise;
  }

  private async supportsHeadlessAppServer(): Promise<boolean> {
    if (!this.appServerSupportPromise) {
      this.appServerSupportPromise = this.getVersion()
        .then(isCodexAppServerVersionSupported)
        .catch((error: unknown) => {
          Log.warn(
            `[CodexHarnessAdapter] Could not determine whether app-server is supported; keeping exec mode: ${getErrorMessage(error)}`
          );
          return false;
        });
    }
    return this.appServerSupportPromise;
  }
}
