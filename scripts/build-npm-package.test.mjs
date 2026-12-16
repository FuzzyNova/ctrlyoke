// Guards the npm package from dev/implemented/CLI_DISTRIBUTION_PLAN.md §3.2: the
// generated manifest, the packed file list, and an installed tarball that
// actually runs `ctrlyoke --version` and `ctrlyoke validate`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  NPM_PACKAGE_ENTRIES,
  NPM_PACKAGE_NAME,
  NPM_RUNTIME_DEPENDENCIES,
  buildNpmPackage,
  buildNpmPackageJson,
} from "./build-npm-package.mjs";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const ROOT_PACKAGE = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")
);
const ROOT_LOCK = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "package-lock.json"), "utf8")
);
const IS_WINDOWS = process.platform === "win32";

/** Spawn npm through the same npm that launched the tests when there is one. */
function spawnNpm(args, options) {
  const npmCli = process.env.npm_execpath;
  return npmCli && npmCli.endsWith(".js")
    ? spawnSync(process.execPath, [npmCli, ...args], options)
    : spawnSync("npm", args, { ...options, shell: IS_WINDOWS });
}

function assertNpmSucceeded(args, result) {
  assert.equal(result.status, 0, `npm ${args.join(" ")}\n${result.stderr}`);
  return result.stdout;
}

function runNpm(args, options) {
  return assertNpmSucceeded(args, spawnNpm(args, options));
}

/**
 * Installs with `--prefer-offline`, because node-pty's tarball is already in
 * the cache from the root install. That flag also trusts npm's cached
 * *metadata*, which `npm ci` never refreshes (it fetches lockfile-resolved
 * tarballs directly). A cache whose metadata predates the locked node-pty
 * release then fails with ETARGET, so retry once with a revalidating install.
 */
function runNpmInstallPreferOffline(args, options) {
  const offlineArgs = [...args, "--prefer-offline"];
  const offline = spawnNpm(offlineArgs, options);
  if (offline.status === 0 || !/\bETARGET\b/.test(offline.stderr ?? "")) {
    return assertNpmSucceeded(offlineArgs, offline);
  }
  return runNpm(args, options);
}

/** Run a command npm linked into `<prefix>` for a global install. */
function runInstalled(prefix, command, args, options) {
  return IS_WINDOWS
    ? spawnSync(
        "cmd.exe",
        ["/d", "/c", path.join(prefix, `${command}.cmd`), ...args],
        { ...options, windowsHide: true }
      )
    : spawnSync(path.join(prefix, "bin", command), args, options);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctrlyoke-npm-pkg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("every module esbuild leaves external from the CLI is a runtime dependency", () => {
  const esbuildConfig = fs.readFileSync(
    path.join(ROOT_DIR, "esbuild.js"),
    "utf8"
  );
  const cliBuild = esbuildConfig.slice(
    esbuildConfig.indexOf('entryPoints: ["src/cli.ts"]')
  );
  const external = /external:\s*\[([^\]]*)\]/.exec(cliBuild)?.[1] ?? "";
  const names = [...external.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(names, NPM_RUNTIME_DEPENDENCIES);
});

test("a missing lockfile entry fails the build", () => {
  assert.throws(
    () => buildNpmPackageJson(ROOT_PACKAGE, { packages: {} }),
    /package-lock\.json has no node_modules\/node-pty/
  );
});

test("generated package.json is standalone and mirrors the root version", () => {
  const manifest = buildNpmPackageJson(ROOT_PACKAGE, ROOT_LOCK);
  assert.equal(manifest.name, NPM_PACKAGE_NAME);
  assert.equal(manifest.version, ROOT_PACKAGE.version);
  assert.deepEqual(manifest.bin, {
    ctrlyoke: "out/cli.js",
    "ctrlyoke-mcp": "out/mcp-server.js",
  });
  assert.deepEqual(
    NPM_PACKAGE_ENTRIES.filter((entry) =>
      ["out/server/", "out/ui/webview-react/", "out/runtime-deps/"].includes(
        entry
      )
    ),
    ["out/server/", "out/ui/webview-react/", "out/runtime-deps/"]
  );
  assert.equal(manifest.engines.node, ROOT_PACKAGE.engines.node);
  assert.equal(manifest.license, ROOT_PACKAGE.license);
  // npm's own normalized form, so `npm stage publish` has nothing to correct.
  assert.deepEqual(manifest.repository, {
    type: "git",
    url: "git+https://github.com/FuzzyNova/ctrlyoke.git",
  });
  assert.equal(manifest.homepage, ROOT_PACKAGE.homepage);
  assert.deepEqual(manifest.bugs, ROOT_PACKAGE.bugs);
  // Only the native modules esbuild leaves external, pinned to the lockfile.
  assert.deepEqual(
    Object.keys(manifest.dependencies),
    NPM_RUNTIME_DEPENDENCIES
  );
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    assert.equal(version, ROOT_LOCK.packages[`node_modules/${name}`].version);
  }
  for (const field of ["devDependencies", "contributes", "scripts"]) {
    assert.equal(manifest[field], undefined, `${field} must not be published`);
  }
});

