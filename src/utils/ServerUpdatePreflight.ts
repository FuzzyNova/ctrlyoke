import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { getCliDistribution } from "./CliAboutInfo";
import { pathsEqual } from "./PathCasing";
import {
  CLI_DISTRIBUTIONS,
  type CliDistribution,
} from "../types/DashboardConstants";

export const SERVER_UPDATE_PREFLIGHT_REASONS = {
  UNSUPPORTED_INSTALL: "One-click update is only available for npm installs.",
  EXECVE_UNAVAILABLE: "This Node.js version cannot restart the server safely.",
  NPM_NOT_FOUND: "npm could not be found for this Node.js installation.",
  NOT_GLOBAL_INSTALL: "This ctrlyoke package is not in npm's global folder.",
  NOT_WRITABLE: "The npm installation folders are not writable by this user.",
  CHECK_FAILED: "The npm installation could not be checked safely.",
} as const;
export type ServerUpdatePreflightReason =
  (typeof SERVER_UPDATE_PREFLIGHT_REASONS)[keyof typeof SERVER_UPDATE_PREFLIGHT_REASONS];
export type ServerUpdatePreflight =
  | { possible: true; npmPath: string; packageRoot: string }
  | { possible: false; reason: ServerUpdatePreflightReason };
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

/** Run a child with bounded tail capture and a hard timeout. */
export function runServerUpdateCommand(
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; outputLimit?: number }
): Promise<UpdateCommandResult> {
  const limit = options.outputLimit ?? 64 * 1024;
  return new Promise((resolve) => {
    let stdout = "",
      stderr = "",
      settled = false;
    const tail = (current: string, chunk: Buffer): string =>
      (current + chunk.toString("utf8")).slice(-limit);
    const child = spawn(command, args, {
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = tail(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = tail(stderr, chunk);
    });
    const timer = setTimeout(() => {
      if (!settled) {
        child.kill();
        settled = true;
        resolve({ exitCode: 1, stdout, stderr, timedOut: true });
      }
    }, options.timeoutMs);
    child.on("error", (error: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: 1,
          stdout,
          stderr: tail(stderr, Buffer.from(error.message)),
        });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });
  });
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

/** Check every condition required before offering the server's one-click update. */
export async function checkServerUpdatePreflight(
  overrides: Partial<ServerUpdatePreflightDependencies> = {}
): Promise<ServerUpdatePreflight> {
  const argvEntry = overrides.argvEntry ?? process.argv[1] ?? "";
  const realpathSync = overrides.realpathSync ?? fs.realpathSync;
  const packageRoot = (() => {
    try {
      const resolved = realpathSync(argvEntry);
      return path.basename(path.dirname(resolved)) === "out"
        ? path.dirname(path.dirname(resolved))
        : path.dirname(resolved);
    } catch {
      return path.dirname(argvEntry);
    }
  })();
  const deps: ServerUpdatePreflightDependencies = {
    execPath: process.execPath,
    argvEntry,
    platform: process.platform,
    env: process.env,
    execveAvailable: typeof process.execve === "function",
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
    const nodeDir = path.dirname(deps.execPath);
    const env = {
      ...deps.env,
      PATH: [nodeDir, deps.env.PATH]
        .filter(Boolean)
        .join(deps.platform === "win32" ? ";" : ":"),
    };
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
    return { possible: true, npmPath, packageRoot: realPackage };
  } catch {
    return {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
    };
  }
}
