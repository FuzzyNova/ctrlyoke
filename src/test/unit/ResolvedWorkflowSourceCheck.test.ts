import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import {
  ResolvedWorkflowSourceCheck,
  SOURCE_CHECK_MAX_BYTES,
  snapshotReferenceBase,
  readResolvedWorkflowSources,
  snapshotCheckoutsOf,
  snapshotSourceCandidates,
} from "../../core/orchestration/ResolvedWorkflowSourceCheck";
import type { SubWorkflowStep } from "../../types/CtrlYokeTypes";
import {
  RESOLVED_WORKFLOW_SOURCE_STATES,
  STEP_KEY_FORMAT,
} from "../../types/DashboardConstants";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { symlinkOrSkip } from "../helpers/symlinks";

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

suite("ResolvedWorkflowSourceCheck", () => {
  let root: string;
  let file: string;

  setup(async () => {
    root = await makeTempDir("ctrlyoke-source-check-");
    file = path.join(root, "child.ctrlyoke.yaml");
    await fs.writeFile(file, "steps: []\n");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  const snapshot = (sourcePath: string, text = "steps: []\n") => ({
    sourcePath,
    sourceHash: hashOf(text),
  });

  test("reports UNCHANGED, CHANGED and MISSING against the recorded hash", async () => {
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(file), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    await fs.writeFile(file, "steps: [a, b]\n");
    assert.strictEqual(
      await check.check(snapshot(file), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED
    );
    await fs.rm(file);
    assert.strictEqual(
      await check.check(snapshot(file), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
    );
    assert.strictEqual(
      await check.check(snapshot(root), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
      "a directory is not a readable source"
    );
  });

  test("rehashes when the file's stat stamp changes", async () => {
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(file), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    // A new size is a new stamp.
    await fs.writeFile(file, "steps: [x]\n");
    assert.strictEqual(
      await check.check(snapshot(file), { sourceCheckoutRoot: root }),
      RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED
    );
    assert.strictEqual(
      await check.check(snapshot(file, "steps: [x]\n"), {
        sourceCheckoutRoot: root,
      }),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
  });

  test("looks a removed worktree path up in the source checkout", async () => {
    const execution = path.join(root, "worktree");
    const source = path.join(root, "source");
    await fs.mkdir(source, { recursive: true });
    const recordedPath = path.join(execution, "child.ctrlyoke.yaml");
    await fs.writeFile(path.join(source, "child.ctrlyoke.yaml"), "steps: []\n");
    const checkouts = {
      sourceCheckoutRoot: source,
      executionCheckoutRoot: execution,
    };
    assert.deepStrictEqual(snapshotSourceCandidates(recordedPath, checkouts), [
      recordedPath,
      path.join(source, "child.ctrlyoke.yaml"),
    ]);
    assert.deepStrictEqual(snapshotSourceCandidates(recordedPath), [
      recordedPath,
    ]);
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(recordedPath), checkouts),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    assert.strictEqual(
      await check.check(snapshot(recordedPath)),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED,
      "with no checkout roots nothing is read"
    );
  });

  test("readResolvedWorkflowSources keys file wrappers that hold a copy by step id or finalStep", async () => {
    const withCopy = (sourcePath: string, text: string): SubWorkflowStep => ({
      type: "workflow",
      workflow: "child.ctrlyoke.yaml",
      resolvedWorkflow: {
        definition: { steps: [] },
        ...snapshot(sourcePath, text),
        loadedAt: 1,
      },
    });
    const same = {
      ...withCopy(file, "steps: []\n"),
      _runtime: { stepId: "p1" },
    };
    const changed = {
      ...withCopy(file, "other\n"),
      _runtime: { stepId: "p2" },
    };
    const unrecorded: SubWorkflowStep = {
      type: "workflow",
      workflow: "child.ctrlyoke.yaml",
      _runtime: { stepId: "p3" },
    };
    const inline: SubWorkflowStep = {
      type: "workflow",
      workflow: { prompt: "inline" },
      _runtime: { stepId: "p4" },
    };
    const gone = withCopy(path.join(root, "gone.yaml"), "x");
    const sources = await readResolvedWorkflowSources(
      {
        steps: [same, changed, unrecorded, inline],
        finalStep: gone,
      },
      new ResolvedWorkflowSourceCheck(),
      root
    );
    assert.deepStrictEqual(sources, {
      p1: RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED,
      p2: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
      [STEP_KEY_FORMAT.FINAL_STEP]: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
    });
    assert.strictEqual(
      await readResolvedWorkflowSources({ steps: [inline, unrecorded] }),
      undefined
    );
  });

  test("does not inspect sources outside the recorded checkout", async () => {
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(file), {
        sourceCheckoutRoot: path.join(root, "other"),
      }),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED
    );
  });

  test("does not hash an oversized source", async () => {
    class TinyCapCheck extends ResolvedWorkflowSourceCheck {
      protected override readonly maxBytes = 16;
    }
    const roots = { sourceCheckoutRoot: root };
    const text = "x".repeat(17);
    await fs.writeFile(file, text);
    assert.strictEqual(
      await new TinyCapCheck().check(snapshot(file, text), roots),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED
    );
    // At the cap it is still read.
    const atCap = "y".repeat(16);
    await fs.writeFile(file, atCap);
    assert.strictEqual(
      await new TinyCapCheck().check(snapshot(file, atCap), roots),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    assert.strictEqual(SOURCE_CHECK_MAX_BYTES, 1024 * 1024);
  });

  test("a gone worktree whose mapped source file is also gone is MISSING, not UNCHECKED", async () => {
    const execution = path.join(root, "worktree");
    const source = path.join(root, "source");
    await fs.mkdir(source, { recursive: true });
    const recordedPath = path.join(execution, "child.ctrlyoke.yaml");
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(recordedPath), {
        sourceCheckoutRoot: source,
        executionCheckoutRoot: execution,
      }),
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
    );
  });

  test("a symlink escaping the checkout is UNCHECKED, a file missing inside it is MISSING", async function () {
    const outside = await makeTempDir("ctrlyoke-source-outside-");
    try {
      const target = path.join(outside, "real.yaml");
      await fs.writeFile(target, "steps: []\n");
      const link = path.join(root, "link.yaml");
      await symlinkOrSkip(this, target, link);
      const check = new ResolvedWorkflowSourceCheck();
      const roots = { sourceCheckoutRoot: root };
      assert.strictEqual(
        await check.check(snapshot(link), roots),
        RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED
      );
      assert.strictEqual(
        await check.check(snapshot(path.join(root, "gone.yaml")), roots),
        RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
      );
    } finally {
      await removeTempDir(outside);
    }
  });

  test("readResolvedWorkflowSources keys a file member of a parallel group by its own step id", async () => {
    // A run file keeps a group's members in the flat `steps` list (the group
    // is only `parallelGroups` topology), each with its own step id.
    const member = (stepId: string, text: string): SubWorkflowStep => ({
      type: "workflow",
      workflow: "child.ctrlyoke.yaml",
      _runtime: { stepId },
      resolvedWorkflow: {
        definition: { steps: [] },
        ...snapshot(file, text),
        loadedAt: 1,
      },
    });
    const sources = await readResolvedWorkflowSources(
      {
        steps: [
          { prompt: "before", _runtime: { stepId: "p1" } },
          member("p2", "steps: []\n"),
          member("p3", "other\n"),
        ],
      },
      new ResolvedWorkflowSourceCheck(),
      root
    );
    assert.deepStrictEqual(sources, {
      p2: RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED,
      p3: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
    });
  });

  test("evicts the least recently used source hash", async () => {
    class SmallCache extends ResolvedWorkflowSourceCheck {
      protected override readonly cacheEntryLimit = 2;
      paths(): string[] {
        return [...this.hashes.keys()];
      }
    }
    const check = new SmallCache();
    const second = path.join(root, "second");
    const third = path.join(root, "third");
    await fs.writeFile(second, "two");
    await fs.writeFile(third, "three");
    const roots = { sourceCheckoutRoot: root };
    await check.check(snapshot(file), roots);
    await check.check(snapshot(second), roots);
    await check.check(snapshot(file), roots);
    await check.check(snapshot(third), roots);
    assert.deepStrictEqual(check.paths(), [
      await fs.realpath(file),
      await fs.realpath(third),
    ]);
  });

  test("the shared reference base maps source and trust after a checkout disappears", async () => {
    const base = await snapshotReferenceBase(
      path.join(root, "gone", path.basename(file)),
      {
        executionCheckoutRoot: path.join(root, "gone"),
        sourceCheckoutRoot: root,
      }
    );
    assert.strictEqual(base.sourceDefinitionPath, file);
    assert.strictEqual(base.trustIdentityPath, file);
  });

  test("the shared reference base keys trust by the source checkout while the worktree exists", async () => {
    const worktree = path.join(root, "worktree");
    await fs.mkdir(worktree);
    const copy = path.join(worktree, path.basename(file));
    await fs.writeFile(copy, "copy");
    const base = await snapshotReferenceBase(copy, {
      executionCheckoutRoot: worktree,
      sourceCheckoutRoot: root,
    });
    assert.strictEqual(base.sourceDefinitionPath, copy);
    assert.strictEqual(base.trustIdentityPath, file);
  });

  test("snapshotCheckoutsOf reads the run's worktree record", () => {
    assert.deepStrictEqual(snapshotCheckoutsOf(undefined), {});
    assert.deepStrictEqual(
      snapshotCheckoutsOf({
        _runtime: {
          worktree: {
            sourceCheckoutRoot: "/s",
            executionCheckoutRoot: "/e",
          },
        },
      } as never),
      { sourceCheckoutRoot: "/s", executionCheckoutRoot: "/e" }
    );
  });
});
