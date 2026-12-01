import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { IWorkingFileQueueAccess } from "../../core/WorkingFileManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  isRestoredTestIsolation,
  readRunChildLaunch,
  readRunLaunch,
  readRunLaunchContext,
} from "../../core/orchestration/RunLaunchContextReader";
import { EXECUTION_STATES } from "../../types/CtrlYokeTypes";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import {
  launchContextHashOf,
  readRunDefinitionAnchor,
} from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { captureLog } from "../helpers/logCapture";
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
  parentScope: {
    queueBoundary: 2,
    finalStepPassesVisible: 0,
    timelineCutoff: 10,
    definitionRevision: 1,
  },
  testIsolation: true,
};

/** A queue stand-in with no steps: enough for a lineage to promote a run. */
function emptyQueueAccess(workingFilePath?: string): IWorkingFileQueueAccess {
  let revision = 1;
  return {
    getWorkingFilePath: () => workingFilePath,
    getSteps: () => [],
    getCurrentIndex: () => 0,
    getStatus: () => EXECUTION_STATES.COMPLETED,
    getRuntimeState: () => ({
      status: EXECUTION_STATES.COMPLETED,
      stopped: false,
      totalPausedDuration: 0,
    }),
    getWorkflowName: () => undefined,
    mergeDiskSteps: () => [],
    emitStateChange: () => undefined,
    getFinalStepRuntime: () => undefined,
    getFinalStepExecutionMetadata: () => undefined,
    updateWorkflowProperty: () => undefined,
    getDefinitionRevision: () => revision,
    setDefinitionRevision: (next: number) => {
      revision = next;
    },
  };
}

