import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { git, run } from "./exec.ts";
import { seedHistory, type HistoryOptions } from "./history.ts";
import {
  DEMO_APP_DIR,
  EMPTY_WORKSPACE_DIR,
  FIXTURES_DIR,
  HOME_DIR,
  REPO_ROOT,
  VSCODE_USER_DATA_DIR,
} from "./paths.ts";
import { mergeSettingsFile, type SettingsPatch } from "./settings.ts";
import { seedUsage } from "./usage.ts";
import { DEFAULT_THEME, THEMES, type ThemeName } from "./themes.ts";

export interface HostOptions {
  /** Hide every harness CLI from the host's PATH (dev-host `--no-harnesses`). */
  noHarnesses?: boolean;
  /** Replay a recorded run instead of calling harnesses (src/dev/replay/). */
  replay?: ReplayOptions;
  /** Extra environment variables for the host, e.g. a dummy secret value. */
  env?: Record<string, string>;
  /** Start with demo-app's recorded run history (lib/history.ts) instead of none. */
  history?: HistoryOptions;
  /**
   * Sign Claude Code in, for a shot that needs a live interactive step (a
   * replay has no PTY). See `signInClaude`.
   */
  claude?: boolean;
  /** Merged into the capture home's ~/.ctrlyoke/settings.json (the User scope). */
  userSettings?: SettingsPatch;
  /**
   * Start with the recorded quota readings and demo-app token totals
   * (lib/usage.ts). The capture home never refreshes them from the providers.
   */
  usage?: boolean;
  /**
   * Open a fresh empty folder (a new Git repository with no `.ctrlyoke/`)
   * instead of demo-app, so the dashboard asks "Initialize ctrlyoke here?".
   * The stage's demo-app fixtures and workspace settings don't reach it.
   */
  uninitialized?: boolean;
  /**
   * Open the renderer's debugging port, so lib/workbench.ts can drive and
   * capture the VS Code window itself. `stageHost` sets it for a stage with
   * workbench stills.
   */
  workbench?: boolean;
  /** Merged into the host's VS Code user settings, e.g. a terminal font size. */
  vscodeSettings?: Record<string, unknown>;
}

/**
 * demo-app's committed workspace settings start the hosted server. A folder
 * with no `.ctrlyoke/` has none, so an uninitialized host gets the same values
 * in the User scope.
 */
const SERVER_USER_SETTINGS: SettingsPatch = {
  server: {
    autoStart: true,
    bindAddress: "127.0.0.1",
    port: 4749,
    tls: { enabled: false },
  },
};

/**
 * Recreates EMPTY_WORKSPACE_DIR as a new Git repository. It sits inside
 * ctrlyoke's own checkout (media/.work/), so without its own repository Git
 * would resolve it to ctrlyoke's, and so would the host.
 */
function prepareEmptyWorkspace(): void {
  rmSync(EMPTY_WORKSPACE_DIR, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 250,
  });
  mkdirSync(EMPTY_WORKSPACE_DIR, { recursive: true });
  git(EMPTY_WORKSPACE_DIR, "init", "--quiet");
}

/** The user environment variable holding a token from `claude setup-token`. */
const CLAUDE_TOKEN_ENV = "CTRLYOKE_MEDIA_CLAUDE_TOKEN";

/**
 * Claude Code keeps its Windows sign-in in ~/.claude/.credentials.json, and
 * the capture home is a fresh folder. Sharing the real file would let the
 * capture rotate the real refresh token, so the host gets a long-lived
 * `claude setup-token` token instead, and a ~/.claude.json that has already
 * been through onboarding and trusts demo-app, so the TUI opens on the prompt.
 */
