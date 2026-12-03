import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { findActiveDescendant } from "../../core/orchestration/ActiveDescendantScanner";
import { exportRunBundle } from "../../core/orchestration/RunBundleExporter";
import { readRunBundleHeader } from "../../core/orchestration/RunBundleReader";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import { readVerifiedLaunchContext } from "../../core/orchestration/RunLaunchContextReader";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type {
  RunRef,
  WorkflowKey,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import type { RunBundleManifest } from "../../types/RunBundleTypes";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  writeChildRunFixture,
  writeStagingChildDir,
} from "../helpers/childRunTree";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const FIRST: ChildRunPath = [{ segment: "step1", attempt: 1 }];
const SECOND: ChildRunPath = [{ segment: "step1", attempt: 2 }];
const FINAL: ChildRunPath = [{ segment: "final-1", attempt: 1 }];
const GRANDCHILD: ChildRunPath = [...FIRST, { segment: "p0", attempt: 1 }];

suite("run bundles with child runs", () => {
  let root: string;
  let source: string;
  let target: string;
  let workflowKey: WorkflowKey;
  let runRef: RunRef;

  setup(async () => {
    root = makeTempDir("ctrlyoke-bundle-children-");
    source = path.join(root, "source");
    target = path.join(root, "target");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(target, { recursive: true });
    ({ workflowKey, runRef } = await publishRootRun(source));
  });

  teardown(() => removeTempDir(root));

  const exportBundle = (name = "tree.ctrlyokerun") =>
    exportRunBundle({
      stateRoot: source,
      workspaceRoot: source,
      workflowKey,
      runRef,
      bundleDir: path.join(root, name),
      exportedByVersion: "test",
      homeDir: root,
    });

  const child = (childPath: ChildRunPath, extra = {}) =>
    writeChildRunFixture({
      stateRoot: source,
      workflowKey,
      runRef,
      child: childPath,
      ...extra,
    });

  async function eventsOf(manifestPath: string) {
    return new TimelineRecorder().readEvents(manifestPath);
  }

  test("round-trips a two-level tree with attempts and a finalStep child", async () => {
    const launchContext = {
      executionRoot: source,
      testIsolation: true as const,
    };
    await child(FIRST, { commands: ["child one"] });
    await child(SECOND, { commands: ["retry a", "retry b"], launchContext });
    await child(FINAL, { commands: ["final pass"] });
    await child(GRANDCHILD, { commands: ["grandchild"] });
    const staging = await writeStagingChildDir(
      source,
      workflowKey,
      runRef,
      "step1"
    );

    const exported = await exportBundle();

    assert.deepStrictEqual(
      exported.manifest.children
        ?.map((entry) => JSON.stringify(entry.path))
        .sort(),
      [FIRST, GRANDCHILD, SECOND, FINAL].map((p) => JSON.stringify(p)).sort(),
      "every child is listed once"
    );
    const listed = exported.manifest.children!.map((entry) =>
      entry.path.map((part) => `${part.segment}/${part.attempt}`).join("|")
    );
    assert.ok(
      listed.indexOf("step1/1") < listed.indexOf("step1/1|p0/1"),
      "parents come before their children"
    );
    assert.ok(await exists(path.join(staging, "leftover.txt")));
    await assertNoStagingEntries(exported.bundleDir);

    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const importedRoot = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(target, imported.workflowKey, imported.runRef)
    );

    for (const childPath of [FIRST, SECOND, FINAL, GRANDCHILD]) {
      const sourceManifest = WorkflowPaths.childManifestPath(
        source,
        workflowKey,
        runRef,
        childPath
      );
      const importedManifestPath = WorkflowPaths.childManifestPath(
        target,
        imported.workflowKey,
        imported.runRef,
        childPath
      );
      const importedRunFile = WorkflowPaths.childRunFilePath(
        target,
        imported.workflowKey,
        imported.runRef,
        childPath
      );
      const importedManifest = await new TimelineRecorder().readManifest(
        importedManifestPath
      );
      assert.strictEqual(importedManifest.workflowId, imported.workflowKey);
      assert.strictEqual(importedManifest.runId, importedRoot.runId);
      assert.strictEqual(importedManifest.parentRun, undefined);
      assert.strictEqual(importedManifest.executionState, "completed");
      assert.strictEqual(
        (await WorkingFileManager.inspectDefinitionIntegrity(importedRunFile))
          .status,
        "trusted",
        `${path.basename(path.dirname(importedRunFile))} is trusted after import`
      );

      const strip = (events: Awaited<ReturnType<typeof eventsOf>>) =>
        events.map(({ workflowId: _w, runId: _r, ...rest }) => rest);
      assert.deepStrictEqual(
        strip(await eventsOf(importedManifestPath)),
        strip(await eventsOf(sourceManifest)),
        "timelines match apart from the run identity"
      );
    }

    const verified = await readVerifiedLaunchContext(
      WorkflowPaths.childManifestPath(
        target,
        imported.workflowKey,
        imported.runRef,
        SECOND
      ),
      await new TimelineRecorder().readManifest(
        WorkflowPaths.childManifestPath(
          target,
          imported.workflowKey,
          imported.runRef,
          SECOND
        )
      )
    );
    assert.strictEqual(verified.rejected, false);
    assert.strictEqual(verified.context?.testIsolation, true);
    assert.strictEqual(verified.context?.executionRoot, target);
    assert.strictEqual(
      await findActiveDescendant(
        WorkflowPaths.runDir(target, imported.workflowKey, imported.runRef)
      ),
      undefined
    );
  });

  test("a run without children exports no children entry and imports as before", async () => {
    const exported = await exportBundle("flat.ctrlyokerun");
    assert.strictEqual(exported.manifest.children, undefined);
    assert.ok(!(await exists(path.join(exported.bundleDir, "children"))));
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const children = [];
    for await (const entry of WorkflowPaths.listChildRunDirs(
      WorkflowPaths.runDir(target, imported.workflowKey, imported.runRef)
    ))
      children.push(entry);
    assert.deepStrictEqual(children, []);
  });

  test("an orphaned live child is exported and imported settled", async () => {
    await child(FIRST, {
      commands: ["still running"],
      state: EXECUTION_STATES.RUNNING,
    });
    const exported = await exportBundle("orphan.ctrlyokerun");
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.childManifestPath(
        target,
        imported.workflowKey,
        imported.runRef,
        FIRST
      )
    );
    assert.strictEqual(manifest.executionState, EXECUTION_STATES.STOPPED);
    assert.strictEqual(
      await findActiveDescendant(
        WorkflowPaths.runDir(target, imported.workflowKey, imported.runRef)
      ),
      undefined
    );
  });

  test("rejects a children list that escapes or orders badly before allocating a lineage", async () => {
    await child(FIRST, { commands: ["child"] });
    await child(GRANDCHILD, { commands: ["grandchild"] });
    const exported = await exportBundle("tampered.ctrlyokerun");
    const runJsonPath = path.join(exported.bundleDir, "run.json");
    const original = JSON.parse(
      await fs.readFile(runJsonPath, "utf8")
    ) as RunBundleManifest;
    const repository = new WorkflowLineageRepository();

    for (const children of [
      [{ path: [{ segment: "..", attempt: 1 }] }],
      ...["step/1", "step#1", path.resolve(root)].map((segment) => [
        { path: [{ segment, attempt: 1 }] },
      ]),
      ...["1", 1.5].map((attempt) => [
        { path: [{ segment: "step1", attempt }] },
      ]),
      [{ path: GRANDCHILD }, { path: FIRST }],
      [{ path: FIRST }, { path: FIRST }],
      [{ path: [{ segment: "step1", attempt: 0 }] }],
    ]) {
      await fs.writeFile(
        runJsonPath,
        JSON.stringify({ ...original, children })
      );
      await assert.rejects(
        () =>
          new RunBundleImporter().importRun({
            workspaceRoot: target,
            bundleDir: exported.bundleDir,
          }),
        /child run/
      );
      assert.deepStrictEqual(await repository.listLineageKeys(target), []);
    }
  });

  test("skips a damaged child and its descendants", async () => {
    await child(FIRST);
    await child(GRANDCHILD);
    await child(SECOND);
    await fs.rm(
      WorkflowPaths.childManifestPath(source, workflowKey, runRef, FIRST)
    );
    const exported = await exportBundle();
    assert.match(exported.manifest.warnings!.join(" "), /step1/);
    assert.deepStrictEqual(
      exported.manifest.children?.map((entry) => entry.path),
      [SECOND]
    );
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status === "imported") {
      assert.ok(
        !(await exists(
          WorkflowPaths.childRunFilePath(
            target,
            imported.workflowKey,
            imported.runRef,
            FIRST
          )
        ))
      );
    }
  });

  test("limits children and aggregate events", async () => {
    await child(FIRST, { commands: ["one"] });
    await child(SECOND, { commands: ["two"] });
    const exported = await exportBundle();
    await assert.rejects(
      () => readRunBundleHeader(exported.bundleDir, target, { maxChildren: 1 }),
      /child limit/
    );
    await assert.rejects(
      () =>
        readRunBundleHeader(exported.bundleDir, target, { maxEventCount: 2 }),
      /event limit/
    );
  });

  test("rejects a newer child before allocation", async () => {
    await child(FIRST);
    const exported = await exportBundle();
    const file = path.join(
      exported.bundleDir,
      "children",
      "step1",
      "1",
      "manifest.json"
    );
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(
      file,
      JSON.stringify({ ...manifest, schemaVersion: 99999 })
    );
    await assert.rejects(
      () =>
        new RunBundleImporter().importRun({
          workspaceRoot: target,
          bundleDir: exported.bundleDir,
        }),
      /newer/i
    );
    assert.deepStrictEqual(
      await new WorkflowLineageRepository().listLineageKeys(target),
      []
    );
  });

  test("rejects children symlinked outside the bundle", async function () {
    if (process.platform === "win32") this.skip();
    await child(FIRST);
    const exported = await exportBundle();
    const children = path.join(exported.bundleDir, "children");
    const external = path.join(root, "external-children");
    await fs.rename(children, external);
    await fs.symlink(external, children, "dir");
    await assert.rejects(
      () =>
        new RunBundleImporter().importRun({
          workspaceRoot: target,
          bundleDir: exported.bundleDir,
        }),
      /escapes/
    );
  });

  test("a failing child discards the whole imported run", async () => {
    await child(FIRST, { commands: ["child"] });
    const exported = await exportBundle("broken.ctrlyokerun");
    await fs.writeFile(
      path.join(exported.bundleDir, "children", "step1", "1", "events.jsonl"),
      '{"eventType":"cliOutputRecorded"\n'
    );
    const repository = new WorkflowLineageRepository();
    await assert.rejects(
      () =>
        new RunBundleImporter().importRun({
          workspaceRoot: target,
          bundleDir: exported.bundleDir,
        }),
      /not valid JSON/
    );
    assert.deepStrictEqual(await repository.listLineageKeys(target), []);
  });
});

