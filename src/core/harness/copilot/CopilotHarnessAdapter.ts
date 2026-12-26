import { reasoningEffortCapabilities } from "../shared/ReasoningCapabilities";
import { CopilotReasoningEffortMapper } from "./CopilotReasoningEffortMapper";
import { SANDBOX_CAVEAT_CODE } from "../../../types/CompatibilityTypes";
import {
  UnsupportedSandboxMapper,
  unsupportedSandboxCapabilities,
} from "../shared/SandboxCapabilities";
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
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  HARNESS_IDS,
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HEADLESS_PROMPT_DELIVERIES,
  HEADLESS_SOURCE_MODES,
  PERMISSION_MODES,
  STATUS_LINE_HARNESS_IDS,
  TOKEN_TOTAL_CONFIDENCE,
} from "../../../types/DashboardConstants";
import { INotificationMonitor } from "../shared/interfaces/INotificationMonitor";
import {
  IToolPermissionMapper,
  PermissionContext,
  ToolPermissionApplication,
  ToolPermissionConfig,
} from "../shared/interfaces/IToolPermissionMapper";
import type { UniversalCliOutput } from "../../../types/CliOutputTypes";
import { CopilotNotificationMonitor } from "./CopilotNotificationMonitor";
import { CopilotToolPermissionMapper } from "./CopilotToolPermissionMapper";
import { CopilotLogParser } from "./CopilotLogParser";
import { CliMcpConfigGenerator } from "../shared/CliMcpConfigGenerator";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../../../utils/ConfigurationUtils";
import { isCliModelSupported } from "../../../utils/ModelRegistry";
import { resolveCliModelFlag } from "../shared/CliModelSelection";
import { getErrorMessage } from "../../../utils/ErrorUtils";
import { Log } from "../../../utils/Log";
import { repoToplevel } from "../../../utils/GitUtils";
import { isPathWithinDirectory } from "../../../utils/PathSecurity";
import {
  HarnessAdapterUtils,
  hasCtrlYokeServer,
} from "../shared/HarnessAdapterUtils";
import { CliParseUtils } from "../shared/CliParseUtils";
import {
  StatuslineManager,
  type StatuslineInstallResult,
} from "../shared/StatuslineManager";
import { ProviderStatuslineRegistration } from "../shared/ProviderStatuslineRegistration";
import type { BaseCliEvent } from "../shared/interfaces/ILogParser";
import {
  capabilitySuiteVerification,
  HEADLESS_STEERING_SUITE_REFERENCE,
  type CompatibilityDiagnostic,
  type HarnessCapabilityFacts,
} from "../../../types/CompatibilityTypes";
import { getCliFlagValues, parseArgString } from "../../../utils/CliArgParser";
import {
  COPILOT_CONFIG_DIR_FLAG,
  getCopilotConfigDirArg,
} from "../../../utils/HarnessHome";
import type {
  HookEvent,
  PromptFile,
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
  COPILOT_CLI_FLAGS,
  COPILOT_EVENT_TYPES,
} from "./CopilotProtocolConstants";
import {
  CTRLYOKE_ENV_VARS,
  type SessionProbeResult,
} from "../../../types/DashboardConstants";
import { CopilotHeadlessControlChannel } from "./CopilotHeadlessControlChannel";
import type { HeadlessControlChannelOptions } from "../shared/IHeadlessControlChannel";
import { versionSatisfies } from "../../../utils/HarnessVersion";

export const COPILOT_ACP_MIN_VERSION = "1.0.112";

const COPILOT_MCP_FILTERING_CAPABILITY = {
  fidelity: "exact",
  mechanism: "translated-cli",
  verification: capabilitySuiteVerification([">=0.0.384"]),
} as const;

const COPILOT_IMAGE_INPUT_CAPABILITY = {
  fidelity: "exact",
  mechanism: "native",
  verification: capabilitySuiteVerification([">=0.0.384"]),
} as const;

const COPILOT_HEADLESS_STEERING_CAPABILITY = {
  fidelity: CAPABILITY_FIDELITIES.EXACT,
  mechanism: CAPABILITY_MECHANISMS.NATIVE,
  verification: capabilitySuiteVerification(
    [`>=${COPILOT_ACP_MIN_VERSION}`],
    HEADLESS_STEERING_SUITE_REFERENCE
  ),
} as const;

/**
 * Copilot CLI Harness
 *
 * Implements all Copilot-specific logic using composition pattern:
 * - Log file monitoring and sessionEnd hook for completion detection
 * - JSONL output adaptation in headless mode (--output-format json)
 * - Tool permission conversion with read-only tool filtering
 * - MCP server configuration with "local" type and tools field
 * - Session ID from result.sessionId in JSON output; log file discovery as fallback
 *
 * This provider aggregates four specialized components:
 * - CopilotNotificationMonitor: Monitors sessionEnd hook notifications
 * - CopilotToolPermissionMapper: Converts permissions to CLI arguments
 * - CliMcpConfigGenerator: Generates MCP configuration files (shared)
 *
 * Usage:
 * ```typescript
 * const provider = new CopilotHarnessAdapter();
 * const integration = new CliIntegration(provider, context);
 * ```
 */
export class CopilotHarnessAdapter implements IHarnessAdapter {
  private static readonly CLI_COMMAND = "copilot";
  static readonly CLI_VERSION_COMMAND = `${CopilotHarnessAdapter.CLI_COMMAND} --version`;
  static readonly CLI_HELP_COMMAND = `${CopilotHarnessAdapter.CLI_COMMAND} --help`;

  private static readonly statuslineManager =
    StatuslineManager.forStatusLineHarness(STATUS_LINE_HARNESS_IDS.COPILOT);
  private headlessAcpSupportPromise?: Promise<boolean>;

