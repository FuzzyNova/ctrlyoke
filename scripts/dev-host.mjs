#!/usr/bin/env node
/**
 * Launch/close a CLI-driven Extension Development Host for headless dev loops.
 *
 * Mirrors .vscode/launch.json's "Run Extension (Debug)" config, but adds an
 * isolated --user-data-dir so the host is a fully independent, closable
 * process tree instead of just another window inside a running VS Code
 * instance (which shares that instance's process and can't be safely killed
 * on its own). See dev/reference/DEVELOPING_CTRLYOKE_WITH_CTRLYOKE.md for the
 * full writeup and why this exists.
 *
 * Cross-platform (win32/darwin/linux). The graceful-close mechanism differs
 * per OS: taskkill (no /F) on Windows, SIGTERM elsewhere — see the doc above
 * for which of those is empirically confirmed vs. the standard-idiom default.
 *
 * Usage:
 *   node scripts/dev-host.mjs start [isolated|shared|onboarding|media] [--no-harnesses] [--workspace=<folder>]
 *   node scripts/dev-host.mjs stop
 *   node scripts/dev-host.mjs restart [isolated|shared|onboarding|media] [--no-harnesses] [--workspace=<folder>]
 *
 * The default `isolated` mode preserves the original behavior. `shared` omits
 * CTRLYOKE_HOME so ctrlyoke uses the normal user-scoped directory. `onboarding`
 * mirrors .vscode/launch.json's isolated onboarding config: it resets the temp
 * workspace, uses independent VS Code and ctrlyoke state, and disables all
 * extensions. `media` is the same for the media capture scripts: it opens the
 * demo-app clone in media/.work/ with that folder's own VS Code state and user
 * home (USERPROFILE/HOME, and APPDATA on Windows), so captures never show your
 * ~/.ctrlyoke settings or your VS Code agents.
 * Its secrets and license live in a file in that home, not in the OS
 * credential store, so captures never show your license either.
 * `npm run media` prepares and resets both before each start.
 *
 * `--workspace=<folder>` (media mode only) opens that folder instead of the
 * demo-app clone, e.g. an empty one for the "Initialize ctrlyoke here?"
 * prompt. The server URL file is then read from that folder.
 *
 * `--no-harnesses` launches the host with every PATH directory that holds a
 * harness CLI removed, so all six harnesses detect as missing. Harness
 * detection is a plain `<cli> --version` against the inherited PATH
 * (`HarnessAdapterUtils.runVersionCommand`), so this reproduces a machine with no
 * CLIs installed, e.g. for the missing-harness preflight screenshots. A
 * directory that also holds `node`/`git`/`code` (e.g. nvm's global bin) is
 * replaced by a temp directory exposing only those tools.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnShim, spawnShimSync } from "./spawn-windows-shim.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, "..");
const USER_DATA_DIR = path.join(REPO_ROOT, ".vscode-dev-userdata");
const CTRLYOKE_HOME = path.join(REPO_ROOT, ".ctrlyoke-dev-home");
const WORKSPACE_FILE = path.join(REPO_ROOT, "ctrlyoke-test.code-workspace");
const ONBOARDING_TEMP_DIR = path.join(REPO_ROOT, ".vscode-dev-tempdir");
const ONBOARDING_WORKSPACE = path.join(ONBOARDING_TEMP_DIR, "workspace");
const ONBOARDING_USER_DATA_DIR = path.join(ONBOARDING_TEMP_DIR, "userdata");
const ONBOARDING_CTRLYOKE_HOME = path.join(
  ONBOARDING_TEMP_DIR,
  "ctrlyoke-home"
);
// Keep in sync with media/lib/paths.ts.
const MEDIA_WORK_DIR = path.join(REPO_ROOT, "media", ".work");
const MEDIA_WORKSPACE = path.join(MEDIA_WORK_DIR, "demo-app");
const MEDIA_USER_DATA_DIR = path.join(MEDIA_WORK_DIR, "vscode-userdata");
// The whole user home, not just CTRLYOKE_HOME: ctrlyoke reads user settings,
// MCP servers, skills and agents from os.homedir() regardless of CTRLYOKE_HOME.
const MEDIA_HOME = path.join(MEDIA_WORK_DIR, "home");
const DEV_SERVER_URL_RELATIVE_PATH = path.join(
  ".ctrlyoke",
  "dev",
  "server-url.txt"
);

const MODES = {
  isolated: {
    ctrlyokeHome: CTRLYOKE_HOME,
    disableExtensions: false,
    name: "isolated",
    resetTempDir: false,
    userDataDir: USER_DATA_DIR,
    workspace: WORKSPACE_FILE,
    workspaceRoot: REPO_ROOT,
  },
  shared: {
    ctrlyokeHome: undefined,
    disableExtensions: false,
    name: "shared",
    resetTempDir: false,
    userDataDir: USER_DATA_DIR,
    workspace: WORKSPACE_FILE,
    workspaceRoot: REPO_ROOT,
  },
  onboarding: {
    ctrlyokeHome: ONBOARDING_CTRLYOKE_HOME,
    disableExtensions: true,
    name: "onboarding",
    resetTempDir: true,
    userDataDir: ONBOARDING_USER_DATA_DIR,
    workspace: ONBOARDING_WORKSPACE,
    workspaceRoot: ONBOARDING_WORKSPACE,
  },
  media: {
    ctrlyokeHome: undefined,
    home: MEDIA_HOME,
    isolatedSecrets: true,
    // Captures switch themes through the panel's webview, which VS Code only
    // starts once the panel is opened.
    revealDashboard: true,
    // The capture workspace's .ctrlyoke/settings.json turns on
    // server.autoStart, a setting that needs the user's approval, and the
    // media home is recreated before every start, so approve it each time.
    trustWorkspaceSettings: true,
    disableExtensions: true,
    name: "media",
    resetTempDir: false,
    userDataDir: MEDIA_USER_DATA_DIR,
    workspace: MEDIA_WORKSPACE,
    workspaceRoot: MEDIA_WORKSPACE,
  },
};

const MODE_ALIASES = {
  "debug-isolated": "onboarding",
  "fully-isolated": "onboarding",
};

const USER_DATA_MARKERS = [
  path.relative(REPO_ROOT, USER_DATA_DIR),
  path.relative(REPO_ROOT, ONBOARDING_USER_DATA_DIR),
  path.relative(REPO_ROOT, MEDIA_USER_DATA_DIR),
];

const IS_WINDOWS = process.platform === "win32";
const CODE_BIN = IS_WINDOWS ? "code.cmd" : "code";
const NPM_BIN = IS_WINDOWS ? "npm.cmd" : "npm";
const NO_HARNESSES_FLAG = "--no-harnesses";
const WORKSPACE_FLAG = "--workspace=";

// Each adapter's CLI_COMMAND (src/core/harness/<harness>/*HarnessAdapter.ts).
const HARNESS_BINARIES = [
  "copilot",
  "claude",
  "codex",
  "opencode",
  "qwen",
  "agy",
];
// A PATH directory holding one of these is never stripped: the dev host needs
// them, and losing them would break the host, not just hide the harnesses.
const REQUIRED_BINARIES = ["node", "git", "code"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findInstancePidsWin() {
  const script = `(Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { ${USER_DATA_MARKERS.map(
    (marker) => `$_.CommandLine -match [regex]::Escape('${marker}')`
  ).join(" -or ")} }).ProcessId`;
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8" }
  ).trim();
  return out ? out.split(/\s+/).map(Number) : [];
}

function findTopLevelPidWin() {
  const markerExpression = USER_DATA_MARKERS.map(
    (marker) => `$_.CommandLine -match [regex]::Escape('${marker}')`
  ).join(" -or ");
  const script = `(Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { (${markerExpression}) -and $_.CommandLine -notmatch '--type=' }).ProcessId`;
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8" }
  ).trim();
  return out ? Number(out.split(/\s+/)[0]) : null;
}

function listProcessesPosix() {
  // -ww disables the line-width truncation both BSD (macOS) and GNU (Linux)
  // ps otherwise apply to `args`, which would silently cut off our marker.
  const out = execFileSync("ps", ["-eo", "pid,ppid,args", "-ww"], {
    encoding: "utf8",
  });
  return out
    .split("\n")
    .slice(1)
    .map((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) return null;
      return { pid: Number(match[1]), args: match[3] };
    })
    .filter(Boolean);
}

function findInstancePidsPosix() {
  return listProcessesPosix()
    .filter((p) => USER_DATA_MARKERS.some((marker) => p.args.includes(marker)))
    .map((p) => p.pid);
}

function findTopLevelPidPosix() {
  const found = listProcessesPosix().find(
    (p) =>
      USER_DATA_MARKERS.some((marker) => p.args.includes(marker)) &&
      !p.args.includes("--type=")
  );
  return found ? found.pid : null;
}

function findInstancePids() {
  return IS_WINDOWS ? findInstancePidsWin() : findInstancePidsPosix();
}

function findTopLevelPid() {
  return IS_WINDOWS ? findTopLevelPidWin() : findTopLevelPidPosix();
}

function requestGracefulClose(pid) {
  if (IS_WINDOWS) {
    // No /F: this is the WM_CLOSE-equivalent graceful close, same as
    // clicking the window's X — empirically confirmed (session log shows a
    // normal "Extension deactivating..." line, not a crash).
    execFileSync("taskkill", ["/PID", String(pid)]);
    return;
  }
  // SIGTERM is the standard-idiom graceful-quit request on macOS/Linux;
  // Electron apps generally hook it to run their normal quit sequence, but
  // unlike the Windows path above this hasn't been empirically verified in
  // this repo — confirm once on your machine that the session log shows a
  // clean "Extension deactivating..." line rather than an abrupt exit.
  process.kill(pid, "SIGTERM");
}

async function stop() {
  const topPid = findTopLevelPid();
  if (!topPid) {
    console.log("dev host not running.");
    return;
  }

  console.log(`closing dev host (PID ${topPid})...`);
  try {
    requestGracefulClose(topPid);
  } catch (err) {
    console.warn(`graceful close request failed (continuing): ${err.message}`);
  }

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (findInstancePids().length === 0) {
      console.log("dev host closed.");
      return;
    }
    await sleep(1000);
  }

  const killCmd = IS_WINDOWS
    ? `taskkill /PID ${topPid} /F`
    : `kill -9 ${topPid}`;
  console.error(
    `dev host did not close within 30s; check for a stuck dialog in the window, or '${killCmd}' as a last resort.`
  );
  process.exitCode = 1;
}

function compile() {
  console.log("npm run compile...");
  const result = spawnShimSync(NPM_BIN, ["run", "compile"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/**
 * Approves the workspace's settings that need approval (such as
 * server.autoStart) in the host's own home, through the CLI just compiled.
 * Without it the host asks in a notification and the server never starts.
 */
