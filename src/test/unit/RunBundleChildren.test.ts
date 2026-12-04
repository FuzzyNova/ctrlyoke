import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { findActiveDescendant } from "../../core/orchestration/ActiveDescendantScanner";
import { exportRunBundle } from "../../core/orchestration/RunBundleExporter";
import { readRunBundleHeader } from "../../core/orchestration/RunBundleReader";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import {
  RunMaterializer,
  type MaterializedRun,
  type RunMaterializationInput,
} from "../../core/orchestration/RunMaterializer";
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
  assertNoDerivedCopy,
  writeChildRunFixture,
  writeStagingChildDir,
  childRunFilePath,
} from "../helpers/childRunTree";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { RUN_BUNDLE_FILES } from "../../types/RunBundleTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

type MaterializedRunIdentity = Parameters<
  NonNullable<RunMaterializationInput["beforePublish"]>
>[0];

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

  /** A child stored as `run.json` (its state) plus manifest and timeline. */
  const child = (childPath: ChildRunPath, extra = {}) =>
    writeChildRunFixture({
      stateRoot: source,
      workflowKey,
      runRef,
      child: childPath,
      stateOnly: true,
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
      const importedManifest = await new TimelineRecorder().readManifest(
        importedManifestPath
      );
      assert.strictEqual(importedManifest.workflowId, imported.workflowKey);
      assert.strictEqual(importedManifest.runId, importedRoot.runId);
      assert.strictEqual(importedManifest.executionState, "completed");
      await assertNoDerivedCopy(path.dirname(importedManifestPath));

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
          WorkflowPaths.childRunDir(
            target,
            imported.workflowKey,
            imported.runRef,
            FIRST
          )
        ))
      );
    }
  });

  suite("damaged children on export", () => {
    const corruptions: Array<[string, (dir: string) => Promise<void>]> = [
      [
        "a corrupt manifest.json",
        (dir) => fs.writeFile(path.join(dir, "manifest.json"), "{not json"),
      ],
      [
        "a missing events.jsonl",
        (dir) => fs.rm(path.join(dir, "events.jsonl")),
      ],
      [
        "an unreadable events.jsonl",
        (dir) =>
          fs.writeFile(
            path.join(dir, "events.jsonl"),
            '{"eventType":"cliOutputRecorded"\n{"eventType":"cliOutputRecorded"}\n'
          ),
      ],
    ];
    for (const [name, damage] of corruptions) {
      test(`${name} skips that child and its subtree with a warning and still imports`, async () => {
        await child(FIRST, { commands: ["bad"] });
        await child(GRANDCHILD, { commands: ["under bad"] });
        await child(SECOND, { commands: ["good"] });
        await damage(
          path.dirname(
            WorkflowPaths.childManifestPath(source, workflowKey, runRef, FIRST)
          )
        );

        const exported = await exportBundle();

        assert.deepStrictEqual(
          exported.manifest.children?.map((entry) => entry.path),
          [SECOND]
        );
        assert.match(
          exported.manifest.warnings!.join("\n"),
          /Skipped child run step1#1 and its descendants/
        );
        assert.ok(
          !(await exists(
            path.join(exported.bundleDir, "children", "step1", "1")
          ))
        );
        const imported = await new RunBundleImporter().importRun({
          workspaceRoot: target,
          bundleDir: exported.bundleDir,
        });
        assert.strictEqual(imported.status, "imported");
      });
    }
  });

  test("a bundle without a warnings field imports unchanged", async () => {
    await child(FIRST, { commands: ["child"] });
    const exported = await exportBundle("no-warnings.ctrlyokerun");
    const runJsonPath = path.join(exported.bundleDir, "run.json");
    const { warnings: _warnings, ...withoutWarnings } = JSON.parse(
      await fs.readFile(runJsonPath, "utf8")
    ) as RunBundleManifest;
    await fs.writeFile(runJsonPath, JSON.stringify(withoutWarnings));
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
  });

  test("a round trip keeps a child's run.json, manifest and live usage, and rewrites its working directories", async () => {
    const { manifestPath } = await child(FIRST, { commands: ["work"] });
    await new TimelineRecorder().appendEvents(manifestPath!, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 400,
        target: { kind: "queue", stepIndex: 0 },
        attemptIndex: 7,
        definitionRevision: 1,
        payload: {
          cliOutput: {
            cliCommand: "where",
            elapsed: 1,
            isStreaming: false,
            workingDirectory: "/bundle/author/checkout",
          },
        },
      },
    ]);
    const liveUsage = { "step-1": { inputTokens: 12, contextTokens: 34 } };
    await fs.writeFile(
      WorkflowPaths.childLiveUsagePath(source, workflowKey, runRef, FIRST),
      JSON.stringify(liveUsage)
    );

    const exported = await exportBundle("fidelity.ctrlyokerun");
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;

    const json = async (file: string) =>
      JSON.parse(await fs.readFile(file, "utf8"));
    const stateOf = (stateRoot: string, key: WorkflowKey, ref: RunRef) =>
      json(
        WorkflowPaths.childRunStatePath(
          stateRoot,
          childAddressOf({ workflowKey: key, runRef: ref }, FIRST)
        )
      );
    const importedState = await stateOf(
      target,
      imported.workflowKey,
      imported.runRef
    );
    const sourceState = await stateOf(source, workflowKey, runRef);
    assert.deepStrictEqual(importedState.stepRuntime, sourceState.stepRuntime);
    assert.strictEqual(importedState.startedAt, sourceState.startedAt);
    assert.deepStrictEqual(
      await json(
        WorkflowPaths.childLiveUsagePath(
          target,
          imported.workflowKey,
          imported.runRef,
          FIRST
        )
      ),
      liveUsage
    );
    const importedManifestPath = WorkflowPaths.childManifestPath(
      target,
      imported.workflowKey,
      imported.runRef,
      FIRST
    );
    const importedManifest = await new TimelineRecorder().readManifest(
      importedManifestPath
    );
    const sourceManifest = await new TimelineRecorder().readManifest(
      manifestPath!
    );
    assert.strictEqual(importedManifest.startedAt, sourceManifest.startedAt);
    assert.strictEqual(
      importedManifest.definitionRevision,
      sourceManifest.definitionRevision
    );
    assert.deepStrictEqual(
      importedManifest.initialDefinition,
      sourceManifest.initialDefinition
    );
    const directories = (await eventsOf(importedManifestPath)).flatMap(
      (event) => {
        const output = (
          event as { payload?: { cliOutput?: { workingDirectory?: string } } }
        ).payload?.cliOutput;
        return output?.workingDirectory ? [output.workingDirectory] : [];
      }
    );
    assert.deepStrictEqual(directories, [target]);
  });

  test("a failure after the children were written leaves no run directory or child anchor", async () => {
    await child(FIRST, { commands: ["fine"] });
    await child(SECOND, { commands: ["also fine"] });
    const exported = await exportBundle("partial.ctrlyokerun");
    let identity: MaterializedRunIdentity | undefined;
    class SpyingMaterializer extends RunMaterializer {
      override materialize(
        input: RunMaterializationInput
      ): Promise<MaterializedRun> {
        const { beforePublish } = input;
        return super.materialize({
          ...input,
          beforePublish: async (root) => {
            identity = root;
            // The header check rejects a corrupt child before anything is
            // allocated, so fail here: every child is on disk and anchored.
            await beforePublish?.(root);
            throw new Error("injected failure before publish");
          },
        });
      }
    }
    await assert.rejects(
      () =>
        new RunBundleImporter(new SpyingMaterializer()).importRun({
          workspaceRoot: target,
          bundleDir: exported.bundleDir,
        }),
      /injected failure before publish/
    );
    assert.ok(identity, "the failure happened after the root was staged");
    const { workflowKey: key, runRef: ref } = identity!;
    assert.ok(
      !(await exists(WorkflowPaths.runDir(target, key, ref))),
      "no run directory"
    );
    for (const childPath of [FIRST, SECOND]) {
      const layout = WorkflowPaths.childDefinitionAnchorLayout(
        childRunFilePath(target, key, ref, childPath)
      );
      assert.ok(layout, "the layout resolves for the child's path");
      assert.ok(
        !(await exists(layout!.anchorPath)),
        `no definition anchor for ${childPath[0].segment}/${childPath[0].attempt}`
      );
    }
    assert.deepStrictEqual(
      await new WorkflowLineageRepository().listLineageKeys(target),
      []
    );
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

  test("export skips a child without run.json and its subtree with a warning", async () => {
    // Written the phase 2 way: its own full run file, no `run.json`.
    await writeChildRunFixture({
      stateRoot: source,
      workflowKey,
      runRef,
      child: FIRST,
      commands: ["legacy"],
    });
    await child(GRANDCHILD, { commands: ["below legacy"] });
    await child(SECOND, { commands: ["joined"] });
    const exported = await exportBundle("legacy.ctrlyokerun");
    assert.match(
      exported.manifest.warnings!.join(" "),
      /step1#1.*(?:run.json is missing or unreadable|no child state)/
    );
    assert.deepStrictEqual(
      exported.manifest.children?.map((entry) => entry.path),
      [SECOND]
    );
    assert.ok(
      !(await exists(path.join(exported.bundleDir, "children", "step1", "1")))
    );
  });

  test("a phase 2–4 bundle with a child RUNTIME entry imports without that child", async () => {
    await child(FIRST, { commands: ["old"] });
    await child(GRANDCHILD, { commands: ["below old"] });
    await child(SECOND, { commands: ["new"] });
    const exported = await exportBundle("phase2.ctrlyokerun");
    // Rewrite FIRST as a phase 2–4 build exported it: a whole run file as
    // its `RUNTIME` entry and no `CHILD_STATE`.
    const firstDir = path.join(exported.bundleDir, "children", "step1", "1");
    await fs.rm(path.join(firstDir, RUN_BUNDLE_FILES.CHILD_STATE));
    await fs.writeFile(
      path.join(firstDir, RUN_BUNDLE_FILES.RUNTIME),
      JSON.stringify({
        steps: [{ prompt: "child step 1" }],
        startedAt: 100,
        definitionRevision: 1,
        _runtime: {
          currentIndex: 1,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      })
    );
    const header = await readRunBundleHeader(exported.bundleDir, target);
    assert.deepStrictEqual(
      header.children.map((entry) => entry.path),
      [SECOND]
    );
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.deepStrictEqual(header.warnings.length, 1);
    assert.match(
      imported.warnings!.join(" "),
      /step1#1.*(?:run.json is missing or unreadable|no child state)/
    );
    for (const childPath of [FIRST, GRANDCHILD])
      assert.ok(
        !(await exists(
          WorkflowPaths.childRunDir(
            target,
            imported.workflowKey,
            imported.runRef,
            childPath
          )
        ))
      );
    await assertNoDerivedCopy(
      WorkflowPaths.childRunDir(
        target,
        imported.workflowKey,
        imported.runRef,
        SECOND
      )
    );
  });

  test("a bundle child with neither CHILD_STATE nor RUNTIME is skipped with a damage warning", async () => {
    await child(FIRST, { commands: ["truncated"] });
    await child(GRANDCHILD, { commands: ["below truncated"] });
    await child(SECOND, { commands: ["kept"] });
    const exported = await exportBundle("truncated.ctrlyokerun");
    const firstDir = path.join(exported.bundleDir, "children", "step1", "1");
    await fs.rm(path.join(firstDir, RUN_BUNDLE_FILES.CHILD_STATE));
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.strictEqual(imported.warnings?.length, 1);
    assert.match(imported.warnings![0], /step1#1.*truncated or damaged/);
    assert.ok(
      !(await exists(
        WorkflowPaths.childRunDir(
          target,
          imported.workflowKey,
          imported.runRef,
          GRANDCHILD
        )
      ))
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
