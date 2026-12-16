import * as fs from "fs/promises";
import * as path from "node:path";
import { randomBytes } from "crypto";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { hasErrnoCode, getErrnoCode } from "./ErrorUtils";
import { retryOnError } from "./RetryUtils";

/** Read an editable file, treating only a missing file as an empty document. */
export async function readFileForEdit(
  filePath: string,
  missingContents: string
): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
      return missingContents;
    }
    throw error;
  }
}

/**
 * Atomic file replacement, hardened against the transient sharing failures
 * Windows raises when something else has the destination open.
 *
 * `fs.rename` over an existing path is `MoveFileEx(..., REPLACE_EXISTING)`,
 * which must delete the destination — and fails with `EPERM`/`EACCES`/`EBUSY`
 * if any other handle on it disallows that. Those errors say "not right now",
 * not "never": the holder is a reader that closes microseconds later, an
 * antivirus scan of a just-created run directory, or a search indexer. ctrlyoke
 * hits this on a lineage's first run, where publishing the run makes a whole
 * directory appear and every connected dashboard client immediately reads the
 * new run's working file (`getRunSummaries` reads one per run) at the same
 * moment the executor writes its first `_runtime` update to it.
 *
 * Deliberately not gated to `win32`: the same codes appear on network and
 * container-mounted filesystems elsewhere, and one code path is worth more than
 * a platform branch nothing exercises.
 */

/** Errors that mean "the path is momentarily held", not "denied". */
const TRANSIENT_SHARING_CODES = new Set<string>([
  NODE_ERROR_CODES.EPERM,
  NODE_ERROR_CODES.EACCES,
  NODE_ERROR_CODES.EBUSY,
]);

/**
 * Default window for a caller whose failure costs little — a settings sidecar,
 * a search-index shard, a lease file. Long enough to ride out the contention
 * this module exists for, short enough that a genuinely denied write surfaces
 * while the user is still looking at what triggered it.
 */
const DEFAULT_RENAME_BUDGET_MS = 500;

/**
 * Window for a write whose failure aborts a running workflow.
 *
 * A run's `workflow.ctrlyoke.json` is written throughout execution, so an
 * unlucky rename does not fail one save — it tears down a workflow that may be
 * hours in, and the work in that run is not recoverable by retrying the run.
 * Against that, stalling the executor while the holder lets go costs nothing
 * but time. The budget is therefore sized for the *holder* (an antivirus pass
 * over a freshly published run directory, a cloud-sync client uploading it, a
 * search-index rebuild) rather than for the collisions that clear in a
 * millisecond.
 *
 * The trade this accepts: a *permanently* unwritable file (a read-only
 * attribute, a broken ACL) now stalls that run for five minutes before it
 * reports the same error it used to report at once. Callers pass an
 * `onTransientRetry` that logs, so the stall is diagnosable rather than silent.
 */
export const WORKFLOW_CRITICAL_RENAME_BUDGET_MS = 5 * 60 * 1000;

const RENAME_INITIAL_DELAY_MS = 5;
const RENAME_MAX_DELAY_MS = 1000;

/** Reported to `onTransientRetry` before each wait. */
export interface TransientRenameRetry {
  /** 1-indexed attempt that just failed. */
  attempt: number;
  /** Time since the first attempt started, in ms. */
  elapsedMs: number;
  /** Milliseconds left in the budget once this wait completes. */
  remainingMs: number;
  /** The transient error being retried. */
  error: NodeJS.ErrnoException;
}

