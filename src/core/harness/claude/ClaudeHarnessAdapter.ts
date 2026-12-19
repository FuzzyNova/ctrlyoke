import { reasoningEffortCapabilities } from "../shared/ReasoningCapabilities";
import { ClaudeReasoningEffortMapper } from "./ClaudeReasoningEffortMapper";
import * as path from "path";
import * as WorkflowPaths from "../../../utils/WorkflowPaths";
import * as fs from "fs/promises";
import { randomUUID } from "crypto";
import {
  IHarnessAdapter,
  HarnessConfig,
} from "../shared/interfaces/IHarnessAdapter";
import { installCommandFor } from "../shared/HarnessInstallCommand";
import {
  HARNESS_IDS,
  HEADLESS_SOURCE_MODES,
  STATUS_LINE_HARNESS_IDS,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
} from "../../../types/DashboardConstants";
import { INotificationMonitor } from "../shared/interfaces/INotificationMonitor";
import {
  IToolPermissionMapper,
  PermissionContext,
  ToolPermissionApplication,
  ToolPermissionConfig,
} from "../shared/interfaces/IToolPermissionMapper";
import { ClaudeNotificationMonitor } from "./ClaudeNotificationMonitor";
import { ClaudeToolPermissionMapper } from "./ClaudeToolPermissionMapper";
import { ClaudeSandboxMapper } from "./ClaudeSandboxMapper";
import { ClaudeLogParser } from "./ClaudeLogParser";
import { CliMcpConfigGenerator } from "../shared/CliMcpConfigGenerator";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../../../utils/ConfigurationUtils";
import { getClaudeModelName } from "../../../utils/ModelConstants";
import { resolveCliModelFlag } from "../shared/CliModelSelection";
import { isKnownClaudeModel } from "../../../utils/ModelRegistry";
import { Log } from "../../../utils/Log";
import { getErrorMessage } from "../../../utils/ErrorUtils";
import {
  HarnessAdapterUtils,
  hasCtrlYokeServer,
} from "../shared/HarnessAdapterUtils";
import { normalizeClaudeMcpServerId } from "../../../utils/ToolPermissionUtils";
import type { PromptFile } from "../../../types/CtrlYokeTypes";
import { CliParseUtils } from "../shared/CliParseUtils";
import {
  StatuslineManager,
  type StatuslineInstallResult,
} from "../shared/StatuslineManager";
import { ProviderStatuslineRegistration } from "../shared/ProviderStatuslineRegistration";
import { ClaudeStatuslineSidecar } from "./ClaudeStatuslineSidecar";
import {
  CLAUDE_EVENT_TYPES,
  CLAUDE_HOOK_CONFIG_TYPES,
  CLAUDE_SYSTEM_SUBTYPES,
} from "./ClaudeProtocolConstants";
import { ClaudeHeadlessControlChannel } from "./ClaudeHeadlessControlChannel";
import type { HeadlessControlChannelOptions } from "../shared/IHeadlessControlChannel";
import type { HarnessQuotaSnapshot } from "../../../types/UsageTypes";
import type {
  CliExecutionSidecar,
  CliExecutionSidecarDeps,
} from "../shared/interfaces/IHarnessAdapter";
import type { BaseCliEvent } from "../shared/interfaces/ILogParser";
import {
  capabilitySuiteVerification,
  HEADLESS_STEERING_SUITE_REFERENCE,
  type HarnessCapabilityFacts,
} from "../../../types/CompatibilityTypes";
import { parseArgString } from "../../../utils/CliArgParser";
import type {
  HookEvent,
  PromptStep,
  WorkflowStep,
  McpServerConfig,
  UserHookConfig,
} from "../../../types/CtrlYokeTypes";
import type { ResolvedProperties } from "../../../utils/SettingsPropertyResolver";
import {
  applyPreparedMutations,
  type HarnessAdapterPreparation,
  type PreparedMutation,
} from "../shared/interfaces/PreparedMutation";
import {
  CTRLYOKE_ENV_VARS,
  type SessionProbeResult,
} from "../../../types/DashboardConstants";

const CLAUDE_MCP_FILTERING_CAPABILITY = {
  fidelity: "exact",
  mechanism: "translated-cli",
  verification: capabilitySuiteVerification([">=2.1.17"]),
} as const;

