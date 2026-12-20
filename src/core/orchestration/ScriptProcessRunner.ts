import { getErrorMessage } from "../../utils/ErrorUtils";
import {
  CliProcessManager,
  CliProcessTimeoutError,
} from "../../utils/CliProcessManager";
import { Log } from "../../utils/Log";
import { CTRLYOKE_ENV_VARS } from "../../types/DashboardConstants";
import { resolveShellInvocation } from "../harness/PtyProcessManager";

export interface ResolvedScriptInvocation {
  argv: readonly [string, ...string[]];
  windowsVerbatimArguments: boolean;
}

/** Resolve script text to the explicit shell argv used by headless execution. */
export function resolveScriptInvocation(
  script: string,
  shellOverride?: string
): ResolvedScriptInvocation {
  const invocation = resolveShellInvocation(script, shellOverride);
  const argv: [string, ...string[]] = [
    invocation.executable,
    ...invocation.args,
  ];
  return {
    argv,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  };
}

export interface ScriptProcessRunnerOptions {
  /** Directory in which the process must run. */
  cwd: string;
  /** Maximum runtime in milliseconds. */
  timeout: number;
  /** Process argv, with the executable at index zero. */
  argv: readonly string[];
  /** Optional workflow variables exposed as CTRLYOKE_VAR_<KEY>. */
  vars?: Record<string, string>;
  /** Environment overrides for the script process. */
  env?: Record<string, string>;
  /** Receives stdout chunks as they arrive. */
  onOutput?: (chunk: string) => void;
  /** Run the command through the platform shell. */
  viaShell?: boolean;
  /** Pass argv to Windows verbatim (cmd.exe payloads — see resolveShellInvocation). */
  windowsVerbatimArguments?: boolean;
}

const VSCODE_SCRIPT_ENV_VARS = [
  "VSCODE_INJECTION",
  "VSCODE_HANDLES_UNCAUGHT_ERRORS",
  "VSCODE_NLS_CONFIG",
  "VSCODE_PID",
  "ELECTRON_RUN_AS_NODE",
] as const;

/**
 * Variables ctrlyoke sets for one step's scripts, where "absent" carries a
 * meaning. A value inherited from a parent ctrlyoke run (a script that runs
 * `npm test` or the CLI) describes the parent's step, so it is dropped and
 * only the overrides for this step can set it.
 */
const STEP_SCOPED_SCRIPT_ENV_VARS = [
  CTRLYOKE_ENV_VARS.STEP_START_HEAD,
  CTRLYOKE_ENV_VARS.WORKING_FILE,
] as const;

/** Build the isolated environment shared by headless and interactive scripts. */
export function buildScriptProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  vars?: Record<string, string>,
  env?: Record<string, string>
): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) cleanEnv[key] = value;
  }
  for (const key of [
    ...VSCODE_SCRIPT_ENV_VARS,
    ...STEP_SCOPED_SCRIPT_ENV_VARS,
  ]) {
    delete cleanEnv[key];
  }
  for (const [key, value] of Object.entries(vars ?? {})) {
    cleanEnv[`CTRLYOKE_VAR_${key.toUpperCase()}`] = value;
  }
  Object.assign(cleanEnv, env ?? {});
  return cleanEnv;
}

export interface ScriptProcessResult {
  success: boolean;
  result: string;
  error?: string;
  timeout?: boolean;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  errored?: boolean;
  /** The process tree was terminated by ctrlyoke, rather than exiting itself. */
  cancelled?: boolean;
  signal?: NodeJS.Signals;
}

type ScriptProcessManager = Pick<
  CliProcessManager,
  "spawn" | "cancel" | "dispose"
> &
  Partial<Pick<CliProcessManager, "disposeAsync">>;

/** Shared headless process transport for conditions and worktree setup. */
export class ScriptProcessRunner {
  private readonly processManager: ScriptProcessManager;

  constructor(
    processManagerRoot: string,
    processManager?: ScriptProcessManager
  ) {
    this.processManager =
      processManager ??
      new CliProcessManager(processManagerRoot, (msg) =>
        Log.trace(`[ScriptProcessRunner] ${msg}`)
      );
  }

