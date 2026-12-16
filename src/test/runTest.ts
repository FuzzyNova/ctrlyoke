import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Writable } from "stream";
import { retryOnError } from "../utils/RetryUtils";
import { mergeShardTimings } from "./suite/sharding";
import { STALL_REPORT_ENV_VAR } from "./suite/eventLoopStallWatchdog";
import {
  parseTestSelectionArgs,
  testSelectionToEnv,
} from "./suite/testSelection";

/**
 * How many VS Code instances to split the extension-host suite across.
 *
 * Mocha's own `--parallel` cannot help here: it farms test files out to plain
 * `node` worker processes, and every file in this tree loads production modules
 * that `require("vscode")` — a module that only exists inside the extension
 * host. So the only way to use more than one core is to run more than one
 * extension host, each given a disjoint slice of the discovered test files
 * (`src/test/suite/index.ts` does the splitting).
 *
 * Defaults to 1 so `npm run test:extension` on its own behaves exactly as it
 * always has; `scripts/run-test-suites.mjs` sets this when it fans the suites
 * out, because it is the one place that knows the whole core budget.
 */
const SHARD_COUNT = Math.max(
  1,
  Number.parseInt(process.env.CTRLYOKE_TEST_SHARD_COUNT ?? "1", 10) || 1
);

/** `out/test` -> repo root; timings live outside the wiped `out/` tree. */
const REPO_ROOT = path.resolve(__dirname, "../..");

interface ShardResult {
  readonly index: number;
  readonly failure?: unknown;
}

/**
 * Buffers a shard's output and replays it in one block once that shard is done.
 *
 * Six Mocha spec reporters writing to the same terminal at once produce
 * interleaved garbage — a tree whose indentation belongs to six different
 * runs. Nothing is dropped, it just arrives per shard instead of live. A
 * single-shard run streams straight through, so the usual local workflow keeps
 * its live output.
 */
function createShardSink(): { stream: Writable; text(): string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

async function runShard(
  vscodeExecutablePath: string,
  index: number,
  selectionEnv: Readonly<Record<string, string>>
): Promise<ShardResult> {
  // Every shard needs its own state home *and* its own `--user-data-dir`:
  // VS Code treats a user-data dir as an exclusive single-instance lock, so
  // shards sharing the default one would hand off to the first instance and
  // exit without running anything.
  const stateHome = await fs.mkdtemp(
    path.join(os.tmpdir(), `ctrlyoke-extension-test-home-${index}-`)
  );
  // Deliberately short name: VS Code puts a unix socket (`<dir>/1.14-main.sock`)
  // inside this dir, and macOS caps socket paths at 103 chars. `os.tmpdir()` there
  // is already ~50 chars (`/var/folders/xx/<hash>/T`), so a long prefix makes
  // VS Code fail to start with `listen EINVAL`.
  const userDataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), `ctrlyoke-ud-${index}-`)
  );
  // VS Code's built-in AI features start a Copilot agent host in the test
  // instance, which creates its home (chats, logs, session-state) in the real
  // ~/.copilot even when no test touches Copilot. Turn them off, as the dev
  // host does (scripts/reset-dev-tempdir.mjs).
  await fs.mkdir(path.join(userDataDir, "User"), { recursive: true });
  await fs.writeFile(
    path.join(userDataDir, "User", "settings.json"),
    JSON.stringify({ "chat.disableAIFeatures": true }, null, 2),
    "utf8"
  );
  const stallReportPath = path.join(stateHome, "event-loop-stall.txt");
  // On macOS `os.tmpdir()` is `/var/folders/...`, a symlink to `/private/var/...`,
  // and Git (like `fs.realpath`) always reports the resolved form. Tests that
  // build a path under `os.tmpdir()` and compare it with Git output would fail on
  // that prefix alone, so hand the extension host the resolved temp dir; `os.tmpdir()`
  // reads `TMPDIR` on every call. A no-op wherever tmpdir is not a symlink.
  const resolvedTmpDir = await fs.realpath(os.tmpdir());
  const sharded = SHARD_COUNT > 1;
  const sink = sharded ? createShardSink() : undefined;

  try {
    const { runTests } = await import("@vscode/test-electron");
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: REPO_ROOT,
      extensionTestsPath: path.resolve(__dirname, "./suite/index"),
      launchArgs: ["--user-data-dir", userDataDir],
      extensionTestsEnv: {
        ...selectionEnv,
        CTRLYOKE_HOME: stateHome,
        // A Qwen launch checks its model against Qwen's settings files, so
        // tests must never see the machine's real Qwen system files. The user
        // file (~/.qwen) is left alone here, because tests fake the home
        // directory; tests that launch Qwen isolate it with QWEN_HOME.
        QWEN_CODE_SYSTEM_SETTINGS_PATH: path.join(
          stateHome,
          "qwen-system-settings.json"
        ),
        QWEN_CODE_SYSTEM_DEFAULTS_PATH: path.join(
          stateHome,
          "qwen-system-defaults.json"
        ),
        TMPDIR: resolvedTmpDir,
        // Fixture repositories would otherwise inherit the developer's global
        // `core.autocrlf` (`true` is Git for Windows' installer default), and a
        // test that commits `\n` content reads it back as `\r\n` after git
        // checks it out. Git's environment config outranks every config file,
        // so this covers each `git` the tests and the code under test spawn.
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.autocrlf",
        GIT_CONFIG_VALUE_0: "false",
        CTRLYOKE_TEST_SHARD_INDEX: String(index),
        CTRLYOKE_TEST_SHARD_COUNT: String(SHARD_COUNT),
        [STALL_REPORT_ENV_VAR]: stallReportPath,
      },
      stdout: sink?.stream,
      stderr: sink?.stream,
    });
    return { index };
  } catch (failure) {
    const stallReport = await readIfExists(stallReportPath);
    return {
      index,
      failure: stallReport ? `${String(failure)}\n${stallReport}` : failure,
    };
  } finally {
    if (sink) {
      const rule = "-".repeat(72);
      process.stdout.write(
        `\n${rule}\n shard ${index + 1}/${SHARD_COUNT}\n${rule}\n${sink.text()}`
      );
    }
    await Promise.all([discard(stateHome), discard(userDataDir)]);
  }
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return (await fs.readFile(file, "utf8")).trim();
  } catch {
    return undefined;
  }
}

