/**
 * Replaces the `ctrlyoke server` process with a new image through
 * `process.execve`, keeping its PID: the only way to load new code without the
 * service manager seeing an exit.
 *
 * `execve` hides nothing on its own. It runs no `exit` handlers, keeps every
 * child process, and keeps every descriptor without close-on-exec, so what a
 * real exit would have cleared is cleared here first
 * (`dev/research/SERVER_EXECVE_RESTART_TRIALS.md`).
 */
import {
  PROCESS_REPLACEMENT_STATUSES,
  PROCESS_SIGNALS,
} from "../types/DashboardConstants";
import type { NodeHostedServerRuntime } from "../platform/NodeHostServices";
import type { ProcessReplacementResult } from "../types/ServerUpdateTypes";
import { killLiveProcessGroupsOnExit } from "../utils/CliProcessManager";
import { getErrorMessage } from "../utils/ErrorUtils";
import { releaseHeldFileLocks } from "../utils/FileLockUtils";
import { Log } from "../utils/Log";
import { closeOpenFiles, listOpenFiles } from "../utils/OpenFileDescriptors";
import { isNoSuchProcessError } from "../utils/ProcessGroup";
import { refuseNewWork } from "../utils/ProcessReplacementGate";
import {
  readProcessTable,
  selectDescendants,
  type ProcessTableEntry,
} from "../utils/ProcessTable";
import { pollUntil } from "../utils/RetryUtils";
import type { BeginShutdown } from "./SignalShutdown";

/** Longest wait for killed child processes to be reaped. */
const REAP_TIMEOUT_MS = 3000;
/** Longest wait for node-pty to report its processes exited. */
const TERMINAL_EXIT_TIMEOUT_MS = 2000;
const POLL_INTERVAL_MS = 25;
const FAILED_EXIT_CODE = 1;
/** Read as the CLI loads, before ctrlyoke opens or watches anything. */
const INHERITED_FILES: ReadonlySet<number> = new Set(listOpenFiles());

/** What to run in this process's place. */
export interface ReplacementCommand {
  /** The program, as a path: `execve` does not search `PATH`. */
  executable: string;
  /** Its arguments, without the program name (as for `child_process.spawn`). */
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}

export type ReplaceableServerRuntime = Pick<
  NodeHostedServerRuntime,
  | "closeServer"
  | "killTerminals"
  | "waitForTerminalExits"
  | "closeTerminalDescriptors"
>;

export interface ProcessReplacementRequest {
  runtime: ReplaceableServerRuntime;
  /** The server's signal shutdown, which also disposes the runtime. */
  shutdown: BeginShutdown;
  command: ReplacementCommand;
  /**
   * Why the replacement would fail, or nothing when it can go ahead. Runs
   * before the shutdown, and again right before `execve`, where a failed one
   * cannot be recovered from.
   */
  check(): string | undefined;
}

export type { ProcessReplacementResult };

export type Execve = (
  file: string,
  args: string[],
  env: Record<string, string>
) => void;

/** `process.execve` (Node.js 22.15 and later, not on Windows), if there is one. */
export function findExecve(
  host: Pick<NodeJS.Process, "execve" | "platform"> = process
): Execve | undefined {
  const { execve } = host;
  if (host.platform === "win32" || typeof execve !== "function") {
    return undefined;
  }
  return (file, args, env) => {
    execve.call(host, file, args, env);
  };
}

export interface ProcessReplacementDependencies {
  findExecve(): Execve | undefined;
  readProcessTable(): ProcessTableEntry[];
  signalProcess(pid: number, signal: NodeJS.Signals): void;
  selfPid: number;
  /** The cleanup the process's `exit` handlers would do. */
  runExitCleanup(): void;
  /** Deletes the file locks still held. Must be synchronous. */
  releaseFileLocks(): void;
  /** Closes the files this process opened. Must be synchronous. */
  closeFiles(): void;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  /** Lets the event loop run whatever is waiting, delivered signals included. */
  nextTurn(): Promise<void>;
  report(message: string): void;
}

