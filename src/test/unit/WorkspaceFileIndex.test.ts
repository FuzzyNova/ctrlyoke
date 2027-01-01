import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { Worker } from "worker_threads";
import {
  WORKSPACE_FILE_INDEX_WARNINGS,
  WorkspaceFileIndex,
  WorkspaceFileIndexPipeline,
  workerFailureWarning,
  type WorkspaceFileIndexDependencies,
  type WorkspaceFileIndexRoot,
} from "../../completions/WorkspaceFileIndex";
import { WorkspacePathStore } from "../../completions/WorkspacePathStore";
import { getGitFilesIncludingNestedRepos } from "../../utils/GitUtils";
import type { SearchWalkResult } from "../../utils/WorkspaceSearchFileWalker";
import {
  WORKSPACE_FILE_CHANGE_KINDS,
  WORKSPACE_FILE_INDEX_STATES,
} from "../../types/DashboardConstants";

interface FakeTimer {
  callback: () => void;
  delay: number;
}

function makeHarness(overrides: Partial<WorkspaceFileIndexDependencies> = {}) {
  let now = 1_000;
  const timers: FakeTimer[] = [];
  const roots: WorkspaceFileIndexRoot[] = [
    { path: "/workspace", name: "workspace" },
  ];
  const calls: string[] = [];
  const dependencies: WorkspaceFileIndexDependencies = {
    getGitFilesIncludingNestedRepos: async function* () {
      const files = ["src/tracked file.ts"];
      for (let offset = 0; offset < files.length; offset += 256) {
        yield files.slice(offset, offset + 256);
      }
    },
    getGitIgnoredPaths: async (_root, files) =>
      new Set(files.filter((file) => file.includes("ignored"))),
    walkSearchFiles: async (
      root,
      _startedAt,
      maxFiles,
      maxDurationMs,
      skip
    ) => {
      calls.push(
        `walk:${root}:${maxFiles}:${maxDurationMs}:${[...skip].join(",")}`
      );
      return { files: ["deep/ignored-target.ts"], truncated: false };
    },
    stat: async () => ({ isFile: () => true, isDirectory: () => false }),
    now: () => now,
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (timer) => {
      const index = timers.indexOf(timer as unknown as FakeTimer);
      if (index >= 0) timers.splice(index, 1);
    },
    ...overrides,
  };
  return {
    roots,
    calls,
    dependencies,
    timers,
    advance(ms: number) {
      now += ms;
    },
    async flushTimers() {
      const queued = timers.splice(0);
      for (const timer of queued) timer.callback();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const root = "/workspace";

suite("WorkspaceFileIndex", () => {
  test("dispose abandons a build and changes without rejecting them", async () => {
    // A worker that never answers, as when the host stops mid-request.
    const worker = {
      on: () => worker,
      postMessage: () => undefined,
      terminate: async () => 0,
    };
    const index = new WorkspaceFileIndex(
      [{ path: os.tmpdir(), name: "root" }],
      true,
      undefined,
      { workerFactory: () => worker as unknown as Worker }
    );
    const build = index.build();
    const changes = index.applyChanges([]);

    index.dispose();

    await assert.doesNotReject(Promise.all([build, changes]));
  });

  test("does not lstat ordinary Git file entries", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cy-index-probe-"));
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: repo });
      fs.writeFileSync(path.join(repo, "file.ts"), "content");
      let lstatCalls = 0;
      const chunks: string[][] = [];
      for await (const chunk of getGitFilesIncludingNestedRepos(repo, 256, {
        lstat: async (absolutePath) => {
          lstatCalls++;
          return fs.promises.lstat(absolutePath);
        },
        access: (absolutePath) => fs.promises.access(absolutePath),
      })) {
        chunks.push(chunk);
      }
      assert.deepStrictEqual(chunks.flat(), ["file.ts"]);
      assert.equal(lstatCalls, 0);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test("makes Git paths queryable before an uncapped walk adds deep ignored files", async () => {
    let releaseWalk!: (result: SearchWalkResult) => void;
    const files = Array.from(
      { length: 100_001 },
      (_, index) => `bulk/file-${index}.ts`
    );
    files.push("very/deep/ignored-target.ts");
    const harness = makeHarness({
      walkSearchFiles: async () =>
        new Promise((resolve) => {
          releaseWalk = resolve;
        }),
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      false,
      harness.dependencies
    );
    await index.build();
    assert.deepStrictEqual(
      (await index.queryFiles("tracked file")).map((item) => item.relativePath),
      ["src/tracked file.ts"]
    );
    assert.ok(harness.calls.length === 0);
    releaseWalk({ files, truncated: false });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      (await index.queryFiles("ignored target")).some(
        (item) => item.relativePath === "very/deep/ignored-target.ts"
      )
    );
    assert.equal(index.getStatus().state, "ready");
    index.dispose();
  });

  test("uses infinite walk bounds, respects multi-root prefixes, and has a Git fallback", async () => {
    const harness = makeHarness({
      walkSearchFiles: async (_path, _time, maxFiles, maxDuration) => {
        assert.equal(maxFiles, Number.POSITIVE_INFINITY);
        assert.equal(maxDuration, Number.POSITIVE_INFINITY);
        return { files: ["sub/deep-target.ts"], truncated: false };
      },
    });
    const multi = new WorkspaceFileIndex(
      [
        { path: root, name: "first" },
        { path: "/second", name: "second" },
      ],
      false,
      harness.dependencies
    );
    await multi.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      (await multi.queryFiles("second deep target")).some(
        (item) => item.relativePath === "second/sub/deep-target.ts"
      )
    );
    multi.dispose();

    const fallbackHarness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        const error = new Error("spawn git ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
    });
    const fallback = new WorkspaceFileIndex(
      fallbackHarness.roots,
      true,
      fallbackHarness.dependencies
    );
    await fallback.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fallback.getStatus().state, "degraded");
    assert.ok((await fallback.queryFiles("ignored target")).length > 0);
    fallback.dispose();
  });

  test("treats a Git listing timeout as a degraded build and logs the fallback", async () => {
    const warnings: string[] = [];
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        const error = new Error(
          "git ls-files timed out"
        ) as NodeJS.ErrnoException;
        error.code = "ETIMEDOUT";
        throw error;
      },
    });
    const pipeline = new WorkspaceFileIndexPipeline(
      harness.roots,
      true,
      harness.dependencies,
      { onWarning: (message) => warnings.push(message) }
    );
    await pipeline.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pipeline.getStatus().state, "degraded");
    assert.ok(
      warnings.some((message) => message.includes("Git file listing failed"))
    );
    assert.ok((await pipeline.queryFiles("ignored target")).length > 0);
    pipeline.dispose();
  });

  test("batches create, delete, and directory-create changes without rebuilding", async () => {
    let rebuilds = 0;
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        rebuilds++;
        yield ["src/original.ts"];
      },
      stat: async (file) => ({
        isFile: () => !/[\\/]new-dir$/.test(file),
        isDirectory: () => /[\\/]new-dir$/.test(file),
      }),
      walkSearchFiles: async () => ({ files: ["nested.ts"], truncated: false }),
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      false,
      harness.dependencies
    );
    await index.build();
    await new Promise((resolve) => setImmediate(resolve));
    await index.applyChanges([
      {
        root,
        path: "src/created.ts",
        kind: WORKSPACE_FILE_CHANGE_KINDS.CREATE,
      },
      {
        root,
        path: "src/original.ts",
        kind: WORKSPACE_FILE_CHANGE_KINDS.DELETE,
      },
      { root, path: "new-dir", kind: WORKSPACE_FILE_CHANGE_KINDS.CREATE },
    ]);
    assert.equal(harness.timers[0].delay, 200);
    await harness.flushTimers();
    const files = (await index.queryFiles("")).map((item) => item.relativePath);
    assert.ok(files.includes("src/created.ts"));
    assert.ok(!files.includes("src/original.ts"));
    assert.ok(files.includes("new-dir/nested.ts"));
    assert.equal(rebuilds, 1);
    index.dispose();
  });

  test("drops ignored creates and rebuilds on ignore changes and stale queries", async () => {
    let gitCalls = 0;
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        gitCalls++;
        yield ["kept.ts"];
      },
      getGitIgnoredPaths: async (_root, files) =>
        new Set(files.filter((file) => file.includes("ignored"))),
      stat: async () => ({ isFile: () => true, isDirectory: () => false }),
      walkSearchFiles: async () => ({ files: [], truncated: false }),
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      true,
      harness.dependencies
    );
    await index.build();
    await index.applyChanges([
      {
        root,
        path: "new-ignored.ts",
        kind: WORKSPACE_FILE_CHANGE_KINDS.CREATE,
      },
    ]);
    await harness.flushTimers();
    assert.ok(!(await index.queryFiles("new ignored")).length);
    await index.applyChanges([
      { root, path: ".gitignore", kind: WORKSPACE_FILE_CHANGE_KINDS.CHANGE },
    ]);
    await harness.flushTimers();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(gitCalls >= 2);
    harness.advance(5 * 60_000 + 1);
    await index.queryFiles("kept");
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(gitCalls >= 3);
    index.dispose();
  });

  test("keeps creates in a non-Git root without asking Git what is ignored", async () => {
    let ignoreChecks = 0;
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        const error = new Error("not a git repository") as Error & {
          code: number;
        };
        error.code = 128;
        throw error;
      },
      getGitIgnoredPaths: async () => {
        ignoreChecks++;
        throw new Error("fatal: not a git repository");
      },
      walkSearchFiles: async () => ({
        files: ["existing.md"],
        truncated: false,
      }),
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      true,
      harness.dependencies
    );
    await index.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(index.getStatus().state, "degraded");
    await index.applyChanges([
      { root, path: "copied-in.pdf", kind: WORKSPACE_FILE_CHANGE_KINDS.CREATE },
    ]);
    await harness.flushTimers();
    assert.deepStrictEqual(
      (await index.queryFiles("copied")).map((item) => item.relativePath),
      ["copied-in.pdf"]
    );
    assert.equal(ignoreChecks, 0);
    index.dispose();
  });

  test("keeps the active store available until a rebuild is complete", async () => {
    let releaseSecond!: (result: SearchWalkResult) => void;
    let walks = 0;
    let walkCalls = 0;
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        yield [walks++ === 0 ? "old.ts" : "new.ts"];
      },
      walkSearchFiles: async () => {
        if (++walkCalls === 2)
          return new Promise((resolve) => {
            releaseSecond = resolve;
          });
        return { files: [], truncated: false };
      },
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      false,
      harness.dependencies
    );
    await index.build();
    await new Promise((resolve) => setImmediate(resolve));
    const previous = (await index.queryFiles("old")).map(
      (item) => item.relativePath
    );
    await index.build();
    assert.deepStrictEqual(
      (await index.queryFiles("old")).map((item) => item.relativePath),
      previous
    );
    // A rebuild stays "ready" throughout, so wait for the swap itself.
    assert.equal(index.getStatus().state, WORKSPACE_FILE_INDEX_STATES.READY);
    releaseSecond({ files: [], truncated: false });
    let swapped = false;
    for (let attempt = 0; attempt < 20 && !swapped; attempt++) {
      await new Promise((resolve) => setImmediate(resolve));
      swapped = (await index.queryFiles("new")).length > 0;
    }
    assert.ok(swapped, "the rebuilt store should replace the old one");
    await index.build({
      roots: [
        { path: "/replacement", name: "replacement" },
        { path: "/other", name: "other" },
      ],
    });
    let replacementReady = false;
    for (let attempt = 0; attempt < 20 && !replacementReady; attempt++) {
      await new Promise((resolve) => setImmediate(resolve));
      replacementReady =
        index.getStatus().state === WORKSPACE_FILE_INDEX_STATES.READY &&
        (await index.queryFiles("replacement/new")).some(
          (item) => item.relativePath === "replacement/new.ts"
        );
    }
    assert.ok(
      replacementReady,
      `replacement build did not finish; status=${JSON.stringify(index.getStatus())}`
    );
    index.dispose();
  });

  test("publishes the first walk as it goes, while still reporting building", async () => {
    let releaseWalk!: (result: SearchWalkResult) => void;
    const harness = makeHarness({
      walkSearchFiles: async (
        _root,
        _startedAt,
        _maxFiles,
        _maxDuration,
        _skip,
        _excludeLogs,
        onFiles
      ) => {
        harness.advance(1_000);
        onFiles?.(["node_modules/pkg/early-target.js"]);
        return new Promise((resolve) => {
          // Like the real walker, every file is streamed before the result.
          releaseWalk = (result) => {
            onFiles?.(["late.js"]);
            resolve(result);
          };
        });
      },
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      false,
      harness.dependencies
    );
    await index.build();
    assert.deepStrictEqual(
      (await index.queryFiles("early target")).map((item) => item.relativePath),
      ["node_modules/pkg/early-target.js"]
    );
    assert.deepStrictEqual(index.getStatus(), {
      state: WORKSPACE_FILE_INDEX_STATES.BUILDING,
      indexed: 2,
    });
    releaseWalk({
      files: ["node_modules/pkg/early-target.js", "late.js"],
      truncated: false,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(index.getStatus(), {
      state: WORKSPACE_FILE_INDEX_STATES.READY,
      indexed: 3,
    });
    index.dispose();
  });

  test("a rebuild keeps reporting ready while it runs", async () => {
    let walkCalls = 0;
    let releaseSecond!: (result: SearchWalkResult) => void;
    const harness = makeHarness({
      walkSearchFiles: async () => {
        if (++walkCalls === 1) return { files: [], truncated: false };
        return new Promise((resolve) => {
          releaseSecond = resolve;
        });
      },
    });
    const index = new WorkspaceFileIndex(
      harness.roots,
      false,
      harness.dependencies
    );
    await index.build();
    await new Promise((resolve) => setImmediate(resolve));
    await index.build();
    assert.equal(index.getStatus().state, WORKSPACE_FILE_INDEX_STATES.READY);
    releaseSecond({ files: [], truncated: false });
    index.dispose();
  });

  test("the Git-only fallback pipeline never walks, even when rebuilding", async () => {
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        yield ["visible.ts"];
      },
    });
    const pipeline = new WorkspaceFileIndexPipeline(
      harness.roots,
      false,
      harness.dependencies,
      { gitVisibleOnly: true }
    );
    await pipeline.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      pipeline.getStatus().state,
      WORKSPACE_FILE_INDEX_STATES.DEGRADED
    );
    await pipeline.applyChanges([
      { root, path: ".gitignore", kind: WORKSPACE_FILE_CHANGE_KINDS.CHANGE },
    ]);
    await harness.flushTimers();
    await new Promise((resolve) => setImmediate(resolve));
    harness.advance(5 * 60_000 + 1);
    await pipeline.queryFiles("visible");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(harness.calls, []);
    assert.equal(
      pipeline.getStatus().state,
      WORKSPACE_FILE_INDEX_STATES.DEGRADED
    );
    pipeline.dispose();
  });

  test("indexes files from an untracked nested repository without its directory entry", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cy-file-index-"));
    const runGit = (cwd: string, ...args: string[]): void => {
      execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
    };
    try {
      runGit(workspace, "init");
      const inner = path.join(workspace, "inner");
      fs.mkdirSync(inner);
      runGit(inner, "init");
      fs.writeFileSync(path.join(inner, "b.txt"), "nested file\n");

      const harness = makeHarness();
      const dependencies: WorkspaceFileIndexDependencies = {
        ...harness.dependencies,
        getGitFilesIncludingNestedRepos: (repoRoot) =>
          getGitFilesIncludingNestedRepos(repoRoot),
      };
      const pipeline = new WorkspaceFileIndexPipeline(
        [{ path: workspace, name: "workspace" }],
        true,
        dependencies
      );
      await pipeline.build();
      const paths = (await pipeline.queryFiles("b.txt")).map(
        (item) => item.relativePath
      );
      assert.ok(paths.includes("inner/b.txt"));
      assert.ok(!paths.includes("inner/"));
      pipeline.dispose();
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("stops walking ignored trees at the memory budget but keeps every Git path", async () => {
    const walkedDirectories: number[] = [];
    const budgetReached: number[] = [];
    const warnings: string[] = [];
    const directory = (n: number) =>
      Array.from({ length: 100 }, (_, i) => `ignored/d${n}/file-${i}.ts`);
    const harness = makeHarness({
      getGitFilesIncludingNestedRepos: async function* () {
        yield ["visible/tracked.ts"];
      },
      walkSearchFiles: async (
        _root,
        _startedAt,
        _maxFiles,
        _maxDuration,
        _skip,
        _excludeLogs,
        onFiles,
        signal
      ) => {
        const files: string[] = [];
        for (let n = 0; n < 10 && !signal?.aborted; n++) {
          walkedDirectories.push(n);
          files.push(...directory(n));
          onFiles?.(directory(n));
        }
        return { files, truncated: Boolean(signal?.aborted) };
      },
    });
    const pipeline = new WorkspaceFileIndexPipeline(
      harness.roots,
      false,
      harness.dependencies,
      {
        // Room for the Git path and about two and a half walked directories.
        memoryBudgetBytes:
          WorkspacePathStore.estimateBytes(["visible", "visible/tracked.ts"]) +
          WorkspacePathStore.estimateBytes(directory(0)) * 2.5,
        onBudgetReached: (indexed) => budgetReached.push(indexed),
        onWarning: (message) => warnings.push(message),
      }
    );
    await pipeline.build();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(walkedDirectories, [0, 1, 2]);
    assert.deepStrictEqual(pipeline.getStatus(), {
      state: WORKSPACE_FILE_INDEX_STATES.READY,
      indexed: 301,
    });
    assert.deepStrictEqual(budgetReached, [301]);
    assert.strictEqual(warnings.length, 1);
    assert.ok(
      (await pipeline.queryFiles("tracked")).some(
        (item) => item.relativePath === "visible/tracked.ts"
      )
    );
    pipeline.dispose();
  });

  test("a failed build degrades and logs instead of rejecting", async () => {
    const harness = makeHarness();
    const warnings: string[] = [];
    // The first status is reported before the build starts; fail the next.
    let statusCalls = 0;
    const pipeline = new WorkspaceFileIndexPipeline(
      harness.roots,
      true,
      harness.dependencies,
      {
        onStatus: () => {
          if (++statusCalls === 2) {
            throw new Error("status channel closed");
          }
        },
        onWarning: (message) => warnings.push(message),
      }
    );
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await pipeline.build();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    assert.deepStrictEqual(unhandled, []);
    assert.deepStrictEqual(warnings, [
      "Workspace file index build failed: status channel closed",
    ]);
    assert.strictEqual(
      pipeline.getStatus().state,
      WORKSPACE_FILE_INDEX_STATES.DEGRADED
    );
    pipeline.dispose();
  });

  test("only an out-of-memory failure is reported as a memory limit", () => {
    const oom = Object.assign(new Error("heap"), {
      code: "ERR_WORKER_OUT_OF_MEMORY",
    });
    assert.strictEqual(
      workerFailureWarning(oom, 2048),
      WORKSPACE_FILE_INDEX_WARNINGS.OUT_OF_MEMORY(2048)
    );
    assert.match(workerFailureWarning(oom, 2048), /2048 MB/);
    assert.strictEqual(
      workerFailureWarning(new Error("exited with code 1"), 2048),
      WORKSPACE_FILE_INDEX_WARNINGS.WORKER_FAILED
    );
  });

  test("a worker failure with gitignore respected falls back without a warning", async () => {
    const feedback: string[] = [];
    const index = new WorkspaceFileIndex(
      [{ path: path.resolve(__dirname, "../../.."), name: "repo" }],
      true,
      undefined,
      {
        userFeedbackSink: {
          notify: (message) => feedback.push(message.message),
        },
        workerFactory: () =>
          new Worker("throw new Error('worker boom')", { eval: true }),
      }
    );
    try {
      for (
        let attempt = 0;
        attempt < 100 &&
        index.getStatus().state !== WORKSPACE_FILE_INDEX_STATES.DEGRADED;
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(
        (await index.queryFiles("package")).some(
          (entry) => entry.relativePath === "package.json"
        )
      );
      assert.deepStrictEqual(feedback, []);
    } finally {
      index.dispose();
    }
  });

  test("real worker starts on the first query and cancellation stops a scan", async function () {
    const workspaceRoot = path.resolve(__dirname, "../../..");
    const index = new WorkspaceFileIndex(
      [{ path: workspaceRoot, name: "repo" }],
      false
    );
    try {
      const files = await index.queryFiles("package");
      assert.ok(files.some((entry) => entry.relativePath === "package.json"));
      const controller = new AbortController();
      const scan = index.queryFiles("a", {
        limit: 200_000,
        signal: controller.signal,
      });
      controller.abort();
      const partial = await scan;
      assert.ok(
        partial.length < index.getStatus().indexed,
        "cancel should stop the worker before the full scan completes"
      );
    } finally {
      index.dispose();
    }
  });

  test("falls back to Git-visible paths after real worker OOM and warns once", async function () {
    const workspaceRoot = path.resolve(__dirname, "../../..");
    const feedback: string[] = [];
    const index = new WorkspaceFileIndex(
      [{ path: workspaceRoot, name: "repo" }],
      false,
      undefined,
      {
        workerHeapMb: 8,
        userFeedbackSink: {
          notify: (message) => feedback.push(message.message),
        },
      }
    );
    try {
      try {
        await index.build();
      } catch {
        /* worker startup can fail before fallback is ready */
      }
      for (
        let attempt = 0;
        attempt < 100 &&
        index.getStatus().state !== WORKSPACE_FILE_INDEX_STATES.DEGRADED;
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(
        index.getStatus().state,
        WORKSPACE_FILE_INDEX_STATES.DEGRADED
      );
      assert.ok(
        (await index.queryFiles("package")).some(
          (entry) => entry.relativePath === "package.json"
        )
      );
      assert.deepStrictEqual(feedback, [
        WORKSPACE_FILE_INDEX_WARNINGS.OUT_OF_MEMORY(8),
      ]);
    } finally {
      index.dispose();
    }
  });
});