/**
 * Best-effort temp-dir removal.
 *
 * VS Code keeps writing its extension-host log as it shuts down, so on Windows
 * the user-data dir is still holding an open handle for a moment after the
 * process exits and an immediate delete fails with EBUSY. Retry past that, and
 * never let a leftover temp directory fail an otherwise green run -- this is
 * cleanup, not a test.
 *
 * The retry is a flat loop with a wall-clock budget, never `fs.rm`'s own
 * `maxRetries`: Node retries that at *every directory level* it recurses into,
 * so one file held open for good (by a process a test leaked, which inherits
 * the extension host's log handles on Windows) six levels down multiplies into
 * ~11^5 nested retry rounds, and `npm test` sat "still running: extension"
 * for half an hour after every VS Code instance had closed.
 */
async function discard(directory: string): Promise<void> {
  try {
    await retryOnError(
      () => fs.rm(directory, { recursive: true, force: true }),
      { budgetMs: 10_000, initialDelayMs: 250 }
    );
  } catch (error) {
    console.warn(`Could not remove ${directory}: ${error}`);
  }
}

async function main() {
  // Extension-host child processes inherit this from VS Code. If it reaches
  // Code.exe, Electron runs as plain Node and rejects VS Code launch flags.
  delete process.env.ELECTRON_RUN_AS_NODE;

  let selectionEnv: Record<string, string>;
  try {
    const selection = parseTestSelectionArgs(process.argv.slice(2));
    if (selection.grep !== undefined || selection.files.length > 0) {
      // Shell and npm quoting can reshape an argument on its way here; show
      // what actually arrived so a run that selects nothing is diagnosable.
      console.log(
        `Test selection: files=${JSON.stringify(selection.files)} grep=${JSON.stringify(selection.grep ?? null)}`
      );
    }
    selectionEnv = testSelectionToEnv(selection);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
    return;
  }

  const { downloadAndUnzipVSCode } = await import("@vscode/test-electron");
  // Resolve (and if needed download/unzip) the build once up front. Letting
  // every shard do this concurrently races them onto the same cache directory.
  const vscodeExecutablePath = await downloadAndUnzipVSCode();

  const results = await Promise.all(
    Array.from({ length: SHARD_COUNT }, (_unused, index) =>
      runShard(vscodeExecutablePath, index, selectionEnv)
    )
  );

  // Every shard runs to completion before anything is reported, for the same
  // reason `scripts/run-test-suites.mjs` runs every suite: bailing on the first
  // failure hides the rest and costs another full run to find them.
  // Fold each shard's recorded per-file timings into the record the next run
  // splits on. Done even when a shard failed: the timings it did gather are
  // still the best information available for the next split.
  mergeShardTimings(REPO_ROOT, SHARD_COUNT);

  const failed = results.filter((result) => result.failure !== undefined);
  for (const result of failed) {
    console.error(
      `Shard ${result.index + 1}/${SHARD_COUNT} failed: ${result.failure}`
    );
  }
  // Set the code rather than calling `process.exit`, which on Windows pipes
  // truncates the shard blocks still queued on stdout.
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("Failed to run tests", error);
  process.exitCode = 1;
});
