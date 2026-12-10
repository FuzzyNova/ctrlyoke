import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { suite, test, setup, teardown } from "mocha";
import {
  gitRefExists,
  deleteLocalBranchIfTipMatches,
  getGitIgnoredEntries,
  getGitIgnoredPaths,
  parseGitWorktreePorcelain,
  listWorktrees,
  currentBranch,
  listLocalBranches,
  resolveCommit,
  hasUncommittedChanges,
  commitAll,
  addWorktree,
  setGitTimeoutOverridesForTests,
  removeWorktree,
  GitWorktreeBranchCheckoutError,
  absoluteGitDir,
  gitCommonDir,
  gitPath,
  getAheadBehind,
  getBranchUpstream,
  getBranchUpstreamStatus,
  isCommitAncestor,
  getBlobBytes,
  GitBlobTooLargeError,
  getFileHistoryCommits,
  createFileHistoryCommitWalk,
  setFileHistorySpawnForTests,
  getStashFiles,
  getStashDiff,
  getCommitDiff,
  getWorkingTreeDiff,
  getStagedDiff,
  getRecentCommits,
  getCommitInfo,
  getCommitByHash,
  searchCommitsByMessage,
  getChangedFilesWithBinaryStatus,
  GitLocationMemo,
  countGitWorkingTreeChanges,
  describeGitFailure,
  execGit,
  workspaceGitRoot,
  parseUntrackedFiles,
  GIT_FAILURE_MESSAGE_MAX_CHARS,
  type GitLocationLookup,
} from "../../utils/GitUtils";
import { classifyWorktreeComparison } from "../../utils/WorktreeComparison";

