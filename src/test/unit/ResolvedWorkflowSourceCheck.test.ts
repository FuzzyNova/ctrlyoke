import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import {
  ResolvedWorkflowSourceCheck,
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
      await check.check(snapshot(file)),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    await fs.writeFile(file, "steps: [a, b]\n");
    assert.strictEqual(
      await check.check(snapshot(file)),
      RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED
    );
    await fs.rm(file);
    assert.strictEqual(
      await check.check(snapshot(file)),
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
    );
    assert.strictEqual(
      await check.check(snapshot(root)),
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
      "a directory is not a readable source"
    );
  });

  test("rehashes when the file's stat stamp changes, and clear forgets the cache", async () => {
    const check = new ResolvedWorkflowSourceCheck();
    assert.strictEqual(
      await check.check(snapshot(file)),
      RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
    );
    // A new size is a new stamp.
    await fs.writeFile(file, "steps: [x]\n");
    assert.strictEqual(
      await check.check(snapshot(file)),
      RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED
    );
    check.clear();
    assert.strictEqual(
      await check.check(snapshot(file, "steps: [x]\n")),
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
      RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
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
      new ResolvedWorkflowSourceCheck()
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
