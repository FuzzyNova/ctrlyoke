import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { suite, test, setup, teardown } from "mocha";
import {
  installServerUpdate,
  type ServerUpdateInstallDependencies,
  type ServerUpdateInstallRequest,
} from "../../utils/ServerUpdateInstaller";
import {
  makeFakeGlobalInstall,
  snapshotFolder,
  writeFakeStagedPackage,
  type FakeGlobalInstall,
} from "../helpers/fakeNpmInstall";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

suite("ServerUpdateInstaller", () => {
  let prefix: string;
  let install: FakeGlobalInstall;

  setup(() => {
    prefix = makeTempDir("ctrlyoke-installer-");
    install = makeFakeGlobalInstall(prefix);
  });
  teardown(() => removeTempDir(prefix));

  const request = (version = "1.2.3"): ServerUpdateInstallRequest => ({
    npmPath: "/virtual/npm",
    version,
    packageRoot: install.packageRoot,
    binDir: install.binDir,
    hostInstanceId: "this-server",
  });
  const entries = (): string[] => fs.readdirSync(install.globalRoot);

  test("installs an exact release into a staging folder", async () => {
    let observed: string[] = [];
    let cwd = "";
    let observedPath = "";
    const value = await installServerUpdate(request(), {
      execPath: "/virtual/node/node",
      env: { PATH: "/other/bin" },
      run: async (_command, args, options) => {
        observed = args;
        cwd = options.cwd;
        observedPath = options.env.PATH ?? "";
        writeFakeStagedPackage(args, "1.2.3");
        return { exitCode: 0, stdout: "installed", stderr: "" };
      },
    });

    assert.ok(value.ok);
    assert.equal(path.dirname(cwd), install.globalRoot);
    assert.match(path.basename(cwd), /^\.ctrlyoke-update-[A-Za-z0-9]{6}$/);
    assert.deepEqual(observed, [
      "install",
      "-g",
      "--prefix",
      cwd,
      "ctrlyoke@1.2.3",
    ]);
    assert.equal(observedPath, `/virtual/node${path.delimiter}/other/bin`);
    assert.equal(
      value.staged.root,
      path.join(cwd, "lib", "node_modules", "ctrlyoke")
    );
    assert.equal(value.staged.version, "1.2.3");
    assert.equal(value.output, "installed");
    assert.equal(
      fs.readFileSync(path.join(cwd, "owner"), "utf8"),
      "this-server"
    );
  });

  test("keeps npm's global config file in use", async () => {
    const npmrc = path.join(prefix, "etc", "npmrc");
    fs.mkdirSync(path.dirname(npmrc));
    fs.writeFileSync(npmrc, "registry=https://example.invalid/\n");
    let observed: string[] = [];
    await installServerUpdate(request(), {
      env: {},
      run: async (_command, args) => {
        observed = args;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(observed[observed.indexOf("--globalconfig") + 1], npmrc);
  });

  test("rejects latest, options, shell text, and paths", async () => {
    for (const version of ["latest", "--global", "1.2.3 && x", "../x"]) {
      const value = await installServerUpdate(request(version), {
        run: async () => {
          throw new Error("must not run");
        },
      });
      assert.ok(!value.ok);
      assert.equal(value.reason, "invalid-version");
    }
  });

  test("a failure or timeout leaves no folder and the package as it was", async () => {
    const before = snapshotFolder(install.packageRoot);
    const runs: ServerUpdateInstallDependencies["run"][] = [
      async (_command, args) => {
        writeFakeStagedPackage(args, "1.2.3");
        return { exitCode: 1, stdout: "npm failed", stderr: " details" };
      },
      async () => ({
        exitCode: 1,
        stdout: "npm failed",
        stderr: " details",
        timedOut: true,
      }),
      async () => {
        throw new Error("npm failed details");
      },
    ];
    for (const run of runs) {
      const value = await installServerUpdate(request(), { run });
      assert.ok(!value.ok);
      assert.equal(value.output, "npm failed details");
      assert.deepEqual(entries(), ["ctrlyoke"]);
      assert.deepEqual(snapshotFolder(install.packageRoot), before);
    }
  });

  test("removes old staging folders first", async () => {
    const stale = path.join(install.globalRoot, ".ctrlyoke-update-Old123");
    fs.mkdirSync(stale);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    await installServerUpdate(request(), {
      run: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
    });
    assert.deepEqual(entries(), ["ctrlyoke"]);
  });
});