const CLAUDE_IMAGE_INPUT_CAPABILITY = {
  fidelity: "exact",
  mechanism: "native",
  verification: capabilitySuiteVerification([">=2.1.17"]),
} as const;

const CLAUDE_HEADLESS_STEERING_CAPABILITY = {
  fidelity: CAPABILITY_FIDELITIES.EXACT,
  mechanism: CAPABILITY_MECHANISMS.NATIVE,
  verification: capabilitySuiteVerification(
    [">=2.1.325"],
    HEADLESS_STEERING_SUITE_REFERENCE
  ),
} as const;

function mergeClaudeSettings(
  settingsJson: string,
  fragment?: Record<string, unknown>
): string {
  if (!fragment) return settingsJson;
  const settings = JSON.parse(settingsJson) as Record<string, unknown>;
  return JSON.stringify({ ...settings, ...fragment });
}

/**
 * Claude CLI Harness
 *
 * Implements all Claude-specific logic using composition pattern:
 * - Log file monitoring and Stop hook for completion detection
 * - Stream-json stdout adaptation for the shared Claude log event mapper
 * - Tool permission conversion with Anthropic tool name format (Bash, Write)
 * - MCP server configuration with "type": "stdio"
 * - Session discovery via log file analysis
 *
 * This provider aggregates four specialized components:
 * - ClaudeNotificationMonitor: Monitors Stop hook notifications
 * - ClaudeToolPermissionMapper: Converts permissions to CLI arguments
 * - CliMcpConfigGenerator: Generates MCP configuration files (shared)
 *
 * Usage:
 * ```typescript
 * const provider = new ClaudeHarnessAdapter();
 * const integration = new CliIntegration(provider, context);
 * ```
 */
export class ClaudeHarnessAdapter implements IHarnessAdapter {
  /**
   * @param onProviderUsageUpdate Receives quota from headless runs'
   *   `rate_limit_event`; interactive runs report it through the statusline
   *   sidecar instead (`startExecutionSidecar`).
   */
  constructor(onProviderUsageUpdate?: (quota: HarnessQuotaSnapshot) => void) {
    this.logParser = new ClaudeLogParser(onProviderUsageUpdate);
  }

  probeResumableSession(sessionId: string): SessionProbeResult {
    return this.logParser.probeSessionId(sessionId);
  }
  private static readonly CLI_COMMAND = "claude";
  static readonly CLI_VERSION_COMMAND = `${ClaudeHarnessAdapter.CLI_COMMAND} --version`;
  static readonly CLI_HELP_COMMAND = `${ClaudeHarnessAdapter.CLI_COMMAND} --help`;

  private static readonly statuslineManager =
    StatuslineManager.forStatusLineHarness(STATUS_LINE_HARNESS_IDS.CLAUDE);

  /** Tracks per-prompt hook settings files for cleanup */
  private hookSettingsPaths: string[] = [];
  private readonly statuslineRegistration = new ProviderStatuslineRegistration({
    manager: ClaudeHarnessAdapter.statuslineManager,
    logPrefix: "ClaudeHarnessAdapter",
    harnessLabel: "Claude",
    snapshotPrefix: "claude",
    tokenEnvironmentVariable: "CTRLYOKE_CLAUDE_STATUSLINE_TOKEN",
    directoryEnvironmentVariable: "CTRLYOKE_CLAUDE_STATUSLINE_DIR",
  });
  private statusLineSidecar: ClaudeStatuslineSidecar | undefined;

  consumeStatuslineInstallResult(): StatuslineInstallResult | undefined {
    return this.statuslineRegistration.consumeInstallResult();
  }

  shouldRetainWorkflowArtifactsForReuse(): boolean {
    // Turns sent to a running terminal do not rebuild CLI arguments. Keep the prompt-scoped
    // --settings file and statusline lease alive with the reusable PTY because
    // Claude hot-reloads settings in running sessions; restoring the user
    // settings file would otherwise reload after the --settings file is gone
    // and silently remove both completion hooks and statusline reporting.
    return true;
  }

