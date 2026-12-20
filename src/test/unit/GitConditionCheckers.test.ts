import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import {
  BUILT_IN_CONDITION_CHECKERS,
  type ConditionCheckerContext,
  type ConditionCheckerResult,
} from "../../core/conditions/BuiltInCheckers";
import {
  BUILT_IN_CHECKER_NAMES,
  type BuiltInCheckerName,
} from "../../types/BuiltInConditionCheckers";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

/** Neutral identity and line-ending settings so fixtures never read the developer's git config. */
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
    { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
}

function write(cwd: string, file: string, content: string): void {
  fs.writeFileSync(path.join(cwd, file), content);
}

function commitAll(cwd: string, message: string): string {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

function initRepo(cwd: string): void {
  git(cwd, "init", "-q", "-b", "main");
}

suite("Git condition checkers", () => {
  const dirs: string[] = [];
  const newDir = (): string => {
    const dir = makeTempDir("ctrlyoke-git-checkers-");
    dirs.push(dir);
    return dir;
  };
  const newRepo = (): string => {
    const dir = newDir();
    initRepo(dir);
    return dir;
  };

  teardown(() => {
    for (const dir of dirs.splice(0)) removeTempDir(dir);
  });

  function run(
    name: BuiltInCheckerName,
    cwd: string,
    startHead?: string
  ): Promise<ConditionCheckerResult> {
    const context: ConditionCheckerContext = {
      cwd,
      startHead,
      params: {},
      env: {},
      timeoutMs: 20_000,
      signal: new AbortController().signal,
    };
    return BUILT_IN_CONDITION_CHECKERS[name](context);
  }

  const passes = (result: ConditionCheckerResult) => {
    assert.deepStrictEqual(result, { stdout: "", stderr: "", exitCode: 0 });
  };

  test("every checker fails with a reason outside a git repository", async () => {
    const dir = newDir();
    for (const name of Object.values(BUILT_IN_CHECKER_NAMES)) {
      const result = await run(name, dir);
      assert.strictEqual(result.exitCode, 0, name);
      assert.match(result.stdout, /not a git repository/, name);
    }
  });

  suite("made-commits", () => {
    test("fails on a clean tree with no new commit", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      const result = await run("made-commits", dir, start);
      assert.strictEqual(result.exitCode, 0);
      assert.ok(
        result.stdout.includes(`No new commit since ${start.slice(0, 7)}`)
      );
      assert.ok(!result.stdout.includes("Uncommitted"));
    });

    test("fails on new commits with a dirty tree", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      write(dir, "b.txt", "b\n");
      commitAll(dir, "second");
      write(dir, "c.txt", "c\n");
      const result = await run("made-commits", dir, start);
      assert.ok(!result.stdout.includes("No new commit"));
      assert.ok(result.stdout.includes("Uncommitted changes:"));
      assert.ok(result.stdout.includes("?? c.txt"));
    });

    test("says both things when nothing was committed and the tree is dirty", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      write(dir, "a.txt", "changed\n");
      const result = await run("made-commits", dir, start);
      assert.ok(result.stdout.includes("No new commit"));
      assert.ok(result.stdout.includes(" M a.txt"));
    });

    test("passes on new commits with a clean tree", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      write(dir, "b.txt", "b\n");
      commitAll(dir, "second");
      passes(await run("made-commits", dir, start));
    });

    test("without a start commit passes only on a clean tree with a HEAD", async () => {
      const dir = newRepo();
      // No commits yet: HEAD does not exist.
      const unborn = await run("made-commits", dir);
      assert.match(unborn.stdout, /No commit exists yet/);
      write(dir, "a.txt", "a\n");
      const dirtyUnborn = await run("made-commits", dir);
      assert.match(dirtyUnborn.stdout, /No commit exists yet/);
      assert.ok(dirtyUnborn.stdout.includes("?? a.txt"));
      commitAll(dir, "initial");
      passes(await run("made-commits", dir));
      write(dir, "b.txt", "b\n");
      const dirty = await run("made-commits", dir);
      assert.ok(dirty.stdout.includes("?? b.txt"));
      assert.ok(!dirty.stdout.includes("No commit"));
    });
  });

  suite("clean-tree", () => {
    test("passes on a clean tree and lists dirty paths otherwise", async () => {
      const dir = newRepo();
      passes(await run("clean-tree", dir));
      write(dir, "a.txt", "a\n");
      commitAll(dir, "initial");
      passes(await run("clean-tree", dir));
      write(dir, "a.txt", "changed\n");
      write(dir, "new.txt", "n\n");
      const result = await run("clean-tree", dir);
      assert.strictEqual(result.exitCode, 0);
      assert.ok(result.stdout.includes(" M a.txt"));
      assert.ok(result.stdout.includes("?? new.txt"));
    });
  });

  suite("no-git-operation", () => {
    function conflictedMerge(dir: string): void {
      write(dir, "f.txt", "base\n");
      commitAll(dir, "base");
      git(dir, "checkout", "-q", "-b", "other");
      write(dir, "f.txt", "other\n");
      commitAll(dir, "other");
      git(dir, "checkout", "-q", "main");
      write(dir, "f.txt", "main\n");
      commitAll(dir, "main");
      assert.throws(() => git(dir, "merge", "other"));
    }

    test("passes in a plain repository", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      commitAll(dir, "initial");
      passes(await run("no-git-operation", dir));
    });

    test("detects a real conflicted merge and passes after it is aborted", async () => {
      const dir = newRepo();
      conflictedMerge(dir);
      const result = await run("no-git-operation", dir);
      assert.strictEqual(result.exitCode, 0);
      assert.match(result.stdout, /middle of a merge/);
      git(dir, "merge", "--abort");
      passes(await run("no-git-operation", dir));
    });

    test("detects a rebase in progress", async () => {
      const dir = newRepo();
      write(dir, "f.txt", "base\n");
      commitAll(dir, "base");
      git(dir, "checkout", "-q", "-b", "other");
      write(dir, "f.txt", "other\n");
      commitAll(dir, "other");
      git(dir, "checkout", "-q", "main");
      write(dir, "f.txt", "main\n");
      commitAll(dir, "main");
      git(dir, "checkout", "-q", "other");
      assert.throws(() => git(dir, "rebase", "main"));
      assert.match((await run("no-git-operation", dir)).stdout, /rebase/);
      git(dir, "rebase", "--abort");
      passes(await run("no-git-operation", dir));
    });

    test("detects a merge from a linked worktree", async () => {
      const dir = newRepo();
      write(dir, "f.txt", "base\n");
      commitAll(dir, "base");
      git(dir, "branch", "other");
      write(dir, "f.txt", "main\n");
      commitAll(dir, "main");
      const linked = newDir();
      fs.rmSync(linked, { recursive: true });
      git(dir, "worktree", "add", "-q", linked, "other");
      write(linked, "f.txt", "other\n");
      commitAll(linked, "other");
      assert.throws(() => git(linked, "merge", "main"));
      assert.match((await run("no-git-operation", linked)).stdout, /merge/);
      passes(await run("no-git-operation", dir));
    });
  });

  suite("no-conflict-markers", () => {
    const MARKERS = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n";

    test("catches a committed conflict block since the start commit", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      passes(await run("no-conflict-markers", dir, start));
      write(dir, "a.txt", `a\n${MARKERS}`);
      commitAll(dir, "oops");
      const result = await run("no-conflict-markers", dir, start);
      assert.strictEqual(result.exitCode, 0);
      assert.match(result.stdout, /a\.txt:2: leftover conflict marker/);
      assert.match(result.stdout, /a\.txt:4: leftover conflict marker/);
      assert.match(result.stdout, /a\.txt:6: leftover conflict marker/);
      // Only the reports, not the echoed content lines.
      assert.ok(!result.stdout.includes("+<<<<<<<"));
    });

    test("ignores conflict markers that were already there at the start", async () => {
      const dir = newRepo();
      write(dir, "a.txt", MARKERS);
      const start = commitAll(dir, "initial");
      write(dir, "b.txt", "b\n");
      commitAll(dir, "second");
      passes(await run("no-conflict-markers", dir, start));
    });

    test("ignores whitespace errors", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      write(dir, "a.txt", "a \ntrailing   \n");
      commitAll(dir, "whitespace");
      assert.throws(() => git(dir, "diff", "--check", start));
      passes(await run("no-conflict-markers", dir, start));
    });

    test("sees uncommitted edits to tracked files", async () => {
      const dir = newRepo();
      write(dir, "a.txt", "a\n");
      const start = commitAll(dir, "initial");
      write(dir, "a.txt", MARKERS);
      assert.match(
        (await run("no-conflict-markers", dir, start)).stdout,
        /a\.txt:1:/
      );
    });

    test("without a start commit checks the whole tree against the empty tree", async () => {
      const dir = newRepo();
      write(dir, "a.txt", `${MARKERS}`);
      commitAll(dir, "initial");
      assert.match((await run("no-conflict-markers", dir)).stdout, /a\.txt:1:/);
      const clean = newRepo();
      write(clean, "a.txt", "fine\n");
      commitAll(clean, "initial");
      passes(await run("no-conflict-markers", clean));
    });
  });
});
