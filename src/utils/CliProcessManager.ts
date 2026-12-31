import { spawn, ChildProcess } from "child_process";
import type { Writable } from "stream";
import kill from "tree-kill";
import { canonicalizeDriveLetter } from "./PathCasing";
import { withWorkingDirectoryEnv } from "./SpawnEnvironment";
import { attachStreamTextDecoder } from "./StreamTextDecoder";
import { inheritedTerminalOwnership } from "./InheritedTerminalOwnership";
import { signalProcessGroup } from "./ProcessGroup";
import { assertNewWorkAllowed } from "./ProcessReplacementGate";
import { PROCESS_SIGNALS } from "../types/DashboardConstants";

/**
 * Options for spawning a CLI process
 */
export interface SpawnOptions {
  cwd?: string;
  timeout?: number;
  onStdout?: (chunk: string) => void;
  shell?: boolean | string;
  env?: NodeJS.ProcessEnv;
  /**
   * stdin behavior for the spawned process. Defaults to "ignore" (bound to
   * NUL/dev-null), which is required for AI-CLI harness invocations that may
   * probe or read stdin in headless mode — an open-but-unwritten pipe would
   * leave them blocked waiting for input that never arrives. Headless script
   * and end-condition execution (which never expects or wires up user input;
   * interactive script steps use a separate PTY path) should pass "pipe"
   * instead, so a script that probes stdin sees a real (non-NUL) handle rather
   * than a closed one.
   */
  stdin?: "ignore" | "pipe";
  /**
   * Text written to the child's stdin, which is then closed so the child sees
   * EOF. Implies a piped stdin and takes precedence over `stdin`. Used to pass
   * a headless prompt without putting it on the command line.
   */
  stdinText?: string;
  /** Keep a piped stdin open and expose it once the child has spawned. */
  onStdinReady?: (writer: Writable) => void;
  /**
   * Set when `args` is already a cmd.exe-escaped verbatim payload (see
   * `CliResolvedCommand.requiresShellVerbatimArgs` /
   * `WindowsCmdEscaping.buildCmdExeVerbatimArgs`) so Node does not apply a
   * second layer of Win32 argv quoting on top of it.
   */
  windowsVerbatimArguments?: boolean;
}

/**
 * Result from spawning a CLI process
 */
export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /**
   * Signal that terminated the process, when it was killed rather than exiting
   * on its own. Node reports a `null` exit code in that case, which `exitCode`
   * coalesces to `1` — so without this field a SIGKILL is indistinguishable
   * from a genuine non-zero exit, and callers report a killed process as a
   * harness failure (with whatever informational chatter happened to be on
   * stderr as the reason).
   */
  terminationSignal?: NodeJS.Signals;
  /** Whether ctrlyoke requested termination, rather than the OS/process. */
  terminatedByManager: boolean;
}

/** A spawned CLI exceeded its configured prompt execution time. */
export class CliProcessTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    readonly stdout = "",
    readonly stderr = ""
  ) {
    super(`Process timeout after ${timeoutMs}ms`);
    this.name = "CliProcessTimeoutError";
  }
}

/** How an interactive (stdio-inherited) process ended. */
export interface InteractiveExitResult {
  /** Exit code, or `null` when a signal ended the process. */
  exitCode: number | null;
  /** Spawn failure (e.g. ENOENT); the process never ran. */
  error?: string;
  /**
   * Whether this manager asked for the kill (a detected Stop hook, a
   * cancellation). Such an exit is expected and says nothing about the CLI.
   */
  terminatedByManager: boolean;
}

/**
 * Configuration constants for process management
 */
export const KILL_ESCALATION_DELAY_MS = 3000;
type KillProcessTree = (
  pid: number,
  signal?: string | number,
  callback?: (error?: Error) => void
) => void;

type KillProcessGroup = (pid: number, signal: NodeJS.Signals) => void;

const liveProcessGroups = new Map<number, KillProcessGroup>();

/** Synchronously stop detached children before this process exits. */
export function killLiveProcessGroupsOnExit(): void {
  for (const [pid, killProcessGroup] of liveProcessGroups) {
    try {
      signalProcessGroup(pid, PROCESS_SIGNALS.KILL, killProcessGroup);
    } catch {
      // Exit hooks must continue cleaning up the remaining groups.
    }
  }
}

process.once("exit", killLiveProcessGroupsOnExit);

/**
 * Manages CLI process spawning.
 *
 * Responsibilities:
 * - Spawn CLI processes (headless and interactive)
 * - Graceful process shutdown (SIGTERM → SIGKILL escalation)
 * - Coordinated cancellation
 */
