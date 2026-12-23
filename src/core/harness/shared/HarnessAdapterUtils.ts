import { execFile } from "child_process";
import * as path from "path";
import { promisify } from "util";
import type { McpServerConfig, PromptFile } from "../../../types/CtrlYokeTypes";
import { ConfigurationUtils } from "../../../utils/ConfigurationUtils";
import { ExternalRootsTrustStore } from "../../../config/ExternalRootsTrustStore";
import { Log } from "../../../utils/Log";
import {
  getFrozenRunHistoryLocation,
  isRunHistoryLocationInitialized,
} from "../../../utils/RunHistoryStoragePolicy";
import { ctrlyokeStateHome } from "../../../utils/ProjectStatePaths";
import { canonicalizeDriveLetter } from "../../../utils/PathCasing";
import type { ResolvedProperties } from "../../../utils/SettingsPropertyResolver";
import { ctrlYokeToolFamilies } from "../../../types/ExecutionPropertyResolver";
import {
  resolveWorkflowTrustSourcePath,
  type WorkflowTrustSource,
} from "../../../types/WorkflowContextTypes";
import { retryWithBackoff, stopRetrying } from "../../../utils/RetryUtils";
import { withCtrlyokeBinOnPath } from "../../../utils/CtrlyokeCliPath";
import { parseArgString } from "../../../utils/CliArgParser";
import { RetryableAsyncCache } from "../../../utils/RetryableAsyncCache";
import { resolveCliCommand } from "./CliLauncherResolver";
import { CLI_VERSION_CHECK_TIMEOUT_MS } from "./interfaces/IHarnessAdapter";
import { type HarnessAdapterPreparation } from "./interfaces/PreparedMutation";
import {
  CliMcpConfigGenerator,
  transformMcpSecretMap,
  type McpUserServerHarnessConfig,
  type McpSecretConfigOptions,
} from "./CliMcpConfigGenerator";
import {
  CTRLYOKE_ENV_VARS,
  CTRLYOKE_MCP_MODES,
  MCP_SERVER_IDS,
  MCP_TRANSPORTS,
  MCP_SECRET_CONFIG_MODES,
} from "../../../types/DashboardConstants";

// Re-export the pure predicate here so core consumers share this module's MCP
// semantics without pulling provider infrastructure into the types/webview layer.
export { ctrlYokeToolFamilies };

const execFileAsync = promisify(execFile);

const WINDOWS_FILE_LOCK_ERROR = "being used by another process";

interface CliCommandOptions {
  timeoutMs?: number;
  retryWindowsFileLockErrors?: boolean;
}

interface GetCliVersionOptions extends CliCommandOptions {
  parseVersion?: (stdout: string) => string | undefined;
}

export interface HarnessAdapterWorkflowContext extends WorkflowTrustSource {
  stateRoot?: string;
  workflowFile?: Pick<PromptFile, "trustedExternalRoots">;
}

/** Pure effective-property check for a live ctrlyoke MCP server attachment. */
export function hasCtrlYokeServer(
  properties: Pick<ResolvedProperties, "ctrlyokeMcpMode" | "mcpServers">
): boolean {
  return (
    properties.ctrlyokeMcpMode !== CTRLYOKE_MCP_MODES.SKILL &&
    ctrlYokeToolFamilies(properties).any
  );
}

export interface WorkflowExternalRootsContext {
  workspaceIdentity: string;
  identity: string | undefined;
  declaredRoots: string[] | null | undefined;
}

/**
 * Per-harness formatting knobs for {@link HarnessAdapterUtils.buildSettingsJsonMcpEntries}.
 *
 * Defaults reproduce Qwen output (`url` + `type` for remote servers,
 * `trust: true` for auto-approved servers). Antigravity's `mcp_config.json`
 * schema uses `serverUrl` and recognizes neither `type` nor `trust`.
 */
export interface SettingsJsonMcpEntryOptions extends Pick<
  McpUserServerHarnessConfig,
  "remoteUrlKeyMap" | "includeRemoteType"
> {
  /** Key used for a remote server's URL. Default `"url"`; Antigravity uses `"serverUrl"`. */
  remoteUrlKey?: "url" | "serverUrl";
  /** Whether to emit a `trust` field for auto-approved/orchestrator servers. Default `true`. */
  includeTrust?: boolean;
}