function signInClaude(): Record<string, string> {
  const token = process.env[CLAUDE_TOKEN_ENV];
  if (!token) {
    throw new Error(
      `this shot runs Claude Code live: run \`claude setup-token\` and set ${CLAUDE_TOKEN_ENV} to the token it prints`
    );
  }
  const workspace = DEMO_APP_DIR.replaceAll("\\", "/");
  // Claude Code has stored either drive-letter case for the same folder.
  const variants = [
    workspace,
    workspace.charAt(0).toLowerCase() + workspace.slice(1),
  ];
  const config = {
    hasCompletedOnboarding: true,
    projects: Object.fromEntries(
      variants.map((variant) => [variant, { hasTrustDialogAccepted: true }])
    ),
  };
  writeFileSync(
    path.join(HOME_DIR, ".claude.json"),
    `${JSON.stringify(config, null, 2)}\n`
  );
  return { CLAUDE_CODE_OAUTH_TOKEN: token };
}

export interface ReplayOptions {
  /** Absolute path of the run bundle. */
  bundleDir: string;
  /** Playback speed; 0 jumps each step to its end state. Defaults to 1. */
  speed?: number;
  /** Play any recorded idle gap longer than this many ms as this, before `speed`. */
  maxGapMs?: number;
  /** Pause playback indefinitely before this event sequence number. */
  pauseAt?: number;
}

/** Keep in sync with RUN_REPLAY_ENV in src/dev/replay/RunReplay.ts. */
function replayEnvironment(replay: ReplayOptions): Record<string, string> {
  const environment: Record<string, string> = {
    CTRLYOKE_DEV_REPLAY: path.resolve(replay.bundleDir),
  };
  if (replay.speed !== undefined) {
    environment.CTRLYOKE_DEV_REPLAY_SPEED = String(replay.speed);
  }
  if (replay.maxGapMs !== undefined) {
    environment.CTRLYOKE_DEV_REPLAY_MAX_GAP_MS = String(replay.maxGapMs);
  }
  if (replay.pauseAt !== undefined) {
    environment.CTRLYOKE_DEV_REPLAY_PAUSE_AT = String(replay.pauseAt);
  }
  return environment;
}

const DEV_HOST_SCRIPT = path.join(REPO_ROOT, "scripts", "dev-host.mjs");

/** The renderer debugging port a workbench stage's host opens (lib/workbench.ts). */
export const WORKBENCH_RENDERER_PORT = 9333;
/** Read by scripts/dev-host.mjs, which passes it on as --remote-debugging-port. */
const RENDERER_PORT_ENV = "CTRLYOKE_DEV_HOST_RENDERER_PORT";

/** Where the dev build mirrors the hosted server URL for `workspace`. */
function serverUrlFile(workspace: string): string {
  return path.join(workspace, ".ctrlyoke", "dev", "server-url.txt");
}
const VSCODE_USER_SETTINGS_FILE = path.join(
  VSCODE_USER_DATA_DIR,
  "User",
  "settings.json"
);
const THEME_SWITCH_TIMEOUT_MS = 30_000;

/**
 * VS Code user settings for the capture host. Keeps first-run prompts,
 * restricted mode and the AI sign-in overlay out of the way of the extension.
 */
const VSCODE_USER_SETTINGS = {
  "chat.disableAIFeatures": true,
  "extensions.ignoreRecommendations": true,
  "security.workspace.trust.enabled": false,
  // The DOM renderer keeps the integrated terminal's text in the page, so a
  // workbench capture can wait for it, and draws it right at an emulated 2×.
  "terminal.integrated.gpuAcceleration": "off",
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "window.restoreWindows": "none",
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
};

/** The running host's `HostOptions.vscodeSettings`, kept through theme switches. */
let stageVsCodeSettings: Record<string, unknown> = {};

/** VS Code applies an edited user settings file live, theme included. */
function writeVsCodeUserSettings(theme: ThemeName): void {
  mkdirSync(path.dirname(VSCODE_USER_SETTINGS_FILE), { recursive: true });
  const settings = {
    ...VSCODE_USER_SETTINGS,
    ...stageVsCodeSettings,
    "workbench.colorTheme": THEMES[theme].id,
  };
  writeFileSync(
    VSCODE_USER_SETTINGS_FILE,
    `${JSON.stringify(settings, null, 2)}\n`
  );
}

/**
 * Recreates the host's VS Code state and user home from scratch, so every
 * capture starts from product defaults with no run history, whoever runs it.
 * fixtures/home/ seeds the home (e.g. the user MCP server the MCP tab shows).
 */