test("every packaged out/ entry also ships in the VSIX", () => {
  const vscodeignore = fs.readFileSync(
    path.join(ROOT_DIR, ".vscodeignore"),
    "utf8"
  );
  const allowlist = vscodeignore.replace(/\r\n/g, "\n").split("\n");
  for (const entry of NPM_PACKAGE_ENTRIES.filter((e) => e.startsWith("out/"))) {
    const allowed = entry.endsWith("/")
      ? allowlist.some((line) => line.startsWith(`!${entry}`))
      : allowlist.includes(`!${entry}`);
    assert.ok(allowed, `.vscodeignore must allowlist ${entry}`);
  }
});

test("the packed tarball installs and runs", async (t) => {
  // `compile-tests` (as in check:fast) writes out/cli.js but not the webview,
  // so a partial build must skip rather than fail.
  const unbuilt = NPM_PACKAGE_ENTRIES.find(
    (entry) => !fs.existsSync(path.join(ROOT_DIR, entry))
  );
  if (unbuilt) {
    t.skip(`${unbuilt} not built`);
    return;
  }
  const tempDir = makeTempDir(t);
  const packageDir = path.join(tempDir, "package");
  buildNpmPackage({ outDir: packageDir });

  await t.test(
    "the file list holds the runtime assets and nothing else",
    () => {
      // npm 11 and older print an array of packs; npm 12 prints an object
      // keyed by package name.
      const report = JSON.parse(
        runNpm(["pack", "--dry-run", "--json"], {
          cwd: packageDir,
          encoding: "utf8",
        })
      );
      const [packed] = Array.isArray(report) ? report : Object.values(report);
      const files = packed.files.map((file) => file.path);
      for (const entry of NPM_PACKAGE_ENTRIES) {
        assert.ok(
          entry.endsWith("/")
            ? files.some((file) => file.startsWith(entry))
            : files.includes(entry),
          `package must contain ${entry}`
        );
      }
      for (const runtimeAsset of [
        "out/server/standalone-shim.js",
        "out/server/themes/vscode-default-dark.css",
        "out/server/themes/vscode-default-light.css",
        "out/ui/webview-react/index.html",
      ]) {
        assert.ok(
          files.includes(runtimeAsset),
          `package must contain ${runtimeAsset}`
        );
      }
      assert.ok(
        files.some((file) => file.startsWith("out/runtime-deps/node_modules/")),
        "package must contain isolated runtime dependencies"
      );
      assert.ok(files.includes("README.md") && files.includes("package.json"));
      for (const file of files) {
        assert.ok(!file.endsWith(".map"), `${file}: no source maps`);
      }
      for (const extensionOnly of [
        "out/extension.js",
        "out/ui/webview-scripts/",
        "node_modules/",
      ]) {
        assert.ok(
          !files.some((file) => file.startsWith(extensionOnly)),
          `${extensionOnly} is extension-only`
        );
      }
    }
  );

  await t.test(
    "`ctrlyoke --version` and `validate` work from a global install",
    () => {
      runNpm(["pack", "--pack-destination", tempDir, "--silent"], {
        cwd: packageDir,
        encoding: "utf8",
      });
      const tarball = path.join(
        tempDir,
        `${NPM_PACKAGE_NAME}-${ROOT_PACKAGE.version}.tgz`
      );
      const prefix = path.join(tempDir, "prefix");
      runNpmInstallPreferOffline(
        [
          "install",
          "-g",
          "--prefix",
          prefix,
          tarball,
          "--no-audit",
          "--no-fund",
        ],
        { encoding: "utf8" }
      );

      // The CLI's own require("node-pty") resolves from the installed
      // package, and the native binary opens a real terminal.
      const installedPackage = IS_WINDOWS
        ? path.join(prefix, "node_modules", NPM_PACKAGE_NAME)
        : path.join(prefix, "lib", "node_modules", NPM_PACKAGE_NAME);
      const pty = spawnSync(
        process.execPath,
        [
          "-e",
          [
            "const { createRequire } = require('node:module');",
            "const pty = createRequire(process.argv[1])('node-pty');",
            "const term = pty.spawn(process.execPath, ['-e', 'process.stdout.write(\"pty-ok\")'], {});",
            "let out = '';",
            "term.onData((data) => { out += data; });",
            "term.onExit(({ exitCode }) => { process.stdout.write(out.includes('pty-ok') && exitCode === 0 ? 'ok' : `bad:${exitCode}:${out}`); });",
          ].join("\n"),
          path.join(installedPackage, "out", "cli.js"),
        ],
        { encoding: "utf8", timeout: 30_000 }
      );
      assert.equal(pty.stdout, "ok", pty.stderr);

      const workspace = path.join(tempDir, "workspace");
      fs.mkdirSync(workspace);
      fs.writeFileSync(
        path.join(workspace, "hello.ctrlyoke.yaml"),
        "prompt: Say hello\n"
      );
      // Keep the install registry out of the developer's real ~/.ctrlyoke.
      const options = {
        cwd: workspace,
        encoding: "utf8",
        env: { ...process.env, CTRLYOKE_HOME: path.join(tempDir, "home") },
      };

      const version = runInstalled(prefix, "ctrlyoke", ["--version"], options);
      assert.equal(version.status, 0, version.stderr);
      assert.equal(version.stdout.trim(), ROOT_PACKAGE.version);

      const validate = runInstalled(
        prefix,
        "ctrlyoke",
        ["validate", "hello.ctrlyoke.yaml", "--json"],
        options
      );
      assert.equal(validate.status, 0, validate.stderr);
      const result = JSON.parse(validate.stdout.trim().split("\n").pop());
      assert.equal(result.success, true);
    }
  );
});