/**
 * Shared CLI provider utilities
 *
 * Contains common logic used by all CLI providers (Copilot, Claude, Codex)
 * to avoid code duplication across provider implementations.
 *
 * **Single source of truth for:**
 * - Workspace directory resolution (`getWorkspaceDirs`)
 * - Session resume decision (`shouldResumeSession`)
 * - Process environment construction (`buildProcessEnv`)
 * - Shell-aware CLI version checks (`checkCliAvailability`, `getCliVersion`)
 */
export class HarnessAdapterUtils {
  /** Build the per-provider MCP secret strategy at the shared config seam. */
  static createMcpSecretConfigOptions(
    referenceToken: ((name: string) => string) | undefined,
    resolvedValues?: Readonly<Record<string, string>>
  ): McpSecretConfigOptions | undefined {
    if (referenceToken) {
      return {
        mode: MCP_SECRET_CONFIG_MODES.REFERENCE,
        referenceToken,
      };
    }
    if (resolvedValues) {
      return {
        mode: "substitute",
        resolvedValues,
        restrictivePermissions: true,
      };
    }
    return undefined;
  }

  /**
   * One extension-host session needs only one successful `--version` probe per
   * command. The cache also coalesces simultaneous detector and capability
   * checks while their process is still running.
   */
  private static readonly versionCommandCache =
    new RetryableAsyncCache<string>();

  /**
   * Keeps help-output lookups independent from version probes. A CLI can
   * change or become available during the extension-host session without
   * invalidating the other lookup's result.
   */
  private static readonly helpCommandCache = new RetryableAsyncCache<string>();

  /**
   * Shared implementation behind {@link runVersionCommand} and
   * {@link runHelpCommand}: resolve the launcher, spawn with a timeout, cache
   * the successful result, and optionally retry past transient Windows file
   * locks. The two callers differ only in which cache and log/error label to
   * use, so this is the single place that owns process-spawn behavior.
   */
  private static async runCachedCliCommand(
    command: string,
    cache: RetryableAsyncCache<string>,
    logLabel: string,
    options: CliCommandOptions
  ): Promise<string> {
    const execute = async (): Promise<string> => {
      const [commandName, ...commandArgs] = parseArgString(command);
      if (!commandName) {
        throw new Error(`${logLabel} command is empty`);
      }

      const resolved = await resolveCliCommand(commandName, commandArgs);
      const timeoutMs = options.timeoutMs ?? CLI_VERSION_CHECK_TIMEOUT_MS;
      Log.debug(
        `[${logLabel}] spawning: ${resolved.displayCommand} (kind=${resolved.launcherKind}, timeout=${timeoutMs}ms)`
      );
      const { stdout } = await execFileAsync(resolved.command, resolved.args, {
        encoding: "utf8",
        timeout: timeoutMs,
        windowsVerbatimArguments: resolved.requiresShellVerbatimArgs,
      });
      return typeof stdout === "string" ? stdout.trim() : String(stdout).trim();
    };

    return cache.getOrRun(command, async () => {
      if (!options.retryWindowsFileLockErrors) {
        return execute();
      }

      const result = await retryWithBackoff(
        async () => {
          try {
            return await execute();
          } catch (error) {
            if (String(error).includes(WINDOWS_FILE_LOCK_ERROR)) {
              return null;
            }
            stopRetrying(error);
          }
        },
        { maxAttempts: 4, delays: [200, 500, 1000] }
      );

      if (result === undefined) {
        throw new Error(`${logLabel} command failed: ${command}`);
      }
      return result;
    });
  }

  /**
   * Execute a CLI version command through the same launcher resolution path used
   * for runtime prompt execution.
   */
  static async runVersionCommand(
    versionCommand: string,
    options: CliCommandOptions = {}
  ): Promise<string> {
    return HarnessAdapterUtils.runCachedCliCommand(
      versionCommand,
      HarnessAdapterUtils.versionCommandCache,
      "Version",
      options
    );
  }

  /**
   * Execute a CLI help command through the same launcher and retry paths used
   * for version checks.
   */
  static async runHelpCommand(
    helpCommand: string,
    options: CliCommandOptions = {}
  ): Promise<string> {
    return HarnessAdapterUtils.runCachedCliCommand(
      helpCommand,
      HarnessAdapterUtils.helpCommandCache,
      "Help",
      options
    );
  }

