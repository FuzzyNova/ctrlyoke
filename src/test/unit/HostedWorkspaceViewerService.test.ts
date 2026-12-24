import * as assert from "assert";
import { execFileSync } from "child_process";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { suite, test, teardown } from "mocha";
import {
  HostedWorkspaceViewerService,
  WorkspaceFileConflictError,
  WorkspaceMediaError,
  WorkspaceViewerRefusedError,
  WORKSPACE_RAW_MEDIA_SOURCE_KINDS,
  MAX_MEDIA_BLOB_SIZE,
  MAX_MEDIA_FILE_SIZE,
} from "../../server/HostedWorkspaceViewerService";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  CommitMessageGenerator,
  type CommitResult,
} from "../../git/CommitMessageGenerator";
import {
  WORKSPACE_ENTRY_SORT_DIRECTIONS,
  WORKSPACE_ENTRY_SORT_KEYS,
  type WorkspaceSearchContentMatch,
} from "../../types/HostedWorkspaceViewerTypes";
import {
  WorkspaceTreeBadRequestError,
  WorkspaceTreeExpiredError,
} from "../../server/WorkspaceTreeErrors";
import {
  DIFF_PAYLOAD_KINDS,
  GIT_REF_LABEL_TYPES,
  WORKSPACE_MEDIA_GIT_INDEX_REF,
  WORKSPACE_ENTRY_KINDS,
} from "../../types/DashboardConstants";
import {
  setGitCommandObserverForTests,
  setGitTimeoutOverridesForTests,
  setFileHistorySpawnForTests,
  GitBlobTooLargeError,
} from "../../utils/GitUtils";
import { configService } from "../../config/CtrlYokeConfigService";
import { USER_SETTINGS_VIEWER_SENTINEL_PATH } from "../../types/DashboardConstants";
import { Log } from "../../utils/Log";
import { oneTimeFileGrantRegistry } from "../../utils/OneTimeFileGrantRegistry";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";
import { symlinkOrSkip } from "../helpers/symlinks";
import {
  runtimeTrustedRootRegistry,
  type RuntimeTrustedRootHandle,
} from "../../utils/RuntimeTrustedRootRegistry";

/**
 * Small enough that "budget exceeded" is a handful of files rather than the
 * 5001 the production budget would need. The walk's behaviour at the boundary
 * is the same either way, and the real budget is a plain constant on the class.
 */
const BUDGETED_SEARCH_MAX_FILES = 10;

class BudgetedWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override readonly searchMaxFiles = BUDGETED_SEARCH_MAX_FILES;
}

class DiffCappedWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override readonly diffSideMaxBytes = 8;
}

class MediaBlobCappedWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override async getMediaBlobSize(): Promise<number> {
    return MAX_MEDIA_BLOB_SIZE + 1;
  }
}

class UnavailableGitWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override async *getGitFilesIncludingNestedRepos(): AsyncIterable<
    string[]
  > {
    const error = new Error("spawn git ENOENT") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
}

class CountFailureWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override async readCommitCount(): Promise<{
    stdout: string;
    stderr: string;
  }> {
    throw new Error("rev-list count timed out");
  }
}

class ShortDeadlineWorkspaceViewerService extends HostedWorkspaceViewerService {
  protected override readonly fileHistoryPageTimeoutMs = 25;
}