export class CliProcessManager {
  private currentProcess?: ChildProcess;
  private readonly killTimeouts = new Map<ChildProcess, NodeJS.Timeout>();
  private lastSpawnedCommand?: string;
  /**
   * Signals this manager has requested for a child, so `SpawnResult` can report
   * a kill that Node cannot see. `tree-kill` shells out to `taskkill /F` on
   * Windows, so the child dies at the hands of another process and Node reports
   * exit code 1 with no signal — indistinguishable from a genuine failure.
   * Recording our own request is the portable way to tell the two apart.
   */
  private readonly requestedKills = new WeakMap<ChildProcess, NodeJS.Signals>();
  /**
   * Children spawned `detached` on POSIX, which therefore lead their own
   * process group. Only these may be signalled as `-pid`: an interactive child
   * shares ctrlyoke's group, so `-pid` names no group and fails with ESRCH.
   */
  private readonly processGroupLeaders = new WeakSet<ChildProcess>();

  constructor(
    private workspaceRoot: string,
    private logger?: (msg: string) => void,
    private readonly killProcessTree?: KillProcessTree,
    private readonly killProcessGroup: KillProcessGroup = (pid, signal) => {
      process.kill(pid, signal);
    }
  ) {}

  getLastSpawnedCommand(): string | undefined {
    return this.lastSpawnedCommand;
  }