suite("GitUtils.deleteLocalBranchIfTipMatches", function () {
  test("deletes only when the branch still points at the expected commit", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-git-compare-delete-")
    );
    try {
      execFileSync("git", ["init", "--quiet", root]);
      execFileSync("git", [
        "-C",
        root,
        "config",
        "user.email",
        "test@example.com",
      ]);
      execFileSync("git", ["-C", root, "config", "user.name", "ctrlyoke test"]);
      await fs.writeFile(path.join(root, "file.txt"), "one\n");
      execFileSync("git", ["-C", root, "add", "file.txt"]);
      execFileSync("git", ["-C", root, "commit", "--quiet", "-m", "one"]);
      const expectedTip = execFileSync(
        "git",
        ["-C", root, "rev-parse", "HEAD"],
        { encoding: "utf8" }
      ).trim();
      execFileSync("git", ["-C", root, "branch", "untouched"]);
      await deleteLocalBranchIfTipMatches(root, "untouched", expectedTip);
      assert.throws(() =>
        execFileSync(
          "git",
          ["-C", root, "show-ref", "--verify", "refs/heads/untouched"],
          {
            stdio: "ignore",
          }
        )
      );

      execFileSync("git", ["-C", root, "branch", "changed"]);
      await fs.writeFile(path.join(root, "file.txt"), "two\n");
      execFileSync("git", [
        "-C",
        root,
        "commit",
        "--all",
        "--quiet",
        "-m",
        "two",
      ]);
      const changedTip = execFileSync(
        "git",
        ["-C", root, "rev-parse", "HEAD"],
        { encoding: "utf8" }
      ).trim();
      execFileSync("git", [
        "-C",
        root,
        "update-ref",
        "refs/heads/changed",
        changedTip,
      ]);
      await assert.rejects(
        deleteLocalBranchIfTipMatches(root, "changed", expectedTip)
      );
      assert.doesNotThrow(() =>
        execFileSync(
          "git",
          ["-C", root, "show-ref", "--verify", "refs/heads/changed"],
          {
            stdio: "ignore",
          }
        )
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

suite("GitUtils.workspaceGitRoot", function () {
  test("excludes ignored workspaces but keeps tracked repository subfolders", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-workspace-git-root-")
    );
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: root });
      await fs.writeFile(path.join(root, ".gitignore"), "ignored/\n");
      const ignored = path.join(root, "ignored");
      const tracked = path.join(root, "tracked");
      await fs.mkdir(ignored);
      await fs.mkdir(tracked);
      await fs.writeFile(path.join(tracked, "file.txt"), "tracked");
      execFileSync("git", ["add", "-f", "tracked/file.txt"], { cwd: root });
      assert.strictEqual(await workspaceGitRoot(ignored), null);
      assert.strictEqual(await workspaceGitRoot(tracked), root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

suite("GitUtils.countGitWorkingTreeChanges", function () {
  test("splits porcelain entries into posh-git staged, unstaged and conflict counts", () => {
    const entry = (xy: string) => ({ x: xy[0], y: xy[1], path: "f" });
    assert.deepStrictEqual(
      countGitWorkingTreeChanges([
        entry("A "),
        entry("AM"),
        entry("R "),
        entry("D "),
        entry(" M"),
        entry(" T"),
        entry(" D"),
        entry("??"),
        entry(" A"),
        entry("UU"),
        entry("AA"),
        entry("DU"),
      ]),
      {
        staged: { added: 2, modified: 1, deleted: 1 },
        unstaged: { added: 2, modified: 3, deleted: 1 },
        conflicted: 3,
      }
    );
  });
});

suite("GitUtils.createFileHistoryCommitWalk", function () {
  test("parses records split across stdout chunks, including split UTF-8", async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    const restoreSpawn = setFileHistorySpawnForTests(() => child as never);
    const output = Buffer.from(
      `\0${"a".repeat(40)}\0aaaaaaa\0First 🌒\0Author\0today\0${"b".repeat(40)}\0\0\0M\0first.txt\0\0${"b".repeat(40)}\0bbbbbbb\0Second\0Author\0today\0\0\0\0M\0second.txt\0`,
      "utf8"
    );
    try {
      const walk = createFileHistoryCommitWalk(
        "/repo",
        "file.txt",
        "HEAD",
        true
      );
      for (let index = 0; index < output.length; index++) {
        child.stdout.write(output.subarray(index, index + 1));
      }
      const first = await walk.readAt(0, 1000);
      const second = await walk.readAt(1, 1000);
      assert.deepStrictEqual(
        [first?.subject, first?.path, second?.subject, second?.path],
        ["First 🌒", "first.txt", "Second", "second.txt"]
      );
      walk.dispose();
    } finally {
      restoreSpawn();
    }
  });

  test("dispose closes both streams and promptly rejects a pending read", async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let killed = false;
    child.kill = () => {
      killed = true;
      return true;
    };
    const restoreSpawn = setFileHistorySpawnForTests(() => child as never);
    try {
      const walk = createFileHistoryCommitWalk(
        "/repo",
        "file.txt",
        "HEAD",
        true
      );
      const pendingRead = walk.readAt(0, 10_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const disposedAt = Date.now();
      walk.dispose();
      await assert.rejects(pendingRead, /disposed/);
      assert.ok(Date.now() - disposedAt < 500);
      assert.strictEqual(child.stdout.destroyed, true);
      assert.strictEqual(child.stderr.destroyed, true);
      assert.strictEqual(killed, true);
    } finally {
      restoreSpawn();
    }
  });
});

suite("GitUtils.execGit", function () {
  test("returns output larger than Node's default 1 MiB exec buffer", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cy-exec-git-"));
    try {
      // A config value is the cheapest way to make git print megabytes;
      // `git status` gets there only with tens of thousands of files.
      const value = "x".repeat(2 * 1024 * 1024);
      const configPath = path.join(dir, "big.cfg");
      await fs.writeFile(configPath, `[big]\n\tvalue = ${value}\n`);

      const { stdout } = await execGit([
        "config",
        "--file",
        configPath,
        "big.value",
      ]);

      assert.strictEqual(stdout.trim().length, value.length);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

suite("GitUtils.describeGitFailure", function () {
  /** The shape `execFile` rejects with: a message that leads with the command. */
  function execFailure(stdout: string, stderr: string): Error {
    return Object.assign(
      new Error(`Command failed: git -C /repo push\n${stderr}`),
      { stdout, stderr }
    );
  }

  test("prefers git's stderr over the command-line message", () => {
    assert.strictEqual(
      describeGitFailure(
        execFailure("", "error: failed to push some refs to 'origin'\n")
      ),
      "error: failed to push some refs to 'origin'"
    );
  });

  test("falls back to stdout when git explains itself there", () => {
    assert.strictEqual(
      describeGitFailure(
        execFailure("nothing to commit, working tree clean\n", "")
      ),
      "nothing to commit, working tree clean"
    );
  });

  test("falls back to the error message when git wrote nothing", () => {
    assert.strictEqual(
      describeGitFailure(new Error("git push timed out after 300 seconds")),
      "git push timed out after 300 seconds"
    );
  });

  test("strips the colors a hook's test runner writes", () => {
    assert.strictEqual(
      describeGitFailure(execFailure("", "\u001b[31mFAIL\u001b[39m ui suite")),
      "FAIL ui suite"
    );
  });

  test("keeps the end of very long hook output, where the verdict is", () => {
    const stderr = `${"x".repeat(GIT_FAILURE_MESSAGE_MAX_CHARS)}\nerror: failed to push some refs`;
    const message = describeGitFailure(execFailure("", stderr));

    assert.strictEqual(message.length, GIT_FAILURE_MESSAGE_MAX_CHARS + 1);
    assert.ok(message.startsWith("…"));
    assert.ok(message.endsWith("error: failed to push some refs"));
  });
});

suite("GitUtils.gitRefExists", function () {
  let workspaceRoot: string;

  function runGit(args: string[]): string {
    return execFileSync("git", args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  }

  async function writeWorkspaceFile(
    relativePath: string,
    content: string
  ): Promise<void> {
    const absolutePath = path.join(workspaceRoot, relativePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, "utf8");
  }

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-gitutils-"));
    runGit(["init"]);
    runGit(["config", "user.name", "ctrlyoke Tests"]);
    runGit(["config", "user.email", "ctrlyoke-tests@example.com"]);
    await writeWorkspaceFile("tracked.txt", "base\n");
    runGit(["add", "tracked.txt"]);
    runGit(["commit", "-m", "Initial commit"]);
  });

  test("file history treats bracketed paths literally", async () => {
    await writeWorkspaceFile("app/[id].tsx", "target\n");
    runGit(["add", "app/[id].tsx"]);
    runGit(["commit", "-m", "Target file"]);
    await writeWorkspaceFile("app/i.tsx", "other\n");
    runGit(["add", "app/i.tsx"]);
    runGit(["commit", "-m", "Only i file"]);

    const history = await getFileHistoryCommits(workspaceRoot, "app/[id].tsx");

    assert.deepStrictEqual(
      history.map(({ subject }) => subject),
      ["Target file"]
    );
  });

  teardown(async () => {
    // Windows can hold transient locks on git pack files (which are also
    // read-only), causing EBUSY/EPERM. maxRetries makes rm retry those.
    await fs.rm(workspaceRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  test("reports the diff pseudo-ref as missing when the tree is clean", async () => {
    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "diff"), {
      exists: false,
      message: "git diff not found",
    });
  });

  test("checks ignored paths in one NUL-safe batch, including names with spaces", async () => {
    await fs.writeFile(
      path.join(workspaceRoot, ".gitignore"),
      "ignored files/\n",
      "utf8"
    );
    await writeWorkspaceFile("ignored files/first file.txt", "ignored\n");
    await writeWorkspaceFile("visible file.txt", "visible\n");

    const ignored = await getGitIgnoredPaths(workspaceRoot, [
      path.join(workspaceRoot, "ignored files/first file.txt"),
      path.join(workspaceRoot, "visible file.txt"),
    ]);

    assert.deepStrictEqual(
      [...ignored],
      [path.resolve(workspaceRoot, "ignored files/first file.txt")]
    );
  });

  test("reports the diff pseudo-ref as present when the tree is dirty", async () => {
    await writeWorkspaceFile("tracked.txt", "changed\n");

    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "diff"), {
      exists: true,
    });
  });

  test("reports the staged pseudo-ref as missing when the index is empty", async () => {
    await writeWorkspaceFile("tracked.txt", "changed but unstaged\n");

    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "staged"), {
      exists: false,
      message: "staged changes not found",
    });
  });

  test("reports the staged pseudo-ref as present once changes are staged", async () => {
    await writeWorkspaceFile("tracked.txt", "changed\n");
    runGit(["add", "tracked.txt"]);

    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "staged"), {
      exists: true,
    });
  });

  test("resolves full and abbreviated commit hashes", async () => {
    const fullHash = runGit(["rev-parse", "HEAD"]);
    const shortHash = runGit(["rev-parse", "--short=8", "HEAD"]);

    assert.deepStrictEqual(await gitRefExists(workspaceRoot, fullHash), {
      exists: true,
    });
    assert.deepStrictEqual(await gitRefExists(workspaceRoot, shortHash), {
      exists: true,
    });
  });

  test("reports an unknown commit hash as missing", async () => {
    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "0".repeat(40)), {
      exists: false,
      message: "git context not found",
    });
  });

  test("reports an unrecognized ref as missing without invoking git", async () => {
    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "stash:0"), {
      exists: false,
      message: "git context not found",
    });
    assert.deepStrictEqual(await gitRefExists(workspaceRoot, "not-a-ref"), {
      exists: false,
      message: "git context not found",
    });
  });

  test("lists untracked non-ASCII paths in working-tree context", async () => {
    await writeWorkspaceFile("café.txt", "hello\n");
    await writeWorkspaceFile("nested folder/naïve.txt", "nested\n");

    const diff = await getWorkingTreeDiff(workspaceRoot);

    assert.ok(diff.includes("café.txt"));
    assert.ok(diff.includes("nested folder/naïve.txt"));
  });

  test("matches exclude-only pathspecs against everything except excluded paths", () => {
    const status = "?? included.txt\0?? excluded/file.txt\0";
    assert.deepStrictEqual(
      parseUntrackedFiles(status, [":(exclude,literal)excluded"]),
      ["included.txt"]
    );
  });

  test("ignores diff.external when reading staged and working tree patches", async () => {
    const externalDiffPath = path.join(workspaceRoot, "external-diff.js");
    await fs.writeFile(
      externalDiffPath,
      'process.stdout.write("EXTERNAL-DIFF-TOOL OUTPUT\\n");\n',
      "utf8"
    );
    runGit(["config", "diff.external", `node "${externalDiffPath}"`]);

    await writeWorkspaceFile("tracked.txt", "staged change\n");
    runGit(["add", "tracked.txt"]);
    const stagedDiff = await getStagedDiff(workspaceRoot);
    assert.ok(stagedDiff.includes("@@"), stagedDiff);
    assert.ok(!stagedDiff.includes("EXTERNAL-DIFF-TOOL OUTPUT"), stagedDiff);

    await writeWorkspaceFile("tracked.txt", "working tree change\n");
    const workingTreeDiff = await getWorkingTreeDiff(workspaceRoot);
    assert.ok(workingTreeDiff.includes("@@"), workingTreeDiff);
    assert.ok(
      !workingTreeDiff.includes("EXTERNAL-DIFF-TOOL OUTPUT"),
      workingTreeDiff
    );
  });

  test("disables repo-configured color in staged and working tree diffs", async () => {
    runGit(["config", "color.ui", "always"]);
    await writeWorkspaceFile("tracked.txt", "staged color change\n");
    runGit(["add", "tracked.txt"]);

    const stagedDiff = await getStagedDiff(workspaceRoot);
    assert.ok(!stagedDiff.includes("\u001b"), stagedDiff);

    await writeWorkspaceFile("tracked.txt", "working color change\n");
    const workingDiff = await getWorkingTreeDiff(workspaceRoot);
    assert.ok(!workingDiff.includes("\u001b"), workingDiff);
  });

  test("disables repo-configured color and external diff in commit and stash diffs", async () => {
    const externalDiffPath = path.join(workspaceRoot, "external-diff.js");
    await fs.writeFile(
      externalDiffPath,
      'process.stdout.write("EXTERNAL-DIFF-TOOL OUTPUT\\n");\n',
      "utf8"
    );
    runGit(["config", "color.ui", "always"]);
    runGit(["config", "diff.external", `node "${externalDiffPath}"`]);
    await writeWorkspaceFile("tracked.txt", "committed color change\n");
    runGit(["add", "tracked.txt"]);
    runGit(["commit", "-m", "Color change"]);
    await writeWorkspaceFile("tracked.txt", "stashed color change\n");
    runGit(["stash", "push", "-m", "color stash", "--", "tracked.txt"]);

    for (const diff of [
      await getCommitDiff(workspaceRoot, "HEAD"),
      await getStashDiff(workspaceRoot, 0),
      await getStashDiff(workspaceRoot, 0, ["tracked.txt"]),
    ]) {
      assert.ok(diff.includes("@@"), diff);
      assert.ok(!diff.includes("\u001b"), diff);
      assert.ok(!diff.includes("EXTERNAL-DIFF-TOOL OUTPUT"), diff);
    }
  });

  test("lists non-ASCII tracked paths in a stash", async () => {
    await writeWorkspaceFile("café.txt", "base\n");
    runGit(["add", "café.txt"]);
    runGit(["commit", "-m", "Add café"]);
    await writeWorkspaceFile("café.txt", "stashed change\n");
    runGit(["stash", "push", "-m", "café stash"]);

    assert.deepStrictEqual(await getStashFiles(workspaceRoot, 0), ["café.txt"]);
  });

  test("swallows git failures and reports the ref as missing", async () => {
    const missingRoot = path.join(workspaceRoot, "does-not-exist");

    assert.deepStrictEqual(await gitRefExists(missingRoot, "diff"), {
      exists: false,
      message: "git context not found",
    });
  });

  test("reads existing blobs as bytes and returns null for missing blobs", async () => {
    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    await fs.writeFile(path.join(workspaceRoot, "image.png"), imageBytes);
    runGit(["add", "image.png"]);
    runGit(["commit", "-m", "Add image"]);

    assert.deepStrictEqual(
      await getBlobBytes(workspaceRoot, "HEAD", "image.png"),
      imageBytes
    );
    assert.strictEqual(
      await getBlobBytes(workspaceRoot, "HEAD", "missing.png"),
      null
    );
  });

  test("returns null for an index blob after the path is removed", async () => {
    await fs.writeFile(
      path.join(workspaceRoot, "deleted.bin"),
      Buffer.from([0, 1])
    );
    runGit(["add", "deleted.bin"]);
    runGit(["commit", "-m", "Add binary"]);
    runGit(["rm", "deleted.bin"]);

    assert.strictEqual(
      await getBlobBytes(workspaceRoot, ":", "deleted.bin"),
      null
    );
  });

  test("returns null for a missing blob under a translated Git locale", async () => {
    await writeWorkspaceFile("present.txt", "content\n");
    runGit(["add", "present.txt"]);
    runGit(["commit", "-m", "Add present file"]);
    const originalLanguage = process.env.LANGUAGE;
    const originalLocale = process.env.LC_ALL;
    try {
      process.env.LANGUAGE = "de";
      process.env.LC_ALL = "de_DE.UTF-8";
      assert.strictEqual(
        await getBlobBytes(workspaceRoot, "HEAD", "missing-path"),
        null
      );
    } finally {
      if (originalLanguage === undefined) delete process.env.LANGUAGE;
      else process.env.LANGUAGE = originalLanguage;
      if (originalLocale === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = originalLocale;
    }
  });

  test("rejects oversized blobs before reading their contents", async () => {
    await writeWorkspaceFile("large.txt", "0123456789");
    runGit(["add", "large.txt"]);
    runGit(["commit", "-m", "Add large blob"]);

    await assert.rejects(
      getBlobBytes(workspaceRoot, "HEAD", "large.txt", 4),
      (error: unknown) =>
        error instanceof GitBlobTooLargeError &&
        error.size === 10 &&
        error.maxBytes === 4
    );
  });

  test("propagates Git errors that do not mean a missing path", async () => {
    await assert.rejects(
      getBlobBytes(
        path.join(workspaceRoot, "missing-repository"),
        "HEAD",
        "missing.txt"
      )
    );
  });

  test("classifies binary and text changes from one numstat query", async () => {
    await writeWorkspaceFile("text.txt", "changed\n");
    await fs.writeFile(
      path.join(workspaceRoot, "binary.bin"),
      Buffer.from([0, 1, 2])
    );
    runGit(["add", "text.txt", "binary.bin"]);

    const changed = await getChangedFilesWithBinaryStatus(workspaceRoot, [
      "diff",
      "--cached",
    ]);

    assert.deepStrictEqual(
      changed.map(({ path: filePath, isBinary, status }) => ({
        path: filePath,
        isBinary,
        status,
      })),
      [
        { path: "binary.bin", isBinary: true, status: "A" },
        { path: "text.txt", isBinary: false, status: "A" },
      ]
    );
  });

  test("keeps files after consecutive rename records in numstat output", async () => {
    for (const filePath of ["a.txt", "b.txt", "c.txt", "d.txt"]) {
      await writeWorkspaceFile(filePath, `${filePath} base\n`);
    }
    runGit(["add", "a.txt", "b.txt", "c.txt", "d.txt"]);
    runGit(["commit", "-m", "Add rename test files"]);

    runGit(["mv", "a.txt", "aa.txt"]);
    await writeWorkspaceFile("b.txt", "b.txt changed\n");
    runGit(["mv", "c.txt", "cc.txt"]);
    await writeWorkspaceFile("d.txt", "d.txt changed\n");
    runGit(["add", "b.txt", "d.txt"]);

    const changed = await getChangedFilesWithBinaryStatus(workspaceRoot, [
      "diff",
      "--cached",
    ]);

    assert.deepStrictEqual(
      changed.map(({ path: filePath, status, oldPath }) => ({
        path: filePath,
        status,
        oldPath,
      })),
      [
        { path: "aa.txt", status: "R100", oldPath: "a.txt" },
        { path: "b.txt", status: "M", oldPath: undefined },
        { path: "cc.txt", status: "R100", oldPath: "c.txt" },
        { path: "d.txt", status: "M", oldPath: undefined },
      ]
    );
  });

  test("returns path history newest first and preserves rename pairs", async () => {
    runGit(["mv", "tracked.txt", "renamed.txt"]);
    runGit(["commit", "-am", "Rename tracked file"]);
    await writeWorkspaceFile("renamed.txt", "latest\n");
    runGit(["commit", "-am", "Update renamed file"]);

    const history = await getFileHistoryCommits(
      workspaceRoot,
      "renamed.txt",
      undefined
    );

    assert.deepStrictEqual(
      history.map((entry) => entry.subject),
      ["Update renamed file", "Rename tracked file", "Initial commit"]
    );
    assert.strictEqual(history[1]?.oldPath, "tracked.txt");
    assert.strictEqual(history[1]?.path, "renamed.txt");
    assert.deepStrictEqual(history[2]?.parentHashes, []);
    assert.strictEqual(history[2]?.oldPath, "tracked.txt");
    assert.strictEqual(history[2]?.path, "tracked.txt");
  });

  test("fetches the complete recent history when limit is undefined", async () => {
    await writeWorkspaceFile("second.txt", "second\n");
    runGit(["add", "second.txt"]);
    runGit(["commit", "-m", "Second commit"]);
    await writeWorkspaceFile("third.txt", "third\n");
    runGit(["add", "third.txt"]);
    runGit(["commit", "-m", "Third commit"]);

    const history = await getRecentCommits(workspaceRoot, undefined);

    assert.deepStrictEqual(
      history.map((entry) => entry.subject),
      ["Third commit", "Second commit", "Initial commit"]
    );
  });

  test("keeps signed commit output clean when log.showSignature is enabled", async function () {
    try {
      execFileSync("ssh-keygen", ["-V"], { stdio: "ignore" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.skip();
    }

    const keyPath = path.join(workspaceRoot, "signing-key");
    execFileSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", keyPath], {
      stdio: "ignore",
    });
    const allowedSignersPath = path.join(workspaceRoot, "allowed-signers");
    await fs.writeFile(
      allowedSignersPath,
      `ctrlyoke-tests ${await fs.readFile(`${keyPath}.pub`, "utf8")}`,
      "utf8"
    );
    runGit(["config", "gpg.format", "ssh"]);
    runGit(["config", "user.signingkey", keyPath]);
    runGit(["config", "gpg.ssh.allowedSignersFile", allowedSignersPath]);
    runGit(["config", "commit.gpgsign", "true"]);
    runGit(["config", "log.showSignature", "true"]);

    for (const subject of ["Signed first", "Signed second"]) {
      await writeWorkspaceFile("tracked.txt", `${subject}\n`);
      runGit(["add", "tracked.txt"]);
      runGit(["-c", "user.email=ctrlyoke-tests", "commit", "-m", subject]);
    }

    const commits = await getRecentCommits(workspaceRoot, 2);
    assert.deepStrictEqual(
      commits.map(({ subject }) => subject),
      ["Signed second", "Signed first"]
    );
    assert.ok(commits.every(({ hash }) => /^[0-9a-f]{40}$/i.test(hash)));

    const commitInfo = await getCommitInfo(workspaceRoot, "HEAD");
    assert.strictEqual(commitInfo.subject, "Signed second");
    assert.ok(/^[0-9a-f]{40}$/i.test(commitInfo.hash));
    assert.ok(!commitInfo.hash.includes("Good "));

    const commitByHash = await getCommitByHash(workspaceRoot, commitInfo.hash);
    assert.strictEqual(commitByHash?.hash, commitInfo.hash);
    assert.strictEqual(commitByHash?.subject, "Signed second");

    const diff = await getCommitDiff(workspaceRoot, "HEAD");
    assert.ok(diff.includes("Signed second"));
    assert.ok(!diff.includes('Good "git" signature'));

    runGit(["rm", "tracked.txt"]);
    runGit([
      "-c",
      "user.email=ctrlyoke-tests",
      "commit",
      "-m",
      "Signed deletion",
    ]);
    const deletedFiles = await getChangedFilesWithBinaryStatus(workspaceRoot, [
      "show",
      "--format=",
      "--no-ext-diff",
      "--end-of-options",
      "HEAD",
    ]);
    assert.deepStrictEqual(
      deletedFiles.map(({ path: filePath, status }) => ({
        path: filePath,
        status,
      })),
      [{ path: "tracked.txt", status: "D" }]
    );
  });

  test("searches commit subjects with literal grep strings", async () => {
    await writeWorkspaceFile("special.txt", "special\n");
    runGit(["add", "special.txt"]);
    runGit(["commit", "-m", "literal [bracket] and dot.file"]);

    assert.deepStrictEqual(
      (await searchCommitsByMessage(workspaceRoot, "[", 20)).map(
        (commit) => commit.subject
      ),
      ["literal [bracket] and dot.file"]
    );
    assert.deepStrictEqual(
      (await searchCommitsByMessage(workspaceRoot, ".", 20)).map(
        (commit) => commit.subject
      ),
      ["literal [bracket] and dot.file"]
    );
  });

  test("message search matches and returns multi-line bodies", async () => {
    await writeWorkspaceFile("body.txt", "body\n");
    runGit(["add", "body.txt"]);
    runGit([
      "commit",
      "-m",
      "plain subject",
      "-m",
      "First body line mentions Needle.\n\nSecond paragraph.",
    ]);
    await writeWorkspaceFile("body.txt", "body 2\n");
    runGit(["commit", "-am", "no body here"]);

    const results = await searchCommitsByMessage(workspaceRoot, "needle", 20);

    assert.deepStrictEqual(
      results.map(({ subject, body }) => ({ subject, body })),
      [
        {
          subject: "plain subject",
          body: "First body line mentions Needle.\n\nSecond paragraph.",
        },
      ]
    );
    assert.deepStrictEqual(
      (await searchCommitsByMessage(workspaceRoot, "body", 20)).map(
        ({ subject, body }) => ({ subject, body })
      ),
      [
        { subject: "no body here", body: "" },
        {
          subject: "plain subject",
          body: "First body line mentions Needle.\n\nSecond paragraph.",
        },
      ]
    );
  });
});