export interface RenameRetryOptions {
  /**
   * Total wall-clock window for retries, in ms. The first attempt always runs;
   * `0` therefore means "try once". Retrying stops as soon as the next wait
   * would leave the window.
   */
  budgetMs?: number;
  /** Permission bits for the replacement file; the umask default otherwise. */
  mode?: number;
  /** Called before each backoff wait, for logging a write that is taking a while. */
  onTransientRetry?: (retry: TransientRenameRetry) => void;
  /**
   * Injectable for tests; nothing in production passes these. `sleep` and `now`
   * go together — a test that fakes one without the other either busy-loops for
   * the whole real budget or never advances past the first wait.
   */
  rename?: (source: string, destination: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * True for the Windows sharing failures that clear once another handle lets go:
 * a rename over a file someone has open, or an exclusive create of a path whose
 * previous file was unlinked but is still delete-pending (`FileLockUtils`).
 */
export function isTransientSharingError(error: unknown): boolean {
  const code = getErrnoCode(error);
  return code !== undefined && TRANSIENT_SHARING_CODES.has(code);
}

/**
 * `fs.rename`, retrying only the transient sharing codes above for up to
 * `budgetMs`. Every other failure — `ENOENT`, `ENOTEMPTY`, `EEXIST`, `EXDEV` —
 * is a real conflict the caller must see immediately, so it propagates on the
 * first attempt (`EEXIST` from the staging publish *is* the run-ref collision
 * check). That is why this uses `retryOnError` — which retries only what
 * `shouldRetry` accepts and rethrows the real error — rather than
 * `retryWithBackoff`, which retries every error and reports exhaustion as
 * `undefined`.
 *
 * On exhaustion the last transient error is rethrown unchanged, so the caller
 * still reports the real `EPERM`.
 */
export async function renameWithTransientRetry(
  source: string,
  destination: string,
  options: RenameRetryOptions = {}
): Promise<void> {
  const rename = options.rename ?? fs.rename;
  await retryOnError(() => rename(source, destination), {
    shouldRetry: isTransientSharingError,
    budgetMs: options.budgetMs ?? DEFAULT_RENAME_BUDGET_MS,
    initialDelayMs: RENAME_INITIAL_DELAY_MS,
    backoffFactor: 2,
    maxDelayMs: RENAME_MAX_DELAY_MS,
    sleep: options.sleep,
    now: options.now,
    onRetry: ({ attempt, error, elapsedMs, remainingMs }) =>
      options.onTransientRetry?.({
        attempt,
        elapsedMs,
        remainingMs,
        error: error as NodeJS.ErrnoException,
      }),
  });
}

/**
 * Publishes the directory `source` at `destination`, which must not exist yet,
 * with {@link renameWithTransientRetry}'s retries. A destination that already
 * exists fails with `ENOTEMPTY` on every platform.
 *
 * POSIX reports that collision as `ENOTEMPTY` (or `EEXIST`), but Windows
 * cannot rename a directory onto an existing one at all and reports `EPERM`,
 * the same code as a transient sharing lock. Retried as a lock, the collision
 * outlived the budget and surfaced as a bare `EPERM`, so a caller that moves
 * on to the next free name failed instead. A sharing-style failure onto a
 * destination that exists is therefore reported as the collision at once.
 */
export async function renameDirectoryNoReplace(
  source: string,
  destination: string,
  options: RenameRetryOptions = {}
): Promise<void> {
  const rename = options.rename ?? fs.rename;
  await renameWithTransientRetry(source, destination, {
    ...options,
    rename: async (from, to) => {
      try {
        await rename(from, to);
      } catch (error) {
        if (
          isTransientSharingError(error) &&
          (await fs.lstat(to).then(
            () => true,
            () => false
          ))
        ) {
          throw Object.assign(
            new Error(
              `ENOTEMPTY: destination already exists, rename '${from}' -> '${to}'`
            ),
            { code: NODE_ERROR_CODES.ENOTEMPTY, cause: error }
          );
        }
        throw error;
      }
    },
  });
}

/**
 * Write `contents` to `filePath` so readers only ever observe the whole old
 * file or the whole new one: write a sibling temp file, then replace.
 *
 * The temp file is removed on failure — a leftover `<name>.tmp` is picked up by
 * nothing, but it sits next to the real file in a directory users browse.
 */
export async function writeFileAtomic(
  filePath: string,
  contents: string | Buffer,
  options: RenameRetryOptions = {}
): Promise<void> {
  const tempPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  let tempFile: Awaited<ReturnType<typeof fs.open>> | undefined;
  let tempCreated = false;
  try {
    tempFile = await fs.open(tempPath, "wx");
    tempCreated = true;
    if (options.mode !== undefined) await tempFile.chmod(options.mode);
    await tempFile.writeFile(contents);
    await tempFile.close();
    tempFile = undefined;
    await renameWithTransientRetry(tempPath, filePath, options);
  } catch (error) {
    await tempFile?.close().catch(() => {});
    if (tempCreated) {
      await fs.unlink(tempPath).catch(() => {});
    }
    throw error;
  }
}

/** Best-effort rename of a malformed persisted file out of the way. */
export async function quarantineCorruptFile(
  filePath: string,
  timestamp: number = Date.now()
): Promise<void> {
  try {
    await fs.rename(filePath, `${filePath}.corrupt-${timestamp}.json`);
  } catch {
    // Recovery is best effort; callers handle the malformed contents.
  }
}

/**
 * Atomically replace a text file while preserving a symlink at its path and
 * the existing file's permissions. A user config such as `~/.codex/config.toml`
 * is often 0600 because it holds tokens; the replacement must not widen it.
 */
export async function writeTextFileAtomic(
  filePath: string,
  contents: string
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let targetPath = filePath;
  let mode: number | undefined;
  try {
    targetPath = await fs.realpath(filePath);
    mode = (await fs.stat(targetPath)).mode & 0o7777;
  } catch (error) {
    if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
  }

  await writeFileAtomic(targetPath, contents, { mode });
}
