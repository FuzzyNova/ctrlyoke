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
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { definitionAnchorPath } from "../../utils/WorkflowPaths";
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

  const lineages = new WorkflowLineageRepository();
  const isolated = (run: { workflowKey: WorkflowKey }, launch: object) =>
    isRestoredTestIsolation(launch, lineages, workspace, run.workflowKey);

  async function editDescriptor(
    key: WorkflowKey,
    edit: (descriptor: Record<string, unknown>) => void
  ): Promise<void> {
    const file = WorkflowPaths.descriptorPath(workspace, key);
    const descriptor = JSON.parse(await fs.readFile(file, "utf8"));
    edit(descriptor);
    await fs.writeFile(file, JSON.stringify(descriptor));
  }

  const markTestRoot = (key: WorkflowKey) =>
    editDescriptor(key, (d) => {
      d.testRunOf = { workflowKey: "root", inlinePath: "step" };
    });
  const markChildOf = (key: WorkflowKey, parentKey: string) =>
    editDescriptor(key, (d) => {
      d.parentLineage = { workflowKey: parentKey, stepKey: "step-1" };
    });

  test("removing testIsolation, or the whole context, does not release a Test run", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    await markTestRoot(run.workflowKey);
    await editManifest(run, (manifest) => {
      const { testIsolation: _removed, ...rest } = context;
      manifest.launchContext = rest;
    });
    const stripped = await readRunLaunch(workspace, run);
    assert.strictEqual(stripped.launchContext, undefined);
    assert.strictEqual(await isolated(run, stripped), true);

    await editManifest(run, (manifest) => {
      delete manifest.launchContext;
    });
    const removed = await readRunLaunch(workspace, run);
    assert.strictEqual(removed.launchContext, undefined);
    assert.strictEqual(await isolated(run, removed), true);
  });

  test("a descendant of a test lineage stays isolated with its manifest context removed", async () => {
    const testRun = await promoteRun(undefined, "test-root");
    await markTestRoot(testRun.workflowKey);
    const middle = await promoteRun(
      { parentRun: parent, launchContext: { ancestorPaths: [] } },
      "middle"
    );
    await markChildOf(middle.workflowKey, testRun.workflowKey);
    const leaf = await promoteRun(
      { parentRun: parent, launchContext: { ancestorPaths: [] } },
      "leaf"
    );
    await markChildOf(leaf.workflowKey, middle.workflowKey);
    await editManifest(leaf, (manifest) => {
      delete manifest.launchContext;
    });
    const read = await readRunLaunch(workspace, leaf);
    assert.strictEqual(read.launchContext, undefined);
    assert.strictEqual(await isolated(leaf, read), true);
    assert.strictEqual(await isolated(middle, {}), true);
  });

  test("a rejected context on a non-test run does not isolate it", async () => {
    const run = await promoteRun({
      parentRun: parent,
      launchContext: { ancestorPaths: [] },
    });
    await editManifest(run, (manifest) => {
      manifest.launchContext = { ancestorPaths: ["/elsewhere"] };
    });
    const read = await readRunLaunch(workspace, run);
    assert.strictEqual(read.rejected, true);
    assert.strictEqual(await isolated(run, read), false);
  });

  test("isolation follows the verified context's marker, and the chain's doubts", async () => {
    const plain = await promoteRun(undefined, "plain");
    assert.strictEqual(await isolated(plain, {}), false);
    assert.strictEqual(
      await isolated(plain, { launchContext: { ancestorPaths: [] } }),
      false
    );
    assert.strictEqual(await isolated(plain, { launchContext: context }), true);
    // An unreadable own descriptor has no chain to follow.
    assert.strictEqual(
      await isolated({ workflowKey: "missing" as WorkflowKey }, {}),
      false
    );
    // An ancestor that cannot be read, or a loop, keeps isolation on.
    await markChildOf(plain.workflowKey, "gone-key");
    assert.strictEqual(await isolated(plain, {}), true);
    const a = await promoteRun(undefined, "loop-a");
    const b = await promoteRun(undefined, "loop-b");
    await markChildOf(a.workflowKey, b.workflowKey);
    await markChildOf(b.workflowKey, a.workflowKey);
    assert.strictEqual(await isolated(a, {}), true);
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
    assert.deepStrictEqual(warnings({ runRef }), []);
  });

  test("an anchor an older writer rewrote without the hash keeps the context trusted", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    const runFile = WorkflowPaths.runFilePath(
      workspace,
      run.workflowKey,
      run.runRef
    );
    // A released ctrlyoke rebuilds the anchor from the fields it knows.
    const anchorPath = definitionAnchorPath(runFile)!;
    const anchor = JSON.parse(await fs.readFile(anchorPath, "utf8"));
    delete anchor.launchContextHash;
    delete anchor.launchContextBaseline;
    await fs.writeFile(anchorPath, JSON.stringify(anchor));
    assert.deepStrictEqual(await readRunLaunchContext(workspace, run), context);
    assert.deepStrictEqual(warnings(run), []);
    // Hash-less anchors stay trusted after a later write by the new build.
    const current = JSON.parse(await fs.readFile(runFile, "utf8"));
    await writeTrustedRunFile(runFile, { ...current, model: "other" });
    assert.deepStrictEqual(await readRunLaunchContext(workspace, run), context);
  });

  test("an edited manifest is still rejected when the anchor kept its hash", async () => {
    const run = await promoteRun({ parentRun: parent, launchContext: context });
    await editManifest(run, (manifest) => {
      manifest.launchContext = { ...context, trustIdentityPath: "/elsewhere" };
    });
    assert.strictEqual(await readRunLaunchContext(workspace, run), undefined);
    assert.strictEqual(warnings(run).length, 1);
  });

  test("a run with no anchor at all rejects a claimed context", async () => {
    const key = "unanchored-key" as WorkflowKey;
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
    // No run file, so no baseline can anchor it either.
    const read = await readRunLaunch(workspace, { workflowKey: key, runRef });
    assert.strictEqual(read.launchContext, undefined);
    assert.strictEqual(read.rejected, true);
  });

  test("a seeded re-run of a Test run keeps its reference parent and resolves $parent: like the original", async () => {
    const referenceParent = {
      workflowKey: "root-key" as WorkflowKey,
      runRef: "run-root" as RunRef,
      scope: context.parentScope!,
    };
    const testContext: ChildRunLaunchContext = {
      sourceDefinitionPath: context.sourceDefinitionPath,
      trustIdentityPath: context.trustIdentityPath,
      ancestorPaths: ["flows/root.ctrlyoke.yaml"],
      testIsolation: true,
      referenceParent,
    };
    const source = await promoteRun({ launchContext: testContext });
    await markTestRoot(source.workflowKey);
    const seeded = await WorkingFileManager.seedNewRun(
      workspace,
      source.workflowKey,
      source.runRef
    );
    const address = { workflowKey: source.workflowKey, runRef: seeded.runRef };
    const read = await readRunLaunchContext(workspace, address);
    assert.deepStrictEqual(read, {
      sourceDefinitionPath: testContext.sourceDefinitionPath,
      trustIdentityPath: testContext.trustIdentityPath,
      referenceParent,
      testIsolation: true,
    });
    assert.deepStrictEqual(warnings(address), []);
  });

  test("a seeded re-run of an ordinary run drops reference parents and isolation", async () => {
    const source = await promoteRun({
      launchContext: {
        ...context,
        referenceParent: {
          workflowKey: "root-key" as WorkflowKey,
          runRef: "run-root" as RunRef,
          scope: context.parentScope!,
        },
      },
    });
    const seeded = await WorkingFileManager.seedNewRun(
      workspace,
      source.workflowKey,
      source.runRef
    );
    assert.deepStrictEqual(
      await readRunLaunchContext(workspace, {
        workflowKey: source.workflowKey,
        runRef: seeded.runRef,
      }),
      {
        sourceDefinitionPath: context.sourceDefinitionPath,
        trustIdentityPath: context.trustIdentityPath,
      }
    );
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