  readonly config: HarnessConfig = {
    name: "copilot",
    harnessId: HARNESS_IDS.COPILOT_CLI,
    displayName: "GitHub Copilot CLI",
    terminalName: "Copilot",
    installCommand: installCommandFor({
      posix: "curl -fsSL https://gh.io/copilot-install | bash",
      windows: "winget install GitHub.Copilot",
    }),
    npmPackage: "@github/copilot",
    versionPolicy: {
      minimum: "1.0.19",
      testedWith: "1.0.129",
      updateCommand: "copilot update",
    },
    shouldStreamHeadlessOutput: true,
    inlinesGeneratedPromptOnStdin: true,
    headlessPromptDelivery: HEADLESS_PROMPT_DELIVERIES.STDIN,

    // Copilot uses sessionEnd hook for reliable completion detection in interactive mode
    usesInteractiveNotificationMonitor: true,

    // Headless mode uses --output-format json, so output is structured events (not raw text).
    rawTextOutput: false,
  };

  readonly notificationMonitor: INotificationMonitor =
    new CopilotNotificationMonitor();
  readonly toolPermissionMapper: IToolPermissionMapper =
    new CopilotToolPermissionMapper();
  readonly sandboxMapper = new UnsupportedSandboxMapper(
    HARNESS_IDS.COPILOT_CLI,
    unsupportedSandboxCapabilities(SANDBOX_CAVEAT_CODE.COPILOT_UNUSABLE),
    {
      // Turns off a sandbox enabled in ~/.copilot/settings.json; an
      // organization policy that requires sandboxing still wins.
      cliArgs: ["--no-sandbox"],
      detail: "Copilot --no-sandbox",
    }
  );
  readonly reasoningEffortMapper = new CopilotReasoningEffortMapper();
  get capabilities(): HarnessCapabilityFacts {
    return {
      permissions: this.toolPermissionMapper.capabilities,
      sandbox: this.sandboxMapper.capabilities,
      reasoning: reasoningEffortCapabilities("copilot-cli"),
      hooks: CopilotNotificationMonitor.CAPABILITIES,
      mcp: {
        perServerToolFiltering: COPILOT_MCP_FILTERING_CAPABILITY,
      },
      promptInputs: { images: COPILOT_IMAGE_INPUT_CAPABILITY },
      headlessControl: {
        steering: COPILOT_HEADLESS_STEERING_CAPABILITY,
      },
    };
  }
  readonly logParser = new CopilotLogParser();

  probeResumableSession(
    sessionId: string,
    _workspaceRoot: string
  ): SessionProbeResult {
    return this.logParser.probeSessionId(sessionId);
  }
  readonly headlessSource = HEADLESS_SOURCE_MODES.STDOUT;

  async getHeadlessSourceMode(
    permissionMode?: ToolPermissionConfig["mode"]
  ): Promise<
    (typeof HEADLESS_SOURCE_MODES)[keyof typeof HEADLESS_SOURCE_MODES]
  > {
    if (
      permissionMode === PERMISSION_MODES.AUTO ||
      !(await this.supportsHeadlessAcp())
    ) {
      return this.headlessSource;
    }
    return HEADLESS_SOURCE_MODES.LOG;
  }

  async createHeadlessControlChannel(
    _promptText: string,
    options: HeadlessControlChannelOptions
  ): Promise<CopilotHeadlessControlChannel | undefined> {
    const launchArgs = options.context?.launchArgs ?? [];
    if (
      launchArgs.some(
        (argument) =>
          argument === COPILOT_CLI_FLAGS.ASSISTED_APPROVAL ||
          argument.startsWith(`${COPILOT_CLI_FLAGS.ASSISTED_APPROVAL}=`)
      ) ||
      !(await this.supportsHeadlessAcp())
    ) {
      return undefined;
    }
    return new CopilotHeadlessControlChannel(options, launchArgs);
  }

  /** Convert Copilot's JSONL stdout into the event vocabulary of CopilotLogParser. */
  parseHeadlessStdout(stdout: string): BaseCliEvent[] {
    return CliParseUtils.parseJsonLines(stdout) as BaseCliEvent[];
  }

  /** Extract the session ID carried by Copilot's final result event. */
  extractSessionIdFromStdout(chunk: string): string | undefined {
    const result = CliParseUtils.parseJsonLines(chunk).find(
      (event) =>
        event.type === COPILOT_EVENT_TYPES.RESULT &&
        typeof event.sessionId === "string"
    );
    return result?.sessionId as string | undefined;
  }

  private async supportsHeadlessAcp(): Promise<boolean> {
    if (!this.headlessAcpSupportPromise) {
      this.headlessAcpSupportPromise = this.getVersion()
        .then((version) =>
          version
            ? versionSatisfies(version, `>=${COPILOT_ACP_MIN_VERSION}`)
            : false
        )
        .catch((error: unknown) => {
          Log.warn(
            `[CopilotHarnessAdapter] Could not determine whether ACP headless control is supported; keeping JSONL mode: ${getErrorMessage(error)}`
          );
          return false;
        });
    }
    return this.headlessAcpSupportPromise;
  }

  /** Hook files created for both interactive and headless mode (cleaned up after workflow). */
  private hookFilePaths: string[] = [];
  /**
   * Interactive notification hook files (path -> content) belonging to the
   * live PTY. Copilot reads `.github/hooks/` when a hook fires, so a reused
   * terminal needs these back on disk before each sent turn (see
   * restoreLiveProcessHookFiles()).
   */
  private readonly liveInteractiveHookFiles = new Map<string, string>();
  /** Path to temporary .gitignore written in .github/hooks/ to hide ctrlyoke files from git. */
  private hooksDirGitignorePath: string | undefined;
  private enablePromptModeRepoHooksForHeadlessRun = false;
  /**
   * Per-invocation path for Copilot's OpenTelemetry file exporter, generated fresh in
   * buildCliArgs() each prompt. Feeds live context-window tracking (see CopilotLogParser's
   * OTel section) since Copilot CLI 1.0.x removed every other per-turn context signal.
   */
  private otelFilePath: string | undefined;
  /** Every invocation's OTel export file, retained for end-of-workflow cleanup. */
  private readonly otelFilePaths: string[] = [];
  private readonly statuslineRegistration = new ProviderStatuslineRegistration({
    manager: CopilotHarnessAdapter.statuslineManager,
    logPrefix: "CopilotHarnessAdapter",
    harnessLabel: "Copilot",
    snapshotPrefix: "copilot",
    tokenEnvironmentVariable: "CTRLYOKE_COPILOT_STATUSLINE_TOKEN",
    directoryEnvironmentVariable: "CTRLYOKE_COPILOT_STATUSLINE_DIR",
  });

