import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { execFile, spawn } from "child_process";
import { Log } from "../utils/Log";
import {
  getErrorMessage,
  hasErrnoCode,
  getErrnoCode,
} from "../utils/ErrorUtils";
import { type ScriptProperties } from "../types/CtrlYokeTypes";
import {
  CTRLYOKE_ENV_VARS,
  END_CONDITION_SCRIPT_TYPES,
  SCRIPT_FILE_INTERPRETER_KINDS,
  SCRIPT_FILE_INTERPRETERS,
  SCRIPT_SHEBANG_INTERPRETER_NAMES,
  DIRECT_EXECUTABLE_EXTENSIONS,
  SHELL_KINDS,
  SHELL_TYPES,
  type ScriptFileExtension,
  type ScriptFileInterpreterKind,
  type EndConditionScriptType,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { isPathWithinDirectory } from "../utils/PathSecurity";
import {
  createNoWorktreeExecutionWorkspace,
  requireWorkspaceRoot,
  type PlatformAdapter,
} from "../platform/PlatformAdapter";
import type { ExecutionWorkspace } from "../types/WorkflowContextTypes";
import {
  ScriptProcessRunner,
  type ScriptProcessResult,
} from "./orchestration/ScriptProcessRunner";
import type { ScriptComparisonConfig } from "../utils/ScriptComparison";
import { compareScriptOutputAsync } from "../utils/ScriptComparisonAsync";
import { sanitizeTerminalOutput } from "../utils/TerminalOutputSanitizer";
import {
  containsShellSyntax,
  resolveShellInvocation,
} from "./harness/PtyProcessManager";
import {
  getShellInvocationError,
  hasMeaningfulNewline,
  resolveShellKind,
} from "../utils/ShellCatalog";
import {
  buildSecretProcessEnvironment,
  resolveSecretEnvironment,
} from "../utils/SecretResolver";
import {
  escapeCmdArgument,
  escapePosixArgument,
  escapePowerShellArgument,
} from "../types/CommandDisplayFormatter";
import { buildCmdExeVerbatimArgs } from "./harness/shared/WindowsCmdEscaping";
import { isSubprocessTimeoutError } from "../utils/SubprocessUtils";
import {
  BUILT_IN_CONDITION_CHECKERS,
  describeCheckerProblem,
  findChecker,
  isCheckerScript,
  parseCheckerReference,
  type ConditionCheckerRegistry,
} from "./conditions/BuiltInCheckers";

/** Settles the checker timeout race; a symbol so no checker result can match it. */
const CHECKER_TIMED_OUT: unique symbol = Symbol("checker-timed-out");

export type InterpreterProbe = (
  executable: string,
  args: string[],
  timeoutMs: number
) => Promise<void>;

const interpreterExecutables = new Map<string, Promise<string>>();
let interpreterProbe: InterpreterProbe = (executable, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      { timeout: timeoutMs, windowsHide: true },
      (error) => (error ? reject(error) : resolve())
    );
  });

/** Replace interpreter probing and clear cached results in unit tests. */
export function setEndConditionInterpreterProbeForTests(
  probe: InterpreterProbe
): () => void {
  const previousProbe = interpreterProbe;
  interpreterProbe = probe;
  resetEndConditionInterpreterCacheForTests();
  return () => {
    interpreterProbe = previousProbe;
    resetEndConditionInterpreterCacheForTests();
  };
}

/** Clear interpreter resolutions between unit tests. */
export function resetEndConditionInterpreterCacheForTests(): void {
  interpreterExecutables.clear();
}

const SHEBANG_SHELL_NAMES = new Set<string>([
  ...Object.values(SHELL_TYPES),
  SHELL_KINDS.PWSH,
  SHELL_KINDS.POWERSHELL,
]);

export interface EvaluationResult {
  /** Whether the script evaluation passed. Use onPass/onFail from the condition config to branch on this. */
  passed: boolean;
  /** The value read from `compareSource` and compared against `expected`. */
  actual: string;
  /** Whether the script could not run or evaluation itself failed. */
  errored: boolean;
  stdout: string; // Separate stdout from script
  stderr: string; // Separate stderr from script
  result: string; // Same as stdout. Not the compared value — that is `actual`, which $endCondition:actual reads.
  error?: string;
  /** A comparison-specific explanation, such as a guarded regex timeout. */
  comparisonReason?: string;
  timeout?: boolean;
  cancelled?: boolean;
  signal?: NodeJS.Signals;
  duration: number;
  exitCode?: number; // Capture exit code for better error handling
}

export interface EvaluationComparison {
  passed: boolean;
  actual: string;
  errored?: boolean;
  error?: string;
  comparisonReason?: string;
  stdout: string;
  stderr: string;
  result: string;
}

export class EndConditionEvaluator {
  private readonly platform: PlatformAdapter;
  private readonly executionWorkspace: ExecutionWorkspace;
  private readonly processRunners = new Set<ScriptProcessRunner>();
  private readonly checkerAborts = new Set<AbortController>();
  private readonly checkers: ConditionCheckerRegistry;

  /**
   * @param checkers The built-in checkers a `ctrlyoke:<name>` script may name.
   *   Tests inject their own; production uses the shipped registry.
   */
  constructor(
    platform: PlatformAdapter,
    executionWorkspace: ExecutionWorkspace = createNoWorktreeExecutionWorkspace(
      platform
    ),
    checkers: ConditionCheckerRegistry = BUILT_IN_CONDITION_CHECKERS
  ) {
    this.platform = platform;
    this.executionWorkspace = executionWorkspace;
    this.checkers = checkers;
  }

