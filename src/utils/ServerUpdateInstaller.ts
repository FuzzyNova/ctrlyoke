import * as fs from "node:fs";
import * as path from "node:path";
import { getErrorMessage } from "./ErrorUtils";
import {
  npmEnvironment,
  runServerUpdateCommand,
  type UpdateCommandResult,
} from "./ServerUpdatePreflight";
import {
  createServerUpdateStagingFolder,
  createStagedServerUpdate,
  removeServerUpdateStagingFolder,
  removeStaleServerUpdateStaging,
  type StagedServerUpdate,
} from "./ServerUpdateStaging";

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_LIMIT = 64 * 1024;

export const SERVER_UPDATE_INSTALL_FAILURES = {
  INVALID_VERSION: "invalid-version",
  INSTALL_FAILED: "install-failed",
} as const;
export type ServerUpdateInstallResult =
  | { ok: true; staged: StagedServerUpdate; output: string }
  | {
      ok: false;
      reason: (typeof SERVER_UPDATE_INSTALL_FAILURES)[keyof typeof SERVER_UPDATE_INSTALL_FAILURES];
      output: string;
    };
export interface ServerUpdateInstallRequest {
  npmPath: string;
  version: string;
  /** The installed package, by its real path, in npm's global folder. */
  packageRoot: string;
  /** npm's global `bin` folder. */
  binDir: string;
  /** This server's ID, which the process replacing it is given. */
  hostInstanceId: string;
}
export interface ServerUpdateInstallDependencies {
  run(
    command: string,
    args: string[],
    options: {
      env: NodeJS.ProcessEnv;
      cwd: string;
      timeoutMs: number;
      outputLimit: number;
    }
  ): Promise<UpdateCommandResult>;
  env: NodeJS.ProcessEnv;
  execPath: string;
  platform: NodeJS.Platform;
}

/**
 * Keeps npm's global config file in use, which `--prefix` would otherwise move
 * into the staging folder: it may name the registry or a proxy.
 */
function globalConfigArguments(
  globalRoot: string,
  env: NodeJS.ProcessEnv
): string[] {
  // `<prefix>/lib/node_modules`.
  const file = path.resolve(globalRoot, "..", "..", "etc", "npmrc");
  return !env.npm_config_globalconfig && fs.existsSync(file)
    ? ["--globalconfig", file]
    : [];
}

/**
 * Install an exact ctrlyoke release into a staging folder beside the installed
 * package, which is not touched. A failure leaves no staging folder.
 */
export async function installServerUpdate(
  {
    npmPath,
    version,
    packageRoot,
    binDir,
    hostInstanceId,
  }: ServerUpdateInstallRequest,
  overrides: Partial<ServerUpdateInstallDependencies> = {}
): Promise<ServerUpdateInstallResult> {
  const deps: ServerUpdateInstallDependencies = {
    run: runServerUpdateCommand,
    env: process.env,
    execPath: process.execPath,
    platform: process.platform,
    ...overrides,
  };
  if (!RELEASE_VERSION.test(version))
    return {
      ok: false,
      reason: SERVER_UPDATE_INSTALL_FAILURES.INVALID_VERSION,
      output: "",
    };
  const failed = (output: string): ServerUpdateInstallResult => ({
    ok: false,
    reason: SERVER_UPDATE_INSTALL_FAILURES.INSTALL_FAILED,
    output,
  });
  const globalRoot = path.dirname(packageRoot);
  await removeStaleServerUpdateStaging(globalRoot);
  let folder: string | undefined;
  let installed = false;
  try {
    folder = createServerUpdateStagingFolder(globalRoot, hostInstanceId);
    const result = await deps.run(
      npmPath,
      [
        "install",
        "-g",
        "--prefix",
        folder,
        ...globalConfigArguments(globalRoot, deps.env),
        `ctrlyoke@${version}`,
      ],
      {
        env: npmEnvironment(deps.env, deps.execPath, deps.platform),
        // Not the workspace, whose `.npmrc` must have no effect.
        cwd: folder,
        timeoutMs: INSTALL_TIMEOUT_MS,
        outputLimit: OUTPUT_LIMIT,
      }
    );
    const output = `${result.stdout}${result.stderr}`.slice(-OUTPUT_LIMIT);
    if (result.exitCode !== 0 || result.timedOut) return failed(output);
    const staged = createStagedServerUpdate({
      folder,
      packageRoot,
      binDir,
      version,
    });
    installed = true;
    return { ok: true, staged, output };
  } catch (error) {
    return failed(getErrorMessage(error));
  } finally {
    if (folder && !installed) removeServerUpdateStagingFolder(folder);
  }
}
