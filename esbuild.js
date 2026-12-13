const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");
const { rewriteCrossSchemaRefs } = require("./scripts/schema-ref-utils.cjs");
const {
  nodeBundleVscodeGuardPlugin,
} = require("./scripts/node-bundle-vscode-guard.cjs");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/**
 * Minimal .env loader (no external dependency). Only supports simple
 * KEY=VALUE lines; sufficient for the telemetry connection strings.
 * @returns {Record<string, string>}
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) {
    return {};
  }
  const result = {};
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      continue;
    }
    result[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return result;
}

// Process environment wins over .env so CI (release.yml) can inject the
// connection string from a repo secret without writing a .env file.
const dotEnv = {
  ...loadDotEnv(path.join(__dirname, ".env")),
  ...Object.fromEntries(
    ["TELEMETRY_CONNECTION_STRING", "TELEMETRY_CONNECTION_STRING_DEV"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key].trim()])
  ),
};
// In dev builds, use the isolated dev Application Insights resource so dev
// noise never lands in the prod telemetry stream (see TELEMETRY_PLAN.md).
const telemetryConnectionString = production
  ? dotEnv.TELEMETRY_CONNECTION_STRING || ""
  : dotEnv.TELEMETRY_CONNECTION_STRING_DEV || "";

// Build-time constants for conditional compilation
// In production: dev commands are stripped via dead code elimination
const buildDate = new Date().toISOString();
const packageJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, "package.json"), "utf-8")
);
// The only define the MCP bundle gets: it is built without defineConstants, so
// it keeps IS_DEV_MODE's fallback and never compiles in telemetry.
const versionDefine = {
  __CTRLYOKE_VERSION__: JSON.stringify(packageJson.version || "0.0.0"),
};
const defineConstants = {
  ...versionDefine,
  __DEV_MODE__: production ? "false" : "true",
  __BUILD_DATE__: JSON.stringify(buildDate),
  __TELEMETRY_CONNECTION_STRING__: JSON.stringify(telemetryConnectionString),
};
const isolatedRuntimePackages = ["@resvg/resvg-wasm"];

console.log(
  `[build] Mode: ${production ? "PRODUCTION" : "DEVELOPMENT"}, DEV_MODE: ${!production}`
);

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
  name: "esbuild-problem-matcher",

  setup(build) {
    build.onStart(() => {
      console.log("[watch] build started");
    });
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`);
        if (location === null) {
          return;
        }
        console.error(
          `    ${location.file}:${location.line}:${location.column}:`
        );
      });
      console.log("[watch] build finished");
    });
  },
};

/**
 * Recursively copy a directory
 * @param {string} src - Source directory
 * @param {string} dest - Destination directory
 */
function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    return;
  }

  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function resolveInstalledPackageDir(packageName) {
  const packageDir = path.join(
    __dirname,
    "node_modules",
    ...packageName.split("/")
  );
  if (!fs.existsSync(path.join(packageDir, "package.json"))) {
    throw new Error(
      `Unable to locate installed package '${packageName}' under ${packageDir}`
    );
  }
  return packageDir;
}