  async run(options: ScriptProcessRunnerOptions): Promise<ScriptProcessResult> {
    const [executable, ...args] = options.argv;
    if (!executable) {
      return {
        success: false,
        result: "",
        error: "Cannot execute an empty script command",
        errored: true,
      };
    }

    Log.debug(
      `[ScriptProcessRunner] Spawning command - executable: "${executable}", args: [${args
        .map((arg) => `"${arg}"`)
        .join(", ")}]${options.viaShell ? " (via shell)" : ""}`
    );
    Log.debug(`[ScriptProcessRunner] Working directory: ${options.cwd}`);

    const cleanEnv = buildScriptProcessEnv(
      process.env,
      options.vars,
      options.env
    );
    Log.trace(
      `[ScriptProcessRunner] Cleaned ${VSCODE_SCRIPT_ENV_VARS.length} VS Code env vars for isolated execution`
    );

    try {
      const result = await this.processManager.spawn(executable, args, {
        cwd: options.cwd,
        timeout: options.timeout,
        env: cleanEnv,
        onStdout: options.onOutput,
        shell: options.viaShell ?? false,
        windowsVerbatimArguments: options.windowsVerbatimArguments,
        // Headless scripts never receive user input. A pipe preserves the
        // historical stdin behavior for scripts that probe the handle.
        stdin: "pipe",
      });

      const managerTerminated = result.terminatedByManager;
      const externalSignal = result.terminationSignal && !managerTerminated;
      // Shells use 126/127 for command lookup/permission failures. A script
      // that genuinely ran and chose those codes is indistinguishable here;
      // classify them only for shell invocations to avoid reclassifying direct
      // executables that deliberately return those codes.
      const executableName = executable.split(/[\\/]/u).pop()?.toLowerCase();
      const isShellExecutable = new Set([
        "sh",
        "bash",
        "zsh",
        "dash",
        "cmd",
        "cmd.exe",
        "powershell",
        "powershell.exe",
        "pwsh",
        "pwsh.exe",
      ]).has(executableName ?? "");
      const shellCommandFailure =
        (options.viaShell || isShellExecutable) &&
        [126, 127].includes(result.exitCode);
      const shellFailureMessage = shellCommandFailure
        ? `${result.exitCode === 127 ? "command not found" : "command could not execute"}: ${result.stderr.trim().split(/\r?\n/u, 1)[0] || executable}`
        : undefined;
      const errored = Boolean(externalSignal || shellCommandFailure);
      return {
        success: result.exitCode === 0 && !result.terminationSignal,
        result: result.stdout.trim(),
        stdout: result.stdout.trim(),
        stderr: result.stderr.trim(),
        error:
          (externalSignal
            ? `Process terminated by ${result.terminationSignal}`
            : undefined) ||
          shellFailureMessage ||
          undefined,
        ...(externalSignal ? { signal: result.terminationSignal } : {}),
        ...(managerTerminated
          ? { cancelled: true }
          : externalSignal
            ? {}
            : { exitCode: result.exitCode }),
        errored,
      };
    } catch (error) {
      const isTimeout =
        error instanceof CliProcessTimeoutError ||
        (error instanceof Error && error.message.includes("timeout"));
      const partialStdout =
        error instanceof CliProcessTimeoutError ? error.stdout : "";
      const partialStderr =
        error instanceof CliProcessTimeoutError ? error.stderr : "";
      return {
        success: false,
        result: partialStdout.trim(),
        stdout: partialStdout.trim(),
        stderr: partialStderr.trim(),
        error: getErrorMessage(error),
        timeout: isTimeout,
        errored: true,
      };
    }
  }

  dispose(): void {
    this.processManager.dispose();
  }

  async waitForProcessShutdown(): Promise<void> {
    await this.processManager.disposeAsync?.();
  }

  async cancel(): Promise<void> {
    await this.processManager.cancel();
  }
}
