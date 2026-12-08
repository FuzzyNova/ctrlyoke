/**
 * Machine-wide queue that limits how many `npm test` runs execute at once.
 *
 * Several worktrees (often several concurrent ctrlyoke workflows) run
 * `npm test` at the same time. Each run already sizes itself to the whole
 * machine (`planParallelism`), so two of them at once only slow each other
 * down and push tests with wall-clock budgets into flaking. Running them back
 * to back finishes no later and keeps both green.
 *
 * Every run writes an entry `<pid>-<token>.json` to a directory under
 * `os.tmpdir()`, so the queue spans worktrees and checkouts. Entries are never
 * contended: each run owns its own file, and the order is decided from the
 * listing (running entries hold their slots; waiting entries go in
 * `startedAt` order). An entry whose process is gone, or whose heartbeat has
 * stopped, is pruned by whoever sees it, so a crashed or killed run never
 * blocks the queue for long.
 *
 * `CTRLYOKE_TEST_MAX_CONCURRENT_RUNS` sets how many runs may execute at once
 * (default 1; 0 means no limit). The queue fails open: if the directory
 * cannot be used, the run goes ahead without it rather than blocking.
 *
 * Two runs that register within the same few milliseconds can both start;
 * that is accepted rather than adding a real lock, since the worst case is
 * today's behaviour.
 */
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAX_CONCURRENT_RUNS_ENV = "CTRLYOKE_TEST_MAX_CONCURRENT_RUNS";
export const DEFAULT_MAX_CONCURRENT_RUNS = 1;

/**
 * Deliberately not prefixed `ctrlyoke-`/`cy-`: `clean-stale-test-temp.mjs`
 * deletes old directories with those prefixes from the same temp folder.
 */
export const QUEUE_DIR = join(tmpdir(), "yoke-npm-test-queue");

export const ENTRY_STATE = {
  WAITING: "waiting",
  RUNNING: "running",
};

/** Each live run refreshes its entry's mtime this often. */
export const HEARTBEAT_MS = 15_000;
/**
 * An entry not refreshed for this long is dead even if its PID is alive,
 * which covers PID reuse after a crash. Generous, because a heavily loaded
 * machine can delay the holder's timer.
 */
export const STALE_HEARTBEAT_MS = 2 * 60_000;
export const POLL_MS = 2_000;

const ENTRY_SUFFIX = ".json";

/**
 * Parses the env var. Unset or empty means the default; `0` means unlimited.
 * Anything else that is not a non-negative integer is reported as invalid and
 * falls back to the default.
 */
export function parseMaxConcurrentRuns(raw) {
  if (raw === undefined || raw.trim() === "") {
    return { max: DEFAULT_MAX_CONCURRENT_RUNS, invalid: false };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { max: DEFAULT_MAX_CONCURRENT_RUNS, invalid: true };
  }
  const value = Number(trimmed);
  return { max: value === 0 ? Infinity : value, invalid: false };
}

export function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return error?.code === "EPERM";
  }
}

/** Reads every entry, pruning dead and unreadable ones. */
export function readLiveEntries(
  dir,
  { now = Date.now(), isAlive = isProcessAlive, ownFile } = {}
) {
  const live = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(ENTRY_SUFFIX)) continue;
    const file = join(dir, name);
    let entry;
    let mtimeMs;
    try {
      mtimeMs = statSync(file).mtimeMs;
      entry = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // Unreadable: either half-written this instant or abandoned. Only an
      // old one is removed, so a write in progress is left alone.
      if (mtimeMs !== undefined && now - mtimeMs > STALE_HEARTBEAT_MS) {
        removeQuietly(file);
      }
      continue;
    }
    const stale =
      file !== ownFile &&
      (!isAlive(entry.pid) || now - mtimeMs > STALE_HEARTBEAT_MS);
    if (stale) {
      removeQuietly(file);
      continue;
    }
    live.push({ ...entry, file });
  }
  return live;
}

function byQueueOrder(a, b) {
  return a.startedAt - b.startedAt || a.file.localeCompare(b.file);
}

/**
 * Decides whether the run that owns `ownFile` may start now.
 * Running entries hold their slots; waiting entries are served first come,
 * first served.
 */
export function evaluateQueue(entries, ownFile, max) {
  const running = entries.filter(
    (entry) => entry.state === ENTRY_STATE.RUNNING && entry.file !== ownFile
  );
  const waiting = entries
    .filter(
      (entry) => entry.state !== ENTRY_STATE.RUNNING || entry.file === ownFile
    )
    .sort(byQueueOrder);
  const ownIndex = waiting.findIndex((entry) => entry.file === ownFile);
  // Our own entry may have been pruned by another run (a long stall); treat
  // ourselves as last in line until the heartbeat rewrites it.
  const ahead = ownIndex === -1 ? waiting.length : ownIndex;
  return {
    canStart: running.length + ahead < max,
    running: running.sort(byQueueOrder),
    ahead: waiting.slice(0, ahead),
  };
}

function removeQuietly(file) {
  try {
    unlinkSync(file);
  } catch {
    // Already gone, or someone else's to remove.
  }
}

/**
 * Waits for a slot, then holds it until the process exits.
 *
 * `onWait({ running, ahead, waitedMs })` is called on the first poll that has
 * to wait and then every `reportEveryMs`. Resolves to
 * `{ waitedMs, queued }`, where `queued` is false when the queue was bypassed
 * (unlimited, or the directory was unusable).
 */
export async function acquireTestRunSlot({
  max,
  worktree,
  dir = QUEUE_DIR,
  pollMs = POLL_MS,
  reportEveryMs = 30_000,
  onWait = () => {},
  isAlive = isProcessAlive,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (max === Infinity) return { waitedMs: 0, queued: false };

  const startedAt = Date.now();
  const file = join(
    dir,
    `${process.pid}-${randomBytes(4).toString("hex")}${ENTRY_SUFFIX}`
  );
  const record = {
    pid: process.pid,
    worktree,
    startedAt,
    state: ENTRY_STATE.WAITING,
  };
  const write = () => writeFileSync(file, JSON.stringify(record));

  try {
    mkdirSync(dir, { recursive: true });
    write();
  } catch {
    return { waitedMs: 0, queued: false };
  }

  process.on("exit", () => removeQuietly(file));
  const heartbeat = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(file, now, now);
    } catch {
      // Pruned by another run during a long stall: put it back.
      try {
        write();
      } catch {
        // Give up on the heartbeat; the run itself carries on.
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  let lastReportAt;
  for (;;) {
    let decision;
    try {
      decision = evaluateQueue(
        readLiveEntries(dir, { isAlive, ownFile: file }),
        file,
        max
      );
    } catch {
      // The queue became unreadable: fail open.
      break;
    }
    if (decision.canStart) break;

    const now = Date.now();
    if (lastReportAt === undefined || now - lastReportAt >= reportEveryMs) {
      lastReportAt = now;
      onWait({
        running: decision.running,
        ahead: decision.ahead,
        waitedMs: now - startedAt,
      });
    }
    await sleep(pollMs);
  }

  record.state = ENTRY_STATE.RUNNING;
  try {
    write();
  } catch {
    // Others will see us as waiting; harmless.
  }
  return { waitedMs: Date.now() - startedAt, queued: true };
}