suite("launchContext anchoring", () => {
  let tempRoot: string;
  let workspace: string;
  const originalStateHome = process.env.CTRLYOKE_HOME;
  let log: ReturnType<typeof captureLog>;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-lc-anchor-"));
    // Anchors live under the user state home; keep them out of the real one.
    process.env.CTRLYOKE_HOME = path.join(tempRoot, "state-home");
    workspace = path.join(tempRoot, "workspace");
    await fs.mkdir(workspace, { recursive: true });
    log = captureLog();
  });

  teardown(async () => {
    log.restore();
    if (originalStateHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalStateHome;
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  /** Creates a lineage and promotes its first run as a launch would. */
  async function promoteRun(
    launch?: {
      parentRun?: SubWorkflowParentLink;
      launchContext?: ChildRunLaunchContext;
    },
    name = "child"
  ): Promise<{ workflowKey: WorkflowKey; runRef: RunRef }> {
    const { workflowKey } = await new WorkingFileManager(
      emptyQueueAccess()
    ).createWorkingFile(name, [], workspace, name);
    const { runRef } = await new WorkingFileManager(
      emptyQueueAccess()
    ).promoteToNewRun(
      workspace,
      workflowKey as WorkflowKey,
      Date.now(),
      launch?.parentRun,
      launch?.launchContext
    );
    return { workflowKey: workflowKey as WorkflowKey, runRef };
  }

  async function editManifest(
    run: { workflowKey: WorkflowKey; runRef: RunRef },
    edit: (manifest: Record<string, unknown>) => void
  ): Promise<void> {
    const manifestPath = WorkflowPaths.manifestPath(
      workspace,
      run.workflowKey,
      run.runRef
    );
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    edit(manifest);
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
  }

  const warnings = (run: { runRef: RunRef }) =>
    log.lines.filter(
      (line) =>
        line.message.includes("Ignoring the launch context") &&
        line.message.includes(run.runRef)
    );

  test("a launch records the hash of its context beside the definition and reads back verified", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    const anchor = await readRunDefinitionAnchor(
      WorkflowPaths.runFilePath(workspace, run.workflowKey, run.runRef)
    );
    assert.strictEqual(anchor?.launchContextHash, launchContextHashOf(context));
    assert.deepStrictEqual(await readRunLaunchContext(workspace, run), context);
    assert.deepStrictEqual(await readRunChildLaunch(workspace, run), {
      parentRun: parent,
      launchContext: context,
    });
    assert.deepStrictEqual(warnings(run), []);
  });

  for (const [field, tamper] of [
    [
      "trustIdentityPath",
      (value: ChildRunLaunchContext) => ({
        ...value,
        trustIdentityPath: "/elsewhere/trusted.yaml",
      }),
    ],
    [
      "sourceCheckoutRoot",
      (value: ChildRunLaunchContext) => ({
        ...value,
        sourceCheckoutRoot: "/elsewhere",
      }),
    ],
    [
      "parentScope",
      (value: ChildRunLaunchContext) => ({
        ...value,
        parentScope: { ...value.parentScope!, queueBoundary: 99 },
      }),
    ],
  ] as const) {
    test(`a tampered ${field} reads as absent and warns once`, async () => {
      const run = await promoteRun({
        parentRun: parent,
        launchContext: context,
      });
      await editManifest(run, (manifest) => {
        manifest.launchContext = tamper(context);
      });
      assert.strictEqual(await readRunLaunchContext(workspace, run), undefined);
      assert.strictEqual(await readRunChildLaunch(workspace, run), undefined);
      assert.strictEqual((await readRunLaunch(workspace, run)).rejected, true);
      assert.strictEqual(warnings(run).length, 1);
    });
  }

  test("removing testIsolation, or the whole context, does not release a Test run's isolation", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    await editManifest(run, (manifest) => {
      const { testIsolation: _removed, ...rest } = context;
      manifest.launchContext = rest;
    });
    const stripped = await readRunLaunch(workspace, run);
    assert.strictEqual(stripped.launchContext, undefined);
    assert.strictEqual(isRestoredTestIsolation(stripped, undefined), true);

    await editManifest(run, (manifest) => {
      delete manifest.launchContext;
    });
    const removed = await readRunLaunch(workspace, run);
    assert.strictEqual(removed.launchContext, undefined);
    assert.strictEqual(isRestoredTestIsolation(removed, undefined), true);
  });

  test("a Test run's own lineage stays isolated whatever its manifest says", () => {
    assert.strictEqual(
      isRestoredTestIsolation(
        { rejected: false },
        { testRunOf: { workflowKey: "root", inlinePath: "step" } }
      ),
      true
    );
    assert.strictEqual(isRestoredTestIsolation({ rejected: false }, {}), false);
    assert.strictEqual(
      isRestoredTestIsolation(
        { rejected: false, launchContext: { ancestorPaths: [] } },
        undefined
      ),
      false
    );
  });

  test("a run recorded before anchors keeps its context", async () => {
    // Raw files, as an older ctrlyoke left them: no anchor, no baseline yet.
    const key = "legacy-key" as WorkflowKey;
    const runRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 1));
    const runDir = WorkflowPaths.runDir(workspace, key, runRef);
    await new TimelineRecorder().initializeRunAt(
      runDir,
      key,
      1,
      Date.now(),
      EXECUTION_STATES.COMPLETED,
      1,
      undefined,
      parent,
      context
    );
    await fs.writeFile(
      WorkflowPaths.runFilePath(workspace, key, runRef),
      JSON.stringify({ steps: [] })
    );
    assert.deepStrictEqual(
      await readRunLaunchContext(workspace, { workflowKey: key, runRef }),
      context
    );
    const anchor = await readRunDefinitionAnchor(
      WorkflowPaths.runFilePath(workspace, key, runRef)
    );
    assert.strictEqual(anchor?.launchContextHash, undefined);
    assert.strictEqual(anchor?.launchContextBaseline, true);
    assert.deepStrictEqual(warnings({ runRef }), []);
  });

  test("a run anchored after the baseline without a hash is not trusted", async () => {
    const key = "later-key" as WorkflowKey;
    const runRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 2));
    await new TimelineRecorder().initializeRunAt(
      WorkflowPaths.runDir(workspace, key, runRef),
      key,
      1,
      Date.now(),
      EXECUTION_STATES.COMPLETED,
      1,
      undefined,
      parent,
      context
    );
    // Anchored by a writer that recorded no launch context hash.
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(workspace, key, runRef),
      { steps: [] }
    );
    const read = await readRunLaunch(workspace, { workflowKey: key, runRef });
    assert.strictEqual(read.launchContext, undefined);
    assert.strictEqual(read.rejected, true);
    assert.strictEqual(warnings({ runRef }).length, 1);
  });

  test("a seeded re-run's copy of the context verifies, and tampering with it is caught", async () => {
    const source = await promoteRun({
      parentRun: parent,
      launchContext: context,
    });
    const seeded = await WorkingFileManager.seedNewRun(
      workspace,
      source.workflowKey,
      source.runRef
    );
    const copied = {
      sourceDefinitionPath: context.sourceDefinitionPath,
      trustIdentityPath: context.trustIdentityPath,
    };
    const address = { workflowKey: source.workflowKey, runRef: seeded.runRef };
    assert.deepStrictEqual(
      await readRunLaunchContext(workspace, address),
      copied
    );
    await editManifest(address, (manifest) => {
      manifest.launchContext = { ...copied, trustIdentityPath: "/elsewhere" };
    });
    assert.strictEqual(
      await readRunLaunchContext(workspace, address),
      undefined
    );
  });

  test("rewriting the definition keeps the recorded hash", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    const runFilePath = WorkflowPaths.runFilePath(
      workspace,
      run.workflowKey,
      run.runRef
    );
    const current = JSON.parse(await fs.readFile(runFilePath, "utf8"));
    await writeTrustedRunFile(runFilePath, { ...current, model: "other" });
    assert.deepStrictEqual(await readRunLaunchContext(workspace, run), context);
  });
});