  consumeStatuslineInstallResult(): StatuslineInstallResult | undefined {
    return this.statuslineRegistration.consumeInstallResult();
  }

  constructor() {
    // No initialization needed
  }

  /**
   * Build complete CLI arguments array for Copilot CLI execution
   *
   * Handles all Copilot-specific arguments including:
   * - MCP configuration (when dynamic queue extension enabled)
   * - Tool permissions (--allow-all-tools, --allow-tool, --deny-tool)
   * - Path permissions (--allow-all-paths)
   * - Logging configuration (--log-dir, --log-level)
   * - Workspace directories (--add-dir)
   * - Model selection (--model)
   * - Session management (--resume)
   * - sessionEnd hook (interactive mode only)
   *
   * Note: --output-format json is added by buildHeadlessArgs(), not here.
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
    const statusLineToken = randomUUID();
    // Generate a fresh per-invocation OTel export path (or clear it) every prompt.
    // Must run unconditionally — the parser/provider instances are reused across
    // prompts, so a stale path from a previous invocation must never leak forward.
    const otelFilePath = workspaceRoot
      ? path.join(
          workspaceRoot,
          PATH_CONSTANTS.CTRLYOKE_DIR,
          PATH_CONSTANTS.TEMP_DIR,
          CopilotHarnessAdapter.buildOtelFileName(
            workflowContext?.promptIndex ?? 0,
            statusLineToken,
            workflowContext?.workingFilePath
          )
        )
      : undefined;
    const args: string[] = [];

    // Use resolved properties if available (from SettingsPropertyResolver three-tier precedence)
    // This ensures workflow-level defaults are respected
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
    const diagnostics: CompatibilityDiagnostic[] = [
      ...mcpPreparation.diagnostics,
    ];
    const warnSkippedAutoApproval = (message: string): void => {
      Log.warn(`[CopilotHarnessAdapter] ${message}`);
      diagnostics.push({
        code: "mcp.autoApprove.skipped",
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId: HARNESS_IDS.COPILOT_CLI,
        capability: "mcp.server",
        state: {
          fidelity: "partial",
          mechanism: "translated-cli",
          verification: CAPABILITY_VERIFICATION_STATUSES.UNKNOWN,
        },
        message,
      });
    };
    if (
      mcpPreparation.cliArgs.length > 0 ||
      mcpPreparation.mutations.length > 0
    ) {
      args.push(...mcpPreparation.cliArgs);
      // Auto-approve ctrlyoke MCP tools only when the ctrlyoke server is included
      if (
        workflowContext?.resolvedProperties &&
        hasCtrlYokeServer(workflowContext.resolvedProperties)
      ) {
        args.push("--allow-tool", "ctrlyoke");
        Log.debug("[CopilotHarnessAdapter] ctrlyoke MCP tools auto-approved");
      }

      // Auto-approve user-defined MCP server tools based on autoApprove config
      const mcpServers = workflowContext?.resolvedProperties?.mcpServers ?? [];
      for (const server of mcpServers) {
        if (typeof server === "object" && server.autoApprove) {
          const permissionServerPattern =
            CopilotToolPermissionMapper.isSafeMcpServerId(server.id);
          if (!permissionServerPattern) {
            warnSkippedAutoApproval(
              `Copilot CLI skipped auto-approval for MCP server "${server.id}": its ID conflicts with a built-in permission or contains unsupported characters.`
            );
            continue;
          }
          if (server.autoApprove === true) {
            // Approve all tools from this server
            args.push("--allow-tool", server.id);
            Log.debug(
              `[CopilotHarnessAdapter] Auto-approved all tools from MCP server: ${server.id}`
            );
          } else if (Array.isArray(server.autoApprove)) {
            // Approve specific tool patterns
            for (const pattern of server.autoApprove) {
              const copilotPattern =
                CopilotToolPermissionMapper.toCopilotMcpToolPattern(
                  server.id,
                  pattern
                );
              if (!copilotPattern) {
                warnSkippedAutoApproval(
                  `Copilot CLI skipped auto-approval for tool "${pattern}" from MCP server "${server.id}": tool names cannot contain parentheses or commas.`
                );
                continue;
              }
              args.push("--allow-tool", copilotPattern);
            }
            Log.debug(
              `[CopilotHarnessAdapter] Auto-approved ${server.autoApprove.length} tool pattern(s) from MCP server: ${server.id}`
            );
          }
        }
      }
    }

    // Extra CLI flags from additionalArgs (injected before tool permission args)
    const additionalArgs =
      workflowContext?.resolvedProperties?.additionalArgs ?? "";
    const appendTokens = parseArgString(additionalArgs);
    // A `--config-dir` there moves Copilot's session state for this launch, so
    // the log parser has to read it from the same folder. The last one wins.
    const configDir = getCopilotConfigDirArg(
      getCliFlagValues(additionalArgs, [COPILOT_CONFIG_DIR_FLAG]).at(-1),
      workspaceRoot
    );
    if (appendTokens.length > 0) {
      args.push(...appendTokens);
      Log.info(
        `[CopilotHarnessAdapter] Extra CLI args applied (${appendTokens.length} tokens)`
      );
    }

    // Hook setup (interactive notification hooks + headless user hooks) is dispatched
    // by CliIntegration.runExecutionSession() via buildNotificationHookArgs() /
    // buildHeadlessUserHookArgs() — not here in buildCliArgs().
    // Permission preparation is similarly dispatched by CliIntegration — not here.

    // Workspace directories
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

    // Model selection with validation - use resolved property if available
    const model = this.validateAndGetModel(resolvedModel);
    if (model) {
      args.push("--model", model);
    }

    // Agent handling is done via buildPromptSections() → createCategorizedPromptFiles().
    // AgentExpander reads the agent file and injects <agentInstructions> into the prompt.
    // No --agent CLI flag needed; this works with all providers (Copilot, Claude, Codex).

    // Session resumption
    const shouldResume = HarnessAdapterUtils.shouldResumeSession(
      resolvedResumeSession,
      sessionId
    );
    if (shouldResume) {
      args.push(COPILOT_CLI_FLAGS.RESUME, sessionId!);
      Log.info(`[CopilotHarnessAdapter] Resuming session: ${sessionId}`);
    } else if (resolvedResumeSession && !sessionId) {
      Log.warn(
        "[CopilotHarnessAdapter] Resume requested but no session ID available"
      );
    } else {
      Log.info("[CopilotHarnessAdapter] Starting new session");
    }

    Log.trace(`[CopilotHarnessAdapter] CLI arguments: ${JSON.stringify(args)}`);

    return {
      cliArgs: args,
      mutations: [
        {
          description: "Prepare Copilot statusline tracking",
          apply: async () => {
            this.statuslineRegistration.reset(statusLineToken);
            if (
              workspaceRoot &&
              ConfigurationUtils.getStatusLineHarnessSettings(
                STATUS_LINE_HARNESS_IDS.COPILOT
              ).enabled
            ) {
              await this.statuslineRegistration.register(
                extensionPath,
                workspaceRoot
              );
            }
          },
        },
        {
          description: "Prepare Copilot prompt runtime state",
          apply: async () => {
            this.enablePromptModeRepoHooksForHeadlessRun = false;
            this.otelFilePath = otelFilePath;
            if (otelFilePath) {
              this.otelFilePaths.push(otelFilePath);
            }
            this.logParser.setOtelFilePath(otelFilePath);
            this.logParser.setConfigDir(configDir);
          },
        },
        ...mcpPreparation.mutations,
      ],
      diagnostics,
    };
  }

  /** The `--model` value for a step, or `undefined` for no flag. */
  private validateAndGetModel(requestedModel?: string): string | undefined {
    return resolveCliModelFlag(requestedModel, {
      logLabel: "CopilotHarnessAdapter",
      defaultModel: ConfigurationUtils.getCopilotCliModel(),
      recognize: (model) => (isCliModelSupported(model) ? model : undefined),
    });
  }

