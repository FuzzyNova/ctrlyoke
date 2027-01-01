import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getCliDistribution } from "./CliAboutInfo";
import { resolvePackageRootFromEntry } from "./CtrlyokeCliPath";
import { Log } from "./Log";
import { pathsEqual } from "./PathCasing";
import { readProcessTable, selectDescendants } from "./ProcessTable";
import {
  CLI_DISTRIBUTIONS,
  PROCESS_SIGNALS,
  type CliDistribution,
} from "../types/DashboardConstants";
import {
  SERVER_UPDATE_PREFLIGHT_REASONS,
  type ServerUpdatePreflight,
  type ServerUpdatePreflightReason,
} from "../types/ServerUpdateTypes";

export { SERVER_UPDATE_PREFLIGHT_REASONS };
export type { ServerUpdatePreflight, ServerUpdatePreflightReason };
export interface UpdateCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}
export interface ServerUpdatePreflightDependencies {
  execPath: string;
  argvEntry: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  execveAvailable: boolean;
  packageRoot: string;
  distribution(packageRoot: string): CliDistribution;
  realpathSync(path: string): string;
  realpath(path: string): Promise<string>;
  access(path: string, mode: number): Promise<void>;
  run(
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeoutMs: number }
  ): Promise<UpdateCommandResult>;
}

/** SIGKILL a child and, on a POSIX host, everything it started. */
function killProcessAndDescendants(child: ChildProcess): void {
  let descendants: number[] = [];
  if (process.platform !== "win32" && child.pid) {
    try {
      descendants = selectDescendants(readProcessTable(), [], child.pid).map(
        (entry) => entry.pid
      );
    } catch (error) {
      Log.warn("[ServerUpdate] Could not list processes", error);
    }
  }
  child.kill(PROCESS_SIGNALS.KILL);
  for (const pid of descendants) {
    try {
      process.kill(pid, PROCESS_SIGNALS.KILL);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run a child with bounded tail capture and a hard timeout. A timed-out child
 * is killed with its descendants, and the result waits until it has exited.
 */
export function runServerUpdateCommand(
  command: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    outputLimit?: number;
    cwd?: string;
  }
): Promise<UpdateCommandResult> {
  const limit = options.outputLimit ?? 64 * 1024;
  return new Promise((resolve) => {
    let stdout = "",
      stderr = "",
      settled = false,
      timedOut = false;
    const tail = (current: string, chunk: Buffer): string =>
      (current + chunk.toString("utf8")).slice(-limit);
    const child = spawn(command, args, {
      env: options.env,
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        stdout,
        stderr,
        ...(timedOut ? { timedOut } : {}),
      });
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = tail(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = tail(stderr, chunk);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessAndDescendants(child);
    }, options.timeoutMs);
    child.on("error", (error: Error) => {
      stderr = tail(stderr, Buffer.from(error.message));
      finish(1);
    });
    child.on("exit", () => {
      if (!timedOut) return;
      // A process that escaped the kill could hold the pipes open.
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

/** `env` with this Node.js first on `PATH`, for npm. */
export function npmEnvironment(
  env: NodeJS.ProcessEnv,
  execPath: string,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  return {
    ...env,
    PATH: [path.dirname(execPath), env.PATH]
      .filter(Boolean)
      .join(platform === "win32" ? ";" : ":"),
  };
}

function npmCandidates(
  execPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const nodeDir = path.dirname(execPath);
  const names = platform === "win32" ? ["npm.cmd", "npm.exe", "npm"] : ["npm"];
  const candidates = names.map((name) => path.join(nodeDir, name));
  const delimiter = platform === "win32" ? ";" : ":";
  for (const folder of (env.PATH ?? "").split(delimiter).filter(Boolean))
    for (const name of names) candidates.push(path.join(folder, name));
  return candidates;
}

/** The package folder of the CLI script `entry`, which may be a link to it. */
export function packageRootOfEntry(
  entry: string,
  realpathSync: (path: string) => string = fs.realpathSync
): string {
  try {
    return resolvePackageRootFromEntry(realpathSync(entry));
  } catch {
    return path.dirname(entry);
  }
}

/** Check every condition required before offering the server's one-click update. */
export async function checkServerUpdatePreflight(
  overrides: Partial<ServerUpdatePreflightDependencies> = {}
): Promise<ServerUpdatePreflight> {
  const argvEntry = overrides.argvEntry ?? process.argv[1] ?? "";
  const realpathSync = overrides.realpathSync ?? fs.realpathSync;
  const packageRoot = packageRootOfEntry(argvEntry, realpathSync);
  const deps: ServerUpdatePreflightDependencies = {
    execPath: process.execPath,
    argvEntry,
    platform: process.platform,
    env: process.env,
    // Windows has the function but no way to replace a process.
    execveAvailable:
      typeof process.execve === "function" && process.platform !== "win32",
    packageRoot,
    distribution: getCliDistribution,
    realpathSync,
    realpath: (value) => fs.promises.realpath(value),
    access: (value, mode) => fs.promises.access(value, mode),
    run: runServerUpdateCommand,
    ...overrides,
  };
  if (!deps.execveAvailable)
    return {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.EXECVE_UNAVAILABLE,
    };
  if (deps.distribution(deps.packageRoot) !== CLI_DISTRIBUTIONS.NPM)
    return {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.UNSUPPORTED_INSTALL,
    };
  try {
    let npmPath: string | undefined;
    for (const candidate of npmCandidates(
      deps.execPath,
      deps.env,
      deps.platform
    )) {
      try {
        await deps.access(candidate, fs.constants.X_OK);
        npmPath = candidate;
        break;
      } catch {
        /* try the next PATH entry */
      }
    }
    if (!npmPath)
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.NPM_NOT_FOUND,
      };
    const env = npmEnvironment(deps.env, deps.execPath, deps.platform);
    const rootResult = await deps.run(npmPath, ["root", "-g"], {
      env,
      timeoutMs: 15_000,
    });
    if (rootResult.exitCode !== 0 || rootResult.timedOut)
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
      };
    const globalRoot = rootResult.stdout.trim();
    let realPackage: string, realEntry: string, realGlobal: string;
    try {
      [realPackage, realEntry, realGlobal] = await Promise.all([
        deps.realpath(deps.packageRoot),
        deps.realpath(deps.argvEntry),
        deps.realpath(globalRoot),
      ]);
    } catch {
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
      };
    }
    const packageRealRoot = path.resolve(realEntry, "..", "..");
    if (
      !pathsEqual(realPackage, packageRealRoot) ||
      !pathsEqual(path.dirname(realPackage), realGlobal)
    )
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_GLOBAL_INSTALL,
      };
    const prefixResult = await deps.run(npmPath, ["prefix", "-g"], {
      env,
      timeoutMs: 15_000,
    });
    if (prefixResult.exitCode !== 0 || prefixResult.timedOut)
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
      };
    const globalBin =
      deps.platform === "win32"
        ? prefixResult.stdout.trim()
        : path.join(prefixResult.stdout.trim(), "bin");
    let realBin: string;
    try {
      realBin = await deps.realpath(globalBin);
    } catch {
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
      };
    }
    for (const folder of [realPackage, realGlobal, realBin]) {
      try {
        await deps.access(folder, fs.constants.W_OK);
      } catch {
        return {
          possible: false,
          reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
        };
      }
    }
    return {
      possible: true,
      npmPath,
      packageRoot: realPackage,
      binDir: realBin,
    };
  } catch {
    return {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
    };
  }
}