  readonly config: HarnessConfig = {
    name: "claude",
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    displayName: "Claude Code CLI",
    terminalName: "Claude",
    installCommand: installCommandFor({
      posix: "curl -fsSL https://claude.ai/install.sh | bash",
      windows: "irm https://claude.ai/install.ps1 | iex",
    }),
    npmPackage: "@anthropic-ai/claude-code",
    versionPolicy: {
      minimum: "2.1.94",
      testedWith: "2.1.352",
      updateCommand: "claude update",
    },
    shouldStreamHeadlessOutput: true,
    inlinesGeneratedPromptOnStdin: true,

    // Claude uses Stop hook for reliable completion detection in interactive mode
    usesInteractiveNotificationMonitor: true,
  };

  readonly notificationMonitor: INotificationMonitor =
    new ClaudeNotificationMonitor();
  readonly toolPermissionMapper: IToolPermissionMapper =
    new ClaudeToolPermissionMapper();
  readonly sandboxMapper = new ClaudeSandboxMapper();
  readonly reasoningEffortMapper = new ClaudeReasoningEffortMapper();
  get capabilities(): HarnessCapabilityFacts {
    return {
      permissions: this.toolPermissionMapper.capabilities,
      sandbox: this.sandboxMapper.capabilities,
      reasoning: reasoningEffortCapabilities("claude-cli"),
      hooks: ClaudeNotificationMonitor.CAPABILITIES,
      mcp: {
        perServerToolFiltering: CLAUDE_MCP_FILTERING_CAPABILITY,
      },
      promptInputs: { images: CLAUDE_IMAGE_INPUT_CAPABILITY },
      headlessControl: { steering: CLAUDE_HEADLESS_STEERING_CAPABILITY },
    };
  }
  readonly logParser: ClaudeLogParser;
  readonly headlessSource = HEADLESS_SOURCE_MODES.STDOUT;

  /**
   * Adapt Claude's stream-json stdout to the event vocabulary consumed by
   * ClaudeLogParser. The log parser remains the only event mapper.
   */
  parseHeadlessStdout(stdout: string): BaseCliEvent[] {
    const { objects } = CliParseUtils.extractJsonObjectsFromStream(stdout);

    return objects.map((event) => {
      const normalized = { ...event };

      if (typeof event.session_id === "string") {
        normalized.sessionId = event.session_id;
      }
      if (event.tool_use_result !== undefined) {
        normalized.toolUseResult = event.tool_use_result;
      }

      return normalized as BaseCliEvent;
    });
  }

  /** Extract the session ID from Claude's system/init event. */
  extractSessionIdFromStdout(chunk: string): string | undefined {
    const { objects } = CliParseUtils.extractJsonObjectsFromStream(chunk);
    const initEvent = objects.find(
      (event) =>
        event.type === CLAUDE_EVENT_TYPES.SYSTEM &&
        event.subtype === CLAUDE_SYSTEM_SUBTYPES.INIT &&
        typeof event.session_id === "string"
    );
    return initEvent?.session_id as string | undefined;
  }