  /**
   * Check whether a CLI is available by running its version command.
   */
  static async checkCliAvailability(
    versionCommand: string,
    options: CliCommandOptions = {}
  ): Promise<boolean> {
    try {
      await HarnessAdapterUtils.runVersionCommand(versionCommand, options);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get a CLI version string, with optional provider-specific parsing.
   */
  static async getCliVersion(
    versionCommand: string,
    options: GetCliVersionOptions = {}
  ): Promise<string | undefined> {
    try {
      const stdout = await HarnessAdapterUtils.runVersionCommand(
        versionCommand,
        options
      );
      const parsed = options.parseVersion?.(stdout) ?? stdout;
      return parsed || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Determine whether to resume a session for this prompt execution.
   *
   * Single source of truth for the resume decision across all CLI providers.
   * A session is resumed only when:
   * 1. The `resumeSession` property is explicitly true for this prompt, AND
   * 2. A session ID from a prior turn is available to resume.
   *
   * This prevents accidentally resuming a session when `resumeSession` is
   * false (or unset) just because a stale session ID is present in state.
   *
   * @param resolvedResumeSession - Resolved value of the `resumeSession` property
   * @param sessionId - Session ID from a prior turn, if any
   * @returns true only when both conditions are satisfied
   */
  static shouldResumeSession(
    resolvedResumeSession: boolean | undefined,
    sessionId: string | undefined
  ): boolean {
    return (resolvedResumeSession ?? false) && !!sessionId;
  }

  /**
   * Get workspace directories for --add-dir arguments
   *
   * Collects every workspace-folder root plus every external root agents get
   * (`ConfigurationUtils.getAgentExternalRoots`; see
   * dev/implemented/ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md) — the sole mechanism for
   * granting a harness sandbox access to a directory outside the workspace.
   * Workspace roots stay distinct from external roots so external-root
   * policy can decide explicitly which roots a harness may receive.
   *
   * Single source of truth for `--add-dir` assembly — used identically by
   * Claude, Codex, Copilot, and Antigravity. `ExecutionPlanBuilder` also
   * passes the same list (minus the primary root) as
   * `PermissionContext.externalDirectories`, which OpenCode turns into
   * `external_directory` allow rules. Qwen has no equivalent and relies on
   * its own trust mechanisms.
   *
   * @param workspaceRoot - Primary workspace root for resolving relative paths
   * @param workspaceRoots - Every open workspace-folder root
   * @returns Array of absolute directory paths
   */
  static getWorkspaceDirs(
    workspaceRoot: string,
    workspaceRoots: readonly string[] = [],
    approvedExternalRoots?: readonly string[],
    workflowContext?: HarnessAdapterWorkflowContext
  ): string[] {
    const workspaceDirs: string[] = [];
    const directoryKeys = new Set<string>();
    const isWindows = process.platform === "win32";
    const addDirectory = (directory: string): void => {
      const absolutePath = canonicalizeDriveLetter(path.resolve(directory));
      const key = isWindows ? absolutePath.toLowerCase() : absolutePath;
      if (!directoryKeys.has(key)) {
        directoryKeys.add(key);
        workspaceDirs.push(absolutePath);
      }
    };

    // Keep the primary root first for deterministic behavior, then include
    // every other workspace folder for multi-root windows.
    addDirectory(workspaceRoot);
    workspaceRoots.forEach(addDirectory);

    // A workflow's declaration wins over the roots supplied by callers.
    const effectiveExternalRoots =
      (workflowContext
        ? HarnessAdapterUtils.getDeclaredAgentExternalRoots(
            workspaceRoot,
            workflowContext
          )
        : undefined) ??
      approvedExternalRoots ??
      ConfigurationUtils.getAgentExternalRoots(
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
      );
    effectiveExternalRoots.forEach(addDirectory);

    return workspaceDirs;
  }

  /** Drop the per-step target from MCP env for a config shared by every step. */
  static withoutStepTarget(
    env: Record<string, string> | undefined
  ): Record<string, string> | undefined {
    if (!env) return env;
    const { [CTRLYOKE_ENV_VARS.STEP_TARGET]: _stepTarget, ...rest } = env;
    return rest;
  }

  /**
   * The external roots agents get for the workflow in `workflowContext`, or
   * `undefined` when the context carries no workflow file.
   */
  static getDeclaredAgentExternalRoots(
    workspaceRoot: string,
    workflowContext: HarnessAdapterWorkflowContext
  ): string[] | undefined {
    const context = HarnessAdapterUtils.getWorkflowExternalRootsContext(
      workspaceRoot,
      workflowContext
    );
    return context
      ? ConfigurationUtils.getAgentExternalRoots(context.workspaceIdentity, {
          identity: context.identity,
          declaredRoots: context.declaredRoots,
        })
      : undefined;
  }

  static getWorkflowExternalRootsContext(
    workspaceRoot: string,
    workflowContext: HarnessAdapterWorkflowContext
  ): WorkflowExternalRootsContext | undefined {
    if (!workflowContext.workflowFile) return undefined;
    // Approvals are recorded against the authored file. In a real run
    // `filePath` is the run's working copy, which has none of them. Without a
    // usable path there is no identity, but the declaration still applies.
    const workflowSourcePath = resolveWorkflowTrustSourcePath(workflowContext);

    const trustWorkspaceRoot = workflowContext.stateRoot ?? workspaceRoot;
    return {
      workspaceIdentity:
        ExternalRootsTrustStore.canonicalizeRoot(trustWorkspaceRoot),
      identity:
        workflowSourcePath && !workflowSourcePath.startsWith("<")
          ? ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
              trustWorkspaceRoot,
              workflowSourcePath
            )
          : undefined,
      declaredRoots: workflowContext.workflowFile.trustedExternalRoots,
    };
  }

  /**
   * Resolve the shared MCP decision without applying the provider's deferred
   * mutation.  Execution-plan assembly uses this method so preview and launch
   * consume the same provider preparation result.
   */
  static async planMcpConfigBlock(
    workflowContext:
      | {
          promptIndex: number;
          allPrompts: unknown[];
          filePath?: string;
          resolvedProperties?: ResolvedProperties;
          workingFilePath?: string;
          stepTarget?: string;
          stateRoot?: string;
          secretEnvironment?: Readonly<Record<string, string>>;
        }
      | undefined,
    workspaceRoot: string | undefined,
    extensionPath: string,
    planMcpConfigArgs: (
      mcpServerPath: string | undefined,
      workspaceRoot: string,
      workingFilePath?: string,
      additionalEnv?: Record<string, string>,
      userServers?: McpServerConfig[],
      stateRoot?: string,
      secretEnvironment?: Readonly<Record<string, string>>
    ) => Promise<HarnessAdapterPreparation>
  ): Promise<HarnessAdapterPreparation> {
    if (!workflowContext || !workspaceRoot) {
      return { cliArgs: [], mutations: [], diagnostics: [] };
    }

    const mcpServers = workflowContext.resolvedProperties?.mcpServers;
    const includesCtrlYokeServer = workflowContext.resolvedProperties
      ? hasCtrlYokeServer(workflowContext.resolvedProperties)
      : false;
    const userServers = (mcpServers ?? []).filter(
      (server): server is McpServerConfig =>
        typeof server === "object" &&
        server !== null &&
        server.id !== MCP_SERVER_IDS.CTRLYOKE
    );

    if (!includesCtrlYokeServer && userServers.length === 0) {
      return { cliArgs: [], mutations: [], diagnostics: [] };
    }

    const mcpServerPath = includesCtrlYokeServer
      ? path.join(extensionPath, "out/mcp-server.js")
      : undefined;
    const additionalEnv: Record<string, string> | undefined =
      includesCtrlYokeServer
        ? (() => {
            const dynamicQueueConfig =
              ConfigurationUtils.getDynamicQueueConfig();
            const env = {
              CTRLYOKE_MAX_STEPS: dynamicQueueConfig.maxSteps.toString(),
              CTRLYOKE_MAX_PARALLEL_STEPS:
                dynamicQueueConfig.maxParallelSteps.toString(),
              CTRLYOKE_DIAGNOSTIC_LOGS:
                ConfigurationUtils.isDiagnosticLogsEnabled().toString(),
            };
            if (isRunHistoryLocationInitialized()) {
              Object.assign(env, {
                CTRLYOKE_HOME: ctrlyokeStateHome(),
                CTRLYOKE_RUN_HISTORY_LOCATION: getFrozenRunHistoryLocation(),
              });
            }
            if (workflowContext.stepTarget) {
              // The vendor CLI may hand its MCP server only this config's
              // `env`, so `workflow_status.self` needs the target here too.
              Object.assign(env, {
                [CTRLYOKE_ENV_VARS.STEP_TARGET]: workflowContext.stepTarget,
              });
            }
            return env;
          })()
        : undefined;

    return planMcpConfigArgs(
      mcpServerPath,
      workspaceRoot,
      workflowContext.workingFilePath,
      additionalEnv,
      userServers.length > 0 ? userServers : undefined,
      workflowContext.stateRoot,
      workflowContext.secretEnvironment
    );
  }

  /**
   * Build a process environment object for spawning CLI harness processes.
   *
   * Single source of truth for env construction: spreads `process.env`,
   * prepends this host's `ctrlyoke` launcher directory to PATH (so an agent's
   * `ctrlyoke append` reaches the same version that launched it), and
   * conditionally injects `CTRLYOKE_DIAGNOSTIC_LOGS` when diagnostic
   * logging is enabled. Providers may modify the returned object before use
   * (e.g. Claude deletes `CLAUDECODE`).
   */
  static buildProcessEnv(): NodeJS.ProcessEnv {
    const env = withCtrlyokeBinOnPath(process.env);
    if (ConfigurationUtils.isDiagnosticLogsEnabled()) {
      env.CTRLYOKE_DIAGNOSTIC_LOGS = "true";
    }
    return env;
  }

  // ============================================================
  // SETTINGS.JSON MCP HELPERS (Qwen Code CLI / Antigravity CLI)
  // ============================================================

  /**
   * Build MCP server entries for settings.json-style MCP config files.
   *
   * Both CLIs auto-discover MCP from `.{tool}/settings.json` using the `mcpServers` key.
   * Config per server: { command: string, args?: string[], env?: Record<string, string>, trust?: boolean }
   *
   * @param mcpServerPath ctrlyoke MCP server path (undefined if ctrlyoke server not requested)
   * @param workspaceRoot Workspace root directory
   * @param workingFilePath Active working file for this workflow
   * @param additionalEnv Extra environment variables for the ctrlyoke MCP server
   * @param userServers User-defined MCP server configurations
   * @returns Object of server entries keyed by server name
   */
  static buildSettingsJsonMcpEntries(
    mcpServerPath: string | undefined,
    workspaceRoot: string,
    workingFilePath?: string,
    additionalEnv?: Record<string, string>,
    userServers?: McpServerConfig[],
    options?: SettingsJsonMcpEntryOptions,
    stateRoot?: string,
    secretOptions?: McpSecretConfigOptions
  ): Record<string, unknown> {
    // Defaults reproduce Qwen semantics; Antigravity overrides the
    // remote-URL key (serverUrl) and drops the type/trust fields its schema
    // doesn't recognize.
    const remoteUrlKey = options?.remoteUrlKey ?? "url";
    const includeRemoteType = options?.includeRemoteType ?? true;
    const includeTrust = options?.includeTrust ?? true;

    const mcpServers: Record<string, unknown> = {};

    // ctrlyoke server (when included in mcpServers list)
    if (mcpServerPath) {
      const ctrlyokeEntry: Record<string, unknown> = {
        ...CliMcpConfigGenerator.buildCtrlyokeStdioServerEntry(
          mcpServerPath,
          workspaceRoot,
          workingFilePath,
          additionalEnv,
          stateRoot
        ),
      };
      if (includeTrust) {
        // ctrlyoke is the orchestrator — auto-approve its tools
        ctrlyokeEntry.trust = true;
      }
      mcpServers[MCP_SERVER_IDS.CTRLYOKE] = ctrlyokeEntry;
    }

    // User-defined MCP servers
    if (userServers) {
      for (const server of userServers) {
        const entry: Record<string, unknown> = {};
        if (server.url) {
          const transport = server.transport ?? MCP_TRANSPORTS.STREAMABLE_HTTP;
          const serverRemoteUrlKey =
            options?.remoteUrlKeyMap?.[transport] ?? remoteUrlKey;
          entry[serverRemoteUrlKey] = server.url;
          if (includeRemoteType && options?.includeRemoteType !== false) {
            entry.type = transport;
          }
          if (server.headers) {
            entry.headers = transformMcpSecretMap(
              server.headers,
              secretOptions
            );
          }
        } else {
          entry.command = server.command;
          if (server.args) entry.args = server.args;
          if (server.env) {
            entry.env = transformMcpSecretMap(server.env, secretOptions);
          }
        }
        if (includeTrust && server.autoApprove === true) {
          entry.trust = true;
        }
        mcpServers[server.id] = entry;
      }
    }

    return mcpServers;
  }
}