function copyInstalledPackageClosure(packageNames, destNodeModulesDir) {
  const copied = new Set();

  function copyPackage(packageName) {
    if (copied.has(packageName)) {
      return;
    }

    const packageDir = resolveInstalledPackageDir(packageName);
    const packageJsonPath = path.join(packageDir, "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    const destDir = path.join(destNodeModulesDir, ...packageName.split("/"));

    copyDirRecursive(packageDir, destDir);
    copied.add(packageName);

    for (const dependencyName of Object.keys(packageJson.dependencies || {})) {
      copyPackage(dependencyName);
    }
  }

  for (const packageName of packageNames) {
    copyPackage(packageName);
  }

  return copied;
}

/**
 * Plugin to copy template files to output directory (including subdirectories)
 * @type {import('esbuild').Plugin}
 */
const copyTemplatesPlugin = {
  name: "copy-templates",

  setup(build) {
    build.onEnd(() => {
      const srcTemplates = path.join(__dirname, "src", "templates");
      const outTemplates = path.join(__dirname, "out", "templates");

      // Mirror rather than overlay: a template renamed or deleted in src must
      // not survive in out/, where discovery would still find it.
      fs.rmSync(outTemplates, { recursive: true, force: true });
      fs.mkdirSync(outTemplates, { recursive: true });

      // Copy all template files and subdirectories
      if (fs.existsSync(srcTemplates)) {
        const entries = fs.readdirSync(srcTemplates, { withFileTypes: true });
        entries.forEach((entry) => {
          const srcPath = path.join(srcTemplates, entry.name);
          const outPath = path.join(outTemplates, entry.name);

          if (entry.isDirectory()) {
            copyDirRecursive(srcPath, outPath);
            console.log(
              `[copy] ${entry.name}/ -> out/templates/${entry.name}/`
            );
          } else {
            fs.copyFileSync(srcPath, outPath);
            console.log(`[copy] ${entry.name} -> out/templates/${entry.name}`);
          }
        });
      }
    });
  },
};

/**
 * Plugin to copy schema files to output directory
 * @type {import('esbuild').Plugin}
 */
const copySchemasPlugin = {
  name: "copy-schemas",

  setup(build) {
    build.onEnd(() => {
      const srcSchemas = path.join(__dirname, "schemas");
      const outSchemas = path.join(__dirname, "out", "schemas");

      // Create output schemas directory if it doesn't exist
      if (!fs.existsSync(outSchemas)) {
        fs.mkdirSync(outSchemas, { recursive: true });
      }

      // Copy all schema files
      if (fs.existsSync(srcSchemas)) {
        const entries = fs.readdirSync(srcSchemas, { withFileTypes: true });
        entries.forEach((entry) => {
          const srcPath = path.join(srcSchemas, entry.name);
          const outPath = path.join(outSchemas, entry.name);
          if (entry.isDirectory()) {
            copyDirRecursive(srcPath, outPath);
            console.log(`[copy] ${entry.name}/ -> out/schemas/${entry.name}/`);
            return;
          }
          if (entry.name === "settings-schema.json") {
            const settingsSchema = fs.readFileSync(srcPath, "utf8");
            const bundledSettingsSchema = rewriteCrossSchemaRefs(
              settingsSchema,
              (fileName) =>
                fileName === "workflow.json" ? fileName : undefined
            );
            fs.writeFileSync(outPath, bundledSettingsSchema);
          } else {
            fs.copyFileSync(srcPath, outPath);
          }
          console.log(`[copy] ${entry.name} -> out/schemas/${entry.name}`);
        });
        // Draft 2020-12 settings refs use workflow.json, matching the
        // workflow schema's published $id. Keep this local editor alias
        // generated from the one canonical source schema.
        fs.copyFileSync(
          path.join(srcSchemas, "workflow-schema.json"),
          path.join(outSchemas, "workflow.json")
        );
        console.log("[copy] workflow-schema.json -> out/schemas/workflow.json");
      }
    });
  },
};

/**
 * Plugin to copy script files to output directory
 * @type {import('esbuild').Plugin}
 */
const copyScriptsPlugin = {
  name: "copy-scripts",

  setup(build) {
    build.onEnd(() => {
      const srcScripts = path.join(__dirname, "src", "scripts");
      const outScripts = path.join(__dirname, "out", "scripts");

      // Create output scripts directory if it doesn't exist
      if (!fs.existsSync(outScripts)) {
        fs.mkdirSync(outScripts, { recursive: true });
      }

      // Copy all script files, and script directories such as the OpenCode 2
      // plugin, which OpenCode loads as a directory.
      if (fs.existsSync(srcScripts)) {
        const entries = fs.readdirSync(srcScripts, { withFileTypes: true });
        entries.forEach((entry) => {
          const srcFile = path.join(srcScripts, entry.name);
          const outFile = path.join(outScripts, entry.name);
          if (entry.isDirectory()) {
            copyDirRecursive(srcFile, outFile);
          } else {
            fs.copyFileSync(srcFile, outFile);
          }
          console.log(`[copy] ${entry.name} -> out/scripts/${entry.name}`);
        });
      }
    });
  },
};

/**
 * Plugin to copy server static files to output directory
 * @type {import('esbuild').Plugin}
 */
const copyServerPlugin = {
  name: "copy-server",

  setup(build) {
    build.onEnd(() => {
      const srcServer = path.join(__dirname, "src", "server");
      const outServer = path.join(__dirname, "out", "server");

      if (!fs.existsSync(outServer)) {
        fs.mkdirSync(outServer, { recursive: true });
      }

      const serverStaticFiles = [
        "standalone-shim.js",
        "ctrlyoke-service-worker.js",
        "hosted-error-page.html",
      ];

      for (const fileName of serverStaticFiles) {
        const srcFile = path.join(srcServer, fileName);
        if (!fs.existsSync(srcFile)) {
          continue;
        }

        fs.copyFileSync(srcFile, path.join(outServer, fileName));
        console.log(`[copy] ${fileName} -> out/server/${fileName}`);
      }

      copyDirRecursive(
        path.join(srcServer, "themes"),
        path.join(outServer, "themes")
      );
    });
  },
};

/**
 * Plugin to copy isolated runtime package trees to the output directory.
 * This keeps MPL-licensed packages out of the proprietary esbuild bundles
 * while still shipping them for runtime loading.
 * @type {import('esbuild').Plugin}
 */
const copyRuntimeDependenciesPlugin = {
  name: "copy-runtime-dependencies",

  setup(build) {
    build.onEnd(() => {
      const runtimeDepsRoot = path.join(__dirname, "out", "runtime-deps");
      const destNodeModulesDir = path.join(runtimeDepsRoot, "node_modules");

      fs.rmSync(runtimeDepsRoot, { recursive: true, force: true });
      fs.mkdirSync(destNodeModulesDir, { recursive: true });

      const copied = copyInstalledPackageClosure(
        isolatedRuntimePackages,
        destNodeModulesDir
      );

      console.log(
        `[copy] isolated runtime packages -> out/runtime-deps/node_modules (${copied.size} packages)`
      );
    });
  },
};

async function main() {
  // Build webview inline scripts (bootstrap + module loader)
  // These run in the browser webview context and are read/injected by CtrlYokeWebviewProvider.
  const webviewScriptsCtx = await esbuild.context({
    entryPoints: [
      "src/ui/webview-react/scripts/bootstrapScript.ts",
      "src/ui/webview-react/scripts/moduleLoaderScript.ts",
    ],
    bundle: false,
    format: "iife",
    minify: production,
    platform: "browser",
    target: "es2020",
    outdir: "out/ui/webview-scripts",
    outbase: "src/ui/webview-react/scripts",
    logLevel: "error",
  });

  // Prefer the ESM entry point for packages that expose both ESM and UMD/CJS.
  // Packages like jsonc-parser use a UMD factory that passes `require` as a parameter,
  // which defeats esbuild's static analysis and leaves relative requires unbundled.
  // The ESM version uses static imports that esbuild always bundles correctly.
  const mainFields = ["module", "main"];

  // Build main extension
  const ctx = await esbuild.context({
    entryPoints: ["src/extension.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    mainFields,
    outfile: "out/extension.js",
    external: ["vscode", "node-pty"],
    logLevel: "silent",
    define: defineConstants,
    plugins: [
      /* add to the end of plugins array */
      esbuildProblemMatcherPlugin,
      copyTemplatesPlugin,
      copySchemasPlugin,
      copyScriptsPlugin,
      copyServerPlugin,
      copyRuntimeDependenciesPlugin,
    ],
  });

  // The detached statusline wrapper is copied as a flat CommonJS script. Build
  // its shared TypeScript helper to a flat sibling so the wrapper can require
  // the same implementation that the webview imports.
  const statuslineFormatCtx = await esbuild.context({
    entryPoints: ["src/utils/StatuslineFormat.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "neutral",
    target: "es2020",
    outfile: "out/scripts/ctrlyoke-statusline-format.js",
    logLevel: "silent",
  });

  const formatMigrationsCtx = await esbuild.context({
    entryPoints: ["src/utils/FormatMigrations.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "es2020",
    outfile: "out/scripts/ctrlyoke-format-migrations.js",
    logLevel: "silent",
  });

  // Keep the statusline wrapper's JSONC settings reader as a sibling bundle,
  // using the same implementation as the extension config backend.
  const settingsJsoncCtx = await esbuild.context({
    entryPoints: ["src/config/JsoncObjectFile.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    mainFields: ["module", "main"],
    target: "es2020",
    outfile: "out/scripts/ctrlyoke-settings-jsonc.js",
    logLevel: "silent",
  });

  // Build MCP server (separate executable for CLI tools)
  const mcpCtx = await esbuild.context({
    entryPoints: ["src/mcp-server.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    mainFields,
    outfile: "out/mcp-server.js",
    metafile: true,
    logLevel: "silent",
    plugins: [nodeBundleVscodeGuardPlugin("mcp-server")],
    define: versionDefine,
    // npm links `ctrlyoke-mcp` straight to this file, so it needs a shebang
    // like out/cli.js (dev/backlog/CLI_DISTRIBUTION_PLAN.md §3.2).
    banner: {
      js: "#!/usr/bin/env node",
    },
  });

  // VS Code runs package.json's `vscode:uninstall` script as plain Node after
  // the extension is removed; it ships in the VSIX only (npm has no such hook).
  const vscodeUninstallCtx = await esbuild.context({
    entryPoints: ["src/vscode-uninstall.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    mainFields,
    outfile: "out/vscode-uninstall.js",
    metafile: true,
    plugins: [nodeBundleVscodeGuardPlugin("vscode-uninstall")],
    logLevel: "silent",
    define: defineConstants,
  });

  // Build the history-index rebuild worker as its own Node bundle. It runs in
  // a separate V8 isolate and cannot resolve VS Code's injected module, so it
  // uses the same standalone vscode shim as the CLI and MCP binaries.
  const historySearchRebuildWorkerCtx = await esbuild.context({
    entryPoints: ["src/core/orchestration/historySearchRebuildWorker.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    mainFields,
    outfile: "out/historySearchRebuildWorker.js",
    metafile: true,
    plugins: [nodeBundleVscodeGuardPlugin("historySearchRebuildWorker")],
    logLevel: "silent",
  });

  const historySearchMatcherWorkerCtx = await esbuild.context({
    entryPoints: ["src/core/orchestration/historySearchMatcherWorker.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    mainFields,
    outfile: "out/historySearchMatcherWorker.js",
    metafile: true,
    plugins: [nodeBundleVscodeGuardPlugin("historySearchMatcherWorker")],
    logLevel: "silent",
  });

  const workspaceFileIndexWorkerCtx = await esbuild.context({
    entryPoints: ["src/completions/workspaceFileIndexWorker.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    mainFields,
    outfile: "out/workspaceFileIndexWorker.js",
    metafile: true,
    plugins: [nodeBundleVscodeGuardPlugin("workspaceFileIndexWorker")],
    logLevel: "silent",
  });

  // Long-output regexes run in a separate isolate. Keep this as a sibling of
  // the extension, CLI, and MCP bundles so each can resolve it from `out/`.
  const scriptRegexWorkerCtx = await esbuild.context({
    entryPoints: ["src/utils/ScriptRegexWorker.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    outfile: "out/scriptRegexWorker.js",
    logLevel: "silent",
  });

  // Build standalone CLI binary
  const cliCtx = await esbuild.context({
    entryPoints: ["src/cli.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node22",
    mainFields,
    outfile: "out/cli.js",
    // Native; loaded lazily for embedded-terminal steps. The npm package
    // declares it as a dependency (NPM_RUNTIME_DEPENDENCIES in
    // scripts/build-npm-package.mjs).
    external: ["node-pty"],
    metafile: true,
    plugins: [copyServerPlugin, nodeBundleVscodeGuardPlugin("cli")],
    logLevel: "silent",
    banner: {
      js: "#!/usr/bin/env node",
    },
    define: {
      ...defineConstants,
      IS_DEV_MODE: "false", // CLI is always production-like
    },
  });

  if (watch) {
    await webviewScriptsCtx.watch();
    await ctx.watch();
    await statuslineFormatCtx.watch();
    await formatMigrationsCtx.watch();
    await settingsJsoncCtx.watch();
    await mcpCtx.watch();
    await vscodeUninstallCtx.watch();
    await historySearchRebuildWorkerCtx.watch();
    await historySearchMatcherWorkerCtx.watch();
    await workspaceFileIndexWorkerCtx.watch();
    await scriptRegexWorkerCtx.watch();
    await cliCtx.watch();
  } else {
    await webviewScriptsCtx.rebuild();
    await ctx.rebuild();
    await statuslineFormatCtx.rebuild();
    await formatMigrationsCtx.rebuild();
    await settingsJsoncCtx.rebuild();
    await mcpCtx.rebuild();
    await vscodeUninstallCtx.rebuild();
    await historySearchRebuildWorkerCtx.rebuild();
    await historySearchMatcherWorkerCtx.rebuild();
    await workspaceFileIndexWorkerCtx.rebuild();
    await scriptRegexWorkerCtx.rebuild();
    await cliCtx.rebuild();
    await webviewScriptsCtx.dispose();
    await ctx.dispose();
    await statuslineFormatCtx.dispose();
    await formatMigrationsCtx.dispose();
    await settingsJsoncCtx.dispose();
    await mcpCtx.dispose();
    await vscodeUninstallCtx.dispose();
    await historySearchRebuildWorkerCtx.dispose();
    await historySearchMatcherWorkerCtx.dispose();
    await workspaceFileIndexWorkerCtx.dispose();
    await scriptRegexWorkerCtx.dispose();
    await cliCtx.dispose();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