  /**
   * Build complete CLI arguments array for Claude CLI execution
   *
   * Handles all Claude-specific arguments including:
   * - MCP configuration (when dynamic queue extension enabled)
   * - Print mode and output format (-p, --output-format stream-json, --verbose)
   * - Model selection (with validation and fallback)
   * - Workspace directories (--add-dir)
   * - Session management (-r resume with explicit session ID only, no -c flag)
   * - Tool permissions (headless mode only)
   * - Stop hook settings (interactive mode only)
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
    _isInteractive: boolean,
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
      secretEnvironment?: Readonly<Record<string, string>>;
      workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
    },
    workspaceRoots?: readonly string[],
    approvedExternalRoots?: readonly string[]
  ): Promise<HarnessAdapterPreparation> {
    const args: string[] = [];
    const statusLineToken = randomUUID();

    // Use resolved properties if available (from SettingsPropertyResolver three-tier precedence)
    const resolvedModel = workflowContext?.resolvedProperties?.model;
    const resolvedResumeSession =
      workflowContext?.resolvedProperties?.resumeSession;

    // MCP configuration (when dynamic queue extension is enabled)
    const mcpPreparation = await HarnessAdapterUtils.planMcpConfigBlock(
      workflowContext,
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
      // Auto-approve ctrlyoke MCP tools only when the ctrlyoke server is included
      // Claude uses mcp__servername pattern to match all tools from a server
      if (
        workflowContext?.resolvedProperties &&
        hasCtrlYokeServer(workflowContext.resolvedProperties)
      ) {
        args.push("--allowed-tools", "mcp__ctrlyoke");
        Log.debug("[ClaudeHarnessAdapter] ctrlyoke MCP tools auto-approved");
      }

      // Auto-approve user-defined MCP server tools based on autoApprove config
      const mcpServers = workflowContext?.resolvedProperties?.mcpServers ?? [];
      for (const server of mcpServers) {
        if (typeof server === "object" && server.autoApprove) {
          if (server.autoApprove === true) {
            // Approve all tools from this server
            const normalizedServerId = normalizeClaudeMcpServerId(server.id);
            args.push("--allowed-tools", `mcp__${normalizedServerId}`);
            Log.debug(
              `[ClaudeHarnessAdapter] Auto-approved all tools from MCP server: ${server.id}`
            );
          } else if (Array.isArray(server.autoApprove)) {
            // Approve specific tool patterns
            for (const pattern of server.autoApprove) {
              const normalizedServerId = normalizeClaudeMcpServerId(server.id);
              args.push(
                "--allowed-tools",
                `mcp__${normalizedServerId}__${pattern}`
              );
            }
            Log.debug(
              `[ClaudeHarnessAdapter] Auto-approved ${server.autoApprove.length} tool pattern(s) from MCP server: ${server.id}`
            );
          }
        }
      }
    }

    // Headless-specific flags are added by buildHeadlessArgs().

    // Model selection with validation - use resolved property if available
    const model = this.validateAndGetModel(resolvedModel);
    if (model) {
      args.push("--model", model);
    }

    // Agent handling is done via buildPromptSections() → createCategorizedPromptFiles().
    // AgentExpander reads the agent file and injects <agentInstructions> into the prompt.
    // This fixes the previously broken Claude CLI --agent flag (GitHub issue #9930).

    // Add workspace directories
    if (workspaceRoot) {
      const workspaceDirs = HarnessAdapterUtils.getWorkspaceDirs(
        workspaceRoot,
        workspaceRoots,
        approvedExternalRoots,
        workflowContext
      );
      workspaceDirs.forEach((dir) => {
        args.push("--add-dir", dir);
      });
    }

    // Session management: Resume with explicit session ID only
    // NOTE: We don't use the `-c` flag (continue most recent session) because:
    // 1. It's global across all projects, not workspace-specific
    // 2. Could accidentally resume a session from a different project
    // 3. No guarantee which session it will resume if user has multiple Claude instances
    // Instead, we only resume when resumeSession is true AND we have an explicit session ID.
    const shouldResume = HarnessAdapterUtils.shouldResumeSession(
      resolvedResumeSession,
      sessionId
    );
    if (shouldResume) {
      args.push("-r", sessionId!);
      Log.info(`[ClaudeHarnessAdapter] Resuming session: ${sessionId}`);
    } else if (resolvedResumeSession && !sessionId) {
      Log.warn(
        "[ClaudeHarnessAdapter] Resume requested but no session ID available"
      );
    } else {
      Log.info("[ClaudeHarnessAdapter] Starting new session");
    }

    // Extra CLI flags from additionalArgs (injected before tool permission args).
    // IMPORTANT: Must come before tool permissions — Claude's --disallowedTools is variadic
    // and will consume any flags that follow it.
    const appendTokens = parseArgString(
      workflowContext?.resolvedProperties?.additionalArgs ?? ""
    );
    if (appendTokens.length > 0) {
      args.push(...appendTokens);
      Log.info(
        `[ClaudeHarnessAdapter] Extra CLI args applied (${appendTokens.length} tokens)`
      );
    }

    // Hook setup (interactive notification hooks + headless user hooks) is dispatched
    // by CliIntegration.runExecutionSession() via buildNotificationHookArgs() /
    // buildHeadlessUserHookArgs() — not here in buildCliArgs().
    // NOTE: For headless Claude, CliIntegration prepends hook args to baseArgs so that
    // --settings appears before --disallowedTools (which is variadic and would consume it).
    // Permission preparation is similarly dispatched by CliIntegration — not here.
    // IMPORTANT: CliIntegration appends permission args last, so --disallowedTools (variadic)
    // is always the final group of flags and cannot accidentally consume other flags.

    // Note: Prompt is NOT included here - it's a positional argument
    // handled by the execution methods

    return {
      cliArgs: args,
      mutations: [
        {
          description: "Prepare Claude statusline usage tracking",
          apply: async () => {
            this.statusLineSidecar?.stop();
            this.statusLineSidecar = undefined;
            this.statuslineRegistration.reset(statusLineToken);
            if (
              workspaceRoot &&
              ConfigurationUtils.getStatusLineHarnessSettings(
                STATUS_LINE_HARNESS_IDS.CLAUDE
              ).enabled
            ) {
              await this.statuslineRegistration.register(
                extensionPath,
                workspaceRoot
              );
            }
          },
        },
        ...mcpPreparation.mutations,
      ],
      diagnostics: mcpPreparation.diagnostics,
    };
  }

  startExecutionSidecar(
    deps: CliExecutionSidecarDeps
  ): CliExecutionSidecar | undefined {
    const snapshotPath = this.statuslineRegistration.snapshotPath;
    if (!snapshotPath) {
      return undefined;
    }
    // A sidecar kept alive with a reused terminal watches this same file.
    this.statusLineSidecar?.stop();
    this.statusLineSidecar = new ClaudeStatuslineSidecar({
      snapshotPath,
      onProviderUsageUpdate: deps.onProviderUsageUpdate,
    });
    return this.statusLineSidecar;
  }

  /** The `--model` value for a step, or `undefined` for no flag. */
  private validateAndGetModel(requestedModel?: string): string | undefined {
    return resolveCliModelFlag(requestedModel, {
      logLabel: "ClaudeHarnessAdapter",
      defaultModel: ConfigurationUtils.getClaudeCliModel(),
      // Anything Claude Code itself listed (a new alias, a pinned version),
      // then static aliases, pinned IDs and Copilot-style names.
      recognize: (model) =>
        isKnownClaudeModel(model) ? model : getClaudeModelName(model),
      acceptedFormats:
        "aliases (sonnet, opus, haiku), full model IDs (claude-opus-4-6, Bedrock or Vertex IDs, Bedrock ARNs), or Copilot-style names (claude-sonnet-4.5)",
    });
  }

