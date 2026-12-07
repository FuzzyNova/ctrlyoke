import * as assert from "assert";
import { execFileSync } from "child_process";
import { suite, test, setup, teardown } from "mocha";
import { resolveTestRunPlacement } from "../../core/orchestration/InlineTestRunPlacement";
import type { PromptFile, WorktreeConfig } from "../../types/CtrlYokeTypes";
import {
  isolateDescendantWorktree,
  isolatedManagedWorktree,
} from "../../utils/TestRunPlacement";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const def = (worktree?: WorktreeConfig): PromptFile =>
  ({
    steps: [{ prompt: "x" }],
    ...(worktree === undefined ? {} : { worktree }),
  }) as PromptFile;

suite("isolateDescendantWorktree (I11)", () => {
  test("leaves an inheriting child, and returns the same object", () => {
    const child = def();
    assert.strictEqual(isolateDescendantWorktree(child), child);
  });

  test("drops worktree: false so the child inherits the test checkout", () => {
    const child = def(false);
    const isolated = isolateDescendantWorktree(child);
    assert.strictEqual("worktree" in isolated, false);
    assert.strictEqual(child.worktree, false, "the input is not changed");
  });

  test("a managed worktree never merges and keeps its base, setup and keep", () => {
    assert.deepStrictEqual(
      isolateDescendantWorktree(
        def({ mode: "managed", merge: true, base: "b", setup: "s", keep: true })
      ).worktree,
      { mode: "managed", base: "b", setup: "s", merge: false, keep: true }
    );
    assert.deepStrictEqual(isolateDescendantWorktree(def(true)).worktree, {
      mode: "managed",
      merge: false,
    });
  });

  test("a named worktree becomes a fresh managed one with its base and setup", () => {
    assert.deepStrictEqual(
      isolateDescendantWorktree(
        def({ mode: "named", branch: "mine", directory: "d", base: "b" })
      ).worktree,
      { mode: "managed", base: "b", merge: false }
    );
    assert.deepStrictEqual(isolateDescendantWorktree(def("mine")).worktree, {
      mode: "managed",
      merge: false,
    });
  });

  test("a preset reference is isolated as the preset its own catalog names", () => {
    const child = {
      ...def({ use: "lane" }),
      worktreePresets: {
        lane: { mode: "named" as const, branch: "mine", setup: "s" },
      },
    };
    assert.deepStrictEqual(isolateDescendantWorktree(child).worktree, {
      mode: "managed",
      setup: "s",
      merge: false,
    });
    // One that names no preset is left for the launch to refuse.
    const dangling = def({ use: "missing" });
    assert.strictEqual(isolateDescendantWorktree(dangling), dangling);
  });

  test("keeps the parser's non-enumerable properties", () => {
    const child = def(false);
    Object.defineProperty(child, "warnings", { value: [], enumerable: false });
    const isolated = isolateDescendantWorktree(child) as unknown as {
      warnings: unknown[];
    };
    assert.deepStrictEqual(isolated.warnings, []);
  });

  test("a test root's worktree is kept", () => {
    assert.strictEqual(isolatedManagedWorktree({}, true).keep, true);
  });
});

suite("resolveTestRunPlacement (I11)", () => {
  let workspace: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", workspace, ...args], {
      encoding: "utf8",
    }).trim();

  setup(() => {
    workspace = makeTempDir("ctrlyoke-test-placement-");
    execFileSync("git", ["init", workspace], { stdio: "ignore" });
    git("config", "user.name", "Tests");
    git("config", "user.email", "t@e.com");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-q", "-m", "init");
  });
  teardown(() => removeTempDir(workspace));

  test("planning creates no worktree or branch, as a Dry Run does not", async () => {
    const worktrees = git("worktree", "list", "--porcelain");
    const branches = git("branch", "--list");
    const placement = await resolveTestRunPlacement({
      definition: def({ mode: "managed", merge: true }),
      ancestors: [def()],
      checkoutRoot: workspace,
    });
    assert.strictEqual(placement.kind, "isolated");
    assert.strictEqual(git("worktree", "list", "--porcelain"), worktrees);
    assert.strictEqual(git("branch", "--list"), branches);
  });

  test("a top-level preset reference places the test as its preset; one that names none is refused", async () => {
    const root = {
      ...def(),
      worktreePresets: { lane: { mode: "managed" as const, setup: "s" } },
    };
    assert.deepStrictEqual(
      await resolveTestRunPlacement({
        definition: def(),
        ancestors: [{ ...root, worktree: { use: "lane" } }],
        checkoutRoot: workspace,
      }),
      {
        kind: "isolated",
        worktree: { mode: "managed", setup: "s", merge: false, keep: true },
      }
    );
    await assert.rejects(
      resolveTestRunPlacement({
        definition: def({ use: "missing" }),
        ancestors: [root],
        checkoutRoot: workspace,
      }),
      /worktree: Preset 'missing' isn't defined in this workflow\./
    );
  });

  test("the nearest enclosing worktree decides an inheriting child", async () => {
    const placement = await resolveTestRunPlacement({
      definition: def(),
      ancestors: [
        def({ mode: "managed", setup: "root-setup" }),
        def({ mode: "managed", setup: "middle-setup" }),
      ],
      checkoutRoot: workspace,
    });
    assert.deepStrictEqual(placement, {
      kind: "isolated",
      worktree: {
        mode: "managed",
        setup: "middle-setup",
        merge: false,
        keep: true,
      },
    });
  });

  test("a middle level of worktree: false puts an inheriting child in the workspace", async () => {
    const placement = await resolveTestRunPlacement({
      definition: def(),
      ancestors: [def({ mode: "managed" }), def(false)],
      checkoutRoot: workspace,
    });
    assert.strictEqual(placement.kind, "workspace");
  });

  test("a top-level parent resolves defaults.worktree when it states none", async () => {
    const withDefault = await resolveTestRunPlacement({
      definition: def(),
      ancestors: [def()],
      defaultWorktree: { mode: "managed", setup: "from-default" },
      checkoutRoot: workspace,
    });
    assert.strictEqual(withDefault.kind, "isolated");
    const without = await resolveTestRunPlacement({
      definition: def(),
      ancestors: [def()],
      checkoutRoot: workspace,
    });
    assert.strictEqual(without.kind, "workspace");
  });

  test("an authored {{var}} base is not checked here", async () => {
    const placement = await resolveTestRunPlacement({
      definition: def({ mode: "managed", base: "{{branch}}" }),
      ancestors: [def()],
      checkoutRoot: workspace,
    });
    assert.strictEqual(placement.kind, "isolated");
  });
});