  /**
   * Set up ctrlyoke notification hooks (sessionEnd + user hooks) for interactive mode.
   *
   * Creates a uniquely-named hook file per prompt in `.github/hooks/` so that
   * parallel workflows don't interfere with each other. Copilot auto-discovers
   * all JSON files in the hooks directory, so each prompt's file is loaded
   * independently — no merging or ref-counting needed.
   *
   * @returns CLI arguments array (empty — Copilot auto-discovers hooks from .github/hooks/)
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
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<HarnessAdapterPreparation> {
    const notifyDir =
      this.notificationMonitor.getNotificationDirectory(workspaceRoot);
    const hookScriptPath = path.join(
      extensionPath,
      "out/scripts/ctrlyoke-copilot-hook.js"
    );
    const hookConfig = this.notificationMonitor.buildHookConfig(
      hookScriptPath,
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
    const hookFileName = CopilotHarnessAdapter.buildHookFileName(
      promptIndex,
      workingFilePath
    );
    const hookPath = path.join(
      await CopilotHarnessAdapter.resolveHooksDir(workspaceRoot),
      hookFileName
    );
    return {
      cliArgs: [],
      mutations: [
        this.createHookMutation(
          hookPath,
          JSON.stringify((hookConfig as { config?: object }).config, null, 2),
          "Write Copilot notification hook",
          true
        ),
      ],
      diagnostics: [],
    };
  }

  /**
   * Create a hook file with only user-defined hooks for headless execution.
   * No ctrlyoke notification hooks are needed since headless uses process-exit for completion.
   *
   * @returns CLI arguments array (empty — Copilot auto-discovers hooks from .github/hooks/)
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
    enabledNotificationHookEvents: HookEvent[]
  ): Promise<HarnessAdapterPreparation> {
    const hasUserHooks = userHooks && userHooks.length > 0;
    const hasPromptModeHooks =
      !!hasUserHooks || enabledNotificationHookEvents.length > 0;
    if (!hasUserHooks && enabledNotificationHookEvents.length === 0) {
      return {
        cliArgs: [],
        mutations: [this.createHeadlessHookStateMutation(hasPromptModeHooks)],
        diagnostics: [],
      };
    }
    const config =
      enabledNotificationHookEvents.length > 0
        ? this.notificationMonitor.buildHookConfig(
            path.join(
              extensionPath,
              "out",
              "scripts",
              "ctrlyoke-copilot-hook.js"
            ),
            this.notificationMonitor.getNotificationDirectory(workspaceRoot),
            workspaceRoot,
            userHooks,
            enabledNotificationHookEvents
          )
        : {
            type: "json",
            config: CopilotNotificationMonitor.buildUserOnlyConfig(
              userHooks ?? [],
              workspaceRoot
            ),
          };
    const hookFileName = CopilotHarnessAdapter.buildHookFileName(
      promptIndex,
      workingFilePath
    );
    const hookPath = path.join(
      await CopilotHarnessAdapter.resolveHooksDir(workspaceRoot),
      hookFileName
    );
    return {
      cliArgs: [],
      mutations: [
        this.createHeadlessHookStateMutation(hasPromptModeHooks),
        this.createHookMutation(
          hookPath,
          JSON.stringify((config as { config?: object }).config, null, 2),
          "Write Copilot headless hook"
        ),
      ],
      diagnostics: [],
    };
  }

  /**
   * The `.github/hooks/` directory Copilot loads repository hooks from.
   *
   * Copilot reads hooks only from the git toplevel of its working directory
   * (or the directory itself outside a repository), never from a nested
   * folder's `.github/hooks/` and not from `--add-dir` directories either
   * (verified on 1.0.103). A workspace opened on a subdirectory of a
   * repository must therefore write its hooks at the repository root. A
   * linked worktree's toplevel is the worktree itself, which is also where
   * Copilot looks.
   */
  private static async resolveHooksDir(workspaceRoot: string): Promise<string> {
    const toplevel = await repoToplevel(workspaceRoot);
    let hooksRoot = workspaceRoot;
    if (toplevel) {
      // git reports the realpath, so compare it against the workspace's realpath.
      const realWorkspaceRoot = await fs
        .realpath(workspaceRoot)
        .catch(() => path.resolve(workspaceRoot));
      if (isPathWithinDirectory(realWorkspaceRoot, toplevel)) {
        hooksRoot = toplevel;
      } else {
        Log.warn(
          `[CopilotHarnessAdapter] Git toplevel "${toplevel}" does not contain workspace "${realWorkspaceRoot}"; writing Copilot hooks under the workspace`
        );
      }
    }
    return path.join(hooksRoot, ".github", "hooks");
  }

