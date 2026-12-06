import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, teardown } from "mocha";
import { WORKTREE_MODES } from "../../types/DashboardConstants";
import type {
  WorktreeDefaultConfig,
  WorkingFileWorktreeRuntime,
} from "../../types/CtrlYokeTypes";
import {
  resolveWorktreeForWorkspace,
  resolveWorktreeSelection,
  recordedWorktreeConfigForContinue,
  resolveWorktreeForStart,
  inheritsParentExecutionRoot,
} from "../../utils/WorktreeResolution";
import { WorktreePresetUnresolvedError } from "../../types/WorktreePresetResolver";

suite("WorktreeResolution", () => {
  test("refuses a preset reference rather than run in the plain checkout", async () => {
    assert.throws(
      () => resolveWorktreeSelection({ use: "lane" }, false),
      (error: Error) =>
        error instanceof WorktreePresetUnresolvedError &&
        error.message ===
          "worktree: Preset 'lane' isn't defined in this workflow."
    );
    await assert.rejects(
      resolveWorktreeForStart({ use: "lane" }, false, [], undefined, false),
      WorktreePresetUnresolvedError
    );
    // A settings default that names a preset is refused too, never dropped.
    assert.throws(
      () => resolveWorktreeSelection(undefined, { use: "lane" }),
      (error: Error) => error.message.startsWith("defaults.worktree: ")
    );
  });

  test("continues a recorded named directory branch with current setup after defaults change", () => {
    const recorded = {
      mode: WORKTREE_MODES.NAMED,
      directory: "bug-fix",
      branchName: "recorded-branch",
      executionCheckoutRoot: "/repo.worktrees/bug-fix",
      baseCommit: "captured-base",
      comparisonBaseLabel: "origin/main",
    } as WorkingFileWorktreeRuntime;
    const result = recordedWorktreeConfigForContinue(recorded, {
      mode: WORKTREE_MODES.NAMED,
      branch: "new-default-branch",
      setup: "npm ci",
    });

    assert.deepStrictEqual(result, {
      mode: WORKTREE_MODES.NAMED,
      directory: "/repo.worktrees/bug-fix",
      branch: "recorded-branch",
      base: "origin/main",
      setup: "npm ci",
    });
    assert.strictEqual(
      recordedWorktreeConfigForContinue(recorded, false),
      undefined,
      "a disabled current config still takes the worktree abandonment path"
    );
  });

  test("applies the recorded worktree only to continuation starts", async () => {
    const recorded = {
      mode: WORKTREE_MODES.NAMED,
      directory: "bug-fix",
      branchName: "recorded-branch",
      executionCheckoutRoot: "/repo.worktrees/bug-fix",
    } as WorkingFileWorktreeRuntime;
    const current = {
      mode: WORKTREE_MODES.NAMED,
      directory: "research",
      branch: "new-default-branch",
    };
    const continuation = await resolveWorktreeForStart(
      undefined,
      current,
      [{ name: "repo", fsPath: process.cwd() }],
      recorded,
      true
    );
    const fresh = await resolveWorktreeForStart(
      undefined,
      current,
      [{ name: "repo", fsPath: process.cwd() }],
      recorded,
      false
    );
    assert.deepStrictEqual(continuation.config, {
      mode: WORKTREE_MODES.NAMED,
      directory: "/repo.worktrees/bug-fix",
      branch: "recorded-branch",
    });
    assert.deepStrictEqual(fresh.config, current);
  });

  test("continues a recorded named directory without adding an absent base", () => {
    const recorded = {
      mode: WORKTREE_MODES.NAMED,
      directory: "bug-fix",
      branchName: "recorded-branch",
      executionCheckoutRoot: "/repo.worktrees/bug-fix",
      baseCommit: "captured-base",
    } as WorkingFileWorktreeRuntime;

    assert.deepStrictEqual(
      recordedWorktreeConfigForContinue(recorded, {
        mode: WORKTREE_MODES.NAMED,
        branch: "new-default-branch",
      }),
      {
        mode: WORKTREE_MODES.NAMED,
        directory: "/repo.worktrees/bug-fix",
        branch: "recorded-branch",
      }
    );
  });

  test("continues with the recorded comparison base origin/main", () => {
    const recorded = {
      mode: WORKTREE_MODES.NAMED,
      directory: "bug-fix",
      branchName: "recorded-branch",
      executionCheckoutRoot: "/repo.worktrees/bug-fix",
      baseCommit: "captured-base",
      comparisonBaseLabel: "origin/main",
    } as WorkingFileWorktreeRuntime;

    assert.strictEqual(
      recordedWorktreeConfigForContinue(recorded, {
        mode: WORKTREE_MODES.NAMED,
        branch: "new-default-branch",
      })?.base,
      "origin/main"
    );
  });

  const temporaryDirectories: string[] = [];

  teardown(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true }))
    );
  });

  async function ineligibleRoot(): Promise<string> {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-worktree-resolution-")
    );
    temporaryDirectories.push(root);
    return root;
  }

  test("omission inherits the settings default", () => {
    const defaultValue: WorktreeDefaultConfig = {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/default",
      base: "main",
      setup: "npm ci",
    };

    assert.deepStrictEqual(resolveWorktreeSelection(undefined, defaultValue), {
      origin: "default",
      config: defaultValue,
    });
  });

  test("authored false overrides a configured default", () => {
    assert.deepStrictEqual(
      resolveWorktreeSelection(false, {
        mode: WORKTREE_MODES.MANAGED,
        base: "main",
      }),
      { origin: "authored" }
    );
  });

  test("normalizes authored managed shorthand and preserves managed options", () => {
    assert.deepStrictEqual(resolveWorktreeSelection(true, false), {
      origin: "authored",
      config: { mode: WORKTREE_MODES.MANAGED },
    });
    assert.deepStrictEqual(
      resolveWorktreeSelection(
        {
          mode: WORKTREE_MODES.MANAGED,
          keep: true,
          base: "main",
          setup: "npm ci",
        },
        false
      ),
      {
        origin: "authored",
        config: {
          mode: WORKTREE_MODES.MANAGED,
          keep: true,
          base: "main",
          setup: "npm ci",
        },
      }
    );
  });

  test("authored worktree hard-fails in an ineligible workspace", async () => {
    const root = await ineligibleRoot();
    await assert.rejects(
      resolveWorktreeForWorkspace("feature/authored", false, [
        { name: "root", fsPath: root },
      ]),
      /requires a Git repository/
    );
  });

  test("inherited worktree degrades and records the eligibility notice", async () => {
    const root = await ineligibleRoot();
    const result = await resolveWorktreeForWorkspace(
      undefined,
      { mode: WORKTREE_MODES.MANAGED, base: "main" },
      [{ name: "root", fsPath: root }]
    );

    assert.strictEqual(result.origin, "default");
    assert.strictEqual(result.config, undefined);
    assert.match(
      result.notice ?? "",
      /Configured worktree default did not apply/
    );
    assert.match(result.notice ?? "", /requires a Git repository/);
  });

  test("sub-option defaults are retained for named defaults", () => {
    const result = resolveWorktreeSelection(undefined, {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/named",
      base: "origin/main",
      setup: "pnpm install",
    });

    assert.deepStrictEqual(result.config, {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/named",
      base: "origin/main",
      setup: "pnpm install",
    });
  });

  test("normalizes a named directory and rejects invalid directory values", () => {
    assert.deepStrictEqual(
      resolveWorktreeSelection(
        {
          mode: WORKTREE_MODES.NAMED,
          branch: "feature",
          directory: "  research  ",
        },
        false
      ).config,
      {
        mode: WORKTREE_MODES.NAMED,
        branch: "feature",
        directory: "research",
      }
    );
    for (const directory of [
      "",
      "  ",
      "relative/path",
      "relative\\path",
      "..",
      "a:b",
    ]) {
      assert.throws(
        () =>
          resolveWorktreeSelection(
            { mode: WORKTREE_MODES.NAMED, branch: "feature", directory },
            false
          ),
        /directory/
      );
    }
  });

  test("managed worktree config drops directory", () => {
    assert.deepStrictEqual(
      resolveWorktreeSelection(
        { mode: WORKTREE_MODES.MANAGED, directory: "research" } as never,
        false
      ).config,
      { mode: WORKTREE_MODES.MANAGED }
    );
  });

  test("reuses the workflow worktree schema for settings defaults", async () => {
    const settingsSchemaPath = path.resolve(
      __dirname,
      "../../../schemas/settings-schema.json"
    );
    const workflowSchemaPath = path.resolve(
      __dirname,
      "../../../schemas/workflow-schema.json"
    );
    const settingsSchema = JSON.parse(
      await fs.readFile(settingsSchemaPath, "utf8")
    ) as {
      properties: {
        defaults: {
          properties: { worktree: { $ref: string } };
        };
      };
    };
    const workflowSchema = JSON.parse(
      await fs.readFile(workflowSchemaPath, "utf8")
    ) as {
      $defs: {
        worktreeConfig: {
          oneOf: Array<{ $ref?: string; properties?: Record<string, unknown> }>;
        };
        worktreeConfigForm: {
          oneOf: Array<{ $ref?: string; properties?: Record<string, unknown> }>;
        };
        managedWorktreeConfig: { properties?: Record<string, unknown> };
        namedWorktreeConfig: { properties?: Record<string, unknown> };
      };
    };
    const resolved: Record<string, { properties?: Record<string, unknown> }> = {
      "#/$defs/managedWorktreeConfig":
        workflowSchema.$defs.managedWorktreeConfig,
      "#/$defs/namedWorktreeConfig": workflowSchema.$defs.namedWorktreeConfig,
    };
    const variants = workflowSchema.$defs.worktreeConfigForm.oneOf.map(
      (variant) =>
        variant.$ref && resolved[variant.$ref]
          ? resolved[variant.$ref]
          : variant
    );

    assert.strictEqual(
      settingsSchema.properties.defaults.properties.worktree.$ref,
      // Settings (v3) and the workflow schema (v2) are versioned separately,
      // so the ref names the workflow version explicitly.
      "../v2/workflow.json#/$defs/worktreeConfig"
    );
    const managed = variants.find(
      (variant) => variant.properties && "merge" in variant.properties
    );
    const named = variants.find(
      (variant) => variant.properties && "branch" in variant.properties
    );
    assert.ok(managed);
    assert.ok(named);
    assert.ok(named.properties && "directory" in named.properties);
    assert.ok(managed.properties && !("directory" in managed.properties));
  });

  suite("inheritsParentExecutionRoot", () => {
    test("is the omission of `worktree` under a parent execution", () => {
      assert.strictEqual(inheritsParentExecutionRoot({}, true), true);
      assert.strictEqual(
        inheritsParentExecutionRoot({ steps: [] }, true),
        true
      );
    });

    test("treats an explicit placement, `false` included, as its own", () => {
      for (const worktree of [false, true, "branch", { mode: "managed" }]) {
        assert.strictEqual(
          inheritsParentExecutionRoot({ worktree }, true),
          false
        );
      }
    });

    test("never inherits without a parent execution", () => {
      assert.strictEqual(inheritsParentExecutionRoot({}, false), false);
    });
  });
});
