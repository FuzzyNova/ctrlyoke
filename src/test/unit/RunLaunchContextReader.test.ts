import { initializeLegacyChildRunAt } from "../helpers/legacyChildManifest";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, suiteTeardown, suiteSetup, test } from "mocha";
import {
  LAUNCH_CONTEXT_PURPOSES,
  readChildLaunchContext,
  readRunChildLaunch,
  readRunLaunchContext,
} from "../../core/orchestration/RunLaunchContextReader";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { EXECUTION_STATES } from "../../types/CtrlYokeTypes";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const parent: SubWorkflowParentLink = {
  workflowKey: "parent-key" as WorkflowKey,
  runRef: "run-parent" as RunRef,
  phase: "queue",
  stepId: "step-1",
};

const context: ChildRunLaunchContext = {
  sourceDefinitionPath: "flows/a.ctrlyoke.yaml",
  trustIdentityPath: "flows/a.ctrlyoke.yaml",
  sourceCheckoutRoot: "checkout",
  executionRoot: "exec",
  ancestorPaths: ["flows/root.ctrlyoke.yaml"],
};

suite("RunLaunchContextReader", () => {
  let stateRoot: string;
  const originalStateHome = process.env.CTRLYOKE_HOME;
  suiteSetup(() => {
    stateRoot = makeTempDir("ctrlyoke-launch-context-reader-");
    // Anchors live under the user state home; keep them out of the real one.
    process.env.CTRLYOKE_HOME = path.join(stateRoot, "state-home");
  });
  suiteTeardown(async () => {
    if (originalStateHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalStateHome;
    }
    await fs.rm(WorkflowPaths.runsRoot(stateRoot), {
      recursive: true,
      force: true,
    });
    removeTempDir(stateRoot);
  });

  test("a child manifest yields its own context", () => {
    assert.deepStrictEqual(
      readChildLaunchContext({ parentRun: parent, launchContext: context }),
      context
    );
  });

  test("a root run or a run recorded before launchContext has none", () => {
    assert.strictEqual(readChildLaunchContext(undefined), undefined);
    assert.strictEqual(readChildLaunchContext({}), undefined);
    assert.strictEqual(
      readChildLaunchContext({ parentRun: parent }),
      undefined
    );
    assert.deepStrictEqual(
      readChildLaunchContext({ launchContext: context }),
      context
    );
  });

  test("an imported run never resolves from it, but still displays it", () => {
    const manifest = { parentRun: parent, launchContext: context };
    assert.strictEqual(
      readChildLaunchContext(manifest, { imported: true }),
      undefined
    );
    assert.strictEqual(
      readChildLaunchContext(manifest, {
        imported: true,
        purpose: LAUNCH_CONTEXT_PURPOSES.RESOLVE,
      }),
      undefined
    );
    assert.deepStrictEqual(
      readChildLaunchContext(manifest, {
        imported: true,
        purpose: LAUNCH_CONTEXT_PURPOSES.DISPLAY,
      }),
      context
    );
  });

  test("a parentless context resolves but does not become a child launch", async () => {
    const key = "seeded-key" as WorkflowKey;
    const runRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 4));
    const paths = {
      sourceDefinitionPath: "flows/a.yaml",
      trustIdentityPath: "flows/trust.yaml",
    };
    await new TimelineRecorder().initializeRunAt(
      WorkflowPaths.runDir(stateRoot, key, runRef),
      key,
      1,
      Date.now(),
      EXECUTION_STATES.IDLE,
      1,
      undefined,
      paths
    );
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(stateRoot, key, runRef),
      { steps: [] },
      { launchContext: paths }
    );
    assert.deepStrictEqual(
      await readRunLaunchContext(stateRoot, { workflowKey: key, runRef }),
      paths
    );
    assert.strictEqual(
      await readRunChildLaunch(stateRoot, { workflowKey: key, runRef }),
      undefined
    );
  });

  test("reads each run's own context from its manifest, and never throws", async () => {
    const key = "child-key" as WorkflowKey;
    const runA = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 1));
    const runB = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 2));
    const contextB: ChildRunLaunchContext = {
      ...context,
      sourceDefinitionPath: "flows/b.ctrlyoke.yaml",
      ancestorPaths: [],
    };
    const recorder = new TimelineRecorder();
    for (const [index, [runRef, launch]] of (
      [
        [runA, context],
        [runB, contextB],
      ] as const
    ).entries()) {
      await initializeLegacyChildRunAt(
        recorder,
        WorkflowPaths.runDir(stateRoot, key, runRef),
        key,
        index + 1,
        Date.now(),
        EXECUTION_STATES.COMPLETED,
        1,
        undefined,
        parent,
        launch
      );
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(stateRoot, key, runRef),
        { steps: [] },
        { launchContext: launch }
      );
    }
    assert.deepStrictEqual(
      await readRunLaunchContext(stateRoot, { workflowKey: key, runRef: runA }),
      context
    );
    assert.deepStrictEqual(
      await readRunLaunchContext(stateRoot, { workflowKey: key, runRef: runB }),
      contextB
    );
    assert.strictEqual(
      await readRunLaunchContext(
        stateRoot,
        { workflowKey: key, runRef: runA },
        { imported: true }
      ),
      undefined
    );
    assert.strictEqual(
      await readRunLaunchContext(stateRoot, {
        workflowKey: key,
        runRef: WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 3)),
      }),
      undefined
    );
  });
});