suite("HostedWorkspaceViewerService", function () {
  const tempRoots: string[] = [];

  function createWorkspace(): string {
    const workspaceRoot = makeTempDir("cy-ws-viewer-");
    tempRoots.push(workspaceRoot);
    return workspaceRoot;
  }

  function runGit(cwd: string, ...args: string[]): string {
    try {
      return execFileSync("git", ["-C", cwd, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch (error) {
      const failure = error as Error & { stderr?: string; stdout?: string };
      throw new Error(
        `${failure.message}\nstdout: ${failure.stdout ?? ""}\nstderr: ${failure.stderr ?? ""}`,
        { cause: error }
      );
    }
  }

  function configureGitIdentity(cwd: string): void {
    runGit(cwd, "config", "user.name", "ctrlyoke Test");
    runGit(cwd, "config", "user.email", "ctrlyoke@example.com");
  }

  function commitFile(
    cwd: string,
    fileName: string,
    content: string,
    message: string
  ): void {
    fs.writeFileSync(path.join(cwd, fileName), content);
    runGit(cwd, "add", fileName);
    runGit(cwd, "commit", "-m", message);
  }

  class BlobTooLargeWorkspaceViewerService extends HostedWorkspaceViewerService {
    protected override async readRawMediaBlob(): Promise<Buffer> {
      throw new GitBlobTooLargeError(
        MAX_MEDIA_BLOB_SIZE + 1,
        MAX_MEDIA_BLOB_SIZE
      );
    }
  }

  suite("getRawMedia", () => {
    test("rejects path traversal and non-media extensions", async () => {
      const root = createWorkspace();
      const service = new HostedWorkspaceViewerService(root);
      await assert.rejects(service.getRawMedia("../outside.png"), {
        statusCode: 403,
      });
      await assert.rejects(service.getRawMedia("notes.html"), {
        statusCode: 415,
      });
    });

    test("rejects a repository outside the selected repository scope", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "asset.png", "png-bytes", "Asset");
      const commit = runGit(root, "rev-parse", "HEAD");
      await assert.rejects(
        new HostedWorkspaceViewerService(root).getRawMedia(
          "asset.png",
          "unrelated-repo",
          commit
        ),
        { statusCode: 400 }
      );
    });

    test("rejects symbolic refs", async () => {
      const root = createWorkspace();
      await assert.rejects(
        new HostedWorkspaceViewerService(root).getRawMedia(
          "asset.png",
          undefined,
          "HEAD"
        ),
        (error: unknown) =>
          error instanceof WorkspaceMediaError && error.statusCode === 400
      );
    });

    test("maps an over-cap blob to a too-large error", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "asset.png", "png-bytes", "Asset");
      const commit = runGit(root, "rev-parse", "HEAD");
      await assert.rejects(
        new BlobTooLargeWorkspaceViewerService(root).getRawMedia(
          "asset.png",
          undefined,
          commit
        ),
        { statusCode: 413 }
      );
    });

    test("supports git media and SCM paths through a linked workspace root", async function () {
      const container = createWorkspace();
      const target = path.join(container, "real-repo");
      const linkedRoot = path.join(container, "repo-link");
      fs.mkdirSync(target);
      runGit(target, "init");
      configureGitIdentity(target);
      fs.writeFileSync(path.join(target, "asset.png"), "committed-image");
      fs.writeFileSync(path.join(target, "notes.txt"), "committed text\n");
      runGit(target, "add", "asset.png", "notes.txt");
      runGit(target, "commit", "-m", "Initial files");
      const commit = runGit(target, "rev-parse", "HEAD");

      try {
        fs.symlinkSync(
          target,
          linkedRoot,
          process.platform === "win32" ? "junction" : "dir"
        );
      } catch {
        this.skip();
      }

      fs.writeFileSync(path.join(target, "asset.png"), "staged-image");
      runGit(target, "add", "asset.png");
      fs.writeFileSync(path.join(target, "notes.txt"), "working text\n");
      const service = new HostedWorkspaceViewerService(linkedRoot);

      const [commitMedia, indexMedia, diff] = await Promise.all([
        service.getRawMedia("asset.png", undefined, commit),
        service.getRawMedia(
          "asset.png",
          undefined,
          WORKSPACE_MEDIA_GIT_INDEX_REF
        ),
        service.getDiff("notes.txt"),
      ]);

      assert.strictEqual(commitMedia.kind, "blob");
      assert.strictEqual(indexMedia.kind, "blob");
      if (commitMedia.kind !== "blob" || indexMedia.kind !== "blob") return;
      assert.deepStrictEqual(commitMedia.bytes, Buffer.from("committed-image"));
      assert.deepStrictEqual(indexMedia.bytes, Buffer.from("staged-image"));
      assert.strictEqual(diff.kind, "modified");
      assert.strictEqual(diff.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);

      await service.stageFile("notes.txt");
      assert.ok(
        runGit(target, "diff", "--cached", "--name-only")
          .split(/\r?\n/)
          .includes("notes.txt")
      );
      await service.unstageFile("notes.txt");
      assert.ok(
        !runGit(target, "diff", "--cached", "--name-only")
          .split(/\r?\n/)
          .includes("notes.txt")
      );
    });

    test("reads committed media deleted under a linked workspace root", async function () {
      const container = createWorkspace();
      const target = path.join(container, "real-repo");
      const linkedRoot = path.join(container, "repo-link");
      fs.mkdirSync(target);
      runGit(target, "init");
      configureGitIdentity(target);
      commitFile(target, "old.png", "deleted-image", "Add image");
      const commit = runGit(target, "rev-parse", "HEAD");
      fs.unlinkSync(path.join(target, "old.png"));

      try {
        fs.symlinkSync(
          target,
          linkedRoot,
          process.platform === "win32" ? "junction" : "dir"
        );
      } catch {
        this.skip();
      }

      const media = await new HostedWorkspaceViewerService(
        linkedRoot
      ).getRawMedia("old.png", undefined, commit);

      assert.strictEqual(media.kind, "blob");
      if (media.kind !== "blob") return;
      assert.deepStrictEqual(media.bytes, Buffer.from("deleted-image"));
    });

    test("reads the requested committed path through a working-tree directory junction", async function () {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "assets"));
      fs.mkdirSync(path.join(root, "public"));
      fs.writeFileSync(path.join(root, "assets", "logo.png"), "ASSETS-logo");
      fs.writeFileSync(path.join(root, "public", "logo.png"), "PUBLIC-logo");
      runGit(root, "add", "assets/logo.png", "public/logo.png");
      runGit(root, "commit", "-m", "Add logos");
      const commit = runGit(root, "rev-parse", "HEAD");
      fs.rmSync(path.join(root, "assets"), { recursive: true, force: true });

      try {
        fs.symlinkSync(
          path.join(root, "public"),
          path.join(root, "assets"),
          process.platform === "win32" ? "junction" : "dir"
        );
      } catch {
        this.skip();
      }

      const media = await new HostedWorkspaceViewerService(root).getRawMedia(
        "assets/logo.png",
        undefined,
        commit
      );

      assert.strictEqual(media.kind, "blob");
      if (media.kind !== "blob") return;
      assert.deepStrictEqual(media.bytes, Buffer.from("ASSETS-logo"));
    });
  });

  function commitFileAt(
    cwd: string,
    fileName: string,
    content: string,
    message: string,
    date: string
  ): void {
    fs.writeFileSync(path.join(cwd, fileName), content);
    runGit(cwd, "add", fileName);
    execFileSync("git", ["-C", cwd, "commit", "-m", message], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    });
  }

  suite("checkoutBranch", () => {
    test("rejects option-shaped branch names before git can interpret them", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      const branchBefore = runGit(root, "branch", "--show-current");

      await assert.rejects(
        new HostedWorkspaceViewerService(root).checkoutBranch(
          "--orphan=attacker"
        ),
        /invalid branch name/i
      );

      assert.strictEqual(
        runGit(root, "branch", "--show-current"),
        branchBefore
      );
      assert.strictEqual(runGit(root, "branch", "--list", "attacker"), "");
    });
  });

  suite("git mutation timeouts", () => {
    test("lets a commit outlast the shared mutation timeout", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      runGit(root, "config", "commit.gpgsign", "false");
      commitFile(root, "file.txt", "initial\n", "Initial");
      fs.writeFileSync(path.join(root, "file.txt"), "updated\n");
      runGit(root, "add", "file.txt");

      const hookPath = path.join(root, ".git", "hooks", "pre-commit");
      fs.writeFileSync(hookPath, "#!/bin/sh\nsleep 1\n");
      fs.chmodSync(hookPath, 0o755);

      const restoreTimeouts = setGitTimeoutOverridesForTests({
        mutationTimeoutMs: 50,
      });
      try {
        await new HostedWorkspaceViewerService(root).commit("Slow hook commit");
        assert.strictEqual(
          runGit(root, "log", "-1", "--format=%s"),
          "Slow hook commit"
        );
      } finally {
        restoreTimeouts();
      }
    });
  });

  suite("git action failures", () => {
    function createRepo(): string {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      runGit(root, "config", "commit.gpgsign", "false");
      commitFile(root, "file.txt", "initial\n", "Initial");
      return root;
    }

    /** The message the browser receives must be git's, not Node's wrapper. */
    async function assertGitFailure(
      action: Promise<unknown>,
      root: string,
      expected: RegExp
    ): Promise<void> {
      await assert.rejects(action, (err: Error) => {
        assert.match(err.message, expected);
        assert.doesNotMatch(err.message, /^Command failed/);
        assert.ok(
          !err.message.includes(root),
          `message names the repository path: ${err.message}`
        );
        return true;
      });
    }

    test("a commit rejected by a hook reports the hook's output", async () => {
      const root = createRepo();
      fs.writeFileSync(path.join(root, "file.txt"), "updated\n");
      runGit(root, "add", "file.txt");
      const hookPath = path.join(root, ".git", "hooks", "pre-commit");
      fs.writeFileSync(
        hookPath,
        "#!/bin/sh\necho 'prettier: file.txt is not formatted' >&2\nexit 1\n"
      );
      fs.chmodSync(hookPath, 0o755);

      await assertGitFailure(
        new HostedWorkspaceViewerService(root).commit("Hooked commit"),
        root,
        /prettier: file\.txt is not formatted/
      );
    });

    test("a commit with nothing staged reports git's stdout explanation", async () => {
      const root = createRepo();

      await assertGitFailure(
        new HostedWorkspaceViewerService(root).commit("Empty commit"),
        root,
        /nothing to commit/
      );
    });

    test("a push with no remote reports git's reason", async () => {
      const root = createRepo();

      await assertGitFailure(
        new HostedWorkspaceViewerService(root).push(),
        root,
        /No configured push destination/
      );
    });
  });

  teardown(() => {
    for (const workspaceRoot of tempRoots.splice(0)) {
      removeTempDir(workspaceRoot);
    }
  });

  suite("user settings file access", () => {
    test("keeps the settings editor working while blocking destructive operations", async () => {
      const root = createWorkspace();
      const userSettingsPath = path.join(createWorkspace(), "settings.json");
      fs.writeFileSync(userSettingsPath, '{"theme":"dark"}');
      const originalGetUserFilePath = configService.getUserFilePath;
      configService.getUserFilePath = () => userSettingsPath;
      const svc = new HostedWorkspaceViewerService(root);

      try {
        const opened = await svc.readFile(USER_SETTINGS_VIEWER_SENTINEL_PATH);
        assert.strictEqual(opened.readOnly, undefined);
        assert.strictEqual(opened.content, '{"theme":"dark"}');

        await svc.saveFile({
          path: opened.path,
          content: '{"theme":"light"}',
          baseModifiedAt: opened.modifiedAt ?? 0,
        });
        assert.strictEqual(
          fs.readFileSync(userSettingsPath, "utf8"),
          '{"theme":"light"}'
        );

        await assert.rejects(
          () => svc.deleteEntry(userSettingsPath),
          /Path not allowed/
        );
        await assert.rejects(
          () => svc.moveEntry({ sourcePath: userSettingsPath, destDir: "" }),
          /Path not allowed/
        );
        await assert.rejects(
          () => svc.copyEntry({ sourcePath: userSettingsPath, destDir: "" }),
          /Path not allowed/
        );
        assert.strictEqual(
          fs.readFileSync(userSettingsPath, "utf8"),
          '{"theme":"light"}'
        );
        assert.strictEqual(
          fs.existsSync(path.join(root, "settings.json")),
          false
        );
      } finally {
        configService.getUserFilePath = originalGetUserFilePath;
      }
    });
  });

  // ── listDirectory ──────────────────────────────────────────────────────────

  suite("listDirectory", () => {
    test("round-trips viewer paths when the workspace root is a symlink", async () => {
      const container = createWorkspace();
      const target = path.join(container, "real-workspace");
      const linkedRoot = path.join(container, "workspace-link");
      fs.mkdirSync(path.join(target, "src"), { recursive: true });
      fs.writeFileSync(path.join(target, "src", "hello.txt"), "hello");
      fs.symlinkSync(
        target,
        linkedRoot,
        process.platform === "win32" ? "junction" : "dir"
      );

      const svc = new HostedWorkspaceViewerService(linkedRoot);
      const rootListing = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });
      assert.strictEqual(rootListing.path, "");
      assert.ok(
        rootListing.entries.every((entry) => !entry.path.startsWith("..")),
        "top-level entries should use workspace-relative paths"
      );
      assert.ok(rootListing.entries.some((entry) => entry.path === "src"));

      const sourceListing = await svc.listDirectory({
        path: "src",
        includeGitIgnored: true,
      });
      assert.strictEqual(sourceListing.path, "src");
      assert.ok(
        sourceListing.entries.some((entry) => entry.path === "src/hello.txt")
      );

      const openedFile = await svc.readFile("src/hello.txt");
      assert.strictEqual(openedFile.path, "src/hello.txt");
      await svc.saveFile({
        path: openedFile.path,
        content: "updated",
        baseModifiedAt: openedFile.modifiedAt ?? 0,
      });
      assert.strictEqual(
        fs.readFileSync(path.join(target, "src", "hello.txt"), "utf8"),
        "updated"
      );
    });

    test("rejects an in-root directory symlink that points outside the workspace", async () => {
      const root = createWorkspace();
      const outside = createWorkspace();
      fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
      fs.symlinkSync(
        outside,
        path.join(root, "outside-link"),
        process.platform === "win32" ? "junction" : "dir"
      );

      const result = await new HostedWorkspaceViewerService(root).readFile(
        "outside-link/secret.txt"
      );
      assert.strictEqual(result.readOnly, true);
      assert.strictEqual(result.reason, "Path not allowed");
    });

    test("lists files and directories in workspace root", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "hello.txt"), "hello");
      fs.mkdirSync(path.join(root, "subdir"));

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.path, "");
      assert.strictEqual(result.parentPath, null);
      const names = result.entries.map((e) => e.name);
      assert.ok(names.includes("subdir"), "should include subdirectory");
      assert.ok(names.includes("hello.txt"), "should include file");
    });

    test("returns directories before files", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "alpha.txt"), "a");
      fs.mkdirSync(path.join(root, "zeta"));

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      const kinds = result.entries.map((e) => e.kind);
      const firstDir = kinds.indexOf(WORKSPACE_ENTRY_KINDS.DIRECTORY);
      const firstFile = kinds.indexOf(WORKSPACE_ENTRY_KINDS.FILE);
      assert.ok(firstDir < firstFile, "directories should appear before files");
    });

    test("returns file and directory modification metadata", async () => {
      const root = createWorkspace();
      const directory = path.join(root, "directory");
      const file = path.join(root, "file.txt");
      fs.mkdirSync(directory);
      fs.writeFileSync(file, "content");
      fs.utimesSync(directory, new Date(1000), new Date(2000));
      fs.utimesSync(file, new Date(3000), new Date(4000));

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        pageSize: 2,
        includeGitIgnored: true,
      });
      const byName = new Map(
        result.entries.map((entry) => [entry.name, entry])
      );

      assert.strictEqual(byName.get("directory")?.size, undefined);
      assert.ok(
        Math.abs((byName.get("directory")?.modifiedAt ?? 0) - 2000) < 100
      );
      assert.strictEqual(byName.get("file.txt")?.size, 7);
      assert.ok(
        Math.abs((byName.get("file.txt")?.modifiedAt ?? 0) - 4000) < 100
      );
    });

    test("keeps all four orders globally stable across page boundaries", async () => {
      const root = createWorkspace();
      for (const directory of ["a-directory", "z-directory"]) {
        fs.mkdirSync(path.join(root, directory));
      }
      for (const file of ["a-file.txt", "z-file.txt"]) {
        fs.writeFileSync(path.join(root, file), "x");
      }
      fs.utimesSync(
        path.join(root, "a-directory"),
        new Date(1000),
        new Date(1000)
      );
      fs.utimesSync(
        path.join(root, "z-directory"),
        new Date(2000),
        new Date(2000)
      );
      fs.utimesSync(
        path.join(root, "a-file.txt"),
        new Date(1000),
        new Date(1000)
      );
      fs.utimesSync(
        path.join(root, "z-file.txt"),
        new Date(2000),
        new Date(2000)
      );

      const svc = new HostedWorkspaceViewerService(root);
      const expected = new Map([
        [
          `${WORKSPACE_ENTRY_SORT_KEYS.NAME}:${WORKSPACE_ENTRY_SORT_DIRECTIONS.ASCENDING}`,
          ["a-directory", "z-directory", "a-file.txt", "z-file.txt"],
        ],
        [
          `${WORKSPACE_ENTRY_SORT_KEYS.NAME}:${WORKSPACE_ENTRY_SORT_DIRECTIONS.DESCENDING}`,
          ["z-directory", "a-directory", "z-file.txt", "a-file.txt"],
        ],
        [
          `${WORKSPACE_ENTRY_SORT_KEYS.MODIFIED_AT}:${WORKSPACE_ENTRY_SORT_DIRECTIONS.DESCENDING}`,
          ["z-directory", "a-directory", "z-file.txt", "a-file.txt"],
        ],
        [
          `${WORKSPACE_ENTRY_SORT_KEYS.MODIFIED_AT}:${WORKSPACE_ENTRY_SORT_DIRECTIONS.ASCENDING}`,
          ["a-directory", "z-directory", "a-file.txt", "z-file.txt"],
        ],
      ]);
      for (const [key, names] of expected) {
        const [sortKey, direction] = key.split(":") as [
          (typeof WORKSPACE_ENTRY_SORT_KEYS)[keyof typeof WORKSPACE_ENTRY_SORT_KEYS],
          (typeof WORKSPACE_ENTRY_SORT_DIRECTIONS)[keyof typeof WORKSPACE_ENTRY_SORT_DIRECTIONS],
        ];
        const first = await svc.listDirectory({
          path: "",
          pageSize: 1,
          includeGitIgnored: true,
          sort: { key: sortKey, direction },
        });
        const all = [...first.entries];
        for (
          let offset = first.pageSize;
          offset < first.totalEntries;
          offset++
        ) {
          all.push(
            ...(await svc.listDirectory({ listingId: first.listingId, offset }))
              .entries
          );
        }
        assert.deepStrictEqual(
          all.map((entry) => entry.name),
          names
        );
      }
    });

    test("returns metadata for virtual roots using their backing paths", async () => {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      fs.utimesSync(primary, new Date(1000), new Date(1000));
      fs.utimesSync(secondary, new Date(2000), new Date(2000));
      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "display-primary", fsPath: primary },
        { name: "display-secondary", fsPath: secondary },
      ]);

      const result = await svc.listDirectory({
        path: "",
        pageSize: 2,
        includeGitIgnored: true,
        sort: {
          key: WORKSPACE_ENTRY_SORT_KEYS.MODIFIED_AT,
          direction: WORKSPACE_ENTRY_SORT_DIRECTIONS.ASCENDING,
        },
      });

      assert.deepStrictEqual(
        result.entries.map((entry) => entry.name),
        ["display-primary", "display-secondary"]
      );
      assert.ok(
        result.entries.every((entry) => entry.modifiedAt !== undefined)
      );
      assert.ok(result.entries.every((entry) => entry.size === undefined));
    });

    test("caches failed metadata and does not retry it for ranges", async () => {
      const root = createWorkspace();
      const file = path.join(root, "file.txt");
      fs.writeFileSync(file, "content");
      const originalStat = fs.promises.stat;
      let attempts = 0;
      fs.promises.stat = (async (...args: Parameters<typeof originalStat>) => {
        if (args[0] === file) {
          attempts++;
          throw new Error("stat failed");
        }
        return originalStat(...args);
      }) as typeof originalStat;
      try {
        const svc = new HostedWorkspaceViewerService(root);
        const first = await svc.listDirectory({
          path: "",
          pageSize: 1,
          includeGitIgnored: true,
        });
        assert.strictEqual(first.entries[0]?.modifiedAt, undefined);
        const repeated = await svc.listDirectory({
          listingId: first.listingId,
          offset: 0,
        });
        assert.strictEqual(repeated.entries[0]?.size, undefined);
        assert.strictEqual(attempts, 1);
      } finally {
        fs.promises.stat = originalStat;
      }
    });

    test("returns empty entries for path traversal attempt", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      await assert.rejects(
        svc.listDirectory({ path: "../escape", includeGitIgnored: true })
      );
    });

    test("returns parentPath for a subdirectory", async () => {
      const root = createWorkspace();
      fs.mkdirSync(path.join(root, "subdir"));

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "subdir",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.parentPath, "");
    });

    test("rootLabel matches workspace directory name", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.rootLabel, path.basename(root));
    });

    test("isGitRepo is false outside a git repository", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.isGitRepo, false);
    });

    test("marks gitignored files and directories when in a git repository", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(
        path.join(root, ".gitignore"),
        "ignored.txt\nignored_dir/\n"
      );
      commitFile(root, "tracked.txt", "hello\n", "initial");
      fs.writeFileSync(path.join(root, "ignored.txt"), "secret\n");
      fs.mkdirSync(path.join(root, "ignored_dir"));
      fs.writeFileSync(path.join(root, "ignored_dir", "inner.txt"), "secret\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.isGitRepo, true);
      const byName = new Map(result.entries.map((e) => [e.name, e]));
      assert.strictEqual(byName.get("tracked.txt")?.gitIgnored, false);
      assert.strictEqual(byName.get("ignored.txt")?.gitIgnored, true);
      assert.strictEqual(byName.get("ignored_dir")?.gitIgnored, true);
      assert.strictEqual(byName.get(".git")?.gitIgnored, true);
    });

    test("marks children of a wholly ignored directory as gitignored", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      fs.writeFileSync(path.join(root, ".gitignore"), "ignored_dir/\n");
      fs.mkdirSync(path.join(root, "ignored_dir", "nested"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(root, "ignored_dir", "visible-looking.txt"),
        "x"
      );
      fs.writeFileSync(
        path.join(root, "ignored_dir", "nested", "child.txt"),
        "x"
      );

      const result = await new HostedWorkspaceViewerService(root).listDirectory(
        {
          path: "ignored_dir",
          includeGitIgnored: true,
        }
      );

      assert.ok(result.entries.length > 0);
      assert.ok(result.entries.every((entry) => entry.gitIgnored));
    });

    test("makes every entry beyond the old 1,000-entry cutoff reachable", async () => {
      const root = createWorkspace();
      for (let index = 0; index < 1_005; index++) {
        fs.writeFileSync(
          path.join(root, `file-${String(index).padStart(4, "0")}.txt`),
          "x"
        );
      }
      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.listDirectory({
        path: "",
        pageSize: 100,
        includeGitIgnored: true,
      });
      const entries = [...first.entries];
      for (
        let offset = first.pageSize;
        offset < first.totalEntries;
        offset += first.pageSize
      ) {
        const page = await svc.listDirectory({
          listingId: first.listingId,
          offset,
        });
        entries.push(...page.entries);
      }
      assert.strictEqual(first.totalEntries, 1_005);
      assert.strictEqual(entries.length, 1_005);
      assert.strictEqual(
        new Set(entries.map((entry) => entry.path)).size,
        1_005
      );
      assert.strictEqual(entries.at(-1)?.name, "file-1004.txt");
    });

    test("uses the specified 250-entry default page size", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.pageSize, 250);
    });

    test("keeps directories before files across page boundaries", async () => {
      const root = createWorkspace();
      fs.mkdirSync(path.join(root, "z-directory"));
      fs.mkdirSync(path.join(root, "a-directory"));
      for (let index = 0; index < 101; index++) {
        fs.writeFileSync(
          path.join(root, `file-${String(index).padStart(3, "0")}.txt`),
          "x"
        );
      }
      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: true,
      });
      const all = [first.entries[0]];
      for (let offset = 1; offset < first.totalEntries; offset++) {
        all.push(
          ...(await svc.listDirectory({ listingId: first.listingId, offset }))
            .entries
        );
      }
      assert.deepStrictEqual(
        all.slice(0, 2).map((entry) => entry.name),
        ["a-directory", "z-directory"]
      );
      assert.ok(
        all
          .slice(0, 2)
          .every((entry) => entry.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY)
      );
      assert.ok(
        all.slice(2).every((entry) => entry.kind === WORKSPACE_ENTRY_KINDS.FILE)
      );
    });

    test("anchors an initial page to an immediate child", async () => {
      const root = createWorkspace();
      for (let index = 0; index < 30; index++) {
        fs.writeFileSync(
          path.join(root, `file-${String(index).padStart(2, "0")}.txt`),
          "x"
        );
      }
      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.listDirectory({
        path: "",
        pageSize: 10,
        includeGitIgnored: true,
        anchorPath: "file-23.txt",
      });
      assert.strictEqual(result.offset, 20);
      assert.strictEqual(result.entries[0]?.name, "file-20.txt");
      assert.ok(result.entries.some((entry) => entry.name === "file-23.txt"));
    });

    test("filters ignored entries before counting and paging", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      fs.writeFileSync(path.join(root, ".gitignore"), "ignored-*.txt\n");
      for (const name of ["ignored-a.txt", "ignored-b.txt", "visible.txt"]) {
        fs.writeFileSync(path.join(root, name), "x");
      }
      const svc = new HostedWorkspaceViewerService(root);
      const hidden = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: false,
      });
      const shown = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: true,
      });
      assert.strictEqual(hidden.totalEntries, 2);
      assert.deepStrictEqual(
        hidden.entries.map((entry) => entry.name),
        [".gitignore"]
      );
      const hiddenSecondPage = await svc.listDirectory({
        listingId: hidden.listingId,
        offset: 1,
      });
      assert.deepStrictEqual(
        hiddenSecondPage.entries.map((entry) => entry.name),
        ["visible.txt"]
      );
      assert.strictEqual(shown.totalEntries, 5);
    });

    test("keeps a snapshot stable while a refreshed listing sees mutations", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "a.txt"), "a");
      const svc = new HostedWorkspaceViewerService(root);
      const snapshot = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: true,
      });
      fs.writeFileSync(path.join(root, "b.txt"), "b");
      fs.rmSync(path.join(root, "a.txt"));
      const oldPage = await svc.listDirectory({
        listingId: snapshot.listingId,
        offset: 0,
      });
      const refreshed = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: true,
      });
      assert.deepStrictEqual(
        oldPage.entries.map((entry) => entry.name),
        ["a.txt"]
      );
      assert.deepStrictEqual(
        refreshed.entries.map((entry) => entry.name),
        ["b.txt"]
      );
    });

    test("clamps page size and rejects malformed or expired ranges", async () => {
      const root = createWorkspace();
      for (let index = 0; index < 3; index++) {
        fs.writeFileSync(path.join(root, `file-${index}.txt`), "x");
      }
      const svc = new HostedWorkspaceViewerService(root);
      const listing = await svc.listDirectory({
        path: "",
        pageSize: 999,
        includeGitIgnored: true,
      });
      assert.strictEqual(listing.pageSize, 500);
      await assert.rejects(
        svc.listDirectory({ listingId: listing.listingId, offset: 1 }),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
      await assert.rejects(
        svc.listDirectory({
          listingId: "00000000-0000-4000-8000-000000000099",
          offset: 0,
        }),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );
      await assert.rejects(
        svc.listDirectory({ listingId: "not-an-id", offset: 0 }),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
    });

    test("bounds file stat concurrency to the named worker limit", async () => {
      const root = createWorkspace();
      for (let index = 0; index < 40; index++) {
        fs.writeFileSync(path.join(root, `file-${index}.txt`), "x");
      }
      const originalStat = fs.promises.stat;
      let active = 0;
      let maximum = 0;
      // `fs.promises.stat` is process-global, so this patch also sees stats
      // issued by anything else alive in the extension host. Counting those
      // made the ceiling assertion fail intermittently under a full-suite run
      // (observed 11 against a limit of 8) while passing in isolation. Only
      // this workspace's own stats say anything about the service's limiter.
      const countsTowardLimit = (target: unknown): boolean =>
        typeof target === "string" && target.startsWith(root);
      fs.promises.stat = (async (...args: Parameters<typeof originalStat>) => {
        const counted = countsTowardLimit(args[0]);
        if (counted) {
          active++;
          maximum = Math.max(maximum, active);
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
        try {
          return await originalStat(...args);
        } finally {
          if (counted) active--;
        }
      }) as typeof originalStat;
      try {
        const svc = new HostedWorkspaceViewerService(root);
        await svc.listDirectory({
          path: "",
          pageSize: 40,
          includeGitIgnored: true,
        });
        assert.ok(maximum <= 8, `stat concurrency was ${maximum}`);
      } finally {
        fs.promises.stat = originalStat;
      }
    });

    test("uses the same page contract for multi-root virtual listings", async () => {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "primary", fsPath: primary },
        { name: "secondary", fsPath: secondary },
      ]);
      const first = await svc.listDirectory({
        path: "",
        pageSize: 1,
        includeGitIgnored: true,
      });
      const second = await svc.listDirectory({
        listingId: first.listingId,
        offset: 1,
      });
      assert.strictEqual(first.isRootsList, true);
      assert.strictEqual(first.totalEntries, 2);
      assert.strictEqual(second.entries[0]?.path, "secondary");
    });
  });

  // ── getFileHistory ────────────────────────────────────────────────────────

  suite("getFileHistory", () => {
    test("freezes file history at the initial HEAD", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "First history commit");
      commitFile(root, "history.txt", "two\n", "Second history commit");
      commitFile(root, "history.txt", "three\n", "Third history commit");

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getFileHistory("history.txt", 0, 2);
      assert.deepStrictEqual(
        first.entries.map((entry) => entry.subject),
        ["Third history commit", "Second history commit"]
      );

      commitFile(root, "history.txt", "four\n", "Commit after opening history");
      const continuation = await svc.getFileHistory(
        "history.txt",
        2,
        undefined,
        first.historyId
      );
      assert.strictEqual(continuation.totalEntries, 3);
      assert.deepStrictEqual(
        continuation.entries.map((entry) => entry.subject),
        ["First history commit"]
      );

      const refreshed = await svc.getFileHistory("history.txt", 0, 10);
      assert.strictEqual(refreshed.totalEntries, 4);
      assert.notStrictEqual(refreshed.historyId, first.historyId);
    });

    test("ends file history at a root commit", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "Root history commit");

      const page = await new HostedWorkspaceViewerService(root).getFileHistory(
        "history.txt",
        0,
        1
      );
      assert.deepStrictEqual(
        page.entries.map((entry) => entry.subject),
        ["Root history commit"]
      );
      assert.strictEqual(page.hasMore, false);
      assert.strictEqual(page.nextCursor, undefined);
    });

    test("follows a rename across a bounded page boundary", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "old-name.txt", "one\n", "Before rename");
      runGit(root, "mv", "old-name.txt", "new-name.txt");
      runGit(root, "commit", "-m", "Rename file");
      commitFile(root, "new-name.txt", "three\n", "After rename");

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getFileHistory("new-name.txt", 0, 1);
      const second = await svc.getFileHistory(
        "new-name.txt",
        1,
        undefined,
        first.historyId,
        undefined,
        undefined,
        first.nextCursor
      );

      assert.deepStrictEqual(
        first.entries.map((entry) => entry.subject),
        ["After rename"]
      );
      assert.match(first.nextCursor ?? "", /^[0-9a-f-]{36}$/i);
      assert.ok(!first.nextCursor?.includes("new-name.txt"));
      assert.deepStrictEqual(
        second.entries.map((entry) => entry.subject),
        ["Rename file"]
      );
      assert.strictEqual(second.entries[0]?.oldPath, "old-name.txt");
      assert.strictEqual(second.hasMore, true);
      assert.ok(second.nextCursor);
      const third = await svc.getFileHistory(
        "new-name.txt",
        2,
        undefined,
        first.historyId,
        undefined,
        undefined,
        second.nextCursor
      );
      assert.deepStrictEqual(
        third.entries.map((entry) => entry.subject),
        ["Before rename"]
      );
      assert.strictEqual(third.entries[0]?.path, "old-name.txt");
      assert.strictEqual(third.hasMore, false);
    });

    test("pages interleaved merged-branch commits exactly in Git order", async () => {
      const root = createWorkspace();
      runGit(root, "init", "-b", "main");
      configureGitIdentity(root);
      const baseContent = [
        "base",
        "",
        "main-slot",
        "",
        "side-slot",
        "",
        "main-slot-2",
        "",
        "side-slot-2",
        "",
      ].join("\n");
      commitFileAt(
        root,
        "history.txt",
        baseContent,
        "Base",
        "2020-01-01T00:00:00Z"
      );
      runGit(root, "branch", "side");
      runGit(root, "checkout", "side");
      commitFileAt(
        root,
        "history.txt",
        baseContent.replace("side-slot", "side change"),
        "Side 1",
        "2020-01-03T00:00:00Z"
      );
      runGit(root, "checkout", "main");
      commitFileAt(
        root,
        "history.txt",
        baseContent.replace("main-slot", "main change"),
        "Main 1",
        "2020-01-02T00:00:00Z"
      );
      commitFileAt(
        root,
        "history.txt",
        fs
          .readFileSync(path.join(root, "history.txt"), "utf8")
          .replace("main-slot-2", "main change 2"),
        "Main 2",
        "2020-01-04T00:00:00Z"
      );
      runGit(root, "checkout", "side");
      commitFileAt(
        root,
        "history.txt",
        fs
          .readFileSync(path.join(root, "history.txt"), "utf8")
          .replace("side-slot-2", "side change 2"),
        "Side 2",
        "2020-01-05T00:00:00Z"
      );
      runGit(root, "checkout", "main");
      runGit(root, "merge", "--no-ff", "side", "-m", "Merge side");
      for (let index = 0; index < 10; index++) {
        commitFileAt(
          root,
          "other.txt",
          `unrelated-${index}\n`,
          `Unrelated ${index}`,
          `2020-01-${String(7 + index).padStart(2, "0")}T00:00:00Z`
        );
      }

      const expected = runGit(
        root,
        "log",
        "--follow",
        "--format=%H",
        "--",
        "history.txt"
      )
        .split("\n")
        .filter(Boolean);
      const svc = new HostedWorkspaceViewerService(root);
      const actual: string[] = [];
      let page = await svc.getFileHistory("history.txt", 0, 1);
      actual.push(...page.entries.map((entry) => entry.hash));
      while (page.hasMore) {
        page = await svc.getFileHistory(
          "history.txt",
          actual.length,
          undefined,
          page.historyId,
          undefined,
          undefined,
          page.nextCursor
        );
        actual.push(...page.entries.map((entry) => entry.hash));
      }

      assert.deepStrictEqual(actual, expected);
      assert.strictEqual(new Set(actual).size, actual.length);
    });

    test("keeps one Git walk while paging a long linear history", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      for (let index = 0; index < 12; index++) {
        commitFile(root, "history.txt", `${index}\n`, `History ${index}`);
      }
      const logCommands: string[][] = [];
      const restoreObserver = setGitCommandObserverForTests((_file, args) => {
        if (args.includes("log") && args.includes("--follow"))
          logCommands.push([...args]);
      });
      try {
        const svc = new HostedWorkspaceViewerService(root);
        const subjects: string[] = [];
        let page = await svc.getFileHistory("history.txt", 0, 2);
        subjects.push(...page.entries.map((entry) => entry.subject));
        while (page.hasMore) {
          page = await svc.getFileHistory(
            "history.txt",
            subjects.length,
            undefined,
            page.historyId,
            undefined,
            undefined,
            page.nextCursor
          );
          subjects.push(...page.entries.map((entry) => entry.subject));
        }
        assert.strictEqual(subjects.length, 12);
        assert.strictEqual(logCommands.length, 1);
      } finally {
        restoreObserver();
      }
    });

    test("rejects a cursor issued for a different history snapshot", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "First");
      commitFile(root, "history.txt", "two\n", "Second");
      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getFileHistory("history.txt", 0, 1);
      const other = await svc.getFileHistory("history.txt", 0, 1);
      assert.ok(first.nextCursor);
      assert.ok(other.nextCursor);
      await assert.rejects(
        svc.getFileHistory(
          "history.txt",
          1,
          undefined,
          other.historyId,
          undefined,
          undefined,
          first.nextCursor
        ),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
    });

    test("continues trusted-root filtering across several raw batches", async () => {
      const repo = createWorkspace();
      const trustedRoot = path.join(repo, "trusted");
      fs.mkdirSync(trustedRoot);
      runGit(repo, "init");
      configureGitIdentity(repo);
      commitFile(repo, "trusted/history.txt", "current\n", "Current history");
      const hashes = ["1", "2", "3", "4", "5", "6"].map((digit) =>
        digit.repeat(40)
      );
      const rows = [
        [hashes[0], hashes[1], "Outside one", "outside.txt"],
        [hashes[1], hashes[2], "Outside two", "outside.txt"],
        [hashes[2], hashes[3], "Outside three", "outside.txt"],
        [hashes[3], hashes[4], "Outside four", "outside.txt"],
        [hashes[4], hashes[5], "Trusted history", "trusted/history.txt"],
        [hashes[5], "", "Trusted older", "trusted/history.txt"],
      ];
      let spawnCount = 0;
      const restoreSpawn = setFileHistorySpawnForTests(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        spawnCount++;
        const output = rows
          .map(
            ([hash, parent, subject, filePath]) =>
              `\0${hash}\0${hash.slice(0, 7)}\0${subject}\0ctrlyoke Test\0today\0${parent}\0\0\0M\0${filePath}\0`
          )
          .join("");
        setImmediate(() => {
          child.stdout.write(output);
          child.emit("close", 0);
        });
        return child as never;
      });
      try {
        const page = await new HostedWorkspaceViewerService(
          trustedRoot
        ).getFileHistory("history.txt", 0, 1);
        assert.deepStrictEqual(
          page.entries.map((entry) => entry.subject),
          ["Trusted history"]
        );
        assert.strictEqual(page.hasMore, true);
        assert.ok(page.nextCursor);
        assert.strictEqual(spawnCount, 1);
      } finally {
        restoreSpawn();
      }
    });

    test("retries a timed-out page instead of serving it from cache", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "Initial");
      const row = (hash: string, parent: string, subject: string) =>
        `\0${hash}\0${hash.slice(0, 7)}\0${subject}\0ctrlyoke Test\0today\0${parent}\0\0\0M\0history.txt\0`;
      const output =
        row("a".repeat(40), "b".repeat(40), "History 0") +
        row("b".repeat(40), "", "History 1");
      let spawnCount = 0;
      const restoreSpawn = setFileHistorySpawnForTests(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        spawnCount++;
        const emit = () => {
          child.stdout.write(output);
          child.emit("close", 0);
        };
        if (spawnCount === 1) setTimeout(emit, 100);
        else setImmediate(emit);
        return child as never;
      });
      try {
        const svc = new ShortDeadlineWorkspaceViewerService(root);
        await assert.rejects(
          svc.getFileHistory("history.txt", 0, 1),
          /timed out/
        );
        const retry = await svc.getFileHistory("history.txt", 0, 1);
        assert.deepStrictEqual(
          retry.entries.map((entry) => entry.subject),
          ["History 0"]
        );
        assert.strictEqual(spawnCount, 2);
      } finally {
        restoreSpawn();
      }
    });

    test("returns timed-out rows as a partial page and continues without gaps", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "Initial");
      const row = (hash: string, parent: string, subject: string) =>
        `\0${hash}\0${hash.slice(0, 7)}\0${subject}\0ctrlyoke Test\0today\0${parent}\0\0\0M\0history.txt\0`;
      let spawnCount = 0;
      let walkChild:
        | (EventEmitter & {
            stdout: PassThrough;
            stderr: PassThrough;
            kill: () => boolean;
          })
        | undefined;
      const restoreSpawn = setFileHistorySpawnForTests(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        spawnCount++;
        walkChild = child;
        setImmediate(() =>
          child.stdout.write(row("a".repeat(40), "b".repeat(40), "History 0"))
        );
        return child as never;
      });
      try {
        const svc = new ShortDeadlineWorkspaceViewerService(root);
        const first = await svc.getFileHistory("history.txt", 0, 1);
        assert.deepStrictEqual(
          first.entries.map((entry) => entry.subject),
          ["History 0"]
        );
        assert.strictEqual(first.hasMore, true);
        assert.ok(first.nextCursor);
        walkChild?.stdout.write(row("b".repeat(40), "", "History 1"));
        setImmediate(() => walkChild?.emit("close", 0));

        const continued = await svc.getFileHistory(
          "history.txt",
          1,
          undefined,
          first.historyId,
          undefined,
          undefined,
          first.nextCursor
        );
        assert.deepStrictEqual(
          continued.entries.map((entry) => entry.subject),
          ["History 1"]
        );
        assert.strictEqual(continued.hasMore, false);
        assert.strictEqual(spawnCount, 1);
      } finally {
        restoreSpawn();
      }
    });

    test("disposes and drops a first-page snapshot when it times out without rows", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "Initial");
      let spawnCount = 0;
      let firstChild:
        | (EventEmitter & {
            stdout: PassThrough;
            stderr: PassThrough;
            kill: () => boolean;
          })
        | undefined;
      const restoreSpawn = setFileHistorySpawnForTests(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        if (++spawnCount === 1) {
          firstChild = child;
        } else {
          setImmediate(() => {
            child.stdout.write(
              `\0${"a".repeat(40)}\0aaaaaaa\0Retry history\0ctrlyoke Test\0today\0\0\0\0M\0history.txt\0`
            );
            child.emit("close", 0);
          });
        }
        return child as never;
      });
      try {
        const svc = new ShortDeadlineWorkspaceViewerService(root);
        await assert.rejects(
          svc.getFileHistory("history.txt", 0, 1),
          /timed out/
        );
        assert.strictEqual(firstChild?.stdout.destroyed, true);
        assert.strictEqual(firstChild?.stderr.destroyed, true);
        const retry = await svc.getFileHistory("history.txt", 0, 1);
        assert.deepStrictEqual(
          retry.entries.map((entry) => entry.subject),
          ["Retry history"]
        );
        assert.strictEqual(spawnCount, 2);
      } finally {
        restoreSpawn();
      }
    });

    test("preserves Git failures instead of reporting them as page deadlines", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "History entry");
      const restoreSpawn = setFileHistorySpawnForTests(() => {
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: () => boolean;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        setImmediate(() => {
          child.stderr.write("fatal: synthetic Git failure");
          child.emit("close", 2);
        });
        return child as never;
      });
      try {
        await assert.rejects(
          new HostedWorkspaceViewerService(root).getFileHistory("history.txt"),
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes("synthetic Git failure") &&
            !error.message.includes("timed out")
        );
      } finally {
        restoreSpawn();
      }
    });

    test("scopes a multi-repo path through its owning repository", async () => {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        configureGitIdentity(root);
      }
      commitFile(secondary, "history.txt", "secondary\n", "Secondary history");

      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "primary", fsPath: primary },
        { name: "secondary", fsPath: secondary },
      ]);
      const result = await svc.getFileHistory("secondary/history.txt", 0, 2);

      assert.strictEqual(result.totalEntries, 1);
      assert.strictEqual(result.entries[0]?.subject, "Secondary history");
      assert.strictEqual(result.entries[0]?.path, "secondary/history.txt");
    });

    test("rejects invalid paths, history ids, and page ranges", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "History commit");
      const svc = new HostedWorkspaceViewerService(root);
      const page = await svc.getFileHistory("history.txt", 0, 2);

      await assert.rejects(
        svc.getFileHistory("../outside.txt"),
        (error: unknown) =>
          error instanceof Error && error.message === "Path not allowed"
      );
      await assert.rejects(
        svc.getFileHistory("history.txt", -1, undefined, page.historyId),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
      await assert.rejects(
        svc.getFileHistory(
          "history.txt",
          0,
          undefined,
          "00000000-0000-4000-8000-000000000099"
        ),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );
    });
  });

  // ── getFileHistoryDiff ────────────────────────────────────────────────────

  suite("getFileHistoryDiff", () => {
    test("returns before and after text for a normal file change", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "before\n", "Initial file");
      fs.writeFileSync(path.join(root, "history.txt"), "after\n");
      runGit(root, "add", "history.txt");
      runGit(root, "commit", "-m", "Update file");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("history.txt", commit);

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.TEXT) return;
      assert.strictEqual(result.subject, "Update file");
      assert.strictEqual(result.oldContent, "before\n");
      assert.strictEqual(result.newContent, "after\n");
      assert.strictEqual(result.path, "history.txt");
      assert.strictEqual(result.oldPath, "history.txt");
    });

    test("uses the parent path on the old side of a rename", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "old-name.txt", "same content\n", "Initial name");
      runGit(root, "mv", "old-name.txt", "new-name.txt");
      runGit(root, "commit", "-m", "Rename file");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("new-name.txt", commit);

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.TEXT) return;
      assert.strictEqual(result.path, "new-name.txt");
      assert.strictEqual(result.oldPath, "old-name.txt");
      assert.strictEqual(result.oldContent, "same content\n");
      assert.strictEqual(result.newContent, "same content\n");
    });

    test("uses Git's implicit empty tree for a root commit", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "root.txt", "root content\n", "Root commit");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("root.txt", commit);

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.TEXT) return;
      assert.strictEqual(result.oldContent, "");
      assert.strictEqual(result.newContent, "root content\n");
    });

    test("returns resolved media sides for an image-file commit", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      const oldBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]);
      const newBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff]);
      fs.writeFileSync(path.join(root, "history.png"), oldBytes);
      runGit(root, "add", "history.png");
      runGit(root, "commit", "-m", "Initial image");
      fs.writeFileSync(path.join(root, "history.png"), newBytes);
      runGit(root, "add", "history.png");
      runGit(root, "commit", "-m", "Update image");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("history.png", commit);

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.deepStrictEqual(result.media.old, {
        path: "history.png",
        ref: runGit(root, "rev-parse", "HEAD^"),
      });
      assert.deepStrictEqual(result.media.new, {
        path: "history.png",
        ref: commit,
      });
    });

    test("uses the first-parent path for a renamed media file in history detail", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "before.png", "same-image-bytes", "Initial image");
      const parent = runGit(root, "rev-parse", "HEAD");
      runGit(root, "mv", "before.png", "after.png");
      runGit(root, "commit", "-m", "Rename image");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("after.png", commit);
      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.deepStrictEqual(result.media.old, {
        path: "before.png",
        ref: parent,
      });
      assert.deepStrictEqual(result.media.new, {
        path: "after.png",
        ref: commit,
      });
    });

    test("returns a binary payload for a non-image binary commit", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, "history.bin"), Buffer.from([0, 1]));
      runGit(root, "add", "history.bin");
      runGit(root, "commit", "-m", "Initial binary");
      fs.writeFileSync(path.join(root, "history.bin"), Buffer.from([0, 2]));
      runGit(root, "add", "history.bin");
      runGit(root, "commit", "-m", "Update binary");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getFileHistoryDiff("history.bin", commit);

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.BINARY);
    });
  });

  // ── readFile ───────────────────────────────────────────────────────────────

  suite("readFile", () => {
    test("returns file content for a valid path", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "sample.txt"), "hello world");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("sample.txt");

      assert.strictEqual(result.readOnly, undefined);
      assert.strictEqual(result.content, "hello world");
      assert.strictEqual(result.name, "sample.txt");
      assert.strictEqual(
        result.modifiedAt,
        fs.statSync(path.join(root, "sample.txt")).mtimeMs
      );
    });

    test("returns readOnly for path traversal attempt", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      const result = await svc.readFile("../escape");

      assert.strictEqual(result.readOnly, true);
      assert.ok(result.reason, "should include a reason string");
    });

    test("returns readOnly for absolute path outside workspace", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      // Use an absolute path to a system directory
      const outsidePath = os.homedir();
      const result = await svc.readFile(outsidePath);

      assert.strictEqual(result.readOnly, true);
    });

    test("returns readOnly for file not found", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      const result = await svc.readFile("nonexistent.txt");

      assert.strictEqual(result.readOnly, true);
      assert.ok(result.reason, "should include a reason string");
    });

    test("detects CRLF line endings", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "crlf.txt"), "line1\r\nline2\r\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("crlf.txt");

      assert.strictEqual(result.readOnly, undefined);
      assert.strictEqual(result.eol, "crlf");
    });

    test("detects LF line endings", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "lf.txt"), "line1\nline2\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("lf.txt");

      assert.strictEqual(result.readOnly, undefined);
      assert.strictEqual(result.eol, "lf");
    });

    test("returns readOnly for binary file", async () => {
      const root = createWorkspace();
      // Write a buffer with a null byte (binary indicator)
      const buf = Buffer.alloc(16);
      buf[4] = 0; // null byte signals binary
      fs.writeFileSync(path.join(root, "binary.bin"), buf);

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("binary.bin");

      assert.strictEqual(result.readOnly, true);
      assert.strictEqual(result.reason, "Binary file");
    });

    test("returns a media descriptor for a known image type instead of rejecting it", async () => {
      const root = createWorkspace();
      // PNG magic bytes; readFile doesn't validate the format, only base64-encodes.
      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      fs.writeFileSync(path.join(root, "pic.png"), pngBytes);

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("pic.png");

      assert.strictEqual(result.readOnly, true);
      assert.strictEqual(result.content, "");
      assert.deepStrictEqual(result.media, {
        kind: "image",
        mimeType: "image/png",
      });
    });

    test("returns descriptors for video, audio, and PDF without reading bytes into the response", async () => {
      const root = createWorkspace();
      const fixtures = [
        ["clip.mp4", "video", "video/mp4"],
        ["track.mp3", "audio", "audio/mpeg"],
        ["paper.pdf", "pdf", "application/pdf"],
      ] as const;
      for (const [name, kind, mimeType] of fixtures) {
        fs.writeFileSync(path.join(root, name), Buffer.from([0, 1, 2, 3]));
        const result = await new HostedWorkspaceViewerService(root).readFile(
          name
        );
        assert.deepStrictEqual(result.media, { kind, mimeType });
        assert.strictEqual(result.content, "");
        assert.strictEqual(result.readOnly, true);
      }
    });

    test("allows images above the text cap and rejects media above the media cap", async () => {
      const root = createWorkspace();
      const imagePath = path.join(root, "large.png");
      fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.truncateSync(imagePath, 2 * 1024 * 1024 + 1);
      const service = new HostedWorkspaceViewerService(root);
      const image = await service.readFile("large.png");
      assert.strictEqual(image.media?.kind, "image");
      assert.strictEqual(image.reason, undefined);

      fs.truncateSync(imagePath, MAX_MEDIA_FILE_SIZE + 1);
      const tooLarge = await service.readFile("large.png");
      assert.strictEqual(tooLarge.reason, "File too large");
    });

    test("maps TypeScript extension to language ID", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "index.ts"), "export const x = 1;");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.readFile("index.ts");

      assert.strictEqual(result.language, "typescript");
    });
  });

  // ── searchWorkspace ──────────────────────────────────────────────────────

  suite("discardFile", () => {
    test("discards only a bracketed literal path", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "app"));
      for (const name of ["[id].tsx", "i.tsx", "d.tsx"]) {
        commitFile(root, `app/${name}`, "original\n", `Add ${name}`);
        fs.writeFileSync(path.join(root, "app", name), "edited\n");
      }
      const service = new HostedWorkspaceViewerService(root);

      await service.discardFile("app/[id].tsx");

      assert.strictEqual(
        fs.readFileSync(path.join(root, "app/[id].tsx"), "utf8"),
        "original\n"
      );
      assert.strictEqual(
        fs.readFileSync(path.join(root, "app/i.tsx"), "utf8"),
        "edited\n"
      );
      assert.strictEqual(
        fs.readFileSync(path.join(root, "app/d.tsx"), "utf8"),
        "edited\n"
      );
      service.dispose();
    });

    for (const multiRoot of [false, true]) {
      test(`refuses to discard an untracked workspace root (${multiRoot ? "multi-root" : "single-root"})`, async () => {
        const repository = createWorkspace();
        runGit(repository, "init");
        configureGitIdentity(repository);
        commitFile(repository, "tracked.txt", "tracked\n", "initial");

        const root = path.join(repository, "sub");
        fs.mkdirSync(root);
        const preciousFile = path.join(root, "precious.txt");
        fs.writeFileSync(preciousFile, "keep me\n");
        const viewerRoots = multiRoot
          ? [
              { name: "sub-root", fsPath: root },
              { name: "other-root", fsPath: createWorkspace() },
            ]
          : [];
        const service = new HostedWorkspaceViewerService(root, viewerRoots);

        await assert.rejects(
          service.discardFile(multiRoot ? "sub-root" : ""),
          /Path not allowed/
        );
        assert.strictEqual(fs.readFileSync(preciousFile, "utf8"), "keep me\n");
      });
    }
  });

  suite("literal pathspec SCM actions", () => {
    test("refuses to stage the repository root without staging files", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "tracked.txt", "original\n", "initial");
      fs.writeFileSync(path.join(root, "tracked.txt"), "edited\n");
      fs.writeFileSync(path.join(root, "new.txt"), "new\n");
      const service = new HostedWorkspaceViewerService(root);

      await assert.rejects(service.stageFile(""), /Path not allowed/);
      await assert.rejects(service.stageFile("."), /Path not allowed/);
      await assert.rejects(service.unstageFile(""), /Path not allowed/);
      await assert.rejects(service.unstageFile("."), /Path not allowed/);
      assert.strictEqual(runGit(root, "diff", "--cached", "--name-only"), "");
      service.dispose();
    });

    test("stageFile stages only a bracketed literal path", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "app"));
      for (const name of ["[id].tsx", "i.tsx", "d.tsx"]) {
        commitFile(root, `app/${name}`, "original\n", `Add ${name}`);
        fs.writeFileSync(path.join(root, "app", name), "edited\n");
      }
      const service = new HostedWorkspaceViewerService(root);
      await service.stageFile("app/[id].tsx");
      assert.deepStrictEqual(
        runGit(root, "diff", "--cached", "--name-only").split(/\r?\n/),
        ["app/[id].tsx"]
      );
      service.dispose();
    });

    test("unstageFile unstages only a bracketed literal path", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "app"));
      for (const name of ["[id].tsx", "i.tsx", "d.tsx"]) {
        commitFile(root, `app/${name}`, "original\n", `Add ${name}`);
        fs.writeFileSync(path.join(root, "app", name), "edited\n");
      }
      runGit(root, "add", "-A");
      const service = new HostedWorkspaceViewerService(root);
      await service.unstageFile("app/[id].tsx");
      assert.deepStrictEqual(
        runGit(root, "diff", "--cached", "--name-only").split(/\r?\n/),
        ["app/d.tsx", "app/i.tsx"]
      );
      service.dispose();
    });
  });

  suite("searchWorkspace", () => {
    test("searches an ignored workspace inside its parent repository", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      const workspace = path.join(root, "ignored");
      fs.mkdirSync(workspace);
      fs.writeFileSync(path.join(root, ".gitignore"), "ignored/\n");
      fs.writeFileSync(
        path.join(workspace, "needle.txt"),
        "ignoredrootneedle\n"
      );
      const results = await new HostedWorkspaceViewerService(
        workspace
      ).searchWorkspace({
        query: "ignoredrootneedle",
        scope: "content",
      });
      assert.deepStrictEqual(
        results.results.map((result) => result.path),
        ["needle.txt"]
      );
    });

    test("searches nested repositories and never returns their directories as files", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      const inner = path.join(root, "inner");
      fs.mkdirSync(inner);
      runGit(inner, "init");
      configureGitIdentity(inner);
      commitFile(inner, "b.txt", "nestedneedle in nested repo\n", "nested");

      const submoduleSource = createWorkspace();
      runGit(submoduleSource, "init");
      configureGitIdentity(submoduleSource);
      commitFile(
        submoduleSource,
        "c.txt",
        "nestedneedle in submodule\n",
        "submodule"
      );
      runGit(
        root,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        submoduleSource,
        "submodule"
      );

      const svc = new HostedWorkspaceViewerService(root);
      const content = await svc.searchWorkspace({
        query: "nestedneedle",
        scope: "content",
      });
      assert.deepStrictEqual(
        content.results.map((result) => result.path).sort(),
        ["inner/b.txt", "submodule/c.txt"]
      );

      const directoryName = await svc.searchWorkspace({
        query: "inner",
        scope: "files",
      });
      assert.deepStrictEqual(directoryName.results, []);
      assert.ok(
        content.results.every(
          (result) => result.kind === WORKSPACE_ENTRY_KINDS.CONTENT
        )
      );
    });

    test("skips a broken submodule while retaining outer repository results once", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "outer.txt", "outerneedle in outer repo\n", "outer");

      const source = createWorkspace();
      runGit(source, "init");
      configureGitIdentity(source);
      commitFile(source, "inner.txt", "nested content\n", "inner");
      const broken = path.join(root, "broken");
      fs.mkdirSync(broken);
      fs.writeFileSync(
        path.join(broken, ".git"),
        "gitdir: ../.git/modules/missing\n"
      );
      runGit(
        root,
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${runGit(source, "rev-parse", "HEAD")},broken`
      );
      fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
      fs.writeFileSync(path.join(root, "ignored.txt"), "outerneedle ignored\n");
      runGit(root, "add", ".gitignore");
      runGit(root, "commit", "-m", "ignore a matching file");

      const warnings: string[] = [];
      const originalWarn = Log.warn;
      Log.warn = (message: string) => warnings.push(message);
      try {
        const result = await new HostedWorkspaceViewerService(
          root
        ).searchWorkspace({
          query: "outerneedle",
          scope: "content",
        });
        assert.deepStrictEqual(
          result.results.map((entry) => entry.path),
          ["outer.txt"]
        );
        assert.ok(warnings.some((message) => message.includes("skipping it")));
      } finally {
        Log.warn = originalWarn;
      }
    });

    test("does not recurse into an unpopulated submodule", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "outer.txt", "outerneedle in outer repo\n", "outer");

      const source = createWorkspace();
      runGit(source, "init");
      configureGitIdentity(source);
      commitFile(source, "inner.txt", "nested content\n", "inner");
      // A clone without --recurse-submodules leaves an empty gitlink directory.
      fs.mkdirSync(path.join(root, "unpopulated"));
      runGit(
        root,
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${runGit(source, "rev-parse", "HEAD")},unpopulated`
      );
      runGit(root, "commit", "-m", "add unpopulated submodule");

      const result = await new HostedWorkspaceViewerService(
        root
      ).searchWorkspace({
        query: "outerneedle",
        scope: "content",
      });
      assert.deepStrictEqual(
        result.results.map((entry) => entry.path),
        ["outer.txt"]
      );
    });

    test("falls back to the workspace walk when Git cannot spawn", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "walk-target.txt"), "walkneedle\n");
      const result = await new UnavailableGitWorkspaceViewerService(
        root
      ).searchWorkspace({ query: "walkneedle", scope: "content" });
      assert.deepStrictEqual(
        result.results.map((entry) => entry.path),
        ["walk-target.txt"]
      );
    });

    test("returns filename and content matches with 1-based line numbers", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      fs.writeFileSync(
        path.join(root, "needle-result.txt"),
        "first line\nneedle on the second line\nneedle again\n"
      );
      fs.writeFileSync(path.join(root, "other.txt"), "needle in content\n");

      const svc = new HostedWorkspaceViewerService(root);
      const filenameResult = await svc.searchWorkspace({
        query: "NEEDLE",
        scope: "files",
      });
      assert.deepStrictEqual(filenameResult.results, [
        {
          kind: WORKSPACE_ENTRY_KINDS.FILE,
          path: "needle-result.txt",
          name: "needle-result.txt",
        },
      ]);

      const contentResult = await svc.searchWorkspace({
        query: "needle",
        scope: "content",
      });
      assert.deepStrictEqual(
        contentResult.results
          .filter(
            (result): result is WorkspaceSearchContentMatch =>
              result.kind === WORKSPACE_ENTRY_KINDS.CONTENT
          )
          .map((result) => ({
            path: result.path,
            line: result.line,
            snippet: result.matchSnippet,
          })),
        [
          {
            path: "needle-result.txt",
            line: 2,
            snippet: "needle on the second line",
          },
          { path: "needle-result.txt", line: 3, snippet: "needle again" },
          { path: "other.txt", line: 1, snippet: "needle in content" },
        ]
      );
    });

    test("skips binary and oversized files during content search", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      fs.writeFileSync(
        path.join(root, "binary.dat"),
        Buffer.from([0, ...Buffer.from("needle")])
      );
      fs.writeFileSync(
        path.join(root, "large.txt"),
        Buffer.alloc(2 * 1024 * 1024 + 1, "needle")
      );

      const result = await new HostedWorkspaceViewerService(
        root
      ).searchWorkspace({ query: "needle", scope: "content" });

      assert.deepStrictEqual(result.results, []);
    });

    test("searches content when the trusted root is a directory junction", async () => {
      const container = createWorkspace();
      const target = path.join(container, "real");
      const link = path.join(container, "linked");
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "notes.txt"), "junction needle\n");
      fs.symlinkSync(target, link, "junction");

      const result = await new HostedWorkspaceViewerService(
        link
      ).searchWorkspace({ query: "needle", scope: "content" });

      assert.deepStrictEqual(
        result.results.map((match) =>
          match.kind === WORKSPACE_ENTRY_KINDS.CONTENT ? match.path : ""
        ),
        ["notes.txt"]
      );
    });

    test("excludes ignored files unless explicitly requested", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
      fs.writeFileSync(path.join(root, "ignored.txt"), "secret needle\n");

      const svc = new HostedWorkspaceViewerService(root);
      const excluded = await svc.searchWorkspace({
        query: "secret",
        scope: "content",
      });
      const included = await svc.searchWorkspace({
        query: "secret",
        scope: "content",
        includeGitIgnored: true,
      });

      assert.deepStrictEqual(excluded.results, []);
      assert.strictEqual(included.results[0]?.path, "ignored.txt");
    });

    test("searches inside wholly ignored directories after tracked files", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, ".gitignore"), "deps/\n");
      fs.mkdirSync(path.join(root, "deps", "nested"), { recursive: true });
      fs.writeFileSync(path.join(root, "deps", "top.txt"), "needle top\n");
      fs.writeFileSync(
        path.join(root, "deps", "nested", "deep.txt"),
        "needle deep\n"
      );
      // A force-added file inside the ignored directory is tracked, so it is
      // found with the tracked files and must not be reported twice.
      fs.writeFileSync(
        path.join(root, "deps", "forced.txt"),
        "needle forced\n"
      );
      runGit(root, "add", "-f", "deps/forced.txt");
      commitFile(root, "tracked.txt", "needle tracked\n", "initial");

      const result = await new HostedWorkspaceViewerService(
        root
      ).searchWorkspace({
        query: "needle",
        scope: "content",
        includeGitIgnored: true,
      });

      assert.deepStrictEqual(
        result.results.map((match) => match.path),
        [
          "deps/forced.txt",
          "tracked.txt",
          "deps/top.txt",
          "deps/nested/deep.txt",
        ]
      );
      assert.strictEqual(result.complete, true);
      assert.strictEqual(result.totalCount, 4);
    });

    test("pages a search in scan order through its session", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      for (let i = 0; i < 5; i++) {
        fs.writeFileSync(path.join(root, `page-${i}.txt`), "paged needle\n");
      }
      const svc = new HostedWorkspaceViewerService(root);

      const first = await svc.searchWorkspace({
        query: "needle",
        scope: "content",
        limit: 2,
      });
      const second = await svc.searchWorkspace({
        query: "needle",
        scope: "content",
        searchId: first.searchId,
        offset: 2,
        limit: 2,
      });
      // An unknown session (expired, or from a restarted server) is replaced
      // by a fresh scan that still answers from the requested offset.
      const restarted = await svc.searchWorkspace({
        query: "needle",
        scope: "content",
        searchId: "expired",
        offset: 4,
        limit: 2,
      });

      assert.deepStrictEqual(
        first.results.map((match) => match.path),
        ["page-0.txt", "page-1.txt"]
      );
      assert.strictEqual(second.searchId, first.searchId);
      assert.deepStrictEqual(
        second.results.map((match) => match.path),
        ["page-2.txt", "page-3.txt"]
      );
      assert.notStrictEqual(restarted.searchId, first.searchId);
      assert.deepStrictEqual(
        restarted.results.map((match) => match.path),
        ["page-4.txt"]
      );
      // The count looks past the page, so a small result set is exact at once.
      assert.strictEqual(first.totalCount, 5);
      assert.strictEqual(first.complete, true);
    });

    test("uses a bounded non-git fallback walk", async () => {
      const root = createWorkspace();
      fs.mkdirSync(path.join(root, "node_modules"));
      fs.writeFileSync(
        path.join(root, "node_modules", "hidden.txt"),
        "fallback needle\n"
      );
      fs.mkdirSync(path.join(root, "src"));
      fs.writeFileSync(
        path.join(root, "src", "visible.txt"),
        "fallback needle\n"
      );

      const result = await new HostedWorkspaceViewerService(
        root
      ).searchWorkspace({
        query: "fallback",
        scope: "content",
      });

      assert.deepStrictEqual(
        result.results.map((match) => match.path),
        ["src/visible.txt"]
      );
    });

    test("returns prefixed multi-root paths and scopes by repo", async () => {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        fs.writeFileSync(path.join(root, "match.txt"), "multi-root needle\n");
      }
      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "primary", fsPath: primary },
        { name: "secondary", fsPath: secondary },
      ]);
      const repos = await svc.getRepos();

      const all = await svc.searchWorkspace({
        query: "multi-root",
        scope: "content",
      });
      const primaryOnly = await svc.searchWorkspace({
        query: "multi-root",
        scope: "content",
        repo: repos.prefixRepoIds.primary,
      });

      assert.deepStrictEqual(all.results.map((result) => result.path).sort(), [
        "primary/match.txt",
        "secondary/match.txt",
      ]);
      assert.deepStrictEqual(
        primaryOnly.results.map((result) => result.path),
        ["primary/match.txt"]
      );
    });

    test("answers incomplete when a page's file budget runs out, and continues", async () => {
      const root = createWorkspace();
      for (let i = 0; i < BUDGETED_SEARCH_MAX_FILES + 1; i++) {
        fs.writeFileSync(path.join(root, `file-${i}.txt`), "contents\n");
      }
      const svc = new BudgetedWorkspaceViewerService(root);

      const first = await svc.searchWorkspace({
        query: "missing",
        scope: "files",
      });
      const next = await svc.searchWorkspace({
        query: "missing",
        scope: "files",
        searchId: first.searchId,
      });

      assert.strictEqual(first.complete, false);
      assert.strictEqual(next.complete, true);
      assert.strictEqual(next.totalCount, 0);
    });
  });

  // ── saveFile ───────────────────────────────────────────────────────────────

  suite("saveFile", () => {
    test("rejects a stale base timestamp without overwriting the file", async () => {
      const root = createWorkspace();
      const filePath = path.join(root, "edit.txt");
      fs.writeFileSync(filePath, "original");
      const svc = new HostedWorkspaceViewerService(root);
      const loaded = await svc.readFile("edit.txt");
      fs.writeFileSync(filePath, "external update");
      fs.utimesSync(filePath, new Date(), new Date(Date.now() + 2000));

      await assert.rejects(
        () =>
          svc.saveFile({
            path: "edit.txt",
            content: "mine",
            baseModifiedAt: loaded.modifiedAt ?? 0,
          }),
        (error: unknown) => error instanceof WorkspaceFileConflictError
      );
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "external update");
    });

    test("writes content to an existing file", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "edit.txt"), "original");

      const svc = new HostedWorkspaceViewerService(root);
      await svc.saveFile({
        path: "edit.txt",
        content: "updated",
        baseModifiedAt: fs.statSync(path.join(root, "edit.txt")).mtimeMs,
      });

      const written = fs.readFileSync(path.join(root, "edit.txt"), "utf8");
      assert.strictEqual(written, "updated");
    });

    (process.platform === "win32" ? test.skip : test)(
      "preserves existing file permissions",
      async () => {
        const root = createWorkspace();
        const svc = new HostedWorkspaceViewerService(root);
        for (const [name, mode] of [
          ["executable.sh", 0o755],
          ["private.env", 0o600],
        ] as const) {
          const filePath = path.join(root, name);
          fs.writeFileSync(filePath, "original\n", { mode });
          await svc.saveFile({
            path: name,
            content: "updated\n",
            baseModifiedAt: fs.statSync(filePath).mtimeMs,
          });
          assert.strictEqual(fs.statSync(filePath).mode & 0o7777, mode, name);
        }
      }
    );

    test("does not follow a pre-existing cy-tmp hard link", async () => {
      const root = createWorkspace();
      const outsideRoot = makeTempDir("cy-viewer-outside-");
      tempRoots.push(outsideRoot);
      const targetPath = path.join(root, "edit.txt");
      const outsidePath = path.join(outsideRoot, "outside.txt");
      fs.writeFileSync(targetPath, "original");
      fs.writeFileSync(outsidePath, "outside original");
      fs.linkSync(outsidePath, `${targetPath}.cy-tmp`);

      await new HostedWorkspaceViewerService(root).saveFile({
        path: "edit.txt",
        content: "updated",
        baseModifiedAt: fs.statSync(targetPath).mtimeMs,
      });

      assert.strictEqual(
        fs.readFileSync(outsidePath, "utf8"),
        "outside original"
      );
      assert.strictEqual(fs.readFileSync(targetPath, "utf8"), "updated");
      const savedFile = fs.lstatSync(targetPath);
      assert.strictEqual(savedFile.isSymbolicLink(), false);
      assert.strictEqual(
        savedFile.nlink,
        1,
        "saved file must not be a hard link"
      );
    });

    test("throws for path traversal attempt", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      await assert.rejects(
        () =>
          svc.saveFile({
            path: "../escape.txt",
            content: "pwned",
            baseModifiedAt: 0,
          }),
        /Path not allowed/
      );
    });

    test("normalises CRLF content to match original EOL", async () => {
      const root = createWorkspace();
      // Original file uses CRLF
      fs.writeFileSync(path.join(root, "crlf.txt"), "line1\r\nline2\r\n");

      const svc = new HostedWorkspaceViewerService(root);
      // Submit content with mixed or LF endings
      await svc.saveFile({
        path: "crlf.txt",
        content: "line1\nline2\n",
        baseModifiedAt: fs.statSync(path.join(root, "crlf.txt")).mtimeMs,
      });

      const written = fs.readFileSync(path.join(root, "crlf.txt"), "utf8");
      assert.ok(written.includes("\r\n"), "should normalise to CRLF");
    });
  });

  // ── generateCommitMessage ─────────────────────────────────────────────────

  suite("generateCommitMessage", () => {
    const originalGetDiff = CommitMessageGenerator.prototype.getDiff;
    const originalGenerateMessage =
      CommitMessageGenerator.prototype.generateMessage;

    teardown(() => {
      CommitMessageGenerator.prototype.getDiff = originalGetDiff;
      CommitMessageGenerator.prototype.generateMessage =
        originalGenerateMessage;
    });

    test("returns null when getDiff returns null", async () => {
      const root = createWorkspace();
      CommitMessageGenerator.prototype.getDiff = async () => null;

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.generateCommitMessage();

      assert.strictEqual(result, null);
    });

    test("returns CommitResult on success", async () => {
      const root = createWorkspace();
      const expected: CommitResult = {
        message: "feat: add thing",
        staged: true,
        truncated: false,
      };
      CommitMessageGenerator.prototype.getDiff = async () => ({
        diff: "diff --git a/a b/a",
        staged: true,
        truncated: false,
        commands: ["git diff --cached"],
        includesUntrackedFiles: false,
      });
      CommitMessageGenerator.prototype.generateMessage = async () => ({
        message: expected.message,
        prompt: "",
        cliCommand: undefined,
      });

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.generateCommitMessage();

      assert.deepStrictEqual(result, expected);
    });

    test("uses the workspace root as state root when the repository is its parent", async () => {
      const repoRoot = createWorkspace();
      const workspaceRoot = path.join(repoRoot, "packages", "foo");
      fs.mkdirSync(workspaceRoot, { recursive: true });
      runGit(repoRoot, "init");
      let generationRoots: { cwd: string; stateRoot?: string } | undefined;

      CommitMessageGenerator.prototype.getDiff = async () => ({
        diff: "diff --git a/a b/a",
        staged: true,
        truncated: false,
        commands: ["git diff --cached"],
        includesUntrackedFiles: false,
      });
      CommitMessageGenerator.prototype.generateMessage = async (
        _diff,
        cwd,
        _token,
        _instructions,
        stateRoot
      ) => {
        generationRoots = { cwd, stateRoot };
        return { message: "feat: add thing", prompt: "" };
      };

      const svc = new HostedWorkspaceViewerService(workspaceRoot);
      await svc.generateCommitMessage();

      assert.deepStrictEqual(generationRoots, {
        cwd: repoRoot,
        stateRoot: workspaceRoot,
      });
    });

    test("returns truncated=true when diff was truncated", async () => {
      const root = createWorkspace();
      CommitMessageGenerator.prototype.getDiff = async () => ({
        diff: "diff --git a/a b/a",
        staged: false,
        truncated: true,
        commands: ["git diff --cached", "git diff"],
        includesUntrackedFiles: false,
      });
      CommitMessageGenerator.prototype.generateMessage = async () => ({
        message: "chore: update deps",
        prompt: "",
        cliCommand: undefined,
      });

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.generateCommitMessage();

      assert.ok(result !== null, "result should not be null");
      assert.strictEqual(result.truncated, true);
    });

    test("propagates errors from generate", async () => {
      const root = createWorkspace();
      CommitMessageGenerator.prototype.getDiff = async () => ({
        diff: "diff --git a/a b/a",
        staged: false,
        truncated: false,
        commands: ["git diff --cached", "git diff"],
        includesUntrackedFiles: false,
      });
      CommitMessageGenerator.prototype.generateMessage = async () => {
        throw new Error("generation failed");
      };

      const svc = new HostedWorkspaceViewerService(root);
      await assert.rejects(
        () => svc.generateCommitMessage(),
        /generation failed/
      );
    });
  });

  // ── getStatus ─────────────────────────────────────────────────────────────

  suite("getStatus", () => {
    test("returns empty files array when not in a git repo", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      const result = await svc.getStatus();

      assert.deepStrictEqual(result.files, []);
      assert.strictEqual(result.incomingCommitCount, 0);
      assert.strictEqual(result.outgoingCommitCount, 0);
    });

    test("rejects instead of reporting a clean tree when git status fails", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "tracked.txt", "one\n", "initial commit");
      fs.writeFileSync(path.join(root, "tracked.txt"), "two\n");
      fs.writeFileSync(path.join(root, ".git", "index"), "not an index");

      const svc = new HostedWorkspaceViewerService(root);

      await assert.rejects(svc.getStatus(), /git status failed/);
      await assert.rejects(svc.discardFile("tracked.txt"), /git status failed/);
      assert.strictEqual(
        fs.readFileSync(path.join(root, "tracked.txt"), "utf8"),
        "two\n"
      );
    });

    test("reports outgoing commits relative to the upstream branch", async () => {
      const remoteRoot = createWorkspace();
      const root = createWorkspace();

      runGit(remoteRoot, "init", "--bare");
      runGit(path.dirname(root), "clone", remoteRoot, path.basename(root));
      configureGitIdentity(root);

      commitFile(root, "tracked.txt", "one\n", "initial commit");
      runGit(root, "push", "-u", "origin", "HEAD");

      commitFile(root, "tracked.txt", "two\n", "local commit");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getStatus();

      assert.strictEqual(result.incomingCommitCount, 0);
      assert.strictEqual(result.outgoingCommitCount, 1);
    });

    test("reports incoming commits after the upstream branch advances", async () => {
      const remoteRoot = createWorkspace();
      const root = createWorkspace();
      const peerRoot = createWorkspace();

      runGit(remoteRoot, "init", "--bare");
      runGit(path.dirname(root), "clone", remoteRoot, path.basename(root));
      configureGitIdentity(root);

      commitFile(root, "tracked.txt", "one\n", "initial commit");
      runGit(root, "push", "-u", "origin", "HEAD");

      runGit(
        path.dirname(peerRoot),
        "clone",
        remoteRoot,
        path.basename(peerRoot)
      );
      configureGitIdentity(peerRoot);
      commitFile(peerRoot, "tracked.txt", "two\n", "remote commit");
      runGit(peerRoot, "push", "origin", "HEAD");

      runGit(root, "fetch", "origin");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getStatus();

      assert.strictEqual(result.incomingCommitCount, 1);
      assert.strictEqual(result.outgoingCommitCount, 0);
    });

    test("reports untracked files only in the changes area", async () => {
      const root = createWorkspace();

      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, "new-file.txt"), "hello\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getStatus();

      assert.strictEqual(result.files.length, 1);
      assert.deepStrictEqual(result.files[0], {
        path: "new-file.txt",
        stagedStatus: null,
        unstagedStatus: "?",
        kind: "untracked",
      });
    });

    test("keeps quote-named raw status paths and discards the exact file", async function () {
      if (process.platform === "win32") this.skip();

      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "x", "original\n", "initial");
      fs.writeFileSync(path.join(root, "x"), "edited\n");
      fs.writeFileSync(path.join(root, '"x"'), "untracked\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getStatus();

      assert.ok(
        result.files.some(
          (file) => file.path === '"x"' && file.kind === "untracked"
        )
      );
      await svc.discardFile('"x"');

      assert.strictEqual(fs.existsSync(path.join(root, '"x"')), false);
      assert.strictEqual(
        fs.readFileSync(path.join(root, "x"), "utf8"),
        "edited\n"
      );
    });

    test("preserves unusual and renamed paths for reading and staging", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "old name.txt", "renamed content\n", "initial");
      runGit(root, "mv", "old name.txt", "new name.txt");
      fs.writeFileSync(path.join(root, "a b.txt"), "space content\n");
      fs.writeFileSync(path.join(root, "café.txt"), "unicode content\n");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getStatus();
      const expectedPaths = [
        "a b.txt",
        "café.txt",
        "new name.txt",
        "old name.txt",
      ];
      assert.deepStrictEqual(
        result.files.map((file) => file.path).sort(),
        expectedPaths.sort()
      );

      for (const [filePath, expectedContent] of [
        ["a b.txt", "space content\n"],
        ["café.txt", "unicode content\n"],
        ["new name.txt", "renamed content\n"],
      ]) {
        const file = await svc.readFile(filePath);
        assert.strictEqual(file.content, expectedContent);
        await svc.stageFile(filePath);
      }

      assert.deepStrictEqual(
        // -z keeps non-ASCII paths unquoted; --no-renames lists both sides of
        // the staged rename regardless of the user's diff.renames config.
        runGit(root, "diff", "--cached", "--name-only", "--no-renames", "-z")
          .split("\0")
          .filter(Boolean)
          .sort(),
        ["a b.txt", "café.txt", "new name.txt", "old name.txt"].sort()
      );
    });
  });

  // ── diff payloads ─────────────────────────────────────────────────────────

  suite("diff payloads", () => {
    test("reports oversized diff sides instead of presenting them as added text", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "large.txt", "0123456789abcdef\n", "Large file");
      fs.writeFileSync(
        path.join(root, "large.txt"),
        "0123456789abcdef\nchange\n"
      );

      const result = await new DiffCappedWorkspaceViewerService(root).getDiff(
        "large.txt"
      );

      assert.strictEqual(result.kind, "modified");
      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.TOO_LARGE);
      assert.strictEqual("oldContent" in result, false);
      assert.strictEqual("newContent" in result, false);
    });

    test("keeps genuinely absent sides for added and deleted files", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "removed.txt", "old\n", "Old file");
      fs.unlinkSync(path.join(root, "removed.txt"));
      fs.writeFileSync(path.join(root, "added.txt"), "new\n");
      runGit(root, "add", "added.txt");
      const svc = new HostedWorkspaceViewerService(root);

      const [added, deleted] = await Promise.all([
        svc.getDiff("added.txt"),
        svc.getDiff("removed.txt"),
      ]);

      assert.strictEqual(added.kind, "added");
      assert.strictEqual(added.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      if (added.payloadKind === DIFF_PAYLOAD_KINDS.TEXT) {
        assert.strictEqual(added.oldContent, "");
        assert.strictEqual(added.newContent, "new\n");
      }
      assert.strictEqual(deleted.kind, "deleted");
      assert.strictEqual(deleted.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      if (deleted.payloadKind === DIFF_PAYLOAD_KINDS.TEXT) {
        assert.strictEqual(deleted.oldContent, "old\n");
        assert.strictEqual(deleted.newContent, "");
      }
    });

    test("returns media side references for a working-tree image diff", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      const oldBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]);
      const newBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff]);
      fs.writeFileSync(path.join(root, "image.png"), oldBytes);
      runGit(root, "add", "image.png");
      runGit(root, "commit", "-m", "Add image");
      fs.writeFileSync(path.join(root, "image.png"), newBytes);

      const result = await new HostedWorkspaceViewerService(root).getDiff(
        "image.png"
      );

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (result.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.deepStrictEqual(result.media.old, {
        path: "image.png",
        ref: runGit(root, "rev-parse", "HEAD"),
      });
      assert.strictEqual(result.media.new?.path, "image.png");
      assert.ok(result.media.new?.version);
    });

    test("keeps only existing sides for added, deleted, and renamed media files", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, "deleted.png"), "deleted-image");
      fs.writeFileSync(path.join(root, "rename-old.png"), "same-image-content");
      runGit(root, "add", "deleted.png", "rename-old.png");
      runGit(root, "commit", "-m", "Initial media");
      const head = runGit(root, "rev-parse", "HEAD");
      fs.unlinkSync(path.join(root, "deleted.png"));
      runGit(root, "mv", "rename-old.png", "rename-new.png");
      fs.writeFileSync(path.join(root, "added.png"), "new-image");

      const service = new HostedWorkspaceViewerService(root);
      const added = await service.getDiff("added.png");
      const deleted = await service.getDiff("deleted.png");
      const renamed = await service.getDiff("rename-new.png");
      assert.strictEqual(added.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (added.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.strictEqual(added.media.old, undefined);
      assert.strictEqual(added.media.new?.path, "added.png");
      assert.strictEqual(added.media.new?.version !== undefined, true);
      assert.strictEqual(deleted.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (deleted.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.deepStrictEqual(deleted.media.old, {
        path: "deleted.png",
        ref: head,
      });
      assert.strictEqual(deleted.media.new, undefined);
      assert.strictEqual(renamed.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (renamed.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.deepStrictEqual(renamed.media.old, {
        path: "rename-old.png",
        ref: head,
      });
      assert.strictEqual(renamed.media.new?.path, "rename-new.png");
    });

    test("returns a binary payload instead of decoding binary bytes as text", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, "data.bin"), Buffer.from([0, 1]));
      runGit(root, "add", "data.bin");
      runGit(root, "commit", "-m", "Add binary");
      fs.writeFileSync(path.join(root, "data.bin"), Buffer.from([0, 2]));

      const result = await new HostedWorkspaceViewerService(root).getDiff(
        "data.bin"
      );

      assert.strictEqual(result.payloadKind, DIFF_PAYLOAD_KINDS.BINARY);
    });

    test("returns image and non-image binary entries for a commit diff", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xaa]);
      fs.writeFileSync(path.join(root, "image.png"), imageBytes);
      fs.writeFileSync(path.join(root, "data.bin"), Buffer.from([0, 3]));
      runGit(root, "add", "image.png", "data.bin");
      runGit(root, "commit", "-m", "Add binary files");
      const commit = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(root).getGitRefDiff(
        commit
      );
      const entries = result.nonTextEntries ?? [];
      const imageEntry = entries.find((entry) => entry.path === "image.png");
      const binaryEntry = entries.find((entry) => entry.path === "data.bin");

      assert.ok(imageEntry);
      assert.strictEqual(imageEntry?.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      assert.strictEqual(imageEntry?.media?.new?.ref, commit);
      assert.ok(binaryEntry);
      assert.strictEqual(binaryEntry?.payloadKind, DIFF_PAYLOAD_KINDS.BINARY);
    });

    test("uses the index ref for staged media sides and enforces the blob cap", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "staged.png", "old-image-bytes", "Initial image");
      fs.writeFileSync(path.join(root, "staged.png"), "new-image-bytes");
      runGit(root, "add", "staged.png");

      const staged = await new HostedWorkspaceViewerService(
        root
      ).getGitRefDiffPage("~staged");
      const stagedEntry = staged.entries.find(
        (entry) => entry.path === "staged.png"
      );
      assert.strictEqual(stagedEntry?.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (stagedEntry?.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.strictEqual(
        stagedEntry.media.old?.ref,
        runGit(root, "rev-parse", "HEAD")
      );
      assert.strictEqual(stagedEntry.media.new?.ref, ":");

      const tooLarge = await new MediaBlobCappedWorkspaceViewerService(
        root
      ).getDiff("staged.png");
      assert.strictEqual(tooLarge.payloadKind, DIFF_PAYLOAD_KINDS.TOO_LARGE);
    });

    test("returns staged-deleted non-text binary entries", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.writeFileSync(path.join(root, "deleted.bin"), Buffer.from([0, 1, 2]));
      runGit(root, "add", "deleted.bin");
      runGit(root, "commit", "-m", "Add binary");
      runGit(root, "rm", "deleted.bin");

      const staged = await new HostedWorkspaceViewerService(root).getGitRefDiff(
        "~staged"
      );
      const entry = staged.nonTextEntries?.find(
        (candidate) => candidate.path === "deleted.bin"
      );
      assert.ok(entry);
      assert.strictEqual(entry?.changeType, "deleted");
      assert.strictEqual(entry?.payloadKind, DIFF_PAYLOAD_KINDS.BINARY);
    });
  });

  // ── getGitRefDiffPage ────────────────────────────────────────────────────

  suite("getGitRefDiffPage", () => {
    test("freezes the changed-file list and keeps the diff id across pages", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      fs.writeFileSync(path.join(root, "a.txt"), "a\n");
      fs.writeFileSync(path.join(root, "b.txt"), "b\n");
      fs.writeFileSync(path.join(root, "c.txt"), "c\n");
      runGit(root, "add", "a.txt", "b.txt", "c.txt");
      runGit(root, "commit", "-m", "Three files");
      const commit = runGit(root, "rev-parse", "HEAD");

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getGitRefDiffPage(commit, 0, 2);
      assert.strictEqual(first.pageSize, 2);
      assert.strictEqual(first.totalEntries, 3);
      assert.strictEqual(first.entries.length, 2);
      assert.ok(first.commitInfo);

      fs.writeFileSync(path.join(root, "later.txt"), "later\n");
      const continuation = await svc.getGitRefDiffPage(
        commit,
        2,
        undefined,
        first.diffId
      );
      assert.strictEqual(continuation.diffId, first.diffId);
      assert.strictEqual(continuation.totalEntries, 3);
      assert.deepStrictEqual(
        continuation.entries.map((entry) => entry.path),
        ["c.txt"]
      );
      assert.deepStrictEqual(continuation.commitInfo, first.commitInfo);
    });

    test("rejects misaligned and out-of-bounds page offsets", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        fs.writeFileSync(path.join(root, name), `${name}\n`);
      }
      runGit(root, "add", "a.txt", "b.txt", "c.txt");
      runGit(root, "commit", "-m", "Three files");
      const commit = runGit(root, "rev-parse", "HEAD");
      const svc = new HostedWorkspaceViewerService(root);
      const page = await svc.getGitRefDiffPage(commit, 0, 2);

      await assert.rejects(
        svc.getGitRefDiffPage(commit, 1, undefined, page.diffId),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
      await assert.rejects(
        svc.getGitRefDiffPage(commit, 4, undefined, page.diffId),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
    });

    test("rejects unknown and expired diff ids", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "file.txt", "content\n", "Initial file");
      const commit = runGit(root, "rev-parse", "HEAD");
      const svc = new HostedWorkspaceViewerService(root);
      const unknownId = "00000000-0000-4000-8000-000000000099";

      await assert.rejects(
        svc.getGitRefDiffPage(commit, 0, undefined, unknownId),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );

      const page = await svc.getGitRefDiffPage(commit);
      svc.dispose();
      await assert.rejects(
        svc.getGitRefDiffPage(commit, 0, undefined, page.diffId),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );
    });

    test("binds a diff id to its ref and repository", async () => {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        configureGitIdentity(root);
        commitFile(root, "file.txt", `${root}\n`, "Initial file");
      }
      const primaryCommit = runGit(primary, "rev-parse", "HEAD");
      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "primary", fsPath: primary },
        { name: "secondary", fsPath: secondary },
      ]);
      const repos = (await svc.getRepos()).repos;
      const primaryRepo = repos.find(
        (repo) => path.resolve(repo.rootPath) === path.resolve(primary)
      );
      const secondaryRepo = repos.find(
        (repo) => path.resolve(repo.rootPath) === path.resolve(secondary)
      );
      assert.ok(primaryRepo);
      assert.ok(secondaryRepo);
      if (!primaryRepo || !secondaryRepo) return;

      const page = await svc.getGitRefDiffPage(
        primaryCommit,
        0,
        undefined,
        undefined,
        primaryRepo.id
      );
      await assert.rejects(
        svc.getGitRefDiffPage(
          `~${primaryCommit}`,
          0,
          undefined,
          page.diffId,
          primaryRepo.id
        ),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
      await assert.rejects(
        svc.getGitRefDiffPage(
          primaryCommit,
          0,
          undefined,
          page.diffId,
          secondaryRepo.id
        ),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
    });

    test("matches existing non-text entries without fetching a whole commit diff", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xaa]);
      fs.writeFileSync(path.join(root, "image.png"), imageBytes);
      fs.writeFileSync(path.join(root, "data.bin"), Buffer.from([0, 3]));
      runGit(root, "add", "image.png", "data.bin");
      runGit(root, "commit", "-m", "Add binary files");
      const commit = runGit(root, "rev-parse", "HEAD");

      const svc = new HostedWorkspaceViewerService(root);
      const existing = await svc.getGitRefDiff(commit);
      const paged = await svc.getGitRefDiffPage(commit, 0, 10);
      const existingNonText = existing.nonTextEntries ?? [];
      const pagedNonText = paged.entries.filter(
        (entry) => entry.payloadKind !== DIFF_PAYLOAD_KINDS.TEXT
      );
      assert.deepStrictEqual(
        JSON.parse(JSON.stringify(pagedNonText)),
        JSON.parse(JSON.stringify(existingNonText))
      );
    });

    test("pages a commit whose full patch exceeds GitUtils' default maxBuffer", async function () {
      this.timeout(60_000);
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      const content = "0123456789abcdef".repeat(7000) + "\n";
      const fileNames: string[] = [];
      for (let index = 0; index < 520; index++) {
        const fileName = `large-${String(index).padStart(3, "0")}.txt`;
        fileNames.push(fileName);
        fs.writeFileSync(path.join(root, fileName), content);
      }
      runGit(root, "add", ".");
      runGit(root, "commit", "-m", "Large commit");
      const commit = runGit(root, "rev-parse", "HEAD");

      const page = await new HostedWorkspaceViewerService(
        root
      ).getGitRefDiffPage(commit, 0, 1);
      assert.strictEqual(page.totalEntries, fileNames.length);
      assert.strictEqual(page.entries.length, 1);
      assert.strictEqual(page.entries[0]?.payloadKind, DIFF_PAYLOAD_KINDS.TEXT);
      assert.strictEqual(page.entries[0]?.newContent, content);
    });
  });

  // ── getCommitLog ──────────────────────────────────────────────────────────

  suite("getCommitLog", () => {
    test("continues the file-history git log walk across pages", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "history.txt", "one\n", "First");
      commitFile(root, "history.txt", "two\n", "Second");
      const observedLogs: string[][] = [];
      const restoreObserver = setGitCommandObserverForTests((_file, args) => {
        if (args.includes("log")) {
          observedLogs.push([...args]);
        }
      });

      try {
        const svc = new HostedWorkspaceViewerService(root);
        const commitPage = await svc.getCommitLog(0, 1);
        await svc.getCommitLog(
          1,
          1,
          undefined,
          undefined,
          commitPage.historyId
        );
        const filePage = await svc.getFileHistory("history.txt", 0, 1);
        await svc.getFileHistory(
          "history.txt",
          1,
          undefined,
          filePage.historyId,
          undefined,
          undefined,
          filePage.nextCursor
        );
      } finally {
        restoreObserver();
      }

      assert.strictEqual(observedLogs.length, 3);
      for (const args of observedLogs.slice(0, 2)) {
        assert.ok(args.includes("-n"), `expected bounded git log: ${args}`);
        assert.ok(
          args.some((arg) => arg.startsWith("--skip=")),
          `expected explicit page offset: ${args}`
        );
        assert.ok(args.includes("2"), `expected page size plus one: ${args}`);
      }
      assert.ok(observedLogs[2]?.includes("--follow"));
      assert.ok(!observedLogs[2]?.some((arg) => arg.startsWith("--skip=")));
    });

    test("freezes commit history for subsequent pages", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "First commit");
      commitFile(root, "b.txt", "two\n", "Second commit");
      commitFile(root, "c.txt", "three\n", "Third commit");

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getCommitLog(0, 2);
      assert.strictEqual(first.historyId.length > 0, true);
      assert.strictEqual(first.pageSize, 2);
      assert.strictEqual(first.totalEntries, 3);
      assert.strictEqual(first.offset, 0);
      assert.deepStrictEqual(
        first.commits.map((commit) => commit.subject),
        ["Third commit", "Second commit"]
      );

      commitFile(root, "d.txt", "four\n", "Commit after opening history");
      const continuation = await svc.getCommitLog(
        2,
        2,
        undefined,
        undefined,
        first.historyId
      );

      assert.strictEqual(continuation.totalEntries, 3);
      assert.strictEqual(continuation.offset, 2);
      assert.deepStrictEqual(
        continuation.commits.map((commit) => commit.subject),
        ["First commit"]
      );
      assert.strictEqual(continuation.hasMore, false);

      const refreshed = await svc.getCommitLog(0, 2);
      assert.strictEqual(refreshed.totalEntries, 4);
      assert.notStrictEqual(refreshed.historyId, first.historyId);
    });

    test("returns the first commit page when rev-list count fails", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "First commit");

      const result = await new CountFailureWorkspaceViewerService(
        root
      ).getCommitLog(0, 1);
      assert.deepStrictEqual(
        result.commits.map((commit) => commit.subject),
        ["First commit"]
      );
      assert.strictEqual(result.totalEntries, undefined);
      assert.strictEqual(result.hasMore, false);
    });

    test("rejects invalid, expired, and mismatched history ids", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "Only commit");
      runGit(root, "branch", "other");

      const svc = new HostedWorkspaceViewerService(root);
      const page = await svc.getCommitLog(0, 1, "other");

      await assert.rejects(
        svc.getCommitLog(0, 1, undefined, undefined, "not-an-id"),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );
      await assert.rejects(
        svc.getCommitLog(
          0,
          1,
          undefined,
          undefined,
          "00000000-0000-4000-8000-000000000099"
        ),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );
      await assert.rejects(
        svc.getCommitLog(0, 1, undefined, undefined, page.historyId),
        (error: unknown) => error instanceof WorkspaceTreeBadRequestError
      );

      const originalNow = Date.now;
      try {
        Date.now = () => originalNow() + 5 * 60 * 1000;
        await assert.rejects(
          svc.getCommitLog(0, 1, "other", undefined, page.historyId),
          (error: unknown) => error instanceof WorkspaceTreeExpiredError
        );
      } finally {
        Date.now = originalNow;
      }
    });

    test("evicts the oldest snapshots at the count cap", async function () {
      // 33 real branch creations plus 33 getCommitLog calls, each spawning
      // several git subprocesses, can exceed 30s while the other shards and
      // UI suite run alongside it.
      this.timeout(60_000);
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "Only commit");
      for (let index = 0; index < 33; index++) {
        runGit(root, "branch", `snapshot-${index}`);
      }

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getCommitLog(0, 1, "snapshot-0");
      let latest = first;
      for (let index = 1; index < 33; index++) {
        latest = await svc.getCommitLog(0, 1, `snapshot-${index}`);
      }

      await assert.rejects(
        svc.getCommitLog(0, 1, "snapshot-0", undefined, first.historyId),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );
      const retained = await svc.getCommitLog(
        0,
        1,
        "snapshot-32",
        undefined,
        latest.historyId
      );
      assert.strictEqual(retained.historyId, latest.historyId);
    });

    test("marks HEAD, parses branch ref labels, and reports the branch", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      runGit(root, "checkout", "-b", "feature/login");
      commitFile(root, "a.txt", "one\n", "first");
      commitFile(root, "b.txt", "two\n", "second");
      const branch = runGit(root, "branch", "--show-current");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getCommitLog();

      assert.strictEqual(result.detached, false);
      assert.strictEqual(result.currentBranch, branch);
      assert.strictEqual(result.commits.length, 2);

      const head = result.commits[0];
      assert.strictEqual(head.subject, "second");
      assert.strictEqual(head.isHead, true);
      assert.strictEqual(head.isMerge, false);
      assert.ok(
        head.refs.some(
          (r) =>
            r.type === GIT_REF_LABEL_TYPES.LOCAL_BRANCH &&
            r.name === "feature/login"
        ),
        "expected HEAD -> refs/heads/feature/login to be a local branch label"
      );
    });

    test("strips the full tag prefix while preserving slashes in tag names", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "tagged commit");
      runGit(root, "tag", "release/v1.0");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getCommitLog();

      assert.ok(
        result.commits[0]?.refs.some(
          (ref) => ref.type === "tag" && ref.name === "release/v1.0"
        ),
        "expected tag label to preserve the slash-containing tag name"
      );
    });

    test("does not duplicate a remote-branch pill for the origin/HEAD alias", async () => {
      const remoteRoot = createWorkspace();
      const root = createWorkspace();

      runGit(remoteRoot, "init", "--bare");
      runGit(path.dirname(root), "clone", remoteRoot, path.basename(root));
      configureGitIdentity(root);
      runGit(root, "checkout", "-b", "feature/login");

      commitFile(root, "tracked.txt", "one\n", "initial commit");
      runGit(root, "push", "-u", "origin", "HEAD");
      const branch = runGit(root, "branch", "--show-current");
      // git log --decorate then reports both the remote branch and "origin/HEAD"
      // on the same commit.
      runGit(root, "remote", "set-head", "origin", branch);

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getCommitLog();

      const head = result.commits[0];
      const remoteBranchRefs = head.refs.filter(
        (r) => r.type === GIT_REF_LABEL_TYPES.REMOTE_BRANCH
      );
      assert.strictEqual(branch, "feature/login");
      assert.strictEqual(
        remoteBranchRefs.length,
        1,
        `expected exactly one remoteBranch pill, got: ${JSON.stringify(remoteBranchRefs)}`
      );
      assert.strictEqual(remoteBranchRefs[0].name, "origin/feature/login");
    });

    test("flags merge commits via isMerge", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "base.txt", "base\n", "base");
      const main = runGit(root, "branch", "--show-current");

      runGit(root, "checkout", "-b", "feature");
      commitFile(root, "feature.txt", "feat\n", "feature work");
      const featureHash = runGit(root, "rev-parse", "HEAD");

      runGit(root, "checkout", main);
      commitFile(root, "main.txt", "main\n", "main work");
      const mainHash = runGit(root, "rev-parse", "HEAD");
      runGit(root, "merge", "--no-ff", "-m", "merge feature", "feature");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getCommitLog();

      const merge = result.commits.find((c) => c.subject === "merge feature");
      assert.ok(merge, "merge commit should be present");
      assert.strictEqual(merge?.isMerge, true);
      assert.deepStrictEqual(merge?.parentHashes, [mainHash, featureHash]);
    });

    test("keeps branch-ahead commits visible while detached when given a branch hint", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "older");
      const olderHash = runGit(root, "rev-parse", "HEAD");
      commitFile(root, "b.txt", "two\n", "newer");
      const branch = runGit(root, "branch", "--show-current");

      // Detach onto the older commit.
      runGit(root, "checkout", olderHash);

      const svc = new HostedWorkspaceViewerService(root);

      // Without a hint, the default HEAD log only shows the detached commit.
      const noHint = await svc.getCommitLog();
      assert.strictEqual(noHint.detached, true);
      assert.strictEqual(noHint.currentBranch, null);
      assert.strictEqual(noHint.commits.length, 1);
      assert.strictEqual(noHint.commits[0].subject, "older");

      // With the branch hint, the newer "ahead" commit stays visible and HEAD
      // is still marked on the detached (older) commit.
      const withHint = await svc.getCommitLog(0, 30, branch);
      assert.strictEqual(withHint.commits.length, 2);
      const newer = withHint.commits.find((c) => c.subject === "newer");
      const older = withHint.commits.find((c) => c.subject === "older");
      assert.strictEqual(newer?.isHead, false);
      assert.strictEqual(older?.isHead, true);
    });

    test("ignores an unknown branch hint and falls back to HEAD", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "a.txt", "one\n", "only");

      const svc = new HostedWorkspaceViewerService(root);
      const result = await svc.getCommitLog(0, 30, "no-such-branch");

      assert.strictEqual(result.commits.length, 1);
      assert.strictEqual(result.commits[0].subject, "only");
    });
  });

  // ── multi-root ────────────────────────────────────────────────────────────

  suite("multi-root", () => {
    function createMultiRootService(): {
      svc: HostedWorkspaceViewerService;
      primary: string;
      secondary: string;
    } {
      const primary = createWorkspace();
      const secondary = createWorkspace();
      const svc = new HostedWorkspaceViewerService(primary, [
        { name: "primary", fsPath: primary },
        { name: "secondary", fsPath: secondary },
      ]);
      return { svc, primary, secondary };
    }

    test("listDirectory('') returns a virtual roots list instead of the primary root's contents", async () => {
      const { svc, primary } = createMultiRootService();
      fs.writeFileSync(path.join(primary, "hello.txt"), "hello");

      const result = await svc.listDirectory({
        path: "",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.isRootsList, true);
      assert.strictEqual(result.parentPath, null);
      assert.deepStrictEqual(result.entries.map((e) => e.name).sort(), [
        "primary",
        "secondary",
      ]);
      assert.ok(
        result.entries.every((e) => e.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY),
        "every root entry should be a directory"
      );
    });

    test("browsing into a secondary root lists its contents with folder-name-prefixed paths", async () => {
      const { svc, secondary } = createMultiRootService();
      fs.writeFileSync(path.join(secondary, "foo.txt"), "foo");
      fs.mkdirSync(path.join(secondary, "sub"));

      const result = await svc.listDirectory({
        path: "secondary",
        includeGitIgnored: true,
      });

      assert.strictEqual(result.isRootsList, false);
      assert.strictEqual(result.parentPath, "");
      const byName = new Map(result.entries.map((e) => [e.name, e]));
      assert.strictEqual(byName.get("foo.txt")?.path, "secondary/foo.txt");
      assert.strictEqual(byName.get("sub")?.path, "secondary/sub");
    });

    test("readFile resolves a folder-name-prefixed path against the secondary root", async () => {
      const { svc, secondary } = createMultiRootService();
      fs.writeFileSync(path.join(secondary, "note.txt"), "secondary content");

      const result = await svc.readFile("secondary/note.txt");

      assert.strictEqual(result.readOnly, undefined);
      assert.strictEqual(result.content, "secondary content");
      assert.strictEqual(result.path, "secondary/note.txt");
    });

    test("readFile resolves an unprefixed path against the primary root", async () => {
      const { svc, primary } = createMultiRootService();
      fs.writeFileSync(path.join(primary, "note.txt"), "primary content");

      const result = await svc.readFile("note.txt");

      assert.strictEqual(result.content, "primary content");
    });

    test("readFile rejects a path outside every trusted root", async () => {
      const { svc } = createMultiRootService();

      const result = await svc.readFile(os.homedir());

      assert.strictEqual(result.readOnly, true);
    });

    test("saveFile writes into the secondary root via a prefixed path", async () => {
      const { svc, secondary } = createMultiRootService();
      fs.writeFileSync(path.join(secondary, "edit.txt"), "original");

      await svc.saveFile({
        path: "secondary/edit.txt",
        content: "updated",
        baseModifiedAt: fs.statSync(path.join(secondary, "edit.txt")).mtimeMs,
      });

      const written = fs.readFileSync(path.join(secondary, "edit.txt"), "utf8");
      assert.strictEqual(written, "updated");
    });

    test("deleteEntry rejects deleting a root folder itself", async () => {
      const { svc } = createMultiRootService();

      await assert.rejects(
        () => svc.deleteEntry("secondary"),
        /Path not allowed/
      );
    });

    test("deleteEntry rejects an empty path", async () => {
      const root = createWorkspace();
      const svc = new HostedWorkspaceViewerService(root);

      await assert.rejects(() => svc.deleteEntry(""), /Path not allowed/);
      assert.ok(fs.existsSync(root));
    });

    test("deleteEntry rejects a workspace root reached through a junction", async () => {
      const target = createWorkspace();
      fs.writeFileSync(path.join(target, "keep.txt"), "safe");
      const parent = createWorkspace();
      const junction = path.join(parent, "workspace-link");
      fs.symlinkSync(target, junction, "junction");
      const svc = new HostedWorkspaceViewerService(junction);

      await assert.rejects(() => svc.deleteEntry(""), /Path not allowed/);
      assert.strictEqual(
        fs.readFileSync(path.join(target, "keep.txt"), "utf8"),
        "safe"
      );
    });

    test("deleteEntry removes a directory junction without deleting its target", async () => {
      const root = createWorkspace();
      const target = path.join(root, "target");
      const link = path.join(root, "link");
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "keep.txt"), "safe");
      fs.symlinkSync(target, link, "junction");
      const svc = new HostedWorkspaceViewerService(root);

      await svc.deleteEntry("link");

      assert.strictEqual(
        fs.readFileSync(path.join(target, "keep.txt"), "utf8"),
        "safe"
      );
      assert.ok(!fs.existsSync(link));
    });

    test("deleteEntry removes a file symlink without deleting its target", async function () {
      const root = createWorkspace();
      const target = path.join(root, "target.txt");
      const link = path.join(root, "link.txt");
      fs.writeFileSync(target, "safe");
      try {
        fs.symlinkSync(target, link, "file");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") {
          this.skip();
        }
        throw error;
      }
      const svc = new HostedWorkspaceViewerService(root);

      await svc.deleteEntry("link.txt");

      assert.strictEqual(fs.readFileSync(target, "utf8"), "safe");
      assert.ok(!fs.existsSync(link));
    });

    test("moveEntry moves a directory junction without moving its target", async () => {
      const root = createWorkspace();
      const target = path.join(root, "target");
      const link = path.join(root, "link");
      const destination = path.join(root, "destination");
      fs.mkdirSync(target);
      fs.mkdirSync(destination);
      fs.writeFileSync(path.join(target, "keep.txt"), "safe");
      fs.symlinkSync(target, link, "junction");
      const svc = new HostedWorkspaceViewerService(root);

      await svc.moveEntry({ sourcePath: "link", destDir: "destination" });

      const movedLink = path.join(destination, "link");
      assert.strictEqual(
        fs.readFileSync(path.join(target, "keep.txt"), "utf8"),
        "safe"
      );
      assert.ok(!fs.existsSync(link));
      assert.ok(fs.lstatSync(movedLink).isSymbolicLink());
    });

    test("copyEntry copies a file from the primary root into the secondary root", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      fs.writeFileSync(path.join(primary, "source.txt"), "copy me");

      await svc.copyEntry({ sourcePath: "source.txt", destDir: "secondary" });

      const copied = fs.readFileSync(
        path.join(secondary, "source.txt"),
        "utf8"
      );
      assert.strictEqual(copied, "copy me");
      // Original remains in the primary root.
      assert.ok(fs.existsSync(path.join(primary, "source.txt")));
    });

    test("moveEntry moves a file from the secondary root into the primary root", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      fs.writeFileSync(path.join(secondary, "move-me.txt"), "moved content");

      await svc.moveEntry({ sourcePath: "secondary/move-me.txt", destDir: "" });

      assert.ok(fs.existsSync(path.join(primary, "move-me.txt")));
      assert.ok(!fs.existsSync(path.join(secondary, "move-me.txt")));
    });

    test("getStatus prefixes changed-file paths with the primary root's folder name", async () => {
      const { svc, primary } = createMultiRootService();
      runGit(primary, "init");
      configureGitIdentity(primary);
      fs.writeFileSync(path.join(primary, "new-file.txt"), "hello\n");

      const result = await svc.getStatus();

      assert.strictEqual(result.files.length, 1);
      assert.strictEqual(result.files[0].path, "primary/new-file.txt");
    });

    test("stageFile accepts the getStatus-prefixed path and stages the primary-root file", async () => {
      const { svc, primary } = createMultiRootService();
      runGit(primary, "init");
      configureGitIdentity(primary);
      fs.writeFileSync(path.join(primary, "staged.txt"), "hello\n");

      await svc.stageFile("primary/staged.txt");

      const staged = runGit(primary, "diff", "--cached", "--name-only");
      assert.strictEqual(staged, "staged.txt");
    });

    test("stageFile rejects a secondary-root path when that root is not a git repo", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      runGit(primary, "init");
      configureGitIdentity(primary);
      fs.writeFileSync(path.join(secondary, "other.txt"), "hello\n");

      await assert.rejects(
        () => svc.stageFile("secondary/other.txt"),
        /not inside a git repository/
      );
    });

    test("getStatus aggregates changes across every repo in a multi-repo workspace", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        configureGitIdentity(root);
      }
      fs.writeFileSync(path.join(primary, "p.txt"), "p\n");
      fs.writeFileSync(path.join(secondary, "s.txt"), "s\n");

      const result = await svc.getStatus();

      assert.deepStrictEqual(result.files.map((f) => f.path).sort(), [
        "primary/p.txt",
        "secondary/s.txt",
      ]);
    });

    test("getStatus scoped to a repo id reports only that repo's changes", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        configureGitIdentity(root);
      }
      fs.writeFileSync(path.join(primary, "p.txt"), "p\n");
      fs.writeFileSync(path.join(secondary, "s.txt"), "s\n");

      const repos = (await svc.getRepos()).repos;
      const secondaryRepo = repos.find((r) => r.label === "secondary");
      assert.ok(secondaryRepo, "expected a repo labeled 'secondary'");

      const result = await svc.getStatus(secondaryRepo.id);

      assert.deepStrictEqual(
        result.files.map((f) => f.path),
        ["secondary/s.txt"]
      );
    });

    test("stageFile stages a file in a secondary root that is its own git repo", async () => {
      const { svc, primary, secondary } = createMultiRootService();
      for (const root of [primary, secondary]) {
        runGit(root, "init");
        configureGitIdentity(root);
      }
      fs.writeFileSync(path.join(secondary, "other.txt"), "hello\n");

      await svc.stageFile("secondary/other.txt");

      const staged = runGit(secondary, "diff", "--cached", "--name-only");
      assert.strictEqual(staged, "other.txt");
    });

    test("getRepos discovers one entry per repo and dedupes roots sharing a repo", async () => {
      const { svc, primary } = createMultiRootService();
      runGit(primary, "init");
      configureGitIdentity(primary);
      // secondary is left as a non-repo directory.

      const result = await svc.getRepos();

      assert.strictEqual(result.repos.length, 1);
      assert.strictEqual(result.repos[0].label, "primary");
      // The prefix map covers the git root and omits the non-repo root, so the
      // client can follow the open file without guessing from labels/ids.
      assert.deepStrictEqual(result.prefixRepoIds, {
        primary: result.repos[0].id,
      });
    });

    test("single-root behavior is unchanged when namedRoots has 0 or 1 entries", async () => {
      const root = createWorkspace();
      fs.writeFileSync(path.join(root, "hello.txt"), "hello");
      const svcNoRoots = new HostedWorkspaceViewerService(root);
      const svcOneRoot = new HostedWorkspaceViewerService(root, [
        { name: path.basename(root), fsPath: root },
      ]);

      for (const svc of [svcNoRoots, svcOneRoot]) {
        const result = await svc.listDirectory({
          path: "",
          includeGitIgnored: true,
        });
        assert.strictEqual(result.isRootsList, false);
        assert.strictEqual(result.parentPath, null);
        assert.ok(result.entries.some((e) => e.name === "hello.txt"));
      }
    });
  });

  // ── getWorktreeDiffPage ──────────────────────────────────────────────────────

  suite("getWorktreeDiffPage", () => {
    test("resolves symbolic worktree diff refs for media sides", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      runGit(root, "branch", "-M", "main");
      commitFile(root, "chart.png", "base-image", "Base image");
      const baseHash = runGit(root, "rev-parse", "HEAD");
      runGit(root, "branch", "feature");
      runGit(root, "checkout", "feature");
      fs.writeFileSync(path.join(root, "chart.png"), "feature-image");
      runGit(root, "add", "chart.png");
      runGit(root, "commit", "-m", "Update image");
      const featureHash = runGit(root, "rev-parse", "HEAD");

      const result = await new HostedWorkspaceViewerService(
        root
      ).getWorktreeDiffPage(root, "main", "feature");
      const entry = result.entries.find(
        (candidate) => candidate.path === "chart.png"
      );
      assert.strictEqual(entry?.payloadKind, DIFF_PAYLOAD_KINDS.MEDIA);
      if (entry?.payloadKind !== DIFF_PAYLOAD_KINDS.MEDIA) return;
      assert.strictEqual(entry.media.old?.ref, baseHash);
      assert.strictEqual(entry.media.new?.ref, featureHash);
    });

    test("validates snapshot requests and omits commit info", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      const baseCommit = runGit(root, "rev-parse", "HEAD");
      runGit(root, "checkout", "-b", "feature");
      commitFile(root, "feature.txt", "feature\n", "Feature");

      const svc = new HostedWorkspaceViewerService(root);
      const page = await svc.getWorktreeDiffPage(root, baseCommit, "feature");
      assert.strictEqual(page.commitInfo, undefined);

      await assert.rejects(
        svc.getWorktreeDiffPage(
          root,
          baseCommit,
          "feature",
          0,
          undefined,
          "invalid"
        ),
        (error: unknown) =>
          error instanceof WorkspaceTreeBadRequestError &&
          error.message === "diffId is invalid"
      );

      await assert.rejects(
        svc.getWorktreeDiffPage(
          root,
          baseCommit,
          "feature",
          0,
          undefined,
          "00000000-0000-4000-8000-000000000099"
        ),
        (error: unknown) => error instanceof WorkspaceTreeExpiredError
      );

      await assert.rejects(
        svc.getWorktreeDiffPage(
          root,
          baseCommit,
          "other",
          0,
          undefined,
          page.diffId
        ),
        (error: unknown) =>
          error instanceof WorkspaceTreeBadRequestError &&
          error.message ===
            "worktree diff request does not match the diff snapshot"
      );

      const unresolvableRoot = createWorkspace();
      await assert.rejects(
        svc.getWorktreeDiffPage(unresolvableRoot, baseCommit, "feature", -1),
        (error: unknown) =>
          error instanceof WorkspaceTreeBadRequestError &&
          error.message === "offset must be a non-negative integer"
      );
    });

    test("pages a worktree diff larger than GitUtils' default maxBuffer", async function () {
      this.timeout(60_000);
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "baseline.txt", "baseline\n", "Baseline");
      const baseCommit = runGit(root, "rev-parse", "HEAD");
      runGit(root, "checkout", "-b", "feature/large-worktree");
      const content = "0123456789abcdef".repeat(7000) + "\n";
      for (let index = 0; index < 520; index++) {
        const fileName = `large-${String(index).padStart(3, "0")}.txt`;
        fs.writeFileSync(path.join(root, fileName), content);
      }
      runGit(root, "add", ".");
      runGit(root, "commit", "-m", "Large worktree change");

      const svc = new HostedWorkspaceViewerService(root);
      const first = await svc.getWorktreeDiffPage(
        root,
        baseCommit,
        "feature/large-worktree",
        0,
        1
      );
      assert.strictEqual(first.totalEntries, 520);
      assert.strictEqual(first.entries.length, 1);
      assert.strictEqual(
        first.entries[0]?.payloadKind,
        DIFF_PAYLOAD_KINDS.TEXT
      );
      assert.strictEqual(first.entries[0]?.newContent, content);

      commitFile(root, "later.txt", "after snapshot\n", "Move branch tip");
      const second = await svc.getWorktreeDiffPage(
        root,
        baseCommit,
        "feature/large-worktree",
        1,
        undefined,
        first.diffId
      );
      assert.strictEqual(second.diffId, first.diffId);
      assert.strictEqual(second.totalEntries, 520);
      assert.strictEqual(second.offset, 1);
      assert.ok(!second.entries.some((entry) => entry.path === "later.txt"));
    });
  });

  suite("git ref diff downloads", () => {
    test("includes untracked file names in the working-tree stream", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "tracked.txt", "committed\n", "base");
      fs.writeFileSync(path.join(root, "untracked.txt"), "new file\n");

      const download = await new HostedWorkspaceViewerService(
        root
      ).spawnGitRefDiffDownload("~diff");
      assert.ok(download, "expected a git diff process");
      const chunks: Buffer[] = [];
      download.stdout.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      const [exitCode] = await Promise.all([
        new Promise<number | null>((resolve, reject) => {
          download.process.once("error", reject);
          download.process.once("close", resolve);
        }),
        new Promise<void>((resolve) => download.stdout.once("end", resolve)),
      ]);

      assert.strictEqual(exitCode, 0);
      assert.ok(
        Buffer.concat(chunks)
          .toString("utf8")
          .includes("\nUntracked files:\n  untracked.txt"),
        "expected the streamed diff to use the buffered untracked-file format"
      );
    });

    test("streams the diff when listing untracked files fails", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "tracked.txt", "committed\n", "base");
      fs.writeFileSync(path.join(root, "tracked.txt"), "working change\n");
      fs.writeFileSync(path.join(root, "untracked.txt"), "new file\n");

      const warnings: string[] = [];
      const originalWarn = Log.warn;
      Log.warn = (message: string) => warnings.push(message);
      const restoreObserver = setGitCommandObserverForTests((_file, args) => {
        if (args.includes("status") && args.includes("--porcelain=v1")) {
          throw new Error("status listing failed");
        }
      });
      try {
        const download = await new HostedWorkspaceViewerService(
          root
        ).spawnGitRefDiffDownload("~diff");
        assert.ok(download, "expected a git diff process");
        const chunks: Buffer[] = [];
        download.stdout.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        const [exitCode] = await Promise.all([
          new Promise<number | null>((resolve, reject) => {
            download.process.once("error", reject);
            download.process.once("close", resolve);
          }),
          new Promise<void>((resolve) => download.stdout.once("end", resolve)),
        ]);

        assert.strictEqual(exitCode, 0);
        const diff = Buffer.concat(chunks).toString("utf8");
        assert.ok(diff.includes("working change"));
        assert.ok(!diff.includes("Untracked files:"));
        assert.ok(
          warnings.some((message) => message.includes("status listing failed"))
        );
      } finally {
        restoreObserver();
        Log.warn = originalWarn;
      }
    });
  });

  suite("getGitRefDiff trusted roots", () => {
    test("does not expose working-tree content reached through an outside link", async () => {
      const root = createWorkspace();
      const outside = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "linked"));
      fs.writeFileSync(path.join(root, "linked", "secret.txt"), "tracked\n");
      commitFile(root, "ordinary.txt", "before\n", "base");
      runGit(root, "add", "linked/secret.txt");
      runGit(root, "commit", "-m", "Track linked file");

      fs.writeFileSync(
        path.join(outside, "secret.txt"),
        "OUTSIDE-SECRET-CONTENT\n"
      );
      fs.rmSync(path.join(root, "linked"), { recursive: true });
      fs.symlinkSync(
        outside,
        path.join(root, "linked"),
        process.platform === "win32" ? "junction" : "dir"
      );
      fs.writeFileSync(path.join(root, "ordinary.txt"), "after\n");

      const svc = new HostedWorkspaceViewerService(root);
      const [page, unified] = await Promise.all([
        svc.getGitRefDiffPage("~diff"),
        svc.getGitRefDiff("~diff"),
      ]);

      assert.ok(
        !JSON.stringify(page).includes("OUTSIDE-SECRET-CONTENT"),
        "paged diff must not include content from outside the workspace"
      );
      assert.ok(
        !unified.unifiedDiff?.includes("OUTSIDE-SECRET-CONTENT"),
        "unified diff must not include content from outside the workspace"
      );
      assert.ok(page.entries.some((entry) => entry.path === "ordinary.txt"));
      assert.ok(unified.unifiedDiff?.includes("+after"));
    });

    test("scopes working tree, staged, stash, and commit diffs for nested roots", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      fs.mkdirSync(path.join(root, "app"));
      fs.mkdirSync(path.join(root, "private"));
      fs.writeFileSync(path.join(root, "app", "a.txt"), "base app\n");
      fs.writeFileSync(
        path.join(root, "private", "notes.txt"),
        "base private\n"
      );
      runGit(root, "add", ".");
      runGit(root, "commit", "-m", "base");

      const svc = new HostedWorkspaceViewerService(path.join(root, "app"));
      fs.writeFileSync(path.join(root, "app", "a.txt"), "working app\n");
      fs.writeFileSync(
        path.join(root, "private", "notes.txt"),
        "working private\n"
      );
      fs.writeFileSync(
        path.join(root, "private", "loose.txt"),
        "untracked private\n"
      );
      const working = await svc.getGitRefDiff("~diff");
      assert.ok(working.unifiedDiff?.includes("a.txt"));
      assert.ok(!working.unifiedDiff?.includes("private/"));

      runGit(root, "add", ".");
      const staged = await svc.getGitRefDiff("~staged");
      assert.ok(staged.unifiedDiff?.includes("a.txt"));
      assert.ok(!staged.unifiedDiff?.includes("private/"));

      runGit(root, "stash", "push", "-m", "scoped diff fixture");
      const stashed = await svc.getGitRefDiff("~stash:0");
      assert.ok(stashed.unifiedDiff?.includes("a.txt"));
      assert.ok(!stashed.unifiedDiff?.includes("private/"));

      fs.writeFileSync(path.join(root, "app", "a.txt"), "commit app\n");
      fs.writeFileSync(
        path.join(root, "private", "notes.txt"),
        "commit private\n"
      );
      runGit(root, "add", ".");
      runGit(root, "commit", "-m", "both roots");
      const commit = runGit(root, "rev-parse", "HEAD");
      const committed = await svc.getGitRefDiff(commit);
      assert.ok(committed.unifiedDiff?.includes("a.txt"));
      assert.ok(!committed.unifiedDiff?.includes("private/"));
    });

    test("keeps the complete diff when the trusted root is the repo toplevel", async () => {
      const root = createWorkspace();
      runGit(root, "init");
      configureGitIdentity(root);
      commitFile(root, "app.txt", "base app\n", "base");
      commitFile(root, "private-notes.txt", "base private\n", "private base");
      fs.writeFileSync(path.join(root, "app.txt"), "changed app\n");
      fs.writeFileSync(
        path.join(root, "private-notes.txt"),
        "changed private\n"
      );

      const result = await new HostedWorkspaceViewerService(root).getGitRefDiff(
        "~diff"
      );

      assert.ok(result.unifiedDiff?.includes("app.txt"));
      assert.ok(result.unifiedDiff?.includes("private-notes.txt"));
    });

    test("computes non-text diff entries with at most eight concurrent reads", async () => {
      const root = createWorkspace();
      const service = new HostedWorkspaceViewerService(root) as unknown as {
        buildNonTextDiffEntries: (
          repoRoot: string,
          files: Array<{
            path: string;
            status: string;
            isBinary: boolean;
          }>,
          sources: {
            baseRef: string;
            targetRef: string;
            targetIsWorkingTree: boolean;
          }
        ) => Promise<unknown[]>;
        readGitDiffBytes: () => Promise<Buffer>;
      };
      let activeReads = 0;
      let maxActiveReads = 0;
      service.readGitDiffBytes = async () => {
        activeReads++;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        await new Promise((resolve) => setTimeout(resolve, 2));
        activeReads--;
        return Buffer.from([0, 1, 2]);
      };
      const files = Array.from({ length: 20 }, (_unused, index) => ({
        path: `asset-${index}.bin`,
        status: "M",
        isBinary: true,
      }));

      const entries = await service.buildNonTextDiffEntries(root, files, {
        baseRef: "HEAD^",
        targetRef: "HEAD",
        targetIsWorkingTree: false,
      });

      assert.strictEqual(entries.length, files.length);
      assert.ok(maxActiveReads > 1);
      assert.ok(maxActiveReads <= 8);
    });
  });
});