  /**
   * Spawn a CLI process with full control over stdin/stdout/stderr.
   * Supports streaming output via onStdout callback.
   */
  async spawn(
    command: string,
    args: string[],
    options: SpawnOptions = {}
  ): Promise<SpawnResult> {
    assertNewWorkAllowed();
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;

      this.lastSpawnedCommand = `${command} ${args.join(" ")}`;
      this.logger?.(`📤 Spawning: ${this.lastSpawnedCommand}`);

      // Canonical drive letter: the workspace root usually originates from
      // VS Code, which reports `c:\...`, while a shell reports `C:\...`. Some
      // tools key internal caches off the cwd string and treat the two as
      // different roots — `npm test` as a pre/end-condition failed all 114
      // Vitest suites with "failed to find the runner" purely because of this.
      const cwd = canonicalizeDriveLetter(options.cwd || this.workspaceRoot);
      const leadsProcessGroup = process.platform !== "win32";
      const child = spawn(command, args, {
        cwd,
        shell: options.shell ?? false,
        stdio: [
          options.stdinText !== undefined
            ? "pipe"
            : options.onStdinReady
              ? "pipe"
              : (options.stdin ?? "ignore"),
          "pipe",
          "pipe",
        ],
        env: withWorkingDirectoryEnv(options.env, cwd),
        // The extension host is a GUI process, so Windows creates a visible
        // console for cmd.exe/PowerShell launchers unless it is explicitly
        // hidden. This method is the headless transport; interactive launches
        // use spawnInteractive() below and retain their terminal behavior.
        windowsHide: true,
        windowsVerbatimArguments: options.windowsVerbatimArguments,
        // Descendants remain signalable as a group after a wrapping shell exits.
        detached: leadsProcessGroup,
      });

      if (leadsProcessGroup) {
        this.processGroupLeaders.add(child);
        if (child.pid !== undefined) {
          liveProcessGroups.set(child.pid, this.killProcessGroup);
        }
      }
      this.currentProcess = child;

      if (
        child.stdin &&
        (options.stdinText !== undefined || options.onStdinReady)
      ) {
        // A child that exits without reading stdin closes the pipe under us;
        // the resulting EPIPE is not a spawn failure, and the exit code says
        // what happened.
        child.stdin.on("error", (error: Error) => {
          this.logger?.(`⚠️ stdin write failed: ${error.message}`);
        });
        if (options.stdinText !== undefined) {
          child.stdin.end(options.stdinText, "utf8");
        } else {
          options.onStdinReady?.(child.stdin);
        }
      }

      // Handle stdout with streaming support
      const flushStdout = child.stdout
        ? attachStreamTextDecoder(child.stdout, (chunk) => {
            stdout += chunk;
            if (options.onStdout) {
              options.onStdout(chunk);
            }
          })
        : () => "";

      // Handle stderr
      const flushStderr = child.stderr
        ? attachStreamTextDecoder(child.stderr, (chunk) => {
            stderr += chunk;
          })
        : () => "";

      /*
       * StringDecoder buffers an incomplete UTF-8 sequence until the next
       * chunk, so the close handler must explicitly flush both streams.
       */
      const appendStdoutTail = () => {
        const tail = flushStdout();
        if (tail.length > 0) {
          stdout += tail;
          options.onStdout?.(tail);
        }
      };
      const appendStderrTail = () => {
        stderr += flushStderr();
      };

      // Cleanup (currentProcess/timers) must run whenever the child actually
      // exits, even if a timeout already flipped `settled` and sent a kill
      // signal — otherwise a stale `currentProcess` survives the exit and the
      // SIGKILL escalation timer fires against an already-gone PID.
      const cleanupProcessState = () => {
        if (leadsProcessGroup && child.pid !== undefined) {
          liveProcessGroups.delete(child.pid);
        }
        if (this.currentProcess === child) {
          this.currentProcess = undefined;
        }
        this.clearKillTimeout(child);
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      };

      // Handle errors
      child.on("error", (error: Error) => {
        cleanupProcessState();
        if (settled) {
          return;
        }
        settled = true;
        this.logger?.(`❌ Process error: ${error}`);
        reject(error);
      });

      // Handle completion
      child.on(
        "close",
        (code: number | null, signal: NodeJS.Signals | null) => {
          cleanupProcessState();
          if (settled) {
            return;
          }
          settled = true;
          this.logger?.(
            `✅ Process exited with code: ${code}` +
              (signal ? ` (terminated by ${signal})` : "")
          );

          appendStdoutTail();
          appendStderrTail();

          resolve({
            stdout,
            stderr,
            exitCode: code ?? 1,
            terminationSignal: signal ?? this.requestedKills.get(child),
            terminatedByManager: this.requestedKills.has(child),
          });
        }
      );

      // Handle timeout
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutMs = options.timeout;
      if (timeoutMs) {
        timeoutId = setTimeout(() => {
          if (!settled && this.currentProcess === child) {
            settled = true;
            this.logger?.(
              "⏱️ Process timeout - sending SIGTERM, will escalate to SIGKILL if needed"
            );
            this.killGracefully(child);
            reject(new CliProcessTimeoutError(timeoutMs, stdout, stderr));
          }
        }, timeoutMs);
      }
    });
  }

  /**
   * Cancel current process execution.
   * SIGKILL immediately (user-initiated stop, no grace period needed).
   */
  async cancel(): Promise<void> {
    if (this.currentProcess) {
      this.logger?.(
        "⏹️ Force-killing headless CLI process (user-initiated stop)..."
      );
      this.killImmediately(this.currentProcess);
    }
  }

  /**
   * Kill a process immediately with SIGKILL (no grace period).
   * Used for user-initiated stops where we want instant termination.
   */
  killImmediately(child: ChildProcess): void {
    if (!child.pid) {
      this.logger?.("⚠️ No PID available to kill");
      return;
    }

    this.clearKillTimeout(child);

    this.requestedKills.set(child, PROCESS_SIGNALS.KILL);
    this.logger?.("📤 Sending SIGKILL to process tree (immediate termination)");
    this.signalProcessTree(child, child.pid, PROCESS_SIGNALS.KILL, (err) => {
      if (err) {
        this.logger?.(`⚠️ SIGKILL failed: ${err.message}`);
      }
    });
  }

  /**
   * Check if there's an active process.
   */
  isActive(): boolean {
    return !!this.currentProcess;
  }

  /**
   * Spawn a CLI process in interactive mode with stdio inherited from the
   * parent process. All three file descriptors (stdin, stdout, stderr) are
   * wired to the user's terminal so the AI CLI runs as if launched directly.
   *
   * Used exclusively in the standalone CLI binary (NodePlatformAdapter context).
   * The VS Code extension always uses createTerminal() instead.
   * Until the child exits it holds `inheritedTerminalOwnership`, which is how
   * the CLI's own output knows to wait instead of drawing over the TUI.
   *
   * @param command Executable path or command name
   * @param args Raw argv entries passed to the executable
   * @param workingDirectory Working directory for the child process
   * @param env Environment overrides for the child process
   * @param windowsVerbatimArguments Set when `args` is already a cmd.exe-escaped
   *   verbatim payload (see `SpawnOptions.windowsVerbatimArguments`)
   */
  async spawnInteractive(
    command: string,
    args: string[],
    workingDirectory: string,
    env?: NodeJS.ProcessEnv,
    windowsVerbatimArguments?: boolean
  ): Promise<InteractiveExitResult> {
    assertNewWorkAllowed();
    return new Promise<InteractiveExitResult>((resolve) => {
      this.logger?.(`📤 Spawning interactive: ${command} ${args.join(" ")}`);

      const cwd = canonicalizeDriveLetter(workingDirectory);
      const child = spawn(command, args, {
        cwd,
        stdio: "inherit",
        shell: false,
        windowsVerbatimArguments,
        env: withWorkingDirectoryEnv(env, cwd),
      });

      this.currentProcess = child;
      const releaseTerminal = inheritedTerminalOwnership.acquire();

      let settled = false;
      const settle = (result: InteractiveExitResult): void => {
        if (this.currentProcess === child) {
          this.currentProcess = undefined;
        }
        this.clearKillTimeout(child);
        releaseTerminal();
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      child.on("close", (code) => {
        this.logger?.(`✅ Interactive process exited (code ${code})`);
        settle({
          exitCode: code,
          terminatedByManager: this.requestedKills.has(child),
        });
      });

      child.on("error", (err: Error) => {
        this.logger?.(`❌ Interactive process error: ${err.message}`);
        settle({
          exitCode: null,
          error: err.message,
          terminatedByManager: this.requestedKills.has(child),
        });
      });
    });
  }

  /**
   * Dispose only the process resources, leaving the terminal open.
   * Used when closeTerminalWhenPromptCompletes is false.
   */
  disposeProcess(): void {
    if (this.currentProcess) {
      // Routine teardown lets interactive CLIs restore terminal state and
      // flush their session data. Keep the child current until close so the
      // graceful kill's escalation timer can still force-kill the tree.
      this.killGracefully(this.currentProcess);
    }
  }

  /**
   * Clean up all resources.
   */
  dispose(): void {
    this.disposeProcess();
  }

  /** Start graceful teardown and resolve only after the child closes. */
  async disposeAsync(): Promise<void> {
    const child = this.currentProcess;
    if (!child) return;
    this.disposeProcess();
    await new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
      if (this.currentProcess !== child) resolve();
    });
  }

  /**
   * Gracefully kill a process: SIGTERM first, escalate to SIGKILL after 3 seconds.
   * Uses tree-kill for cross-platform process tree handling.
   */
  private killGracefully(child: ChildProcess): void {
    if (!child.pid) {
      this.logger?.("⚠️ No PID available to kill");
      return;
    }

    this.clearKillTimeout(child);

    this.requestedKills.set(child, PROCESS_SIGNALS.TERMINATE);
    this.logger?.(
      "📤 Sending SIGTERM to process tree (graceful shutdown requested)"
    );
    this.signalProcessTree(
      child,
      child.pid,
      PROCESS_SIGNALS.TERMINATE,
      (err) => {
        if (err) {
          this.logger?.(`⚠️ SIGTERM failed: ${err.message}`);
        }
      }
    );

    // Escalate to forceful kill after delay if process hasn't exited
    const killTimeout = setTimeout(() => {
      this.killTimeouts.delete(child);
      if (child.pid) {
        this.requestedKills.set(child, PROCESS_SIGNALS.KILL);
        this.logger?.(
          "⚠️ Process did not respond to SIGTERM after 3s - escalating to SIGKILL"
        );
        this.signalProcessTree(
          child,
          child.pid,
          PROCESS_SIGNALS.KILL,
          (err) => {
            if (err) {
              this.logger?.(`❌ SIGKILL failed: ${err.message}`);
            }
          }
        );
      }
    }, KILL_ESCALATION_DELAY_MS);
    this.killTimeouts.set(child, killTimeout);
  }

  private signalProcessTree(
    child: ChildProcess,
    pid: number,
    signal: NodeJS.Signals,
    callback: (error?: Error | null) => void
  ): void {
    if (this.killProcessTree) {
      this.killProcessTree(pid, signal, callback);
      return;
    }

    // A group kill still reaches descendants after a wrapping shell exits,
    // which a ppid walk (tree-kill) cannot.
    if (this.processGroupLeaders.has(child)) {
      try {
        signalProcessGroup(pid, signal, this.killProcessGroup);
        callback();
      } catch (error) {
        callback(error as Error);
      }
      return;
    }

    kill(pid, signal, callback);
  }

  /**
   * Clear the SIGKILL escalation timeout
   */
  private clearKillTimeout(child: ChildProcess): void {
    const killTimeout = this.killTimeouts.get(child);
    if (killTimeout) {
      clearTimeout(killTimeout);
      this.killTimeouts.delete(child);
    }
  }
}