async function exists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(
    () => true,
    () => false
  );
}

async function assertNoStagingEntries(dir: string): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    assert.ok(!entry.name.startsWith(".staging"), entry.name);
    if (entry.isDirectory())
      await assertNoStagingEntries(path.join(dir, entry.name));
  }
}

/** A settled root run with one recorded attempt, published and anchored. */
async function publishRootRun(
  workspace: string
): Promise<{ workflowKey: WorkflowKey; runRef: RunRef }> {
  const repository = new WorkflowLineageRepository();
  const lineage = await repository.createLineage(
    workspace,
    "tree-source",
    "Tree source"
  );
  const allocation = await repository.allocateRun(
    workspace,
    lineage.workflowKey
  );
  const workingFile = {
    steps: [{ prompt: "launch the child" }],
    startedAt: 100,
    definitionRevision: 1,
    _runtime: {
      currentIndex: 1,
      executionState: EXECUTION_STATES.COMPLETED,
      executionEndTime: 200,
    },
  } as WorkingFile;
  await WorkingFileManager.writeWorkingFileAtomic(
    allocation.stagingRunFilePath,
    workingFile
  );
  const timeline = new TimelineRecorder();
  const manifestPath = await timeline.initializeRunAt(
    allocation.stagingRunDir,
    lineage.workflowKey,
    allocation.runId,
    100,
    EXECUTION_STATES.RUNNING
  );
  await timeline.appendEvents(manifestPath, [
    {
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 120,
      target: { kind: "queue", stepIndex: 0 },
      attemptIndex: 0,
      definitionRevision: 1,
      payload: {
        cliOutput: { cliCommand: "root", elapsed: 1, isStreaming: false },
      },
    },
  ]);
  await timeline.updateManifest(manifestPath, (manifest) => ({
    ...manifest,
    completedAt: 200,
    executionState: EXECUTION_STATES.COMPLETED,
    stepCount: 1,
  }));
  await WorkingFileManager.publishAnchoredRun(
    workspace,
    lineage.workflowKey,
    allocation,
    workingFile,
    repository
  );
  return { workflowKey: lineage.workflowKey, runRef: allocation.runRef };
}