  private createHeadlessHookStateMutation(enabled: boolean): PreparedMutation {
    return {
      description: "Set Copilot headless repository-hook mode",
      apply: async () => {
        this.enablePromptModeRepoHooksForHeadlessRun = enabled;
      },
    };
  }

  private createHookMutation(
    hookPath: string,
    content: string,
    description: string,
    liveInteractive = false
  ): PreparedMutation {
    return {
      path: hookPath,
      intendedContent: content,
      // Copilot discovers each per-prompt hook file independently; this is
      // not a partial merge into an existing settings file.
      ownedKeys: [],
      description,
      workspaceHarnessConfig: true,
      apply: async () => {
        await this.createHookFile(content, hookPath);
        if (liveInteractive) {
          // A new interactive spawn replaces the previous PTY's hook set.
          this.liveInteractiveHookFiles.set(hookPath, content);
        }
      },
      restore: async () => {
        await fs.unlink(hookPath).catch(() => undefined);
      },
    };
  }

  getHeadlessSpawnEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = this.enablePromptModeRepoHooksForHeadlessRun
      ? { GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: "true" }
      : {};
    return {
      ...env,
      // This variable makes Copilot split piped stdin into multiple turns.
      // Explicit undefined overrides a parent value in the shared env merge.
      COPILOT_PROMPT_TURN_DELIMITER: undefined,
      ...this.buildOtelSpawnEnv(),
      ...this.statuslineRegistration.buildSpawnEnv(),
    };
  }

  /**
   * Redirect Copilot's OpenTelemetry file exporter to this invocation's dedicated path.
   *
   * Overriding this is necessary, not optional: some environments already have
   * COPILOT_OTEL_FILE_EXPORTER_PATH set globally (observed pointed at the Windows null
   * device, `\\.\nul`), which silently discards the only live context-window signal
   * Copilot CLI 1.0.x still exposes. Explicitly setting both vars here ensures ctrlyoke
   * always gets the data regardless of what the user's shell environment does.
   */
  private buildOtelSpawnEnv(): NodeJS.ProcessEnv {
    if (!this.otelFilePath) {
      return {};
    }
    return {
      COPILOT_OTEL_ENABLED: "true",
      COPILOT_OTEL_FILE_EXPORTER_PATH: this.otelFilePath,
    };
  }

  /**
   * Interactive spawn env: base process env plus the OTel export path override.
   * Copilot has no other reason to need env overrides in interactive mode today,
   * unlike Claude's CLAUDECODE removal — this exists solely to carry the OTel vars.
   */
  getInteractiveSpawnEnv(): NodeJS.ProcessEnv {
    return {
      ...HarnessAdapterUtils.buildProcessEnv(),
      ...this.buildOtelSpawnEnv(),
      ...this.statuslineRegistration.buildSpawnEnv(),
    };
  }

  /**
   * Build CLI arguments for tool permissions.
   * Called for both interactive and headless modes by CliIntegration.runExecutionSession().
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
   * Delete hook files written for the previous prompt before building hooks for the next.
   * Prevents .github/hooks/ from accumulating files across prompts — Copilot CLI reads
   * every JSON file in that directory, so leftover files would cause previous-prompt
   * hooks to fire during subsequent prompts.
   */
  async cleanupPreviousPromptHooks(_workspaceRoot: string): Promise<void> {
    for (const hookPath of this.hookFilePaths) {
      await fs.unlink(hookPath).catch(() => {});
    }
    this.hookFilePaths = [];
    this.liveInteractiveHookFiles.clear();
  }

  /**
   * Rewrite the interactive hook files a settled run deleted. The retained PTY
   * keeps running and Copilot re-reads `.github/hooks/` at each hook, so
   * without them a turn sent into the reused terminal never reports `agentStop`.
   * The paths stay in `hookFilePaths`, so the next settlement deletes them again.
   */
  async restoreLiveProcessHookFiles(): Promise<void> {
    for (const [hookPath, content] of this.liveInteractiveHookFiles) {
      const exists = await fs.access(hookPath).then(
        () => true,
        () => false
      );
      if (exists) continue;
      await this.createHookFile(content, hookPath);
      Log.info(
        `[CopilotHarnessAdapter] Restored hook file for reused terminal: ${hookPath}`
      );
    }
  }

  /**
   * Return additional file paths to delete after workflow cleanup.
   *
   * Includes all per-prompt hook files created during this workflow's
   * interactive and headless sessions, plus every invocation's Copilot OTel
   * telemetry file (see buildOtelSpawnEnv()).
   *
   * Note: the .gitignore is NOT deleted here. Deletion is deferred to
   * cleanupWorkspaceArtifacts() so we can check whether concurrent workflows
   * still have hook files on disk before removing it.
   */
  getAdditionalCleanupFilePaths(workspaceRoot: string): string[] {
    return [
      ...this.hookFilePaths,
      ...this.statuslineRegistration.snapshotPaths,
      ...this.otelFilePaths,
      // Defensive: some environments have COPILOT_OTEL_FILE_EXPORTER_PATH set globally
      // to the relative path "NUL" (observed pointed at the Windows null device via
      // \\.\nul). buildOtelSpawnEnv() always overrides this for our own spawns, but
      // clean up the stray file anyway in case anything ever bypasses that override —
      // when CWD is the workspace root, "NUL" resolves to a real file, not the device.
      path.join(workspaceRoot, "NUL"),
    ];
  }

  /**
   * The current invocation's OTel export file. Copilot opens it once at startup and
   * never recreates it, so deleting it under a reused PTY would lose every later
   * turn's context-window telemetry.
   */
  getLiveProcessFilePaths(): string[] {
    return this.otelFilePath ? [this.otelFilePath] : [];
  }

  /**
   * Delete the temporary .gitignore if no concurrent workflows still have
   * ctrlyoke hook files on disk. Called after getAdditionalCleanupFilePaths()
   * has already removed this workflow's own hook files.
   *
   * Does not rely on hooksDirGitignorePath being set: even when a concurrent
   * workflow wrote the gitignore (so this instance never set hooksDirGitignorePath),
   * we still clean it up if it's ours and the directory is now empty.
   */
  async cleanupWorkspaceArtifacts(workspaceRoot: string): Promise<void> {
    try {
      const hookDir =
        await CopilotHarnessAdapter.resolveHooksDir(workspaceRoot);
      const files = await fs.readdir(hookDir);
      const hasOtherHookFiles = files.some(
        (f) => f.startsWith("ctrlyoke-") && f.endsWith(".json")
      );
      if (hasOtherHookFiles) {
        return; // Concurrent workflow still active — leave gitignore in place
      }
      // No ctrlyoke hook files remain. Delete the gitignore only if it's ours.
      if (files.includes(".gitignore")) {
        const gitignorePath =
          this.hooksDirGitignorePath ?? path.join(hookDir, ".gitignore");
        await this.deleteCtrlYokeGitignore(gitignorePath);
      }
      this.hooksDirGitignorePath = undefined;
    } catch {
      // Directory doesn't exist — nothing to clean up
      this.hooksDirGitignorePath = undefined;
    } finally {
      // getAdditionalCleanupFilePaths() has already handed these paths to cleanup.
      this.otelFilePaths.length = 0;
    }
  }

  /**
   * Delete a .gitignore only if it was written by ctrlyoke (identified by
   * our magic header comment). Leaves user-owned gitignore files untouched.
   */
  private async deleteCtrlYokeGitignore(gitignorePath: string): Promise<void> {
    try {
      const content = await fs.readFile(gitignorePath, "utf-8");
      if (content.startsWith("# ctrlyoke temp files")) {
        await fs.unlink(gitignorePath).catch(() => {});
      }
    } catch {
      // File doesn't exist or unreadable — nothing to do
    }
  }

  /**
   * Create a per-prompt hook file for Copilot at a path from resolveHooksDir().
   */
  private async createHookFile(
    content: string,
    hookPath: string
  ): Promise<void> {
    try {
      const hookDir = path.dirname(hookPath);
      await fs.mkdir(hookDir, { recursive: true });
      await this.writeHookDirGitignore(hookDir);

      await fs.writeFile(hookPath, content, "utf-8");

      if (!this.hookFilePaths.includes(hookPath)) {
        this.hookFilePaths.push(hookPath);
      }
      Log.debug(`[CopilotHarnessAdapter] Created hook file: ${hookPath}`);
    } catch (error) {
      Log.warn(`[CopilotHarnessAdapter] Failed to create hook file: ${error}`);
    }
  }

  /**
   * Write a temporary .gitignore to .github/hooks/ to prevent ctrlyoke hook files
   * from appearing as untracked in git. The .gitignore hides itself too so git never
   * sees either file. No-op if a .gitignore already exists there (user-owned file).
   */
  private async writeHookDirGitignore(hookDir: string): Promise<void> {
    if (this.hooksDirGitignorePath) {
      return; // Already written for this workflow
    }
    const gitignorePath = path.join(hookDir, ".gitignore");
    try {
      await fs.access(gitignorePath);
      return; // Existing .gitignore — leave it alone
    } catch {
      // File doesn't exist — write it
    }
    const content = [
      "# ctrlyoke temp files (auto-managed, do not commit)",
      "ctrlyoke-*.json",
      ".gitignore",
      "",
    ].join("\n");
    await fs.writeFile(gitignorePath, content, "utf-8").catch(() => {});
    this.hooksDirGitignorePath = gitignorePath;
  }

  /**
   * Build a unique hook filename for a prompt.
   *
   * Format: `ctrlyoke-<stem>-p<promptIndex>.json`
   * where stem identifies the working file's workflow lineage and run.
   *
   * Examples:
   * - `ctrlyoke-my-workflow-run-2026-07-20T10-30-00-000Z-p0.json`
   */
  private static buildHookFileName(
    promptIndex: number,
    workingFilePath?: string
  ): string {
    let stem: string;
    if (workingFilePath) {
      stem = WorkflowPaths.runArtifactStem(workingFilePath);
    } else {
      stem = String(Date.now());
    }
    // Sanitize: keep alphanumeric, hyphens, underscores only
    const safeStem = stem.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-");
    return `ctrlyoke-${safeStem}-p${promptIndex}.json`;
  }

  /**
   * Build a unique OTel export filename for a prompt, mirroring buildHookFileName()'s
   * run-specific naming convention.
   *
   * Format: `ctrlyoke-otel-<stem>-p<promptIndex>-<invocationId>.jsonl`
   */
  private static buildOtelFileName(
    promptIndex: number,
    invocationId: string,
    workingFilePath?: string
  ): string {
    let stem: string;
    if (workingFilePath) {
      stem = WorkflowPaths.runArtifactStem(workingFilePath);
    } else {
      stem = String(Date.now());
    }
    const safeStem = stem.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-");
    return `ctrlyoke-otel-${safeStem}-p${promptIndex}-${invocationId}.jsonl`;
  }

  /**
   * Build CLI arguments for headless mode
   *
   * Piped stdin enters prompt mode, so the prompt itself is delivered separately
   * from argv. Keep JSONL output enabled for reliable response/session parsing.
   *
   * @param baseArgs Base arguments array
   * @param prompt Prompt text or file reference
   * @returns Complete arguments array
   */
  buildHeadlessArgs(baseArgs: string[], prompt: string): string[] {
    if (!prompt.trim()) {
      throw new Error("Copilot headless stdin prompt cannot be empty");
    }
    // --output-format json enables structured JSONL output for reliable response/session parsing.
    // Piped stdin enters prompt mode; there is no special `-p -` form.
    return [COPILOT_CLI_FLAGS.OUTPUT_FORMAT, "json", ...baseArgs];
  }

  /**
   * Build CLI arguments for interactive TUI mode
   *
   * Copilot interactive mode: copilot -i "prompt text" [args...]
   * Note: buildCliArgs() already filtered out headless-only flags when isInteractive=true
   *
   * @param baseArgs Base arguments array (from buildCliArgs with isInteractive=true)
   * @param promptText The prompt text to include
   * @returns Complete arguments array
   */
  buildInteractiveArgs(baseArgs: string[], promptText: string): string[] {
    return ["-i", promptText, ...baseArgs];
  }

  /**
   * Plan MCP server configuration arguments for Copilot CLI
   *
   * Copilot CLI uses --additional-mcp-config @<file> format.
   * Config file format: JSON with "type": "local"/"http"/"sse" and "tools" field.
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
      // Copilot CLI requires "type": "local" and "tools" field for ctrlyoke server;
      // user servers need "type": "local"/"http"/"sse" and "tools": ["*"]
      const copilotUserServerConfig = {
        stdioType: "local",
        remoteTypeMap: { "streamable-http": "http", sse: "sse" },
        tools: ["*"] as string[],
      };
      const secretOptions = HarnessAdapterUtils.createMcpSecretConfigOptions(
        (name) => `\${${name}}`,
        secretEnvironment
      );
      let configJson: string;
      if (mcpServerPath && userServers && userServers.length > 0) {
        configJson = CliMcpConfigGenerator.generateJsonConfigWithUserServers(
          mcpServerPath,
          workspaceRoot,
          userServers,
          { type: "local", tools: ["*"] },
          workingFilePath,
          additionalEnv,
          copilotUserServerConfig,
          stateRoot,
          secretOptions
        );
      } else if (mcpServerPath) {
        configJson = CliMcpConfigGenerator.generateJsonConfig(
          mcpServerPath,
          workspaceRoot,
          { type: "local", tools: ["*"] },
          workingFilePath,
          additionalEnv,
          stateRoot,
          secretOptions
        );
      } else if (userServers && userServers.length > 0) {
        configJson = CliMcpConfigGenerator.generateUserServersOnlyConfig(
          userServers,
          copilotUserServerConfig,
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
        cliArgs: ["--additional-mcp-config", `@${configPath}`],
        mutations: [
          CliMcpConfigGenerator.createFileMutation(
            configPath,
            configJson,
            "Write Copilot MCP configuration"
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
      "mcp-config",
      stepTarget
    );
  }

  /**
   * Check if Copilot CLI is available on the system
   *
   * @returns True if CLI executable found
   */
  async checkAvailability(): Promise<boolean> {
    return HarnessAdapterUtils.checkCliAvailability(
      CopilotHarnessAdapter.CLI_VERSION_COMMAND,
      {
        retryWindowsFileLockErrors: true,
      }
    );
  }

  /**
   * Get Copilot CLI version string
   *
   * @returns Version string if available, undefined if error
   */
  async getVersion(): Promise<string | undefined> {
    return HarnessAdapterUtils.getCliVersion(
      CopilotHarnessAdapter.CLI_VERSION_COMMAND,
      {
        retryWindowsFileLockErrors: true,
      }
    );
  }

  /**
   * Extract session ID from session log files by matching prompt text.
   *
   * Fallback method used when the session ID is not available from hook notifications.
   * With the current Copilot hook format, session IDs are provided via sessionStart
   * notifications, making this a true fallback (e.g., hooks not configured or timed out).
   *
   * Uses prompt-text matching (via discoverSessionLog) to find the correct
   * session log among potentially many concurrent sessions, then extracts
   * the session ID from the session.start event.
   *
   * @param promptText The prompt text that was sent (matched against user.message events)
   * @param startTime When execution started (filters to recently modified logs)
   * @returns Session ID (UUID) if found, undefined otherwise
   *
   * @remarks
   * **Why prompt matching instead of most-recent:**
   * Multiple Copilot CLI sessions may run concurrently. Grabbing the most
   * recently modified log would be a race condition. Instead, we match the
   * actual prompt text in the log's user.message event to find the correct session.
   *
   * **Discovery algorithm (delegated to CopilotLogParser.discoverSessionLog):**
   * 1. Find recently modified entries in `~/.copilot/session-state/`
   * 2. Read each candidate up to the model's first output
   * 3. Match user.message content against first 100 chars of promptText
   * 4. Return the matching session's log path
   * 5. Extract session ID from session.start event
   */
  /**
   * Augment JSON-mode headless output with context window data from Copilot log files.
   *
   * Copilot's --output-format json stdout contains per-turn output and cache
   * token details; cumulative input-token totals still come from OTel when it
   * is available.
   * Fallback sources are tried in order:
   *
   * 1. **OpenTelemetry chat spans** (this invocation's `otelFilePath`, see `buildOtelSpawnEnv()`)
   *    By the time headless collection runs, the process has already exited, so the file
   *    is complete — one poll picks up every span written this invocation. Most reliable:
   *    carries exact `gen_ai.usage.input_tokens` per turn, unlike the tiers below.
   *
   * 2. **Persisted session context events**
   *    Legacy session.truncation events carry both usage and the exact limit.
   *
   * 3. **session.shutdown's currentTokens** (same events.jsonl)
   *    Current Copilot versions persist the used-token count at process exit but not the
   *    effective limit. Preserve that numerator without inventing a model-based denominator.
   *
   * 4. **CompactionProcessor lines** (`~/.copilot/logs/process-*.log`)
   *    Legacy per-turn utilization line; observed to no longer fire reliably on
   *    current Copilot CLI versions, kept as a last-resort fallback.
   *
   * This is the permanent architecture — OTel is a third artifact, separate from both
   * stdout and the session log, and remains the source for context-window data.
   */
  async augmentParsedOutput(
    output: UniversalCliOutput
  ): Promise<UniversalCliOutput> {
    await this.logParser.pollOtelContextWindow();
    const otelUsage = this.logParser.getFinalOtelUsage();
    let enrichedOutput = output;
    if (otelUsage) {
      const hasExactContext =
        otelUsage.contextWindowUsedTokens !== undefined &&
        otelUsage.contextWindowSize !== undefined;
      const contextSummary = hasExactContext
        ? `, context ${otelUsage.contextWindowUsedTokens}/${otelUsage.contextWindowSize}`
        : "";
      Log.debug(
        `[CopilotHarnessAdapter] Token usage from OTel: ${otelUsage.inputTokens} input/${otelUsage.outputTokens} output/${otelUsage.cachedInputTokens ?? 0} cached/${otelUsage.cacheCreatedTokens ?? 0} cache-created${contextSummary}`
      );
      const cachedInputTokens =
        output.metadata.usage?.cachedInputTokens ?? otelUsage.cachedInputTokens;
      const cacheCreatedTokens =
        output.metadata.usage?.cacheCreatedTokens ??
        otelUsage.cacheCreatedTokens;
      enrichedOutput = {
        ...output,
        metadata: {
          ...output.metadata,
          usage: {
            ...output.metadata.usage,
            inputTokens: otelUsage.inputTokens,
            outputTokens: otelUsage.outputTokens,
            totalTokens: otelUsage.totalTokens,
            ...(otelUsage.modelUsage
              ? { modelUsage: otelUsage.modelUsage }
              : {}),
            // Headless JSON token_details is canonical when present. OTel is
            // the fallback for interactive-only attempts or missing fields.
            ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
            ...(cacheCreatedTokens !== undefined ? { cacheCreatedTokens } : {}),
            ...(hasExactContext
              ? {
                  contextWindowUsedTokens: otelUsage.contextWindowUsedTokens,
                  contextWindowSize: otelUsage.contextWindowSize,
                }
              : {}),
            totalConfidence: TOKEN_TOTAL_CONFIDENCE.ACCUMULATED,
          },
        },
      };
      if (hasExactContext) {
        return enrichedOutput;
      }
    }

    const sessionId = enrichedOutput.metadata.sessionId;
    if (!sessionId) {
      Log.debug(
        `[CopilotHarnessAdapter] augmentParsedOutput: no sessionId in parsed metadata`
      );
      return enrichedOutput;
    }

    const contextData =
      await this.logParser.extractContextDataFromLog(sessionId);
    const outputTokens = enrichedOutput.metadata.usage?.outputTokens ?? 0;

    if (contextData) {
      const { currentTokens, tokenLimit } = contextData;
      Log.debug(
        `[CopilotHarnessAdapter] Context window from session log: ${currentTokens}/${tokenLimit ?? "unknown"} tokens`
      );
      return {
        ...enrichedOutput,
        metadata: {
          ...enrichedOutput.metadata,
          usage: {
            ...enrichedOutput.metadata.usage,
            inputTokens: currentTokens,
            outputTokens,
            contextWindowUsedTokens: currentTokens,
            ...(tokenLimit !== undefined
              ? { contextWindowSize: tokenLimit }
              : {}),
          },
        },
      };
    }

    // Final legacy fallback for versions that still write CompactionProcessor lines.
    const processCtx =
      await this.logParser.extractContextFromProcessLog(sessionId);
    if (!processCtx) {
      Log.debug(
        `[CopilotHarnessAdapter] No context window data available for session ${sessionId}`
      );
      return enrichedOutput;
    }

    Log.debug(
      `[CopilotHarnessAdapter] Context window from process log: ${processCtx.used}/${processCtx.size} tokens`
    );
    return {
      ...enrichedOutput,
      metadata: {
        ...enrichedOutput.metadata,
        usage: {
          ...enrichedOutput.metadata.usage,
          inputTokens: processCtx.used,
          outputTokens,
          contextWindowUsedTokens: processCtx.used,
          contextWindowSize: processCtx.size,
        },
      },
    };
  }

  async extractSessionIdFromLogs(
    promptText: string,
    startTime: Date
  ): Promise<string | undefined> {
    const logPath = await this.logParser.discoverSessionLog(
      promptText,
      startTime
    );
    if (!logPath) {
      Log.debug(
        "[CopilotHarnessAdapter] Could not discover session log for prompt"
      );
      return undefined;
    }

    // Extract session ID from first event (stateless read, safe after monitoring)
    const sessionId = await this.logParser.extractSessionIdFromLogPath(logPath);
    return sessionId ?? undefined;
  }
}