const defaultDependencies: ProcessReplacementDependencies = {
  findExecve,
  readProcessTable,
  signalProcess: (pid, signal) => {
    process.kill(pid, signal);
  },
  selfPid: process.pid,
  // The only `exit` handler in ctrlyoke: it kills detached harness and script
  // process groups, including any whose leader is already gone.
  runExitCleanup: killLiveProcessGroupsOnExit,
  releaseFileLocks: releaseHeldFileLocks,
  closeFiles: () => closeOpenFiles(INHERITED_FILES),
  nextTurn: () =>
    new Promise((resolve) => setTimeout(() => setImmediate(resolve), 0)),
  report: (message) => {
    Log.warn(`[ServerProcessReplacement] ${message}`);
    console.error(message);
  },
};

/** One replacement per shutdown handler, so a second request joins the first. */
const underway = new WeakMap<
  BeginShutdown,
  Promise<ProcessReplacementResult>
>();

/**
 * Stop the server and everything it started, then become `command`.
 *
 * In order: check, refuse new work, record this process's descendants, shut the
 * runtime down (with the signal shutdown's deadline), SIGKILL what is left,
 * wait for it to be reaped and for the terminals to close, check again,
 * release the file locks still held, close the files still open, and `execve`. A missed deadline still ends in `execve`.
 *
 * In production this resolves only when nothing was stopped (`not-supported`,
 * `check-failed`, `shutting-down`) or when the process is about to exit
 * (`stopped`): a successful replacement never returns. A request made while one
 * is underway joins it, and its own arguments are ignored.
 */
export function replaceServerProcess(
  request: ProcessReplacementRequest,
  overrides: Partial<ProcessReplacementDependencies> = {}
): Promise<ProcessReplacementResult> {
  const current = underway.get(request.shutdown);
  if (current) return current;

  const dependencies = { ...defaultDependencies, ...overrides };
  const execve = dependencies.findExecve();
  if (!execve) {
    return Promise.resolve({
      status: PROCESS_REPLACEMENT_STATUSES.NOT_SUPPORTED,
    });
  }
  const descendants = new DescendantKiller(dependencies);
  let reason = runCheck(request);
  if (!reason) {
    try {
      // Cleanup is impossible without it, so find out while nothing is stopped.
      dependencies.readProcessTable();
    } catch (error) {
      reason = `Could not list processes: ${getErrorMessage(error)}`;
    }
  }
  if (reason) {
    return Promise.resolve({
      status: PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED,
      reason,
    });
  }

  refuseNewWork();
  descendants.record();

  let settle!: (result: ProcessReplacementResult) => void;
  const result = new Promise<ProcessReplacementResult>((resolve) => {
    settle = resolve;
  });
  const stopped = { status: PROCESS_REPLACEMENT_STATUSES.STOPPED };
  const started = request.shutdown({
    message: "Stopping workflows and terminals, then restarting…",
    calledOffMessage:
      "Stopping instead of restarting (send the signal again to force quit).",
    timeoutMessage: "The shutdown didn't finish in time. Restarting anyway.",
    onForcedExit: () => {
      killLeftovers(request.runtime, dependencies);
      descendants.kill();
      settle(stopped);
    },
    complete: async (releaseSignals) => {
      await cleanUp(request.runtime, descendants, dependencies);
      await dependencies.nextTurn();
      // From here a signal takes its default action and ends the process.
      if (!releaseSignals()) {
        settle(stopped);
        return undefined;
      }
      let failure = runCheck(request);
      if (failure === undefined) {
        // Last, with no await before `execve`, so none can be taken again.
        dependencies.releaseFileLocks();
        dependencies.closeFiles();
        failure = execute(execve, request.command, settle);
      }
      if (failure === undefined) return undefined;
      dependencies.report(
        `ctrlyoke could not restart: ${failure}\nStart the server again with:\n  ${formatCommandLine(request.command)}`
      );
      settle(stopped);
      return FAILED_EXIT_CODE;
    },
  });
  if (!started) {
    return Promise.resolve({
      status: PROCESS_REPLACEMENT_STATUSES.SHUTTING_DOWN,
    });
  }
  underway.set(request.shutdown, result);
  return result;
}

function runCheck(request: ProcessReplacementRequest): string | undefined {
  try {
    return request.check();
  } catch (error) {
    return getErrorMessage(error);
  }
}