suite("GitUtils worktree plumbing", function () {
  let workspaceRoot: string;

  function runGit(args: string[]): string {
    return execFileSync("git", args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  }

  async function installSlowPreCommitHook(delayMs: number): Promise<void> {
    const hooksDirectory = path.join(workspaceRoot, ".git", "hooks");
    await fs.mkdir(hooksDirectory, { recursive: true });
    const preCommitHook = path.join(hooksDirectory, "pre-commit");
    await fs.writeFile(
      preCommitHook,
      `#!/usr/bin/env node\nsetTimeout(() => process.exit(0), ${delayMs});\n`
    );
    if (process.platform !== "win32") {
      await fs.chmod(preCommitHook, 0o755);
    }
  }

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-worktree-git-")
    );
    runGit(["init"]);
    runGit(["config", "user.name", "ctrlyoke Tests"]);
    runGit(["config", "user.email", "ctrlyoke-tests@example.com"]);
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "base\n");
    runGit(["add", "tracked.txt"]);
    runGit(["commit", "-m", "Initial commit"]);
  });

  teardown(async () => {
    // A timed-out test hook can outlive Git briefly while Node exits it.
    await fs
      .rm(workspaceRoot, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
      .catch(() => {});
  });

  test("parses NUL-delimited records without damaging awkward paths", () => {
    const output =
      "worktree C:/repo/space path/line\nname\0" +
      "HEAD abc123\0branch refs/heads/feature/odd\0\0" +
      "worktree /repo/detached\0HEAD def456\0detached\0locked held by user\0" +
      "prunable missing\0\0" +
      "worktree /repo/prunable\0HEAD ghi789\0branch refs/heads/old\0prunable\0\0";

    assert.deepStrictEqual(parseGitWorktreePorcelain(output), [
      {
        worktreePath: path.normalize("C:/repo/space path/line\nname"),
        headCommit: "abc123",
        branchName: "feature/odd",
        detached: false,
        bare: false,
        lockedReason: undefined,
        prunableReason: undefined,
      },
      {
        worktreePath: path.normalize("/repo/detached"),
        headCommit: "def456",
        branchName: undefined,
        detached: true,
        bare: false,
        lockedReason: "held by user",
        prunable: true,
        prunableReason: "missing",
      },
      {
        worktreePath: path.normalize("/repo/prunable"),
        headCommit: "ghi789",
        branchName: "old",
        detached: false,
        bare: false,
        lockedReason: undefined,
        prunable: true,
        prunableReason: undefined,
      },
    ]);
  });

  test("lists the repository worktree and exposes branch identity", async () => {
    const entries = await listWorktrees(workspaceRoot);
    assert.strictEqual(entries.length, 1);
    assert.ok(entries[0].branchName);
    assert.strictEqual(
      await currentBranch(workspaceRoot),
      entries[0].branchName
    );
    assert.strictEqual((await resolveCommit(workspaceRoot, "HEAD")).length, 40);
    assert.ok((await absoluteGitDir(workspaceRoot))?.endsWith(".git"));
    assert.ok((await gitCommonDir(workspaceRoot))?.endsWith(".git"));
    assert.ok(
      (await gitPath(workspaceRoot, "HEAD"))?.endsWith(
        ".git" + path.sep + "HEAD"
      )
    );
  });

  test("lists local branches in Git's recency order", async () => {
    runGit(["branch", "feature"]);

    const branches = (await listLocalBranches(workspaceRoot)).map(
      (summary) => summary.name
    );
    const branch = await currentBranch(workspaceRoot);

    assert.ok(branches.includes("feature"));
    assert.ok(branch !== null && branches.includes(branch));
  });

  test("lists the bare local branch name when a tag shares its name", async () => {
    runGit(["branch", "release"]);
    runGit(["tag", "release"]);

    const branches = (await listLocalBranches(workspaceRoot)).map(
      (summary) => summary.name
    );

    assert.ok(branches.includes("release"));
    assert.ok(!branches.includes("heads/release"));
  });

  test("reports each local branch's upstream tracking state", async () => {
    runGit(["branch", "base"]);
    runGit(["checkout", "-b", "tracking", "--track", "base"]);
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "ahead\n");
    runGit(["commit", "-am", "Ahead of base"]);

    const summaries = await listLocalBranches(workspaceRoot);
    const base = summaries.find((summary) => summary.name === "base");
    const tracking = summaries.find((summary) => summary.name === "tracking");

    assert.strictEqual(base?.upstream, undefined);
    assert.strictEqual(base?.upstreamGone, false);
    assert.ok((base?.committedAtMs ?? 0) > 0);
    assert.strictEqual(tracking?.upstream, "base");
    assert.strictEqual(tracking?.ahead, 1);
    assert.strictEqual(tracking?.behind, 0);
  });

  test("detects and commits changes through argv-only Git calls", async () => {
    assert.strictEqual(await hasUncommittedChanges(workspaceRoot), false);
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "changed\n");
    assert.strictEqual(await hasUncommittedChanges(workspaceRoot), true);
    assert.strictEqual(
      await commitAll(workspaceRoot, "safe message; no shell"),
      true
    );
    assert.strictEqual(await hasUncommittedChanges(workspaceRoot), false);
  });

  test("lets a pre-commit hook run past every Git timeout", async () => {
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "changed\n");
    await installSlowPreCommitHook(1_500);

    const restoreTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 1_000,
      mutationTimeoutMs: 1_000,
    });
    try {
      assert.strictEqual(
        await commitAll(workspaceRoot, "slow hook commit"),
        true
      );
      assert.strictEqual(
        runGit(["log", "-1", "--format=%s"]),
        "slow hook commit"
      );
    } finally {
      restoreTimeouts();
    }
  });

  test("describes a Git command timeout and suggests a slow hook", async () => {
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "changed\n");
    await installSlowPreCommitHook(5_000);
    runGit(["add", "--all"]);
    await assert.rejects(
      execGit(["-C", workspaceRoot, "commit", "--message=timeout hook"], {
        timeout: 2_000,
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("git commit timed out after 2 seconds") &&
        error.message.includes("slow Git hook")
    );
  });

  test("reports the existing checkout when a branch is already attached", async () => {
    const attached = path.join(
      path.dirname(workspaceRoot),
      "attached-worktree"
    );
    await addWorktree(workspaceRoot, attached, {
      branchName: "secondary",
      createBranch: true,
    });
    await assert.rejects(
      addWorktree(
        workspaceRoot,
        path.join(path.dirname(workspaceRoot), "duplicate"),
        {
          branchName: "secondary",
        }
      ),
      (error: unknown) =>
        error instanceof GitWorktreeBranchCheckoutError &&
        error.existingWorktreePath === path.normalize(attached)
    );
    await removeWorktree(workspaceRoot, attached);
  });

  test("computes labeled ahead/behind counts without syncing", async () => {
    runGit(["checkout", "-b", "feature"]);
    await fs.writeFile(path.join(workspaceRoot, "tracked.txt"), "feature\n");
    runGit(["add", "tracked.txt"]);
    runGit(["commit", "-m", "Feature"]);
    runGit(["checkout", "-b", "base", "HEAD~1"]);
    runGit(["checkout", "feature"]);
    runGit(["branch", "--set-upstream-to=base", "feature"]);

    assert.deepStrictEqual(
      await getAheadBehind(workspaceRoot, "base", "feature"),
      { ahead: 1, behind: 0 }
    );
    assert.strictEqual(
      await getBranchUpstream(workspaceRoot, "feature"),
      "base"
    );
    assert.strictEqual(
      await isCommitAncestor(workspaceRoot, "base", "feature"),
      true
    );
  });

  test("classifies configured upstreams without tracking refs as PR branches", async () => {
    for (const [branch, remote, merge, expected] of [
      [
        "pr-url",
        "https://github.com/fork/repo.git",
        "refs/heads/feature",
        "https://github.com/fork/repo.git/feature",
      ],
      ["pr-ref", "origin", "refs/pull/2/head", "origin/refs/pull/2/head"],
    ]) {
      runGit(["branch", branch]);
      runGit(["config", `branch.${branch}.remote`, remote]);
      runGit(["config", `branch.${branch}.merge`, merge]);
      const upstream = await getBranchUpstreamStatus(workspaceRoot, branch);
      assert.deepStrictEqual(upstream, {
        label: expected,
        gone: false,
        resolvable: false,
      });
      assert.strictEqual(
        classifyWorktreeComparison({ upstream, sourceBranch: "main" }),
        "pr"
      );
    }
  });
});