  /**
   * Set up ctrlyoke notification hooks (Stop hook + user hooks) for interactive mode.
   * Writes hook settings to a temp file and returns ["--settings", path] for Claude CLI.
   * Uses unique filenames per prompt to avoid parallel workflow collisions.
   */
  async buildNotificationHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]> {
    const preparation = await this.planNotificationHookArgs(
      extensionPath,
      workspaceRoot,
      promptIndex,
      workingFilePath,
      userHooks,
      enabledNotificationHookEvents
    );
    await applyPreparedMutations(preparation.mutations);
    return preparation.cliArgs;
  }

  async planNotificationHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[],
    sandboxSettings?: Record<string, unknown>
  ): Promise<HarnessAdapterPreparation> {
    const scriptPath = path.join(
      extensionPath,
      "out",
      "scripts",
      "ctrlyoke-claude-hook.js"
    );
    const notifyDir =
      this.notificationMonitor.getNotificationDirectory(workspaceRoot);
    const hookConfig = this.notificationMonitor.buildHookConfig(
      scriptPath,
      notifyDir,
      workspaceRoot,
      userHooks,
      [
        ...new Set<HookEvent>([
          "sessionStart",
          "stop",
          ...enabledNotificationHookEvents,
        ]),
      ]
    );
    if (hookConfig.type !== CLAUDE_HOOK_CONFIG_TYPES.JSON_STRING) {
      throw new Error("Unexpected hook config type for Claude CLI");
    }
    const hookFileName = ClaudeHarnessAdapter.buildHookSettingsFileName(
      promptIndex,
      workingFilePath
    );
    const settingsPath = this.getHookSettingsPath(workspaceRoot, hookFileName);
    return {
      cliArgs: ["--settings", settingsPath],
      mutations: [
        this.createHookSettingsMutation(
          settingsPath,
          mergeClaudeSettings(hookConfig.config, sandboxSettings),
          "Write Claude notification hook settings"
        ),
      ],
      diagnostics: [],
    };
  }

  /**
   * Build a unique hook settings filename for a prompt.
   *
   * Format: `claude-hook-settings-<stem>-p<promptIndex>.json`
   * Follows the same pattern as CopilotHarnessAdapter.buildHookFileName().
   */
  private static buildHookSettingsFileName(
    promptIndex: number,
    workingFilePath?: string
  ): string {
    let stem: string;
    if (workingFilePath) {
      stem = WorkflowPaths.runArtifactStem(workingFilePath);
    } else {
      stem = String(Date.now());
    }
    const safeStem = stem.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-");
    return `${PATH_CONSTANTS.CLAUDE_HOOK_SETTINGS_PREFIX}${safeStem}-p${promptIndex}.json`;
  }

  /**
   * Set up user-only hooks for headless execution.
   * No ctrlyoke notification hooks are included since headless uses process-exit for completion.
   * Returns ["--settings", path] — CliIntegration prepends this to baseArgs so it appears
   * before --disallowedTools (which is variadic and would consume later flags).
   */
  async buildHeadlessUserHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<string[]> {
    const preparation = await this.planHeadlessUserHookArgs(
      extensionPath,
      workspaceRoot,
      promptIndex,
      workingFilePath,
      userHooks,
      enabledNotificationHookEvents
    );
    await applyPreparedMutations(preparation.mutations);
    return preparation.cliArgs;
  }

  async planHeadlessUserHookArgs(
    extensionPath: string,
    workspaceRoot: string,
    promptIndex: number,
    workingFilePath: string | undefined,
    userHooks: UserHookConfig[] | undefined,
    enabledNotificationHookEvents: HookEvent[],
    sandboxSettings?: Record<string, unknown>
  ): Promise<HarnessAdapterPreparation> {
    const settingsJson =
      enabledNotificationHookEvents.length > 0
        ? (() => {
            const hookConfig = this.notificationMonitor.buildHookConfig(
              path.join(
                extensionPath,
                "out",
                "scripts",
                "ctrlyoke-claude-hook.js"
              ),
              this.notificationMonitor.getNotificationDirectory(workspaceRoot),
              workspaceRoot,
              userHooks,
              enabledNotificationHookEvents
            );
            if (hookConfig.type !== CLAUDE_HOOK_CONFIG_TYPES.JSON_STRING) {
              throw new Error("Unexpected hook config type for Claude CLI");
            }
            return hookConfig.config;
          })()
        : ClaudeNotificationMonitor.buildUserOnlyConfig(userHooks ?? []);
    const hookFileName = ClaudeHarnessAdapter.buildHookSettingsFileName(
      promptIndex,
      workingFilePath
    );
    const settingsPath = this.getHookSettingsPath(workspaceRoot, hookFileName);
    return {
      cliArgs: ["--settings", settingsPath],
      mutations: [
        this.createHookSettingsMutation(
          settingsPath,
          mergeClaudeSettings(settingsJson, sandboxSettings),
          "Write Claude headless hook settings"
        ),
      ],
      diagnostics: [],
    };
  }

  private getHookSettingsPath(
    workspaceRoot: string,
    hookFileName: string
  ): string {
    return path.join(
      workspaceRoot,
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.TEMP_DIR,
      hookFileName
    );
  }

  private createHookSettingsMutation(
    settingsPath: string,
    content: string,
    description: string
  ): PreparedMutation {
    return {
      path: settingsPath,
      intendedContent: content,
      description,
      apply: async () => {
        await fs.mkdir(path.dirname(settingsPath), { recursive: true });
        await fs.writeFile(settingsPath, content, "utf-8");
        this.hookSettingsPaths.push(settingsPath);
        Log.debug(`[ClaudeHarnessAdapter] Configured Claude hook settings`);
      },
      restore: async () => {
        await fs.unlink(settingsPath).catch(() => undefined);
      },
    };
  }

  /**
   * Build CLI arguments for tool permissions.
   * Called for both interactive and headless modes by CliIntegration.runExecutionSession().
   * Permission args are appended last so --disallowedTools (variadic) is always final.
   */
  async prepareToolPermissions(
    toolPermissions: ToolPermissionConfig | null | undefined,
    context: PermissionContext
  ): Promise<ToolPermissionApplication> {
    const config =
      ConfigurationUtils.resolveSpawnToolPermissions(toolPermissions);
    if (config === null) {
      return { cliArgs: [], diagnostics: [] };
    }
    return this.toolPermissionMapper.prepare(config, {
      ...context,
      cliVersion: context.cliVersion ?? (await this.getVersion()),
    });
  }

  /**
   * Delete hook settings files written for the previous prompt before building hooks for the next.
   * Prevents .ctrlyoke/temp/ from accumulating per-prompt settings files across a workflow.
   * Claude reads only the specific --settings file passed per prompt, so old files don't affect
   * behavior, but cleaning them avoids temp dir clutter between prompts.
   */
  async cleanupPreviousPromptHooks(_workspaceRoot: string): Promise<void> {
    for (const settingsPath of this.hookSettingsPaths) {
      await fs.unlink(settingsPath).catch(() => {});
    }
    this.hookSettingsPaths = [];
  }

  /**
   * Return additional file paths to delete after workflow cleanup.
   * Includes all per-prompt hook settings files created during interactive and headless sessions.
   */
  getAdditionalCleanupFilePaths(_workspaceRoot: string): string[] {
    return [
      ...this.hookSettingsPaths,
      ...this.statuslineRegistration.snapshotPaths,
    ];
  }

  async cleanupWorkspaceArtifacts(
    _workspaceRoot: string,
    _workingFilePath?: string
  ): Promise<void> {
    this.statusLineSidecar?.stop();
    this.statusLineSidecar = undefined;
    for (const snapshotPath of this.statuslineRegistration.snapshotPaths) {
      await fs.unlink(snapshotPath).catch(() => undefined);
    }
  }

  /**
   * Build CLI arguments for headless mode
   *
   * Headless prompt text is sent as the first stream-json user message.
   *
   * @param baseArgs Base arguments array
   * @param _prompt Prompt text is delivered by the control channel
   * @returns Complete arguments array
   */
  buildHeadlessArgs(baseArgs: string[], _prompt: string): string[] {
    return [
      "-p", // Print mode (non-interactive)
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json", // JSON streaming for parsing
      "--verbose", // Include detailed information
      ...baseArgs,
    ];
  }

  createHeadlessControlChannel(
    _promptText: string,
    options: HeadlessControlChannelOptions
  ): ClaudeHeadlessControlChannel {
    return new ClaudeHeadlessControlChannel(options);
  }

  /**
   * Build CLI arguments for interactive TUI mode
   *
   * Claude interactive mode: claude "prompt text" [args...] (no -p flag = interactive)
   * Note: buildCliArgs() already filtered out headless-only flags when isInteractive=true
   *
   * @param baseArgs Base arguments array (from buildCliArgs with isInteractive=true)
   * @param promptText The prompt text to include
   * @returns Complete arguments array
   */
  buildInteractiveArgs(baseArgs: string[], promptText: string): string[] {
    return [promptText, ...baseArgs];
  }

  /**
   * Plan MCP server configuration arguments for Claude CLI
   *
   * Claude CLI uses --mcp-config <file> format.
   * Config file format: JSON with "type": "stdio".
   *
   * @param mcpServerPath Absolute path to MCP server executable
   * @param workspaceRoot Workspace root directory
   * @param workingFilePath Active working file for this workflow (sets CTRLYOKE_WORKING_FILE)
   * @returns CLI arguments and deferred config-file mutations
   */
  async planMcpConfigArgs(
    mcpServerPath: string | undefined,
    workspaceRoot: string,
    workingFilePath?: string,
    additionalEnv?: Record<string, string>,
    userServers?: McpServerConfig[],
    stateRoot?: string,
    secretEnvironment?: Readonly<Record<string, string>>
  ): Promise<HarnessAdapterPreparation> {
    try {
      // Generate MCP config JSON using shared utility
      // Claude CLI requires "type": "stdio"
      const secretOptions = HarnessAdapterUtils.createMcpSecretConfigOptions(
        (name) => `\${${name}}`,
        secretEnvironment
      );
      let configJson: string;
      if (mcpServerPath && userServers && userServers.length > 0) {
        // ctrlyoke server + user-defined servers
        configJson = CliMcpConfigGenerator.generateJsonConfigWithUserServers(
          mcpServerPath,
          workspaceRoot,
          userServers,
          { type: "stdio" },
          workingFilePath,
          additionalEnv,
          undefined,
          stateRoot,
          secretOptions
        );
      } else if (mcpServerPath) {
        // ctrlyoke server only
        configJson = CliMcpConfigGenerator.generateJsonConfig(
          mcpServerPath,
          workspaceRoot,
          { type: "stdio" },
          workingFilePath,
          additionalEnv,
          stateRoot,
          secretOptions
        );
      } else if (userServers && userServers.length > 0) {
        // User-defined servers only (no ctrlyoke server)
        configJson = CliMcpConfigGenerator.generateUserServersOnlyConfig(
          userServers,
          undefined,
          secretOptions
        );
      } else {
        return { cliArgs: [], mutations: [], diagnostics: [] };
      }

      // Write to temp directory — use unique name per execution to avoid parallel workflow collisions
      const configPath = this.getMcpConfigFilePath(
        workingFilePath,
        workspaceRoot,
        additionalEnv?.[CTRLYOKE_ENV_VARS.STEP_TARGET]
      )!;
      return {
        cliArgs: ["--mcp-config", configPath],
        mutations: [
          CliMcpConfigGenerator.createFileMutation(
            configPath,
            configJson,
            "Write Claude MCP configuration"
          ),
        ],
        diagnostics: [],
      };
    } catch (error) {
      // MCP config generation failed - return null to continue without MCP
      return { cliArgs: [], mutations: [], diagnostics: [] };
    }
  }

  /**
   * Return the path of the MCP config file this provider writes.
   * Used by CliIntegration to delete the file after the workflow finishes.
   */
  getMcpConfigFilePath(
    workingFilePath: string | undefined,
    workspaceRoot: string,
    stepTarget?: string
  ): string {
    return CliMcpConfigGenerator.getConfigFilePath(
      workingFilePath,
      workspaceRoot,
      "mcp-config-claude",
      stepTarget
    );
  }

  /**
   * Strip inherited Claude Code session markers so the spawned Claude CLI
   * behaves like a normal top-level launch instead of a nested child session.
   * Without this, when ctrlyoke itself is driven from inside an active Claude
   * Code session (e.g. an agent automating ctrlyoke), the spawned interactive
   * Claude CLI inherits CLAUDE_CODE_CHILD_SESSION and disables transcript
   * saving — which breaks ctrlyoke's own interactive parsing, since
   * ClaudeLogParser.discoverSessionLog() reads the on-disk JSONL transcript
   * as its only source of session ID, text, tool calls, and completion
   * signal for interactive mode. CLAUDECODE unset separately so the CLI
   * doesn't refuse to start; the MESSAGING_* vars unset so the child doesn't
   * appear to share the outer session's IPC channel.
   */
  getInteractiveSpawnEnv(): NodeJS.ProcessEnv {
    const env = {
      ...HarnessAdapterUtils.buildProcessEnv(),
      ...this.statuslineRegistration.buildSpawnEnv(),
    };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_CHILD_SESSION;
    delete env.CLAUDE_CODE_SESSION_ID;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    delete env.CLAUDE_CODE_EXECPATH;
    delete env.CLAUDE_CODE_MESSAGING_SOCKET;
    delete env.CLAUDE_CODE_MESSAGING_TOKEN;
    return env;
  }

  getHeadlessSpawnEnv(): NodeJS.ProcessEnv {
    return this.statuslineRegistration.buildSpawnEnv();
  }

  /**
   * Check if Claude CLI is available on the system
   *
   * @returns True if CLI executable found
   */
  async checkAvailability(): Promise<boolean> {
    return HarnessAdapterUtils.checkCliAvailability(
      ClaudeHarnessAdapter.CLI_VERSION_COMMAND
    );
  }

  /**
   * Get Claude CLI version string
   *
   * @returns Version string if available, undefined if error
   */
  async getVersion(): Promise<string | undefined> {
    return HarnessAdapterUtils.getCliVersion(
      ClaudeHarnessAdapter.CLI_VERSION_COMMAND
    );
  }

  /**
   * Check whether stderr or an error describes a rejected Claude session.
   *
   * This classifies a process result so the runner can retry without
   * the resume flag; it is intentionally a provider concern, not output
   * parsing.
   */
  isRecoverableSessionError(
    input: string | Error | { stderr?: string }
  ): boolean {
    const message =
      typeof input === "string"
        ? input
        : input instanceof Error
          ? getErrorMessage(input)
          : (input.stderr ?? "");
    return (
      message.includes("--resume requires a valid session ID") ||
      message.includes("Session IDs must be in UUID format") ||
      message.includes("No conversation found with session ID")
    );
  }
}