  /**
   * Whether a script value is inline text rather than a file path with
   * arguments. Any meaningful line after the first makes it inline, full stop —
   * nobody writes a file path containing a newline, and `parseScriptCommand`
   * treats newlines as ordinary whitespace, so without this guard
   * `package.json\nnpm test` would resolve `package.json` as the script and
   * silently drop the second line's intent into argv.
   *
   * A first line followed only by blank lines keeps file-path routing.
   */
  static isMultilineInlineScript(script: string): boolean {
    return hasMeaningfulNewline(script);
  }

  /**
   * Parse script command to separate script path from arguments.
   * Handles both space-separated and quoted arguments.
   * @returns { scriptPath: string, args: string[] }
   */
  static parseScriptCommand(script: string): {
    scriptPath: string;
    args: string[];
  } {
    // Quote-aware tokenizer: splits on unquoted whitespace, keeps quoted spans
    // (single or double) intact, and strips the surrounding quotes.
    //
    // This matters because scripts run with `shell: false` — any leftover quote
    // characters are passed literally to the spawned process. For example,
    // `node "C:\dir\check.js" arg` must yield args ["C:\dir\check.js", "arg"],
    // not ['"C:\dir\check.js"', "arg"], otherwise node tries to resolve a
    // filename that literally contains quotes.
    //
    // Backslashes are NOT treated as escape characters so Windows paths
    // (C:\foo\bar) survive intact.
    const tokens: string[] = [];
    let current = "";
    let inSingle = false;
    let inDouble = false;
    let hasToken = false; // distinguishes an empty quoted arg ("") from no token

    for (const ch of script.trim()) {
      if (inSingle) {
        if (ch === "'") inSingle = false;
        else current += ch;
        continue;
      }
      if (inDouble) {
        if (ch === '"') inDouble = false;
        else current += ch;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        hasToken = true;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        hasToken = true;
        continue;
      }
      if (/\s/.test(ch)) {
        if (hasToken) {
          tokens.push(current);
          current = "";
          hasToken = false;
        }
        continue;
      }
      current += ch;
      hasToken = true;
    }
    if (hasToken) {
      tokens.push(current);
    }

    return {
      scriptPath: tokens[0] ?? "",
      args: tokens.slice(1),
    };
  }

  /**
   * Evaluate a script condition (endCondition, preCondition, or scriptStep).
   * When `expected` is absent, exit code 0 = pass.
   * @param vars Optional variable map — injected as CTRLYOKE_VAR_<KEY> environment
   *   variables so end condition scripts can branch on workflow variables.
   * @param onOutput Optional streaming callback — called for each stdout chunk as it
   *   arrives so callers can forward live output to the dashboard without waiting for
   *   the process to finish.
   * @param stepStartHead The commit `HEAD` pointed at when the step started,
   *   exported as `CTRLYOKE_STEP_START_HEAD`. Absent means the variable is unset.
   */
  async evaluateCondition(
    condition: ScriptProperties,
    workingDirectory?: string,
    vars?: Record<string, string>,
    onOutput?: (chunk: string) => void,
    secretNames: readonly string[] = [],
    processRunner?: ScriptProcessRunner,
    workingFilePath?: string,
    stepStartHead?: string
  ): Promise<EvaluationResult> {
    const startTime = Date.now();
    const executionRoot =
      workingDirectory ?? this.executionWorkspace.executionRoot;

    try {
      Log.info(
        `[EndConditionEvaluator] Evaluating end condition script: ${condition.script}`
      );

      // `ctrlyoke:<name>` runs a built-in checker in-process: no path
      // resolution, shebang or interpreter lookup, shell, or child process.
      if (isCheckerScript(condition.script)) {
        const result = await this.runChecker(
          condition,
          executionRoot,
          vars,
          onOutput,
          secretNames,
          workingFilePath,
          stepStartHead
        );
        return await this.finishEvaluation(result, condition, startTime);
      }

      const hasMeaningfulNewline =
        EndConditionEvaluator.isMultilineInlineScript(condition.script);
      const { scriptPath: rawScriptPath, args: additionalArgs } =
        hasMeaningfulNewline
          ? { scriptPath: "", args: [] }
          : EndConditionEvaluator.parseScriptCommand(condition.script);

      // Resolve script path
      const resolvedScriptPath = hasMeaningfulNewline
        ? null
        : await this.resolveScriptPath(rawScriptPath, workingDirectory);

      let command: {
        executable: string;
        args: string[];
        viaShell?: boolean;
        windowsVerbatimArguments?: boolean;
      };

      if (
        resolvedScriptPath &&
        !containsShellSyntax(additionalArgs.join(" "))
      ) {
        // A plain file command can use direct argv dispatch. If its arguments
        // include shell syntax, the command below must retain shell semantics.
        const fileCommand = await this.getScriptCommand(
          resolvedScriptPath,
          additionalArgs
        );
        if (!fileCommand) {
          return {
            passed: false,
            actual: "",
            errored: true,
            stdout: "",
            stderr: "",
            result: "",
            error: `Unsupported script type: ${path.extname(resolvedScriptPath)}`,
            duration: Date.now() - startTime,
          };
        }
        // CMD owns its complete verbatim command payload. Other interpreters
        // accept ordinary argv entries and can receive the extra args here.
        if (!fileCommand.windowsVerbatimArguments) {
          fileCommand.args = [...fileCommand.args, ...additionalArgs];
        }
        command = fileCommand;
      } else {
        // File not found - treat as direct shell command. Run the untouched
        // command string through an explicitly resolved shell (same
        // resolution interactive script-step PTYs use): spawning the bare
        // name with shell:false fails ENOENT on Windows for anything that is
        // not a .exe (npm/npx/yarn are .cmd shims; echo is a builtin), and a
        // shell is also what gives PATH lookup, quoting, and pipes the
        // semantics a user's terminal would. Resolving the shell explicitly
        // (honoring the per-condition override and `terminal.shellExecutable`)
        // instead of Node's own
        // `shell:true`/ComSpec fallback is what keeps this consistent with
        // interactive script steps — the same script text no longer runs
        // under a different, silently-chosen shell depending on execution mode.
        Log.info(
          `[EndConditionEvaluator] Using shell for command: ${condition.script}`
        );
        const initialShellInvocation = resolveShellInvocation(
          condition.script,
          condition.shell
        );
        const shellScript = resolvedScriptPath
          ? await this.buildResolvedScriptShellCommand(
              condition.script,
              resolvedScriptPath,
              initialShellInvocation.shellKind
            )
          : condition.script;
        const shellInvocation = resolveShellInvocation(
          shellScript,
          condition.shell
        );
        const shellError = getShellInvocationError(
          shellScript,
          shellInvocation.shellKind
        );
        if (shellError) {
          throw new Error(shellError);
        }
        Log.debug(
          `[EndConditionEvaluator] Resolved shell (${shellInvocation.shellKind}) for direct command: ${shellInvocation.executable} ${shellInvocation.args
            .map((a) => JSON.stringify(a))
            .join(" ")}`
        );
        command = {
          executable: shellInvocation.executable,
          args: shellInvocation.args,
          viaShell: false,
          windowsVerbatimArguments: shellInvocation.windowsVerbatimArguments,
        };
      }

      // Execute script with timeout from config or per-condition override
      const timeout =
        ConfigurationUtils.secondsToMs(condition.timeoutSec) ??
        ConfigurationUtils.getScriptTimeoutMs();
      const result = await this.executeScript(
        command.executable,
        command.args,
        executionRoot,
        timeout,
        vars,
        onOutput,
        command.viaShell ?? false,
        secretNames,
        condition.env,
        processRunner,
        command.windowsVerbatimArguments ?? false,
        workingFilePath,
        stepStartHead
      );

      return await this.finishEvaluation(result, condition, startTime);
    } catch (error) {
      return {
        passed: false,
        actual: "",
        errored: true,
        stdout: "",
        stderr: "",
        result: "",
        error: getErrorMessage(error),
        duration: Date.now() - startTime,
      };
    }
  }