suite("GitUtils.getGitIgnoredEntries", function () {
  const temporaryRoots: string[] = [];

  async function createRepo(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-gitignored-"));
    temporaryRoots.push(root);
    execFileSync("git", ["init"], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
    return root;
  }

  async function writeRepoFile(
    root: string,
    relativePath: string,
    content: string
  ): Promise<void> {
    const absolutePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, "utf8");
  }

  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  test("lists ignored files and collapses wholly ignored directories", async () => {
    const root = await createRepo();
    await writeRepoFile(root, ".gitignore", "*.log\nignored-directory/\n");
    await writeRepoFile(root, "root.log", "ignored\n");
    await writeRepoFile(root, "ignored-directory/one.txt", "ignored\n");
    await writeRepoFile(root, "ignored-directory/nested/two.txt", "ignored\n");
    await writeRepoFile(root, "nested/.gitignore", "secret.txt\n");
    await writeRepoFile(root, "nested/secret.txt", "ignored\n");
    await writeRepoFile(root, "nested/visible.txt", "visible\n");

    const ignoredEntries = await getGitIgnoredEntries(root);

    assert.deepStrictEqual(
      ignoredEntries.sort(),
      ["ignored-directory/", "nested/secret.txt", "root.log"].sort()
    );
  });

  test("returns an empty list when nothing is ignored", async () => {
    const root = await createRepo();
    await writeRepoFile(root, "visible.txt", "visible\n");
    await writeRepoFile(root, "nested/also-visible.txt", "visible\n");

    assert.deepStrictEqual(await getGitIgnoredEntries(root), []);
  });
});

