import * as assert from "node:assert/strict";
import * as path from "node:path";
import { suite, test } from "mocha";
import { CLI_DISTRIBUTIONS } from "../../types/DashboardConstants";
import {
  checkServerUpdatePreflight,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  type UpdateCommandResult,
} from "../../utils/ServerUpdatePreflight";

suite("ServerUpdatePreflight", () => {
  const node = path.join("/virtual", "node", "node");
  const pkg = path.join("/virtual", "global", "node_modules", "ctrlyoke");
  const entry = path.join("/virtual", "bin", "ctrlyoke");
  const calls: Array<{
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
  }> = [];
  let npmLocations: string[];
  let root = path.dirname(pkg);
  let result: UpdateCommandResult;
  const run = async (
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv }
  ): Promise<UpdateCommandResult> => {
    calls.push({ command, args, env: options.env });
    return args[0] === "root"
      ? { ...result, stdout: root }
      : { exitCode: 0, stdout: "/virtual/global", stderr: "" };
  };
  const check = (overrides: Record<string, unknown> = {}) =>
    checkServerUpdatePreflight({
      execPath: node,
      argvEntry: entry,
      packageRoot: pkg,
      platform: "linux",
      env: { PATH: path.join("/other", "bin") },
      execveAvailable: true,
      distribution: () => CLI_DISTRIBUTIONS.NPM,
      realpath: async (value: string) =>
        value === entry ? path.join(pkg, "out", "cli.js") : value,
      access: async (value: string) => {
        if (
          !npmLocations.includes(value) &&
          value !== pkg &&
          value !== root &&
          value !== path.join("/virtual", "global", "bin")
        )
          throw new Error("missing");
      },
      run,
      ...overrides,
    } as never);
  test("checks every gate and prefers npm beside Node with Node first on npm PATH", async () => {
    npmLocations = [
      path.join("/virtual", "node", "npm"),
      path.join("/other", "bin", "npm"),
    ];
    result = { exitCode: 0, stdout: "", stderr: "" };
    calls.length = 0;
    const value = await check();
    assert.deepEqual(value, {
      possible: true,
      npmPath: npmLocations[0],
      packageRoot: pkg,
    });
    assert.equal(
      calls[0].env.PATH,
      `${path.dirname(node)}${path.delimiter}${path.join("/other", "bin")}`
    );
  });
  test("accepts a linked entry after resolving its real path", async () => {
    npmLocations = [path.join("/virtual", "node", "npm")];
    result = { exitCode: 0, stdout: "", stderr: "" };
    assert.equal((await check()).possible, true);
  });
  test("rejects non npm installs and missing execve", async () => {
    npmLocations = [];
    result = { exitCode: 0, stdout: "", stderr: "" };
    assert.deepEqual(
      await check({ distribution: () => CLI_DISTRIBUTIONS.VSCODE_EXTENSION }),
      {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.UNSUPPORTED_INSTALL,
      }
    );
    assert.deepEqual(await check({ execveAvailable: false }), {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.EXECVE_UNAVAILABLE,
    });
  });
  test("returns typed reasons when npm is absent, fails, or times out", async () => {
    npmLocations = [];
    result = { exitCode: 0, stdout: "", stderr: "" };
    assert.deepEqual(await check(), {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.NPM_NOT_FOUND,
    });
    npmLocations = [path.join("/virtual", "node", "npm")];
    result = { exitCode: 1, stdout: "", stderr: "", timedOut: true };
    assert.deepEqual(await check(), {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.CHECK_FAILED,
    });
  });
  test("rejects a different global root and unwritable directories", async () => {
    npmLocations = [path.join("/virtual", "node", "npm")];
    result = { exitCode: 0, stdout: "", stderr: "" };
    root = "/elsewhere";
    assert.deepEqual(await check(), {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_GLOBAL_INSTALL,
    });
    root = path.dirname(pkg);
    assert.deepEqual(
      await check({
        access: async (value: string, mode: number) => {
          if (mode === 2 && value === pkg) throw new Error("denied");
        },
      }),
      { possible: false, reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE }
    );
  });
});