suite("HostedWorkspaceViewerService external files", () => {
  const tempRoots: string[] = [];
  let releaseRedactor: (() => void) | undefined;

  teardown(() => {
    releaseRedactor?.();
    releaseRedactor = undefined;
    oneTimeFileGrantRegistry.clear();
    for (const root of tempRoots.splice(0)) removeTempDir(root);
  });

  /** A workspace, plus a separate folder that only `trusted` makes openable. */
  function setupFolders() {
    const workspace = makeTempDir("cy-ws-viewer-");
    const outside = fs.realpathSync(makeTempDir("cy-ws-external-"));
    tempRoots.push(workspace, outside);
    const trusted: string[] = [];
    const service = new HostedWorkspaceViewerService(
      workspace,
      [],
      undefined,
      () => trusted
    );
    return { workspace, outside, trusted, service };
  }

  function writeFile(directory: string, name: string, content = "hello") {
    const filePath = path.join(directory, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  }

  const viewerPathOf = (absolutePath: string) =>
    absolutePath.split(path.sep).join("/");

  function list(service: HostedWorkspaceViewerService, directory: string) {
    return service.listDirectory({
      path: directory,
      includeGitIgnored: false,
    });
  }

  test("refuses an untrusted file and marks only an existing one", async () => {
    const { outside, service } = setupFolders();
    const file = writeFile(outside, "note.txt");

    const refused = await service.readFile(file);
    assert.strictEqual(refused.reason, "Path not allowed");
    assert.strictEqual(refused.approvalRequired, true);
    assert.strictEqual(refused.external, true);
    assert.strictEqual(refused.content, "");
    assert.strictEqual(service.resolveWorkspacePath(file), undefined);
    await assert.rejects(
      service.saveFile({ path: file, content: "x", baseModifiedAt: null }),
      /Path not allowed/
    );

    const missing = await service.readFile(path.join(outside, "missing.txt"));
    assert.strictEqual(missing.reason, "File not found");
    assert.strictEqual(missing.approvalRequired, undefined);

    const folder = await service.readFile(outside);
    assert.strictEqual(folder.reason, "Path not allowed");
    assert.strictEqual(folder.approvalRequired, undefined);
  });

  test("opens and saves a file in a trusted folder until the folder is removed", async () => {
    const { outside, trusted, service } = setupFolders();
    const file = writeFile(outside, "note.txt");
    trusted.push(outside);

    const opened = await service.readFile(file);
    assert.strictEqual(opened.content, "hello");
    assert.strictEqual(opened.path, viewerPathOf(file));
    assert.strictEqual(opened.external, true);
    assert.strictEqual(opened.parentListable, true);
    assert.strictEqual(opened.readOnly, undefined);
    assert.strictEqual(service.resolveWorkspacePath(opened.path), file);

    await service.saveFile({
      path: opened.path,
      content: "changed",
      baseModifiedAt: opened.modifiedAt!,
    });
    assert.strictEqual(fs.readFileSync(file, "utf8"), "changed");
    await assert.rejects(
      service.saveFile({ path: file, content: "x", baseModifiedAt: 1 }),
      WorkspaceFileConflictError
    );

    trusted.length = 0;
    assert.strictEqual((await service.readFile(file)).approvalRequired, true);
    assert.strictEqual(service.resolveWorkspacePath(file), undefined);
  });

  test("never creates a file outside the workspace", async () => {
    const { outside, trusted, service } = setupFolders();
    trusted.push(outside);
    const file = path.join(outside, "new.txt");

    await assert.rejects(
      service.saveFile({ path: file, content: "x", baseModifiedAt: null }),
      WorkspaceViewerRefusedError
    );
    assert.strictEqual(fs.existsSync(file), false);
  });

  test("refuses every other operation in a trusted folder", async () => {
    const { workspace, outside, trusted, service } = setupFolders();
    const file = writeFile(outside, "note.txt", "findable-external-text");
    writeFile(workspace, "local.txt");
    execFileSync("git", ["-C", outside, "init"], { stdio: "ignore" });
    trusted.push(outside);
    const refused = /Path not allowed/;

    await assert.rejects(service.deleteEntry(file), refused);
    await assert.rejects(
      service.copyEntry({ sourcePath: file, destDir: "" }),
      refused
    );
    await assert.rejects(
      service.copyEntry({ sourcePath: "local.txt", destDir: outside }),
      refused
    );
    await assert.rejects(
      service.moveEntry({ sourcePath: file, destDir: "" }),
      refused
    );
    await assert.rejects(
      service.moveEntry({ sourcePath: "local.txt", destDir: outside }),
      refused
    );
    await assert.rejects(service.getDiff(file), refused);
    await assert.rejects(service.stageFile(file), refused);
    await assert.rejects(service.unstageFile(file), refused);
    await assert.rejects(service.discardFile(file), refused);
    await assert.rejects(service.getFileHistory(file), refused);
    const search = await service.searchWorkspace({
      query: "findable-external-text",
      scope: "both",
    });
    assert.deepStrictEqual(search.results, []);
    assert.deepStrictEqual(fs.readdirSync(outside).sort(), [
      ".git",
      "note.txt",
    ]);
  });

  test("refuses a link in a trusted folder that points outside it", async function () {
    const { outside, trusted, service } = setupFolders();
    const folder = path.join(outside, "trusted");
    const elsewhere = path.join(outside, "elsewhere");
    fs.mkdirSync(folder);
    fs.mkdirSync(elsewhere);
    writeFile(elsewhere, "secret.txt");
    const link = path.join(folder, "link");
    await symlinkOrSkip(this, elsewhere, link, "dir");
    trusted.push(folder);

    const result = await service.readFile(path.join(link, "secret.txt"));
    assert.strictEqual(result.reason, "Path not allowed");
    assert.strictEqual(result.content, "");
    await assert.rejects(list(service, link), WorkspaceTreeBadRequestError);
    assert.deepStrictEqual((await list(service, folder)).entries, []);
  });

  test("compares real paths through a linked parent", async function () {
    const { outside, trusted, service } = setupFolders();
    const real = path.join(outside, "private");
    const folder = path.join(real, "scratch");
    fs.mkdirSync(folder, { recursive: true });
    const file = writeFile(folder, "note.txt");
    const alias = path.join(outside, "alias");
    await symlinkOrSkip(this, real, alias, "dir");

    for (const [root, requested] of [
      [folder, path.join(alias, "scratch", "note.txt")],
      [path.join(alias, "scratch"), file],
    ]) {
      trusted.splice(0, trusted.length, root);
      const result = await service.readFile(requested);
      assert.strictEqual(result.content, "hello");
      assert.strictEqual(result.path, viewerPathOf(file));
    }
  });

  test("marks an untrusted folder requested as a file external", async () => {
    const { outside, service } = setupFolders();
    fs.mkdirSync(path.join(outside, "dir"));

    const result = await service.readFile(path.join(outside, "dir"));

    assert.strictEqual(result.external, true);
    assert.strictEqual(result.approvalRequired, undefined);
  });

  test("lists a workspace folder reached through a linked parent", async function () {
    const { workspace, outside, service } = setupFolders();
    fs.mkdirSync(path.join(workspace, "src"));
    writeFile(path.join(workspace, "src"), "a.txt");
    const alias = path.join(outside, "alias");
    await symlinkOrSkip(this, workspace, alias, "dir");

    const listing = await list(service, path.join(alias, "src"));

    assert.strictEqual(listing.path, "src");
    assert.strictEqual(listing.external, undefined);
    assert.deepStrictEqual(
      listing.entries.map((entry) => entry.path),
      ["src/a.txt"]
    );
  });

  test("knows the workspace when its folder is configured in another case", async function () {
    const { outside } = setupFolders();
    const onDisk = path.join(outside, "project");
    fs.mkdirSync(onDisk);
    const configured = path.join(outside, "PROJECT");
    if (!fs.existsSync(configured)) this.skip();
    const file = writeFile(onDisk, "a.txt");
    const service = new HostedWorkspaceViewerService(
      configured,
      [],
      undefined,
      () => []
    );

    const opened = await service.readFile(file);
    assert.strictEqual(opened.content, "hello");
    assert.strictEqual(opened.path, "a.txt");
    assert.strictEqual(opened.external, undefined);
    assert.strictEqual((await list(service, onDisk)).path, "");
  });

  test("opens a file granted once read-only, and nothing else", async () => {
    const { outside, service } = setupFolders();
    const file = writeFile(outside, "note.txt");
    const sibling = writeFile(outside, "sibling.txt");
    const image = writeFile(outside, "shot.png");
    await assert.rejects(service.getRawMedia(image), { statusCode: 403 });
    oneTimeFileGrantRegistry.grant(file);
    oneTimeFileGrantRegistry.grant(image);

    const opened = await service.readFile(file);
    assert.strictEqual(opened.content, "hello");
    assert.strictEqual(opened.readOnly, true);
    assert.strictEqual(
      opened.reason,
      "This file was opened once and is read-only"
    );
    assert.strictEqual(opened.external, true);
    assert.strictEqual(opened.parentListable, false);
    assert.strictEqual(service.resolveWorkspacePath(file), file);
    assert.strictEqual(
      (await service.getRawMedia(image)).kind,
      WORKSPACE_RAW_MEDIA_SOURCE_KINDS.WORKING_TREE
    );
    assert.strictEqual(
      (await service.readFile(sibling)).approvalRequired,
      true
    );
    await assert.rejects(list(service, outside), WorkspaceTreeBadRequestError);
    await assert.rejects(
      service.saveFile({
        path: file,
        content: "x",
        baseModifiedAt: opened.modifiedAt!,
      }),
      WorkspaceViewerRefusedError
    );

    oneTimeFileGrantRegistry.clear();
    assert.strictEqual((await service.readFile(file)).approvalRequired, true);
    await assert.rejects(service.getRawMedia(image), { statusCode: 403 });
  });

  test("serves media from a trusted folder", async () => {
    const { outside, trusted, service } = setupFolders();
    const image = writeFile(outside, "shot.png");
    trusted.push(outside);

    const response = await service.readFile(image);
    assert.ok(response.media);
    assert.strictEqual(response.external, true);
    assert.strictEqual(
      (await service.getRawMedia(response.path)).kind,
      WORKSPACE_RAW_MEDIA_SOURCE_KINDS.WORKING_TREE
    );
  });

  test("refuses a folder requested as a file", async () => {
    const { workspace, outside, trusted, service } = setupFolders();
    fs.mkdirSync(path.join(workspace, "dir"));
    fs.mkdirSync(path.join(outside, "dir"));
    trusted.push(outside);

    for (const requested of ["dir", path.join(outside, "dir")]) {
      const result = await service.readFile(requested);
      assert.strictEqual(result.reason, "Not a regular file");
      await assert.rejects(
        service.saveFile({
          path: requested,
          content: "x",
          baseModifiedAt: null,
        }),
        WorkspaceViewerRefusedError
      );
    }
  });

  test("refuses a FIFO without hanging", async function () {
    if (process.platform === "win32") this.skip();
    const { workspace, outside, trusted, service } = setupFolders();
    execFileSync("mkfifo", [path.join(workspace, "pipe")]);
    execFileSync("mkfifo", [path.join(outside, "pipe")]);
    trusted.push(outside);

    for (const requested of ["pipe", path.join(outside, "pipe")]) {
      const result = await service.readFile(requested);
      assert.strictEqual(result.reason, "Not a regular file");
      // Watching a FIFO blocks the process on macOS.
      assert.strictEqual(service.resolveWatchablePath(requested), undefined);
      await assert.rejects(
        service.saveFile({
          path: requested,
          content: "x",
          baseModifiedAt: null,
        }),
        WorkspaceViewerRefusedError
      );
    }
  });

  test("watches a file that can be viewed, also before it exists", () => {
    const { workspace, outside, trusted, service } = setupFolders();
    const file = writeFile(outside, "note.txt");
    fs.mkdirSync(path.join(workspace, "dir"));

    assert.strictEqual(service.resolveWatchablePath(file), undefined);
    trusted.push(outside);
    assert.strictEqual(service.resolveWatchablePath(file), file);
    assert.strictEqual(
      service.resolveWatchablePath("later.txt"),
      path.join(workspace, "later.txt")
    );
    assert.strictEqual(service.resolveWatchablePath("dir"), undefined);
  });

  test("names a refused workspace file by its workspace path", async function () {
    const { workspace, outside, service } = setupFolders();
    fs.writeFileSync(path.join(workspace, "data.bin"), Buffer.from([0, 1]));
    const alias = path.join(outside, "alias");
    await symlinkOrSkip(this, workspace, alias, "dir");

    const result = await service.readFile(path.join(alias, "data.bin"));

    assert.strictEqual(result.reason, "Binary file");
    assert.strictEqual(result.path, "data.bin");
    await service.deleteEntry(result.path);
    assert.strictEqual(fs.existsSync(path.join(workspace, "data.bin")), false);
  });

  test("keeps an external file with a secret read-only on the server", async () => {
    const { outside, trusted, service } = setupFolders();
    const secret = "external-viewer-secret-value";
    const redactor = new RunSecretRedactor();
    redactor.addResolvedValues({ API_KEY: secret });
    releaseRedactor = secretRedactionService.register(redactor);
    const file = writeFile(outside, "config.txt", `key=${secret}`);
    trusted.push(outside);

    const opened = await service.readFile(file);
    assert.strictEqual(opened.readOnly, true);
    assert.ok(!opened.content.includes(secret));
    await assert.rejects(
      service.saveFile({
        path: file,
        content: "key=other",
        baseModifiedAt: opened.modifiedAt!,
      }),
      WorkspaceViewerRefusedError
    );
    assert.strictEqual(fs.readFileSync(file, "utf8"), `key=${secret}`);
  });

  test("lists a trusted folder with absolute paths and a trusted parent only", async () => {
    const { outside, trusted, service } = setupFolders();
    const folder = path.join(outside, "trusted");
    const child = path.join(folder, "child");
    fs.mkdirSync(child, { recursive: true });
    writeFile(child, "note.txt");
    trusted.push(folder);

    const top = await list(service, folder);
    assert.strictEqual(top.path, viewerPathOf(folder));
    assert.strictEqual(top.parentPath, null);
    assert.strictEqual(top.external, true);
    assert.strictEqual(top.isGitRepo, false);
    assert.deepStrictEqual(
      top.entries.map((entry) => entry.path),
      [viewerPathOf(child)]
    );

    const below = await list(service, child);
    assert.strictEqual(below.parentPath, viewerPathOf(folder));
    assert.strictEqual(below.externalRootPath, viewerPathOf(folder));
    assert.deepStrictEqual(
      below.entries.map((entry) => entry.path),
      [viewerPathOf(path.join(child, "note.txt"))]
    );

    trusted.length = 0;
    await assert.rejects(list(service, folder), WorkspaceTreeBadRequestError);
    await assert.rejects(
      service.listDirectory({ listingId: top.listingId, offset: 0 }),
      WorkspaceTreeExpiredError
    );
  });

  test("marks a missing outside file external without asking for approval", async () => {
    const { workspace, outside, trusted, service } = setupFolders();
    for (const folder of [outside, path.join(outside, "trusted")]) {
      const missing = await service.readFile(path.join(folder, "missing.txt"));
      assert.strictEqual(missing.reason, "File not found");
      assert.strictEqual(missing.external, true);
      assert.strictEqual(missing.approvalRequired, undefined);
      trusted.push(outside);
    }

    const inside = await service.readFile(path.join(workspace, "missing.txt"));
    assert.strictEqual(inside.reason, "File not found");
    assert.strictEqual(inside.external, undefined);
  });

  test("refuses delete, move, and copy in a trusted outside folder", async () => {
    const { outside, trusted, service } = setupFolders();
    trusted.push(outside);
    const file = writeFile(outside, "note.txt");

    await assert.rejects(service.deleteEntry(file), /Path not allowed/);
    await assert.rejects(
      service.moveEntry({
        sourcePath: file,
        destDir: outside,
        newName: "b.txt",
      })
    );
    await assert.rejects(
      service.copyEntry({
        sourcePath: file,
        destDir: outside,
        newName: "c.txt",
      })
    );
    assert.deepStrictEqual(fs.readdirSync(outside), ["note.txt"]);
  });

  suite("in a runtime worktree", () => {
    let handle: RuntimeTrustedRootHandle | undefined;

    teardown(() => handle?.release());

    async function setupWorktree() {
      const folders = setupFolders();
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
      git(folders.workspace, "init");
      git(folders.workspace, "config", "user.name", "ctrlyoke Test");
      git(folders.workspace, "config", "user.email", "ctrlyoke@example.com");
      fs.mkdirSync(path.join(folders.workspace, "src"));
      writeFile(path.join(folders.workspace, "src"), "note.txt");
      git(folders.workspace, "add", ".");
      git(folders.workspace, "commit", "-m", "Add note");
      const worktree = path.join(folders.outside, "lane");
      git(folders.workspace, "worktree", "add", "-b", "lane", worktree);
      handle = await runtimeTrustedRootRegistry.register({
        rootPath: worktree,
        repositoryRoot: folders.workspace,
      });
      return { ...folders, worktree: handle.rootPath };
    }

    test("gives the top no parent and a folder below it one", async () => {
      const { worktree, service } = await setupWorktree();

      const top = await list(service, worktree);
      assert.strictEqual(top.parentPath, null);
      assert.strictEqual(top.external, undefined);

      const below = await list(service, path.join(worktree, "src"));
      assert.strictEqual(below.parentPath, viewerPathOf(worktree));
      // The breadcrumb links to the worktree and nothing above it.
      assert.strictEqual(below.externalRootPath, viewerPathOf(worktree));
      assert.strictEqual(below.external, undefined);
    });

    test("allows delete, move, and copy", async () => {
      const { worktree, service } = await setupWorktree();
      const source = path.join(worktree, "src", "note.txt");

      await service.copyEntry({
        sourcePath: source,
        destDir: worktree,
        newName: "copy.txt",
      });
      await service.moveEntry({
        sourcePath: path.join(worktree, "copy.txt"),
        destDir: worktree,
        newName: "moved.txt",
      });
      await service.deleteEntry(source);

      assert.ok(fs.existsSync(path.join(worktree, "moved.txt")));
      assert.ok(!fs.existsSync(path.join(worktree, "copy.txt")));
      assert.ok(!fs.existsSync(source));
    });

    test("shows a file's history and its diff", async () => {
      const { worktree, service } = await setupWorktree();
      const file = viewerPathOf(path.join(worktree, "src", "note.txt"));

      const history = await service.getFileHistory(file);
      assert.deepStrictEqual(
        history.entries.map((entry) => [entry.subject, entry.path]),
        [["Add note", file]]
      );

      const diff = await service.getFileHistoryDiff(
        file,
        history.entries[0].hash
      );
      assert.strictEqual(diff.path, file);
    });
  });
});
