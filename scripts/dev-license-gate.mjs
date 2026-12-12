#!/usr/bin/env node
/**
 * Start `ctrlyoke server` as an unlicensed install, to try the license
 * activation page without removing the developer's own license.
 *
 * The CLI keeps the license in the OS credential store, under a service name
 * that `CTRLYOKE_HOME` does not change. So this script puts a fake `security`
 * (macOS) or `secret-tool` (Linux) first on PATH that fails the way a locked
 * keychain does. ctrlyoke then falls back to its file secret store under a
 * fresh `CTRLYOKE_HOME`, which holds no license, and the real keychain entry is
 * never read or changed. The same home gets a CLI trial record in the state
 * `--trial` asks for.
 *
 * Open the printed link from another device, or from this machine through its
 * LAN address (not localhost): only a non-loopback client gets the page.
 *
 * Usage: npm run dev:license-gate -- [--trial expired|unused|active] [--port N] [--http] [--keep]
 *   --trial expired  (default) the activation page is shown
 *   --trial unused   the first remote visit starts the trial and gets the dashboard
 *   --trial active   a trial with 10 days left; the dashboard is shown
 *   --http           serve plain HTTP, where the page refuses a license key
 *   --keep           keep the temporary home and workspace on exit
 *
 * Requires a build (`npm run compile`). macOS and Linux only.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const CLI_ENTRY = path.join(REPO_ROOT, "out", "cli.js");
// Mirrors REMOTE_ACCESS_TRIAL_START_KEY (src/license/RemoteAccessTrial.ts) and
// the trial record's schema version (PersistedSchemaGuard.ts).
const TRIAL_START_KEY = "ctrlyoke.remoteAccessTrialStartedAt";
const TRIAL_SCHEMA_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_STATES = {
  expired: () => Date.now() - 30 * DAY_MS,
  active: () => Date.now() - 4 * DAY_MS,
  unused: () => undefined,
};
// Matched by BACKEND_UNAVAILABLE_PATTERNS in src/platform/OsCredentialStore.ts.
const LOCKED_KEYCHAIN = {
  darwin: {
    command: "security",
    stderr:
      "security: SecKeychainSearchCopyNext: User interaction is not allowed.",
  },
  linux: {
    command: "secret-tool",
    stderr:
      "secret-tool: Cannot autolaunch a dbus-daemon without a $DISPLAY for X11",
  },
};

function parseArgs(argv) {
  const options = { trial: "expired", port: "4790", https: true, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--trial") options.trial = argv[++i];
    else if (arg === "--port") options.port = argv[++i];
    else if (arg === "--http") options.https = false;
    else if (arg === "--keep") options.keep = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!(options.trial in TRIAL_STATES)) {
    throw new Error(
      `--trial must be one of: ${Object.keys(TRIAL_STATES).join(", ")}`
    );
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const keychain = LOCKED_KEYCHAIN[process.platform];
  if (!keychain) {
    throw new Error(
      `Not supported on ${process.platform}; use macOS or Linux.`
    );
  }
  if (!fs.existsSync(CLI_ENTRY)) {
    throw new Error(`${CLI_ENTRY} is missing; run "npm run compile" first.`);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctrlyoke-license-gate-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const shimDir = path.join(root, "bin");
  for (const dir of [home, workspace, shimDir])
    fs.mkdirSync(dir, { recursive: true });

  const shim = path.join(shimDir, keychain.command);
  fs.writeFileSync(
    shim,
    `#!/bin/sh\necho ${JSON.stringify(keychain.stderr)} >&2\nexit 36\n`,
    { mode: 0o755 }
  );

  const startedAt = TRIAL_STATES[options.trial]();
  if (startedAt !== undefined) {
    const trialFile = path.join(home, "license", "trial.json");
    fs.mkdirSync(path.dirname(trialFile), { recursive: true });
    fs.writeFileSync(
      trialFile,
      `${JSON.stringify(
        {
          schemaVersion: TRIAL_SCHEMA_VERSION,
          values: { [TRIAL_START_KEY]: startedAt },
        },
        null,
        2
      )}\n`
    );
  }

  const env = {
    ...process.env,
    CTRLYOKE_HOME: home,
    PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
  };
  delete env.CTRLYOKE_LICENSE_KEY;
  delete env.CTRLYOKE_LICENSE_KEY_FILE;
  delete env.CTRLYOKE_SERVER_TOKEN;

  const args = [
    CLI_ENTRY,
    "server",
    "--cwd",
    workspace,
    "--bind",
    "0.0.0.0",
    "--port",
    options.port,
    options.https ? "--https" : "--no-https",
  ];
  console.log(
    `[license-gate] unlicensed home ${home}, trial ${options.trial}. Your keychain license is not used or changed.`
  );
  console.log(
    "[license-gate] Open the link from another device, or here through the LAN address. Ctrl+C stops it."
  );
  const child = spawn(process.execPath, args, { env, stdio: "inherit" });

  const cleanUp = () => {
    if (options.keep) {
      console.log(`[license-gate] kept ${root}`);
      return;
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("exit", (code, signal) => {
    cleanUp();
    process.exit(code ?? (signal ? 1 : 0));
  });
}

try {
  main();
} catch (error) {
  console.error(
    `[license-gate] ${error instanceof Error ? error.message : error}`
  );
  process.exit(1);
}
