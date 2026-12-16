import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import path from "node:path";
import { DEMO_APP_DIR, HOME_DIR, REPO_ROOT } from "./paths.ts";

/** The CLI `npm run compile` builds; the host's extension loads from the same output. */
const CLI_ENTRY = path.join(REPO_ROOT, "out", "cli.js");

let running: ChildProcess | undefined;

/**
 * Starts `ctrlyoke run <workflow>` in demo-app, against the capture host's
 * state: the host's fake home, and no CTRLYOKE_HOME (the media host sets
 * none), so the dashboard sees the run as one started from a terminal.
 * Stop it with `stopCliRun`.
 */
export function startCliRun(workflowFile: string): void {
  stopCliRun();
  const environment = { ...process.env };
  delete environment.CTRLYOKE_HOME;
  // Keep in sync with buildEnvironment in scripts/dev-host.mjs.
  environment.USERPROFILE = HOME_DIR;
  environment.HOME = HOME_DIR;
  environment.CTRLYOKE_DEV_ISOLATED_SECRETS = "1";
  running = spawn(process.execPath, [CLI_ENTRY, "run", workflowFile], {
    cwd: DEMO_APP_DIR,
    env: environment,
    stdio: "ignore",
    windowsHide: true,
  });
}

/** Stops the run and the script processes under it; a no-op when none runs. */
export function stopCliRun(): void {
  const child = running;
  running = undefined;
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    // The run's script steps are children of its own; /T takes the whole tree.
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    child.kill("SIGKILL");
  }
}

process.on("exit", stopCliRun);
