import * as fs from "node:fs";
import * as path from "node:path";
import {
  runServerUpdateCommand,
  type UpdateCommandResult,
} from "./ServerUpdatePreflight";

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const SERVER_UPDATE_INSTALL_FAILURES = {
  INVALID_VERSION: "invalid-version",
  INSTALL_FAILED: "install-failed",
} as const;
export type ServerUpdateInstallResult =
  | { ok: true; version: string; output: string }
  | {
      ok: false;
      reason: (typeof SERVER_UPDATE_INSTALL_FAILURES)[keyof typeof SERVER_UPDATE_INSTALL_FAILURES];
      versionOnDisk: string | undefined;
      output: string;
    };
export interface ServerUpdateInstallDependencies {
  run(
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeoutMs: number; outputLimit: number }
  ): Promise<UpdateCommandResult>;
  env: NodeJS.ProcessEnv;
  execPath: string;
  platform: NodeJS.Platform;
  packageRoot: string;
  readFile(path: string): Promise<string>;
}

function tail(result: UpdateCommandResult, limit: number): string {
  return `${result.stdout}${result.stderr}`.slice(-limit);
}
async function readVersion(
  root: string,
  readFile: (path: string) => Promise<string>
): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(root, "package.json"))
    ) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/** Install an exact ctrlyoke release using the preflight-selected npm executable. */
export async function installServerUpdate(
  npmPath: string,
  version: string,
  packageRoot: string,
  overrides: Partial<ServerUpdateInstallDependencies> = {}
): Promise<ServerUpdateInstallResult> {
  const deps: ServerUpdateInstallDependencies = {
    run: runServerUpdateCommand,
    env: process.env,
    execPath: process.execPath,
    platform: process.platform,
    packageRoot,
    readFile: async (file) => fs.promises.readFile(file, "utf8"),
    ...overrides,
  };
  if (!RELEASE_VERSION.test(version))
    return {
      ok: false,
      reason: SERVER_UPDATE_INSTALL_FAILURES.INVALID_VERSION,
      versionOnDisk: await readVersion(packageRoot, deps.readFile),
      output: "",
    };
  const limit = 64 * 1024;
  const env = {
    ...deps.env,
    PATH: [path.dirname(deps.execPath), deps.env.PATH]
      .filter(Boolean)
      .join(deps.platform === "win32" ? ";" : ":"),
  };
  const result = await deps.run(
    npmPath,
    ["install", "-g", `ctrlyoke@${version}`],
    { env, timeoutMs: 10 * 60_000, outputLimit: limit }
  );
  const output = tail(result, limit);
  if (result.exitCode !== 0 || result.timedOut)
    return {
      ok: false,
      reason: SERVER_UPDATE_INSTALL_FAILURES.INSTALL_FAILED,
      versionOnDisk: await readVersion(packageRoot, deps.readFile),
      output,
    };
  return { ok: true, version, output };
}
