import * as assert from "node:assert/strict";
import * as path from "node:path";
import { suite, test } from "mocha";
import { installServerUpdate } from "../../utils/ServerUpdateInstaller";
import type { UpdateCommandResult } from "../../utils/ServerUpdatePreflight";

suite("ServerUpdateInstaller", () => {
  test("installs an exact release through npm argv", async () => {
    let observed: string[] = [];
    let observedPath = "";
    const value = await installServerUpdate("/virtual/npm", "1.2.3", "/pkg", {
      execPath: "/virtual/node/node",
      env: { PATH: "/other/bin" },
      run: async (_cmd, args, options) => {
        observed = args;
        observedPath = options.env.PATH ?? "";
        return { exitCode: 0, stdout: "installed", stderr: "" };
      },
    });
    assert.deepEqual(observed, ["install", "-g", "ctrlyoke@1.2.3"]);
    assert.equal(observedPath, `/virtual/node${path.delimiter}/other/bin`);
    assert.deepEqual(value, {
      ok: true,
      version: "1.2.3",
      output: "installed",
    });
  });
  test("rejects latest, options, shell text, and paths", async () => {
    for (const version of ["latest", "--global", "1.2.3 && x", "../x"]) {
      const value = await installServerUpdate("npm", version, "/pkg", {
        run: async () => {
          throw new Error("must not run");
        },
      });
      assert.equal(value.ok && false, false);
      if (!value.ok) assert.equal(value.reason, "invalid-version");
    }
  });
  test("reports failed install output and the changed or unchanged on disk version", async () => {
    for (const current of ["1.2.4", "1.2.3"]) {
      const value = await installServerUpdate("npm", "1.2.4", "/pkg", {
        run: async (): Promise<UpdateCommandResult> => ({
          exitCode: 1,
          stdout: "npm failed",
          stderr: "details",
        }),
        readFile: async () => JSON.stringify({ version: current }),
      });
      assert.equal(value.ok, false);
      if (!value.ok) {
        assert.equal(value.versionOnDisk, current);
        assert.equal(value.output, "npm faileddetails");
      }
    }
  });
});