  /** Turn a finished script or checker run into the evaluation result. */
  private async finishEvaluation(
    result: ScriptProcessResult,
    condition: ScriptProperties,
    startTime: number
  ): Promise<EvaluationResult> {
    const normalizedResult = this.normalizeScriptOutput(result);

    if (result.errored) {
      return {
        passed: false,
        actual: "",
        errored: true,
        stdout: normalizedResult.stdout,
        stderr: normalizedResult.stderr,
        result: normalizedResult.result,
        error: result.error,
        timeout: result.timeout,
        signal: result.signal,
        duration: Date.now() - startTime,
        exitCode: result.exitCode,
      };
    }

    const comparison = await this.evaluateSuccess(normalizedResult, condition);

    return {
      ...comparison,
      errored: comparison.errored ?? result.errored ?? false,
      stdout: comparison.stdout,
      stderr: comparison.stderr,
      result: comparison.result,
      error: comparison.error ?? result.error,
      timeout: result.timeout,
      cancelled: result.cancelled,
      signal: result.signal,
      duration: Date.now() - startTime,
      exitCode: result.exitCode,
    };
  }

  /**
   * Run a `ctrlyoke:<name>` checker in-process and shape its output like a
   * script's, so the comparison, reporting and substitution paths are shared.
   * A missing checker or a checker that throws is an internal error, like a
   * condition that cannot start.
   */
  private async runChecker(
    condition: ScriptProperties,
    cwd: string,
    vars: Record<string, string> | undefined,
    onOutput: ((chunk: string) => void) | undefined,
    secretNames: readonly string[],
    workingFilePath: string | undefined,
    stepStartHead: string | undefined
  ): Promise<ScriptProcessResult> {
    const problem = describeCheckerProblem(condition.script, this.checkers);
    const name = parseCheckerReference(condition.script);
    const checker =
      name === undefined ? undefined : findChecker(name, this.checkers);
    if (problem || !checker) {
      return {
        success: false,
        result: "",
        errored: true,
        error: problem ?? `Cannot run '${condition.script}'`,
      };
    }
    const timeoutMs =
      ConfigurationUtils.secondsToMs(condition.timeoutSec) ??
      ConfigurationUtils.getScriptTimeoutMs();
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(vars ?? {})) {
      env[`CTRLYOKE_VAR_${key.toUpperCase()}`] = value;
    }
    Object.assign(
      env,
      await this.buildScriptEnvironment(
        secretNames,
        condition.env,
        workingFilePath,
        stepStartHead
      )
    );

