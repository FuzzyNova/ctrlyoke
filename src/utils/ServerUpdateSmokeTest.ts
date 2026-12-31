import * as path from "node:path";
import {
  runServerUpdateCommand,
  type UpdateCommandResult,
} from "./ServerUpdatePreflight";

export const SERVER_UPDATE_SMOKE_FAILURES = {
  CRASHED: "crashed",
  VERSION_MISMATCH: "version-mismatch",
  TIMED_OUT: "timed-out",
} as const;
export type ServerUpdateSmokeResult =
  | { ok: true; output: string }
  | {
      ok: false;
      reason: (typeof SERVER_UPDATE_SMOKE_FAILURES)[keyof typeof SERVER_UPDATE_SMOKE_FAILURES];
      output: string;
    };
export interface ServerUpdateSmokeDependencies {
  run(
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeoutMs: number }
  ): Promise<UpdateCommandResult>;
  env: NodeJS.ProcessEnv;
}

/** Run the new CLI through the current Node executable and check its reported version. */
export async function smokeTestServerUpdate(
  packageRoot: string,
  execPath: string,
  expectedVersion: string,
  overrides: Partial<ServerUpdateSmokeDependencies> = {}
): Promise<ServerUpdateSmokeResult> {
  const deps = { run: runServerUpdateCommand, env: process.env, ...overrides };
  const result = await deps.run(
    execPath,
    [path.join(packageRoot, "out", "cli.js"), "--version"],
    { env: deps.env, timeoutMs: 30_000 }
  );
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.timedOut)
    return {
      ok: false,
      reason: SERVER_UPDATE_SMOKE_FAILURES.TIMED_OUT,
      output,
    };
  if (result.exitCode !== 0)
    return { ok: false, reason: SERVER_UPDATE_SMOKE_FAILURES.CRASHED, output };
  const reportedVersion = result.stdout.trim().replace(/^ctrlyoke\s+/, "");
  if (reportedVersion !== expectedVersion)
    return {
      ok: false,
      reason: SERVER_UPDATE_SMOKE_FAILURES.VERSION_MISMATCH,
      output,
    };
  return { ok: true, output };
}
