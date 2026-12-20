#!/usr/bin/env node
/**
 * Assembles the `ctrlyoke` npm package in dist/npm/ from an existing build.
 *
 * Usage:
 *   node scripts/build-npm-package.mjs [outDir]
 *
 * Run after a production build (`npm run build:extension`, or `npm run package`
 * in release.yml). The package reuses the extension's `out/` layout because the
 * CLI finds its runtime assets relative to the package root
 * (`NodePlatformAdapter.getExtensionPath()`). It gets a generated package.json;
 * the root package.json is extension-only and is never published. Everything
 * is bundled except the native modules in NPM_RUNTIME_DEPENDENCIES.
 * See dev/implemented/CLI_DISTRIBUTION_PLAN.md §3.2.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

export const NPM_PACKAGE_NAME = "ctrlyoke";
export const DEFAULT_OUT_DIR = path.join(ROOT_DIR, "dist", "npm");
const NPM_README_SOURCE = path.join(
  ROOT_DIR,
  "scripts",
  "npm-package",
  "README.md"
);

/**
 * Everything the CLI and MCP server load at runtime, relative to the package
 * root. A trailing "/" copies the directory. Keep this in step with the
 * `out/` entries in .vscodeignore; the packaging test checks both.
 */
export const NPM_PACKAGE_ENTRIES = [
  "out/cli.js",
  "out/server/",
  "out/ui/webview-react/",
  "out/runtime-deps/",
  "out/mcp-server.js",
  "out/historySearchRebuildWorker.js",
  "out/historySearchMatcherWorker.js",
  "out/workspaceFileIndexWorker.js",
  "out/scriptRegexWorker.js",
  "out/templates/",
  "out/schemas/",
  "out/scripts/",
  "bin/ctrlyoke",
  "bin/ctrlyoke.cmd",
  "bin/ctrlyoke-mcp",
  "bin/ctrlyoke-mcp.cmd",
  "LICENSE.md",
  "LICENSE-MIT-0",
  "THIRD_PARTY_NOTICES.md",
];

/**
 * Native modules esbuild leaves external (esbuild.js) that the CLI loads at
 * runtime, so npm must install them next to the package. node-pty runs every
 * embedded-terminal step, including those the headless server starts, and
 * ships prebuilt binaries for all six platforms, so installing it compiles
 * nothing. Each one is pinned to the exact version in the root lockfile: the
 * one the release's tests ran against.
 */
export const NPM_RUNTIME_DEPENDENCIES = ["node-pty"];

/** `{ name: exactVersion }` for NPM_RUNTIME_DEPENDENCIES, from package-lock.json. */
export function npmRuntimeDependencies(rootLock) {
  return Object.fromEntries(
    NPM_RUNTIME_DEPENDENCIES.map((name) => {
      const version = rootLock?.packages?.[`node_modules/${name}`]?.version;
      if (!version) {
        throw new Error(
          `build-npm-package: package-lock.json has no node_modules/${name}. Run npm install first.`
        );
      }
      return [name, version];
    })
  );
}

/** Build output that must not ship: source maps and dev-only sources. */
function isShippable(relativePath) {
  return !relativePath.endsWith(".map");
}

/**
 * The root `repository` in the form npm publishes. Given the plain GitHub URL
 * the root package.json carries for vsce, `npm stage publish` rewrites it to
 * `git+https://….git` and warns "npm auto-corrected some errors". Writing
 * npm's form here keeps the published manifest the one this script built.
 */
export function npmRepository(repository) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
    repository?.url ?? ""
  );
  return match
    ? { ...repository, url: `git+https://github.com/${match[1]}.git` }
    : repository;
}

/** The published package.json, derived from the root one. */
export function buildNpmPackageJson(rootPackage, rootLock) {
  return {
    name: NPM_PACKAGE_NAME,
    version: rootPackage.version,
    description:
      "One interface for every CLI coding agent, without VS Code: the ctrlyoke dashboard in a browser (ctrlyoke server), a workflow runner for terminals and CI, and an MCP server.",
    license: rootPackage.license,
    homepage: rootPackage.homepage,
    repository: npmRepository(rootPackage.repository),
    bugs: rootPackage.bugs,
    keywords: [
      "ctrlyoke",
      "ai",
      "cli",
      "coding-agent",
      "dashboard",
      "workflow",
      "mcp",
      "agents",
      "claude-code",
      "codex",
      "copilot-cli",
    ],
    bin: {
      ctrlyoke: "out/cli.js",
      "ctrlyoke-mcp": "out/mcp-server.js",
    },
    engines: { node: rootPackage.engines.node },
    dependencies: npmRuntimeDependencies(rootLock),
    files: [
      "out/",
      "bin/",
      "LICENSE.md",
      "LICENSE-MIT-0",
      "THIRD_PARTY_NOTICES.md",
    ],
  };
}

function copyEntry(rootDir, outDir, entry) {
  const source = path.join(rootDir, entry);
  if (!fs.existsSync(source)) {
    throw new Error(
      `build-npm-package: missing ${entry}. Run a production build first (npm run build:extension).`
    );
  }
  fs.cpSync(source, path.join(outDir, entry), {
    recursive: true,
    filter: (file) => isShippable(path.relative(rootDir, file)),
  });
}

/** Assemble the package into `outDir`, replacing whatever was there. */
export function buildNpmPackage({
  rootDir = ROOT_DIR,
  outDir = DEFAULT_OUT_DIR,
} = {}) {
  const rootPackage = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package.json"), "utf8")
  );
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const entry of NPM_PACKAGE_ENTRIES) {
    copyEntry(rootDir, outDir, entry);
  }
  fs.copyFileSync(NPM_README_SOURCE, path.join(outDir, "README.md"));

  const rootLock = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package-lock.json"), "utf8")
  );
  const npmPackage = buildNpmPackageJson(rootPackage, rootLock);
  fs.writeFileSync(
    path.join(outDir, "package.json"),
    `${JSON.stringify(npmPackage, null, 2)}\n`
  );

  // A checkout on Windows has no executable bit to copy.
  for (const shim of ["bin/ctrlyoke", "bin/ctrlyoke-mcp"]) {
    fs.chmodSync(path.join(outDir, shim), 0o755);
  }
  return npmPackage;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : DEFAULT_OUT_DIR;
  const { name, version } = buildNpmPackage({ outDir });
  console.log(`build-npm-package: ${name}@${version} -> ${outDir}`);
}