    const abort = new AbortController();
    this.checkerAborts.add(abort);
    let timer: NodeJS.Timeout | undefined;
    try {
      const timedOut = new Promise<typeof CHECKER_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => {
          // Settle the race as a timeout before the abort can make the
          // checker reject first.
          resolve(CHECKER_TIMED_OUT);
          abort.abort();
        }, timeoutMs);
      });
      const outcome = await Promise.race([
        checker({
          cwd,
          startHead: stepStartHead || undefined,
          params: { ...(condition.env ?? {}) },
          env,
          timeoutMs,
          signal: abort.signal,
        }),
        timedOut,
      ]);
      if (outcome === CHECKER_TIMED_OUT) {
        return {
          success: false,
          result: "",
          errored: true,
          timeout: true,
          error: `Script timed out after ${Math.round(timeoutMs / 1000)}s`,
        };
      }
      if (abort.signal.aborted) {
        return { success: false, result: "", errored: true, cancelled: true };
      }
      const stdout = outcome.stdout.trim();
      if (stdout) onOutput?.(stdout);
      return {
        success: outcome.exitCode === 0,
        result: stdout,
        stdout,
        stderr: outcome.stderr.trim(),
        exitCode: outcome.exitCode,
        errored: false,
      };
    } catch (error) {
      return {
        success: false,
        result: "",
        errored: true,
        error: `Built-in check '${condition.script.trim()}' failed: ${getErrorMessage(error)}`,
      };
    } finally {
      if (timer) clearTimeout(timer);
      this.checkerAborts.delete(abort);
    }
  }

  /**
   * Apply the same comparison rules used by evaluateCondition to output that
   * has already been collected by another transport, such as a PTY.
   */
  async evaluateResult(
    result: {
      result: string;
      stdout?: string;
      stderr?: string;
      exitCode?: number;
      success: boolean;
    },
    comparison: ScriptComparisonConfig
  ): Promise<EvaluationComparison> {
    return this.evaluateSuccess(this.normalizeScriptOutput(result), comparison);
  }

  private normalizeScriptOutput<
    T extends { result: string; stdout?: string; stderr?: string },
  >(result: T): T & { result: string; stdout: string; stderr: string } {
    const stdout = sanitizeTerminalOutput(result.stdout ?? result.result);
    const stderr = sanitizeTerminalOutput(result.stderr ?? "");
    return { ...result, stdout, stderr, result: stdout };
  }

  /**
   * Resolve script path relative to workspace or absolute.
   *
   * Resolution order:
   *   1. Absolute path — validated against workspace root OR home scripts dir
   *   2. Relative to workingDirectory — same validation
   *   3. Relative to workspace root — validated within workspace
   *   4. Relative to .ctrlyoke/ dir — validated within workspace
   *   5. Relative to ~/.ctrlyoke/scripts — user-level shared scripts, validated within home scripts dir
   *
   * All resolved paths are canonicalized with realpath() to prevent sibling-prefix
   * and symlink-escape bypasses before the boundary check.
   */
  protected async resolveScriptPath(
    scriptPath: string,
    workingDirectory?: string
  ): Promise<string | null> {
    const workspaceRoot = this.executionWorkspace.executionRoot;
    const homeScriptsDir = EndConditionEvaluator.getUserHomeScriptsDir();

    // Try absolute path first
    if (path.isAbsolute(scriptPath)) {
      try {
        if (!(await this.isRegularFile(scriptPath))) return null;
        const canonical =
          await EndConditionEvaluator.canonicalizePath(scriptPath);
        if (
          !(await this.isAllowedPath(canonical, workspaceRoot, homeScriptsDir))
        ) {
          Log.error(
            `[EndConditionEvaluator] Security: Script path "${scriptPath}" is outside workspace root "${workspaceRoot}" and home scripts directory "${homeScriptsDir}"`
          );
          throw new Error(
            `Security: Script path "${scriptPath}" is outside workspace root "${workspaceRoot}" and home scripts directory "${homeScriptsDir}"`
          );
        }
        return canonical;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Security:")) {
          throw error;
        }
        return null;
      }
    }

    // Try relative to working directory
    if (workingDirectory) {
      const fullPath = path.resolve(workingDirectory, scriptPath);
      try {
        if (await this.isRegularFile(fullPath)) {
          const canonical =
            await EndConditionEvaluator.canonicalizePath(fullPath);
          if (
            !(await this.isAllowedPath(
              canonical,
              workspaceRoot,
              homeScriptsDir
            ))
          ) {
            Log.error(
              `[EndConditionEvaluator] Security: Resolved script path "${fullPath}" is outside workspace root "${workspaceRoot}" and home scripts directory "${homeScriptsDir}"`
            );
            throw new Error(
              `Security: Resolved script path "${fullPath}" is outside workspace root "${workspaceRoot}" and home scripts directory "${homeScriptsDir}"`
            );
          }
          return canonical;
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Security:")) {
          throw error;
        }
        // Continue to workspace resolution
      }
    }

    // Try relative to workspace root
    if (workspaceRoot) {
      const workspacePath = path.resolve(workspaceRoot, scriptPath);
      try {
        if (await this.isRegularFile(workspacePath)) {
          const canonical =
            await EndConditionEvaluator.canonicalizePath(workspacePath);
          const canonicalRoot =
            await EndConditionEvaluator.canonicalizePath(workspaceRoot);
          if (
            !EndConditionEvaluator.isWithinDirectory(canonical, canonicalRoot)
          ) {
            Log.error(
              `[EndConditionEvaluator] Security: Script path traversal detected: "${workspacePath}" resolves outside workspace root "${workspaceRoot}"`
            );
            throw new Error(
              `Security: Script path traversal detected: "${workspacePath}" resolves outside workspace root "${workspaceRoot}"`
            );
          }
          return canonical;
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Security:")) {
          throw error;
        }
        // Continue to .ctrlyoke directory
      }

      // Try in .ctrlyoke directory
      const ctrlyokePath = path.resolve(
        workspaceRoot,
        PATH_CONSTANTS.CTRLYOKE_DIR,
        scriptPath
      );
      try {
        if (await this.isRegularFile(ctrlyokePath)) {
          const canonical =
            await EndConditionEvaluator.canonicalizePath(ctrlyokePath);
          const canonicalRoot =
            await EndConditionEvaluator.canonicalizePath(workspaceRoot);
          if (
            !EndConditionEvaluator.isWithinDirectory(canonical, canonicalRoot)
          ) {
            Log.error(
              `[EndConditionEvaluator] Security: Script path traversal detected: "${ctrlyokePath}" resolves outside workspace root "${workspaceRoot}"`
            );
            throw new Error(
              `Security: Script path traversal detected: "${ctrlyokePath}" resolves outside workspace root "${workspaceRoot}"`
            );
          }
          return canonical;
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Security:")) {
          throw error;
        }
        // Continue to home scripts directory
      }
    }

    // Try in ~/.ctrlyoke/scripts (user shared scripts directory)
    const homeScriptPath = path.resolve(homeScriptsDir, scriptPath);
    try {
      if (!(await this.isRegularFile(homeScriptPath))) return null;
      const canonical =
        await EndConditionEvaluator.canonicalizePath(homeScriptPath);
      const canonicalHomeScripts =
        await EndConditionEvaluator.canonicalizePath(homeScriptsDir);
      if (
        !EndConditionEvaluator.isWithinDirectory(
          canonical,
          canonicalHomeScripts
        )
      ) {
        Log.error(
          `[EndConditionEvaluator] Security: Script path traversal detected in home scripts directory: "${homeScriptPath}"`
        );
        throw new Error(
          `Security: Script path traversal detected in home scripts directory: "${homeScriptPath}"`
        );
      }
      return canonical;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Security:")) {
        throw error;
      }
      // Script not found
    }

    return null;
  }

  private async isRegularFile(candidatePath: string): Promise<boolean> {
    try {
      return (await fs.promises.stat(candidatePath)).isFile();
    } catch {
      return false;
    }
  }

  /**
   * Check if a canonicalized candidate path is within the workspace root OR the
   * user home scripts directory. Both allowed roots are also canonicalized.
   */
  private async isAllowedPath(
    canonicalCandidate: string,
    workspaceRoot: string,
    homeScriptsDir: string
  ): Promise<boolean> {
    if (workspaceRoot) {
      const canonicalRoot =
        await EndConditionEvaluator.canonicalizePath(workspaceRoot);
      if (
        EndConditionEvaluator.isWithinDirectory(
          canonicalCandidate,
          canonicalRoot
        )
      ) {
        return true;
      }
    }
    const canonicalHomeScripts =
      await EndConditionEvaluator.canonicalizePath(homeScriptsDir);
    return EndConditionEvaluator.isWithinDirectory(
      canonicalCandidate,
      canonicalHomeScripts
    );
  }

  /**
   * Canonicalize a path using realpath to resolve symlinks and normalize
   * separators. Falls back to the original path if realpath fails (e.g., the
   * path does not exist on disk).
   */
  static async canonicalizePath(p: string): Promise<string> {
    try {
      return await fs.promises.realpath(p);
    } catch {
      return p;
    }
  }

  /**
   * Returns true if `candidate` is equal to or a direct descendant of `directory`.
   * Both paths must be canonicalized (via canonicalizePath) before calling.
   *
   * Using `path.sep` prevents sibling-prefix bypass attacks where a path like
   * `C:\dev\ctrlyoke-evil` would incorrectly match workspace root `C:\dev\ctrlyoke`.
   */
  static isWithinDirectory(candidate: string, directory: string): boolean {
    return isPathWithinDirectory(candidate, directory);
  }

  /**
   * Returns the user's shared ctrlyoke scripts directory (~/.ctrlyoke/scripts).
   * Scripts placed here can be referenced from any workspace, giving users a
   * single location for shared scripts without copying them per-project.
   */
  static getUserHomeScriptsDir(): string {
    return path.join(
      os.homedir(),
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.SCRIPTS_DIR
    );
  }

  /**
   * Get command and arguments for script execution
   */
  protected async getScriptCommand(
    scriptPath: string,
    additionalArgs: string[] = []
  ): Promise<{
    executable: string;
    args: string[];
    windowsVerbatimArguments?: boolean;
  } | null> {
    const ext = path.extname(scriptPath).toLowerCase();

    const interpreter = this.isScriptFileExtension(ext)
      ? SCRIPT_FILE_INTERPRETERS[ext]
      : undefined;

    if (!interpreter) {
      if (this.isDirectlyExecutable(scriptPath, ext)) {
        return { executable: scriptPath, args: [] };
      }

      return this.getShebangCommand(scriptPath);
    }

    // cmd.exe is a Windows-only interpreter. PowerShell 7, unlike cmd.exe, is
    // portable and its resolver supplies the Windows 5.1 fallback when needed.
    if (
      interpreter === SCRIPT_FILE_INTERPRETER_KINDS.CMD &&
      process.platform !== "win32"
    ) {
      return null;
    }

    const commandByInterpreter: {
      [kind in ScriptFileInterpreterKind]: {
        ():
          | Promise<{ executable: string; args: string[] }>
          | { executable: string; args: string[] };
      };
    } = {
      [SCRIPT_FILE_INTERPRETER_KINDS.PYTHON]: async () => ({
        executable: await this.resolvePythonExecutable(),
        args: [scriptPath],
      }),
      [SCRIPT_FILE_INTERPRETER_KINDS.NODE]: () => ({
        executable: "node",
        args: [scriptPath],
      }),
      [SCRIPT_FILE_INTERPRETER_KINDS.TYPESCRIPT]: () =>
        this.resolveTypeScriptCommand(scriptPath),
      [SCRIPT_FILE_INTERPRETER_KINDS.SHELL]: () => ({
        executable: process.platform === "win32" ? "bash" : "sh",
        args: [scriptPath],
      }),
      [SCRIPT_FILE_INTERPRETER_KINDS.CMD]: () => ({
        executable: "cmd",
        args: buildCmdExeVerbatimArgs(scriptPath, additionalArgs),
        windowsVerbatimArguments: true,
      }),
      [SCRIPT_FILE_INTERPRETER_KINDS.POWERSHELL]: async () => ({
        executable: await this.resolvePowerShellExecutable(),
        args: ["-ExecutionPolicy", "Bypass", "-File", scriptPath],
      }),
    };

    return await commandByInterpreter[interpreter]();
  }

  /**
   * Replace a resolved file token with its extension-selected interpreter
   * command while leaving the original shell expression after that token
   * untouched (for example, `&& echo SECOND`).
   */
  private async buildResolvedScriptShellCommand(
    originalScript: string,
    resolvedScriptPath: string,
    shellKind: ReturnType<typeof resolveShellInvocation>["shellKind"]
  ): Promise<string> {
    const fileCommand = await this.getScriptCommand(resolvedScriptPath);
    if (!fileCommand) {
      throw new Error(
        `Unsupported script type: ${path.extname(resolvedScriptPath)}`
      );
    }

    // The arguments stay in the original text after the file token, where the
    // shell expands them; adding them here as well would pass them twice.
    const invocationArgs = fileCommand.args;
    const quote =
      shellKind === SHELL_KINDS.CMD
        ? (value: string) => escapeCmdArgument(value, false)
        : shellKind === SHELL_KINDS.PWSH || shellKind === SHELL_KINDS.POWERSHELL
          ? escapePowerShellArgument
          : escapePosixArgument;
    const renderedInvocation = [fileCommand.executable, ...invocationArgs]
      .map(quote)
      .join(" ");
    let callableInvocation: string;
    if (fileCommand.windowsVerbatimArguments && shellKind === SHELL_KINDS.CMD) {
      callableInvocation = `call "${resolvedScriptPath}"`;
    } else if (
      fileCommand.windowsVerbatimArguments &&
      shellKind !== SHELL_KINDS.PWSH &&
      shellKind !== SHELL_KINDS.POWERSHELL
    ) {
      // Git Bash runs .cmd files through cmd itself. Passing cmd's /d /s /c
      // flags as separate argv entries lets MSYS rewrite them as drive paths.
      callableInvocation = escapePosixArgument(resolvedScriptPath);
    } else if (
      shellKind === SHELL_KINDS.PWSH ||
      shellKind === SHELL_KINDS.POWERSHELL
    ) {
      callableInvocation = `& ${renderedInvocation}`;
    } else {
      callableInvocation = renderedInvocation;
    }

    const tokenStart = originalScript.search(/\S/);
    if (tokenStart < 0) return callableInvocation;
    let tokenEnd = tokenStart;
    let quoteChar = "";
    while (tokenEnd < originalScript.length) {
      const char = originalScript[tokenEnd];
      if (quoteChar) {
        if (char === quoteChar) quoteChar = "";
      } else if (char === "'" || char === '"') {
        quoteChar = char;
      } else if (/\s/.test(char)) {
        break;
      }
      tokenEnd++;
    }
    return (
      originalScript.slice(0, tokenStart) +
      callableInvocation +
      originalScript.slice(tokenEnd)
    );
  }

  /**
   * Resolve an extensionless, non-executable script from its shebang. The
   * interpreter is reduced to the same executable vocabulary used by the
   * extension dispatcher so POSIX paths are never passed to Windows spawn.
   */
  private async getShebangCommand(
    scriptPath: string
  ): Promise<{ executable: string; args: string[] } | null> {
    const interpreter = this.readShebangInterpreter(scriptPath);
    if (!interpreter) {
      return null;
    }

    const interpreterName = this.getInterpreterName(interpreter);
    if (
      interpreterName === SCRIPT_SHEBANG_INTERPRETER_NAMES.PYTHON ||
      interpreterName === SCRIPT_SHEBANG_INTERPRETER_NAMES.PYTHON3
    ) {
      return {
        executable: await this.resolvePythonExecutable(),
        args: [scriptPath],
      };
    }

    if (interpreterName === SCRIPT_SHEBANG_INTERPRETER_NAMES.NODE) {
      return {
        executable: SCRIPT_FILE_INTERPRETER_KINDS.NODE,
        args: [scriptPath],
      };
    }

    if (!SHEBANG_SHELL_NAMES.has(interpreterName)) {
      return null;
    }

    const shellKind = resolveShellKind(interpreter);
    if (
      shellKind === SHELL_KINDS.PWSH ||
      shellKind === SHELL_KINDS.POWERSHELL
    ) {
      return {
        executable: await this.resolvePowerShellExecutable(),
        args: [scriptPath],
      };
    }

    // resolveShellKind() is a UI-icon discriminant (dash/ksh collapse into
    // "sh", nu collapses into "nushell", which is not nu's real binary name)
    // — it must not be spawned directly. POSIX hosts run the literal
    // interpreter the shebang named; Windows has no standalone sh/dash/zsh,
    // so fall back to "bash" the same way the .sh extension dispatch above
    // does.
    return {
      executable: process.platform === "win32" ? "bash" : interpreterName,
      args: [scriptPath],
    };
  }

  /** Read and parse only the interpreter portion of the file's first line. */
  private readShebangInterpreter(scriptPath: string): string | null {
    try {
      const firstLine = fs
        .readFileSync(scriptPath, { encoding: "utf8" })
        .split(/\r?\n/, 1)[0];
      if (!firstLine.startsWith("#!")) {
        return null;
      }

      const tokens = firstLine.slice(2).trim().split(/\s+/);
      const firstToken = tokens[0];
      if (!firstToken || firstToken.startsWith("-")) {
        return null;
      }

      if (
        this.getInterpreterName(firstToken) ===
        SCRIPT_SHEBANG_INTERPRETER_NAMES.ENV
      ) {
        const envInterpreter = tokens[1];
        return envInterpreter && !envInterpreter.startsWith("-")
          ? envInterpreter
          : null;
      }

      return firstToken;
    } catch {
      return null;
    }
  }

  private getInterpreterName(interpreter: string): string {
    const baseName = interpreter.split(/[\\/]/).pop() ?? "";
    return baseName.replace(/\.exe$/i, "").toLowerCase();
  }

  private isScriptFileExtension(value: string): value is ScriptFileExtension {
    return Object.prototype.hasOwnProperty.call(
      SCRIPT_FILE_INTERPRETERS,
      value
    );
  }

  /**
   * Preserve direct execution only for files the host can execute without an
   * interpreter. Windows recognizes executable extensions; POSIX uses mode
   * bits because access(X_OK) is not meaningful on Windows.
   */
  private isDirectlyExecutable(scriptPath: string, ext: string): boolean {
    if (process.platform === "win32") {
      return Object.values(DIRECT_EXECUTABLE_EXTENSIONS).some(
        (extension) => extension === ext
      );
    }

    try {
      return (fs.statSync(scriptPath).mode & 0o111) !== 0;
    } catch {
      return false;
    }
  }

  private resolveTypeScriptCommand(scriptPath: string): {
    executable: string;
    args: string[];
  } {
    for (const entryPoint of ["tsx/cli", "ts-node/dist/bin.js"] as const) {
      try {
        const runnerPath = require.resolve(entryPoint, {
          paths: [
            path.dirname(scriptPath),
            this.executionWorkspace.executionRoot,
            __dirname,
          ],
        });
        return { executable: "node", args: [runnerPath, scriptPath] };
      } catch {
        // Try the next local runner.
      }
    }

    return {
      executable: "node",
      args: ["--experimental-strip-types", scriptPath],
    };
  }

  /**
   * The environment ctrlyoke adds for a script: the condition's own `env`,
   * resolved secrets, the working file path, and the step's starting commit.
   */
  private async buildScriptEnvironment(
    secretNames: readonly string[],
    processEnv: Record<string, string> | undefined,
    workingFilePath: string | undefined,
    stepStartHead: string | undefined
  ): Promise<Record<string, string>> {
    const resolvedSecrets = await resolveSecretEnvironment(secretNames, {
      workspaceRoot: requireWorkspaceRoot(this.platform),
      secretStore: this.platform.getSecretStore?.(),
    });
    const env = {
      ...(buildSecretProcessEnvironment(
        processEnv,
        resolvedSecrets,
        secretNames
      ) ?? {}),
    };
    if (workingFilePath) {
      env[CTRLYOKE_ENV_VARS.WORKING_FILE] = WorkflowPaths.agentWorkingFilePath(
        workingFilePath
      ).replace(/\\/g, "/");
    }
    if (stepStartHead) {
      env[CTRLYOKE_ENV_VARS.STEP_START_HEAD] = stepStartHead;
    }
    return env;
  }

  /**
   * Execute script with timeout.
   * `viaShell` runs the command through the platform shell — used for the
   * direct-command fallback where `executable` is the full command string.
   */
  private async executeScript(
    executable: string,
    args: string[],
    workingDirectory?: string,
    timeout: number = ConfigurationUtils.getScriptTimeoutMs(),
    vars?: Record<string, string>,
    onOutput?: (chunk: string) => void,
    viaShell: boolean = false,
    secretNames: readonly string[] = [],
    processEnv?: Record<string, string>,
    processRunner?: ScriptProcessRunner,
    windowsVerbatimArguments: boolean = false,
    workingFilePath?: string,
    stepStartHead?: string
  ): Promise<ScriptProcessResult> {
    const env = await this.buildScriptEnvironment(
      secretNames,
      processEnv,
      workingFilePath,
      stepStartHead
    );
    const ownsRunner = !processRunner;
    const runner =
      processRunner ??
      new ScriptProcessRunner(
        workingDirectory ?? this.executionWorkspace.executionRoot
      );
    if (ownsRunner) {
      this.processRunners.add(runner);
    }
    try {
      return await runner.run({
        cwd: workingDirectory ?? this.executionWorkspace.executionRoot,
        timeout,
        argv: [executable, ...args],
        vars,
        env,
        onOutput,
        viaShell,
        windowsVerbatimArguments,
      });
    } finally {
      if (ownsRunner) {
        this.processRunners.delete(runner);
        runner.dispose();
      }
    }
  }

  /**
   * Resolve Python executable — prefer `python3` (Linux/macOS standard), fall back to `python`.
   */
  private async resolvePythonExecutable(): Promise<string> {
    const platform = process.platform;
    if (platform === "win32") {
      return this.resolveAndCacheInterpreter(
        `python:${platform}`,
        "python",
        [],
        "python"
      );
    }
    return this.resolveAndCacheInterpreter(
      `python:${platform}`,
      "python3",
      ["--version"],
      "python"
    );
  }

  /**
   * Resolve PowerShell executable — prefer `pwsh` (PowerShell 7+), fall back to
   * `powershell.exe` on Windows PowerShell 5.1.
   */
  protected async resolvePowerShellExecutable(): Promise<string> {
    const platform = process.platform;
    if (platform !== "win32") {
      return this.resolveAndCacheInterpreter(
        `powershell:${platform}`,
        "pwsh",
        [],
        "pwsh"
      );
    }
    return this.resolveAndCacheInterpreter(
      `powershell:${platform}`,
      "pwsh",
      ["-Version"],
      "powershell.exe"
    );
  }

  private resolveAndCacheInterpreter(
    cacheKey: string,
    preferred: string,
    args: string[],
    fallback: string
  ): Promise<string> {
    const cached = interpreterExecutables.get(cacheKey);
    if (cached) return cached;

    let probe: Promise<string>;
    if (args.length === 0) {
      probe = Promise.resolve(preferred);
    } else {
      probe = Promise.resolve()
        .then(() => interpreterProbe(preferred, args, 5000))
        .then(
          () => preferred,
          (error: unknown) => {
            const errorCode =
              error && typeof error === "object" && "code" in error
                ? getErrnoCode(error)
                : undefined;
            const isNotFound = errorCode === NODE_ERROR_CODES.ENOENT;
            const isTimeout = isSubprocessTimeoutError(error);
            const reason = isTimeout
              ? "probe timed out"
              : isNotFound
                ? "was not found"
                : "probe failed";
            Log.warn(
              `[EndConditionEvaluator] ${preferred} ${reason}; using ${fallback} for this script`
            );
            if (!isNotFound && interpreterExecutables.get(cacheKey) === probe) {
              interpreterExecutables.delete(cacheKey);
            }
            return fallback;
          }
        );
    }

    interpreterExecutables.set(cacheKey, probe);
    return probe;
  }

  /**
   * Determines whether a script condition passed by delegating to the shared
   * comparator. Nothing here inspects the output to choose a comparison — the
   * author's `operator` decides, and `compareSource` decides which stream is read.
   *
   * With no `expected`, the condition is "exited 0". Note there is deliberately
   * no implicit clean-exit requirement layered onto a stdout or stderr
   * comparison: if the author asked about the text, the text is the condition.
   */
  private async evaluateSuccess(
    result: {
      result: string;
      stdout?: string;
      stderr?: string;
      exitCode?: number;
      success: boolean;
    },
    comparison: ScriptComparisonConfig
  ): Promise<EvaluationComparison> {
    const comparisonResult = await compareScriptOutputAsync(comparison, {
      stdout: result.stdout ?? result.result,
      stderr: result.stderr,
      exitCode: result.exitCode,
    });
    return {
      ...comparisonResult,
      errored: comparisonResult.error !== undefined,
      comparisonReason: comparisonResult.error,
      stdout: result.stdout ?? result.result,
      stderr: result.stderr ?? "",
      result: result.result,
    };
  }

  /**
   * Create a sample end condition script by copying from templates
   */
  async createSampleScript(
    scriptType: EndConditionScriptType,
    scriptName?: string,
    workingDirectory?: string
  ): Promise<string | null> {
    const workspaceRoot = this.platform.getWorkspaceRoot();
    if (!workspaceRoot && !workingDirectory) {
      return null;
    }

    const baseDir = workingDirectory || workspaceRoot!;
    const ctrlyokeDir = path.join(baseDir, PATH_CONSTANTS.CTRLYOKE_DIR);
    const scriptsDir = path.join(ctrlyokeDir, PATH_CONSTANTS.SCRIPTS_DIR);

    // Ensure .ctrlyoke/scripts directory exists
    try {
      await fs.promises.mkdir(scriptsDir, { recursive: true });
    } catch {
      // Directory might already exist
    }

    // Determine template file name and destination file name
    let templateFileName: string;
    let defaultDestinationFileName: string;

    switch (scriptType) {
      case END_CONDITION_SCRIPT_TYPES.PYTHON:
        templateFileName = "check_condition.py";
        defaultDestinationFileName = "check_condition.py";
        break;

      case END_CONDITION_SCRIPT_TYPES.JAVASCRIPT:
        templateFileName = "check_condition.js";
        defaultDestinationFileName = "check_condition.js";
        break;

      case END_CONDITION_SCRIPT_TYPES.SHELL:
        templateFileName = "check_condition.sh";
        defaultDestinationFileName = "check_condition.sh";
        break;

      case END_CONDITION_SCRIPT_TYPES.POWERSHELL:
        templateFileName = "check_condition.ps1";
        defaultDestinationFileName = "check_condition.ps1";
        break;

      default:
        return null;
    }

    const destinationFileName =
      scriptName?.trim() || defaultDestinationFileName;
    if (
      destinationFileName === "." ||
      destinationFileName === ".." ||
      /[\\/\0]/.test(destinationFileName) ||
      destinationFileName.includes("..")
    ) {
      throw new Error(
        "Script name must be a file name inside .ctrlyoke/scripts."
      );
    }

    if (scriptType === END_CONDITION_SCRIPT_TYPES.SHELL) {
      const destinationExtension = path
        .extname(destinationFileName)
        .toLowerCase();
      templateFileName =
        destinationExtension === ".bat" || destinationExtension === ".cmd"
          ? "check_condition.bat"
          : "check_condition.sh";
    }

    // Get template file path from extension directory
    const templatePath = path.join(
      this.platform.getExtensionPath(),
      "out",
      "templates",
      templateFileName
    );
    const destinationPath = path.join(scriptsDir, destinationFileName);

    try {
      // Read template file
      const templateContent = await fs.promises.readFile(templatePath);

      // Write to destination
      await fs.promises.writeFile(destinationPath, templateContent, {
        flag: "wx",
      });

      // Make script executable on Unix systems
      if (
        process.platform !== "win32" &&
        templateFileName === "check_condition.sh"
      ) {
        try {
          spawn("chmod", ["+x", destinationPath]);
        } catch {
          // Ignore chmod errors
        }
      }

      Log.info(
        `[EndConditionEvaluator] Created sample script from template: ${destinationPath}`
      );
      return destinationPath;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        hasErrnoCode(error, NODE_ERROR_CODES.EEXIST)
      ) {
        throw new Error(
          `A script named "${destinationFileName}" already exists in .ctrlyoke/scripts. Choose a different name.`
        );
      }
      Log.error(
        "[EndConditionEvaluator] Failed to create sample script from template:",
        error
      );
      return null;
    }
  }

  /**
   * Kill all running processes
   */
  killAllProcesses(): void {
    for (const runner of this.processRunners) {
      runner.dispose();
    }
    this.processRunners.clear();
    for (const abort of this.checkerAborts) abort.abort();
    this.checkerAborts.clear();
    Log.info(
      "[EndConditionEvaluator] Killed all running end condition processes"
    );
  }

  /**
   * Dispose resources
   */
  dispose(): void {
    this.killAllProcesses();
    Log.trace("[EndConditionEvaluator] disposed");
  }

  async disposeAsync(): Promise<void> {
    const runners = [...this.processRunners];
    this.dispose();
    await Promise.all(runners.map((runner) => runner.waitForProcessShutdown()));
  }
}