suite("GitUtils.GitLocationMemo", function () {
  /** Counts questions so a test can see which ones reached Git. */
  class CountingLocations implements GitLocationLookup {
    public readonly asked: string[] = [];
    public constructor(
      private readonly answer: (dir: string) => string | null | Error
    ) {}

    public repoToplevel(dir: string): Promise<string | null> {
      return this.reply("toplevel", dir);
    }

    public gitCommonDir(dir: string): Promise<string | null> {
      return this.reply("common", dir);
    }

    private async reply(kind: string, dir: string): Promise<string | null> {
      this.asked.push(`${kind} ${dir}`);
      const result = this.answer(dir);
      if (result instanceof Error) throw result;
      return result;
    }
  }

  const repo = path.resolve(os.tmpdir(), "memo-repo");

  test("asks each question about a directory once, even concurrently", async function () {
    const source = new CountingLocations(() => repo);
    const memo = new GitLocationMemo(source);

    const answers = await Promise.all([
      memo.repoToplevel(repo),
      memo.repoToplevel(repo),
      memo.gitCommonDir(repo),
    ]);
    await memo.gitCommonDir(repo);

    assert.deepStrictEqual(answers, [repo, repo, repo]);
    assert.deepStrictEqual(source.asked, [
      `toplevel ${repo}`,
      `common ${repo}`,
    ]);
  });

  test("treats spellings of one directory as the same question", async function () {
    const source = new CountingLocations(() => repo);
    const memo = new GitLocationMemo(source);

    await memo.repoToplevel(repo);
    await memo.repoToplevel(path.join(repo, "sub", ".."));
    if (process.platform === "win32") {
      await memo.repoToplevel(repo.toUpperCase());
    }

    assert.strictEqual(source.asked.length, 1);
  });

  test("asks again after a directory was not a repository", async function () {
    // A worktree path is asked about before `git worktree add` creates it.
    let created = false;
    const source = new CountingLocations(() => (created ? repo : null));
    const memo = new GitLocationMemo(source);

    assert.strictEqual(await memo.repoToplevel(repo), null);
    created = true;
    assert.strictEqual(await memo.repoToplevel(repo), repo);
    assert.strictEqual(source.asked.length, 2);
  });

  test("asks again after a lookup failed", async function () {
    let fail = true;
    const source = new CountingLocations(() =>
      fail ? new Error("spawn failed") : repo
    );
    const memo = new GitLocationMemo(source);

    await assert.rejects(memo.gitCommonDir(repo), /spawn failed/);
    fail = false;
    assert.strictEqual(await memo.gitCommonDir(repo), repo);
    assert.strictEqual(source.asked.length, 2);
  });
});