function trustWorkspaceSettings(mode, environment) {
  // node.exe is a real executable, not an npm .cmd shim: spawn it directly so
  // a path with spaces ("C:\Program Files\nodejs") is not split by the shell.
  const result = spawnSync(
    process.execPath,
    [
      path.join(REPO_ROOT, "out", "cli.js"),
      "trust-workspace-settings",
      "--yes",
    ],
    { cwd: mode.workspaceRoot, env: environment, stdio: "inherit" }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function getMode(rawMode) {
  const normalizedMode = rawMode?.replace(/^--mode=/, "").replace(/^--/, "");
  const modeName = normalizedMode
    ? (MODE_ALIASES[normalizedMode] ?? normalizedMode)
    : "isolated";
  if (Object.hasOwn(MODES, modeName)) return MODES[modeName];

  console.error(
    `unknown dev host mode '${rawMode}'. Choose isolated, shared, onboarding, or media.`
  );
  process.exit(1);
}

function resetOnboardingTempDir() {
  console.log("resetting onboarding temp directory...");
  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts", "reset-dev-tempdir.mjs")],
    { cwd: REPO_ROOT, stdio: "inherit" }
  );
}

function executableNames(binary) {
  if (!IS_WINDOWS) return [binary];
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  return [binary, ...extensions.map((ext) => binary + ext.toLowerCase())];
}

function directoryHolds(directory, binaries) {
  return binaries.find((binary) =>
    executableNames(binary).some((name) =>
      existsSync(path.join(directory, name))
    )
  );
}

/**
 * Builds a temp directory holding only the REQUIRED_BINARIES found in
 * `source` (hard-linked, copied when linking fails across volumes).
 */
function createRequiredToolsDirectory(source) {
  const target = mkdtempSync(path.join(tmpdir(), "ctrlyoke-dev-path-"));
  for (const binary of REQUIRED_BINARIES) {
    for (const name of executableNames(binary)) {
      const from = path.join(source, name);
      if (!existsSync(from)) continue;
      try {
        linkSync(from, path.join(target, name));
      } catch {
        copyFileSync(from, path.join(target, name));
      }
    }
  }
  return target;
}

// Keep in sync with DEV_HIDDEN_PATH_ENTRIES_ENV in src/utils/SearchPathRefresh.ts.
const HIDDEN_PATH_ENTRIES_ENV = "CTRLYOKE_DEV_HIDDEN_PATH_ENTRIES";

/**
 * Removes every PATH entry that holds a harness CLI, in place, and names them
 * in HIDDEN_PATH_ENTRIES_ENV: a harness retry re-reads PATH from the login
 * shell, which would otherwise put them straight back.
 */
function stripHarnessesFromPath(environment) {
  // A spread copy of process.env loses Windows' case-insensitive lookup, and
  // Windows usually spells the variable `Path`.
  const pathKey =
    Object.keys(environment).find((key) => key.toUpperCase() === "PATH") ??
    "PATH";
  const kept = [];
  const hidden = [];
  for (const directory of (environment[pathKey] ?? "").split(path.delimiter)) {
    const harness = directory && directoryHolds(directory, HARNESS_BINARIES);
    if (!harness) {
      kept.push(directory);
      continue;
    }
    if (directoryHolds(directory, REQUIRED_BINARIES)) {
      // A shared directory (e.g. nvm's global npm bin holds node and the
      // harness shims): swap it for one exposing only the required tools.
      console.log(
        `shadowing harness PATH entry (${harness}) with required tools only: ${directory}`
      );
      kept.push(createRequiredToolsDirectory(directory));
      hidden.push(directory);
      continue;
    }
    console.log(`hiding harness PATH entry (${harness}): ${directory}`);
    hidden.push(directory);
  }
  environment[pathKey] = kept.join(path.delimiter);
  environment[HIDDEN_PATH_ENTRIES_ENV] = hidden.join(path.delimiter);
}

function buildEnvironment(mode, { noHarnesses }) {
  const environment = { ...process.env };
  if (mode.ctrlyokeHome) {
    environment.CTRLYOKE_HOME = mode.ctrlyokeHome;
  } else {
    delete environment.CTRLYOKE_HOME;
  }
  if (mode.home) {
    // os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
    environment.USERPROFILE = mode.home;
    environment.HOME = mode.home;
    // ctrlyoke finds VS Code's user prompts (agents) and mcp.json through
    // %APPDATA% on Windows, which USERPROFILE doesn't move.
    if (process.platform === "win32") {
      environment.APPDATA = path.join(mode.home, "AppData", "Roaming");
    }
  }
  if (mode.isolatedSecrets) {
    // Keep in sync with ISOLATED_SECRETS_ENV in src/dev/IsolatedSecrets.ts:
    // secrets go to a file in the fake home, not the real credential store.
    environment.CTRLYOKE_DEV_ISOLATED_SECRETS = "1";
  } else {
    delete environment.CTRLYOKE_DEV_ISOLATED_SECRETS;
  }
  if (mode.revealDashboard) {
    // Keep in sync with REVEAL_DASHBOARD_ENV in src/dev/RevealDashboard.ts.
    environment.CTRLYOKE_DEV_REVEAL_DASHBOARD = "1";
  } else {
    delete environment.CTRLYOKE_DEV_REVEAL_DASHBOARD;
  }
  delete environment[HIDDEN_PATH_ENTRIES_ENV];
  if (noHarnesses) stripHarnessesFromPath(environment);
  return environment;
}

async function start(mode, launchOptions) {
  if (findInstancePids().length > 0) {
    console.error(
      "dev host already running — run `node scripts/dev-host.mjs stop` first."
    );
    process.exitCode = 1;
    return;
  }

  // Before compile, so a refusal costs nothing.
  const environment = buildEnvironment(mode, launchOptions);

  if (mode.resetTempDir) resetOnboardingTempDir();

  compile();
  if (mode.trustWorkspaceSettings) trustWorkspaceSettings(mode, environment);

  const serverUrlFile = path.join(
    mode.workspaceRoot,
    DEV_SERVER_URL_RELATIVE_PATH
  );
  const beforeMtime = existsSync(serverUrlFile)
    ? statSync(serverUrlFile).mtimeMs
    : 0;

  console.log(
    `launching dev host (${mode.name}${launchOptions.noHarnesses ? ", no harnesses" : ""})...`
  );
  const args = [
    `--user-data-dir=${mode.userDataDir}`,
    `--extensionDevelopmentPath=${REPO_ROOT}`,
    "--disable-extension=fuzzynova.ctrlyoke",
    // Built-in GitHub auth session/token state is stored via the OS keychain
    // under a service name that is NOT scoped per --user-data-dir, so a
    // second instance sharing that keychain entry can race the daily
    // driver's session and sign both out. ctrlyoke never calls
    // vscode.authentication itself, so it's safe to disable outright here.
    "--disable-extension=vscode.github-authentication",
  ];
  if (mode.disableExtensions) args.unshift("--disable-extensions");
  for (const extensionPath of mode.extraExtensionPaths ?? []) {
    args.push(`--extensionDevelopmentPath=${extensionPath}`);
  }
  // Opt-in inspector port for CPU profiling the extension host over CDP.
  // CTRLYOKE_DEV_HOST_INSPECT_BRK=1 also holds the host before activation
  // until a debugger resumes it, so a profiler can capture startup in full
  // (scripts/profile-dev-host.mjs --launch does both).
  const inspectPort = process.env.CTRLYOKE_DEV_HOST_INSPECT_PORT;
  if (inspectPort) {
    const inspectFlag =
      process.env.CTRLYOKE_DEV_HOST_INSPECT_BRK === "1"
        ? "--inspect-brk-extensions"
        : "--inspect-extensions";
    args.push(`${inspectFlag}=${inspectPort}`);
  }
  // Opt-in Chromium debugging port, which exposes the dashboard webview to
  // CDP (scripts/profile-dev-host.mjs --target dashboard).
  const rendererPort = process.env.CTRLYOKE_DEV_HOST_RENDERER_PORT;
  if (rendererPort) args.push(`--remote-debugging-port=${rendererPort}`);
  args.push(mode.workspace);

  const child = spawnShim(CODE_BIN, args, {
    cwd: REPO_ROOT,
    env: environment,
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (
      existsSync(serverUrlFile) &&
      statSync(serverUrlFile).mtimeMs > beforeMtime
    ) {
      console.log(readFileSync(serverUrlFile, "utf8").trim());
      return;
    }
    await sleep(500);
  }

  console.error(
    "timed out waiting for the dev host's hosted server URL — check .ctrlyoke/logs/ for the newest session log."
  );
  process.exitCode = 1;
}

/**
 * Applies `--workspace=<folder>`: the media mode opens that folder in place of
 * the demo-app clone. Other modes refuse it, since their workspace is part of
 * what the mode means.
 */
function withWorkspace(mode, workspaceArg) {
  if (!workspaceArg) return mode;
  if (mode.name !== "media") {
    console.error(`${WORKSPACE_FLAG}<folder> only works with the media mode.`);
    process.exit(1);
  }
  const workspace = path.resolve(workspaceArg.slice(WORKSPACE_FLAG.length));
  if (!existsSync(workspace)) {
    console.error(`workspace folder does not exist: ${workspace}`);
    process.exit(1);
  }
  return { ...mode, workspace, workspaceRoot: workspace };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const launchOptions = { noHarnesses: rest.includes(NO_HARNESSES_FLAG) };
  const workspaceArg = rest.find((arg) => arg.startsWith(WORKSPACE_FLAG));
  const mode = withWorkspace(
    getMode(
      rest.find(
        (arg) => arg !== NO_HARNESSES_FLAG && !arg.startsWith(WORKSPACE_FLAG)
      )
    ),
    workspaceArg
  );
  switch (command) {
    case "start":
      await start(mode, launchOptions);
      break;
    case "stop":
      await stop();
      break;
    case "restart":
      await stop();
      await start(mode, launchOptions);
      break;
    default:
      console.error(
        `usage: node scripts/dev-host.mjs <start|stop|restart> [isolated|shared|onboarding|media] [${NO_HARNESSES_FLAG}] [${WORKSPACE_FLAG}<folder>]`
      );
      process.exit(1);
  }
}

await main();