function resetHostState(): void {
  // On Windows the previous host's extension host can hold its log open for a
  // moment after the window closes (EBUSY); rmSync retries through that.
  const remove = {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 250,
  } as const;
  rmSync(VSCODE_USER_DATA_DIR, remove);
  rmSync(HOME_DIR, remove);
  cpSync(path.join(FIXTURES_DIR, "home"), HOME_DIR, { recursive: true });
  linkMacKeychains();
  writeVsCodeUserSettings(DEFAULT_THEME);
}

/**
 * macOS finds the login keychain through `$HOME`, so under the fake home VS
 * Code asks for a "Code" keychain that isn't there and harness CLIs that keep
 * their sign-in in the keychain (Claude Code) read as signed out. Windows'
 * credential store doesn't depend on the home, so this is macOS only.
 * ctrlyoke's own secrets and license stay isolated in a file
 * (CTRLYOKE_DEV_ISOLATED_SECRETS); `rmSync` above removes the link, not the
 * keychains.
 */
function linkMacKeychains(): void {
  if (process.platform !== "darwin") return;
  const library = path.join(HOME_DIR, "Library");
  mkdirSync(library, { recursive: true });
  symlinkSync(
    path.join(os.homedir(), "Library", "Keychains"),
    path.join(library, "Keychains")
  );
}

/**
 * Starts the `media` dev host on the prepared demo-app clone and returns the
 * hosted dashboard URL. Compiles first (dev-host does), so the capture always
 * shows the current source.
 */
export async function startHost(options: HostOptions = {}): Promise<string> {
  stageVsCodeSettings = options.vscodeSettings ?? {};
  resetHostState();
  const userSettingsFile = path.join(HOME_DIR, ".ctrlyoke", "settings.json");
  if (options.uninitialized) {
    mergeSettingsFile(userSettingsFile, SERVER_USER_SETTINGS);
  }
  if (options.userSettings) {
    mergeSettingsFile(userSettingsFile, options.userSettings);
  }
  if (options.history) seedHistory(options.history);
  if (options.usage) seedUsage();
  const workspace = options.uninitialized ? EMPTY_WORKSPACE_DIR : DEMO_APP_DIR;
  const args = [DEV_HOST_SCRIPT, "start", "media"];
  if (options.noHarnesses) args.push("--no-harnesses");
  if (options.uninitialized) {
    prepareEmptyWorkspace();
    args.push(`--workspace=${workspace}`);
  }
  run(process.execPath, args, REPO_ROOT, {
    ...options.env,
    ...(options.claude ? signInClaude() : {}),
    ...(options.replay ? replayEnvironment(options.replay) : {}),
    ...(options.workbench
      ? { [RENDERER_PORT_ENV]: String(WORKBENCH_RENDERER_PORT) }
      : {}),
  });
  const urlFile = serverUrlFile(workspace);
  if (!existsSync(urlFile)) {
    throw new Error(`dev host started but ${urlFile} is missing`);
  }
  const url = readFileSync(urlFile, "utf8").trim();
  await waitForTheme(url, DEFAULT_THEME);
  return url;
}

/**
 * Switches the host's VS Code theme and waits until the hosted dashboard
 * serves it. The ctrlyoke panel captures VS Code's theme colors and the server
 * renders them, with the theme kind as the <body> class, into every page.
 */
export async function setTheme(url: string, theme: ThemeName): Promise<void> {
  writeVsCodeUserSettings(theme);
  await waitForTheme(url, theme);
}

async function waitForTheme(url: string, theme: ThemeName): Promise<void> {
  const expected = `<body class="${THEMES[theme].bodyClass}"`;
  const deadline = Date.now() + THEME_SWITCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const html = await (await fetch(url)).text();
    if (html.includes(expected)) return;
    await sleep(250);
  }
  throw new Error(
    `the hosted dashboard never switched to the ${THEMES[theme].id} theme`
  );
}

export function stopHost(): void {
  run(process.execPath, [DEV_HOST_SCRIPT, "stop"], REPO_ROOT);
}