/** `execve`, resolving the failure if it throws. A real one may abort instead. */
function execute(
  execve: Execve,
  command: ReplacementCommand,
  settle: (result: ProcessReplacementResult) => void
): string | undefined {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(command.env)) {
    if (value !== undefined) env[name] = value;
  }
  try {
    execve(command.executable, [command.executable, ...command.args], env);
  } catch (error) {
    return getErrorMessage(error);
  }
  settle({ status: PROCESS_REPLACEMENT_STATUSES.REPLACED });
  return undefined;
}

/** The command as a POSIX shell takes it. */
export function formatCommandLine(
  command: Pick<ReplacementCommand, "executable" | "args">
): string {
  return [command.executable, ...command.args]
    .map((word) =>
      /^[\w/.:=,@%+-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`
    )
    .join(" ");
}

function attempt(
  description: string,
  action: () => void,
  dependencies: ProcessReplacementDependencies
): void {
  try {
    action();
  } catch (error) {
    dependencies.report(`${description} failed: ${getErrorMessage(error)}`);
  }
}

/**
 * What `dispose()` and the `exit` handlers would have ended, whether or not
 * `dispose()` got that far.
 */
function killLeftovers(
  runtime: ReplaceableServerRuntime,
  dependencies: ProcessReplacementDependencies
): void {
  attempt("Closing the terminals", () => runtime.killTerminals(), dependencies);
  attempt(
    "Stopping child processes",
    () => dependencies.runExitCleanup(),
    dependencies
  );
}

async function cleanUp(
  runtime: ReplaceableServerRuntime,
  descendants: DescendantKiller,
  dependencies: ProcessReplacementDependencies
): Promise<void> {
  // The new process binds the same port.
  attempt("Closing the server", () => runtime.closeServer(), dependencies);
  killLeftovers(runtime, dependencies);
  const reaped = await pollUntil(async () => descendants.kill(), {
    timeoutMs: REAP_TIMEOUT_MS,
    intervalMs: POLL_INTERVAL_MS,
    sleep: dependencies.sleep,
    now: dependencies.now,
  });
  if (!reaped) {
    dependencies.report(
      "Some child processes did not exit. Restarting without them."
    );
  }
  try {
    if (!(await runtime.waitForTerminalExits(TERMINAL_EXIT_TIMEOUT_MS))) {
      dependencies.report("Some terminals did not exit. Closing them.");
      runtime.closeTerminalDescriptors();
    }
  } catch (error) {
    dependencies.report(
      `Waiting for the terminals failed: ${getErrorMessage(error)}`
    );
  }
}

/**
 * Remembers every descendant it has seen, so one that is reparented when its
 * parent exits is still found, and SIGKILLs them one by one. Never a process
 * group, which could be this process's own.
 */
class DescendantKiller {
  private readonly seen = new Map<number, ProcessTableEntry>();

  constructor(private readonly dependencies: ProcessReplacementDependencies) {}

  private look(): { table: ProcessTableEntry[]; found: ProcessTableEntry[] } {
    const table = this.dependencies.readProcessTable();
    const found = selectDescendants(
      table,
      [...this.seen.values()],
      this.dependencies.selfPid
    );
    for (const entry of found) this.seen.set(entry.pid, entry);
    return { table, found };
  }

  record(): void {
    attempt("Listing processes", () => this.look(), this.dependencies);
  }

  /**
   * SIGKILL every descendant still running. True once no child is left for this
   * process to reap, or if processes cannot be listed to tell.
   */
  kill(): boolean {
    let snapshot: ReturnType<DescendantKiller["look"]>;
    try {
      snapshot = this.look();
    } catch (error) {
      this.dependencies.report(
        `Listing processes failed: ${getErrorMessage(error)}`
      );
      return true;
    }
    for (const { pid } of snapshot.found) {
      try {
        this.dependencies.signalProcess(pid, PROCESS_SIGNALS.KILL);
      } catch (error) {
        if (isNoSuchProcessError(error)) continue;
        this.dependencies.report(
          `Stopping process ${pid} failed: ${getErrorMessage(error)}`
        );
      }
    }
    const { selfPid } = this.dependencies;
    return snapshot.table.every(
      (entry) => entry.ppid !== selfPid || entry.pid === selfPid
    );
  }
}
