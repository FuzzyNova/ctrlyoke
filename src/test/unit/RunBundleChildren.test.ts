import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { findActiveDescendant } from "../../core/orchestration/ActiveDescendantScanner";
import {
  exportRunBundle,
  getRunBundleExportPreview,
  type RunBundleExportOptions,
} from "../../core/orchestration/RunBundleExporter";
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
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import type {
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { RunBundleManifest } from "../../types/RunBundleTypes";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";
import { captureRunSettingsSnapshot } from "../../core/orchestration/SettingsDefaultsSources";
import { ensureRunSettingsSnapshot } from "../../core/orchestration/RunSettingsSnapshotMigrator";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { execGit } from "../../utils/GitUtils";
import { BUNDLE_WORKSPACE_TOKEN } from "../../utils/RunBundlePaths";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  assertNoDerivedCopy,
  fileWrapperStep,
  inlineWrapperStep,
  writeChildRunFixture,
  writeJoinedChildRunFixture,
  writeStagingChildDir,
  childRunFilePath,
} from "../helpers/childRunTree";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { RUN_BUNDLE_FILES } from "../../types/RunBundleTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { childRunRelativeDir } from "../../utils/ChildRunAddress";
import {
  assertBookmarkedTimeline,
  bookmarkAt,
  writeBookmarkedTimeline,
  writeBookmarks,
} from "../helpers/runBundleBookmarks";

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

  const exportBundle = (
    name = "tree.ctrlyokerun",
    flags: Pick<
      RunBundleExportOptions,
      "includeBookmarks" | "includeStreamDeltas"
    > = {}
  ) =>
    exportRunBundle({
      stateRoot: source,
      workspaceRoot: source,
      workflowKey,
      runRef,
      bundleDir: path.join(root, name),
      exportedByVersion: "test",
      homeDir: root,
      ...flags,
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

  test("round-trips root, child, and grandchild bookmarks with or without stream deltas", async () => {
    const sourceRuns = [
      {
        manifest: WorkflowPaths.manifestPath(source, workflowKey, runRef),
        bookmarks: WorkflowPaths.bookmarksPath(source, workflowKey, runRef),
      },
    ];
    for (const childPath of [FIRST, GRANDCHILD]) {
      const { manifestPath } = await child(childPath);
      assert.ok(manifestPath);
      sourceRuns.push({
        manifest: manifestPath,
        bookmarks: WorkflowPaths.childBookmarksPath(
          source,
          workflowKey,
          runRef,
          childPath
        ),
      });
    }
    for (const { manifest, bookmarks } of sourceRuns)
      await writeBookmarkedTimeline(manifest, bookmarks);

    for (const includeStreamDeltas of [false, true]) {
      const exported = await exportBundle(
        `bookmarks-${includeStreamDeltas}.ctrlyokerun`,
        { includeStreamDeltas }
      );
      const imported = await new RunBundleImporter().importRun({
        bundleDir: exported.bundleDir,
        workspaceRoot: target,
        again: true,
      });
      assert.strictEqual(imported.status, "imported");
      if (imported.status !== "imported") return;
      assert.strictEqual(imported.warnings, undefined);
      const { workflowKey, runRef } = imported;
      await assertBookmarkedTimeline(
        WorkflowPaths.manifestPath(target, workflowKey, runRef),
        WorkflowPaths.bookmarksPath(target, workflowKey, runRef),
        includeStreamDeltas
      );
      for (const childPath of [FIRST, GRANDCHILD]) {
        await assertBookmarkedTimeline(
          WorkflowPaths.childManifestPath(
            target,
            workflowKey,
            runRef,
            childPath
          ),
          WorkflowPaths.childBookmarksPath(
            target,
            workflowKey,
            runRef,
            childPath
          ),
          includeStreamDeltas
        );
      }
    }

    const omitted = await exportBundle("without-bookmarks.ctrlyokerun", {
      includeBookmarks: false,
    });
    assert.deepStrictEqual(omitted.warnings, []);
    for (const relativeDir of [
      "",
      childRunRelativeDir(FIRST),
      childRunRelativeDir(GRANDCHILD),
    ]) {
      await assert.rejects(
        fs.access(
          path.join(omitted.bundleDir, relativeDir, RUN_BUNDLE_FILES.BOOKMARKS)
        ),
        { code: "ENOENT" }
      );
    }
  });

  test("previews bookmarks on the root and at any child depth", async () => {
    const preview = () =>
      getRunBundleExportPreview(source, source, workflowKey, runRef);
    assert.strictEqual((await preview()).hasBookmarks, false);

    await writeBookmarks(
      WorkflowPaths.bookmarksPath(source, workflowKey, runRef),
      [bookmarkAt("root", 1, "root bookmark")]
    );
    assert.strictEqual((await preview()).hasBookmarks, true);

    await fs.rm(WorkflowPaths.bookmarksPath(source, workflowKey, runRef));
    const { manifestPath: nestedManifest } = await child(GRANDCHILD);
    assert.ok(nestedManifest);
    await writeBookmarks(
      WorkflowPaths.childBookmarksPath(source, workflowKey, runRef, GRANDCHILD),
      [bookmarkAt("nested", 1, "nested bookmark")]
    );
    assert.strictEqual((await preview()).hasBookmarks, true);
  });

  test("treats malformed bookmark files as empty in the preview", async () => {
    await fs.writeFile(
      WorkflowPaths.bookmarksPath(source, workflowKey, runRef),
      "{not json"
    );
    assert.strictEqual(
      (await getRunBundleExportPreview(source, source, workflowKey, runRef))
        .hasBookmarks,
      false
    );
  });

  test("includes child bookmark validation and remapping warnings in the import result", async () => {
    await child(FIRST);
    const exported = await exportBundle();
    const dir = path.join(exported.bundleDir, childRunRelativeDir(FIRST));
    await writeBookmarks(path.join(dir, RUN_BUNDLE_FILES.BOOKMARKS), [
      bookmarkAt("missing", 123, "missing event"),
      { ...bookmarkAt("bad-color", 123, "invalid"), color: "unknown" },
    ]);
    const imported = await new RunBundleImporter().importRun({
      bundleDir: exported.bundleDir,
      workspaceRoot: target,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.deepStrictEqual(imported.warnings, [
      "Left out 1 of the output bookmarks for child run step1#1 due to invalid entries or the bookmark limit.",
      "Left out 1 of the output bookmarks for child run step1#1 because their timeline events were missing or ambiguous.",
    ]);
  });

  test("round-trips a two-level tree with attempts and a finalStep child", async () => {
    const launchContext = {
      executionRoot: source,
      testIsolation: true as const,
      definitionInputs: {
        version: 1 as const,
        builderVersion: 1,
        hostVars: {},
        displayName: "child",
        wrapperBodyHash: "hash",
        builtDefinitionHash: "hash",
        inherited: {
          mcpServers: {
            example: { command: path.join(source, "bin", "server") },
          },
        },
        settingsDefaults: { hook: path.join(source, "bin", "hook") },
      },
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
    assert.deepStrictEqual(verified.context?.definitionInputs?.inherited, {
      mcpServers: { example: { command: path.join(target, "bin", "server") } },
    });
    assert.strictEqual(
      verified.context?.definitionInputs?.settingsDefaults.hook,
      path.join(target, "bin", "hook")
    );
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

  test("round-trips a continuable run's file child snapshot with a portable sourcePath and without bundling the source file", async () => {
    await execGit(["init"], { cwd: source });
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: source,
    });
    await execGit(["config", "user.name", "Test"], { cwd: source });
    const childFilePath = path.join(source, "sub", "child.ctrlyoke.json");
    await fs.mkdir(path.dirname(childFilePath), { recursive: true });
    await fs.writeFile(
      childFilePath,
      JSON.stringify({ steps: [{ prompt: "SOURCE-FILE-ONLY-MARKER" }] }),
      "utf8"
    );
    await execGit(["add", "."], { cwd: source });
    await execGit(["commit", "-m", "base"], { cwd: source });

    const wrapper: SubWorkflowStep = {
      ...fileWrapperStep(
        "p1",
        [
          { stepId: "c1", prompt: "recorded step one" },
          { stepId: "c2", prompt: "follow-up step two" },
        ],
        childFilePath
      ),
      workflow: "sub/child.ctrlyoke.json",
    };
    const continuable = await publishRootRun(source, {
      steps: [
        wrapper,
        { prompt: "pending root step", _runtime: { stepId: "p2" } },
      ],
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
    });
    await writeJoinedChildRunFixture({
      stateRoot: source,
      workflowKey: continuable.workflowKey,
      runRef: continuable.runRef,
      child: [{ segment: childSegmentOfInlineSegment("p1"), attempt: 1 }],
      wrapper,
      state: EXECUTION_STATES.COMPLETED,
    });

    const exported = await exportRunBundle({
      stateRoot: source,
      workspaceRoot: source,
      workflowKey: continuable.workflowKey,
      runRef: continuable.runRef,
      bundleDir: path.join(root, "file-snapshot.ctrlyokerun"),
      exportedByVersion: "test",
      homeDir: root,
    });
    assert.strictEqual(exported.continuable, true);

    const runtimeText = await fs.readFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.RUNTIME),
      "utf8"
    );
    const realSource = await fs.realpath(source);
    assert.ok(!runtimeText.includes(source), "no absolute exporter path");
    assert.ok(!runtimeText.includes(realSource), "no realpath exporter path");
    const exportedRuntime = JSON.parse(runtimeText) as WorkingFile;
    const exportedWrapper = exportedRuntime.steps![0] as SubWorkflowStep;
    assert.ok(exportedWrapper.resolvedWorkflow);
    assert.strictEqual(
      exportedWrapper.resolvedWorkflow.sourcePath,
      `${BUNDLE_WORKSPACE_TOKEN}/sub/child.ctrlyoke.json`
    );
    assert.ok(!path.isAbsolute(exportedWrapper.resolvedWorkflow.sourcePath));
    assert.deepStrictEqual(
      exportedWrapper.resolvedWorkflow.definition,
      wrapper.resolvedWorkflow!.definition
    );

    // The source file itself is not bundled (neither as an asset nor anywhere else).
    assert.deepStrictEqual(exported.manifest.assets ?? [], []);
    assert.ok(
      !(await exists(
        path.join(exported.bundleDir, RUN_BUNDLE_FILES.ASSETS_DIR)
      ))
    );
    for (const file of await listFilesRecursive(exported.bundleDir)) {
      assert.notStrictEqual(path.basename(file), "child.ctrlyoke.json");
      const content = await fs.readFile(file, "utf8");
      assert.ok(
        !content.includes("SOURCE-FILE-ONLY-MARKER"),
        `source file content leaked into ${file}`
      );
    }

    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;

    const importedRoot = JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(
          target,
          imported.workflowKey,
          imported.runRef
        ),
        "utf8"
      )
    ) as WorkingFile;
    const importedWrapper = importedRoot.steps![0] as SubWorkflowStep;
    assert.ok(importedWrapper.resolvedWorkflow);
    assert.deepStrictEqual(
      importedWrapper.resolvedWorkflow.definition,
      wrapper.resolvedWorkflow!.definition
    );
    assert.strictEqual(
      importedWrapper.resolvedWorkflow.sourceHash,
      wrapper.resolvedWorkflow!.sourceHash
    );
    assert.strictEqual(
      importedWrapper.resolvedWorkflow.loadedAt,
      wrapper.resolvedWorkflow!.loadedAt
    );
    assert.ok(!importedWrapper.resolvedWorkflow.sourcePath.includes(source));
    assert.ok(!(await exists(path.join(target, "sub", "child.ctrlyoke.json"))));
  });
});

suite("run bundles carry the settings snapshot (plan §5)", () => {
  let root: string;
  let source: string;
  let target: string;
  const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

  setup(async () => {
    root = makeTempDir("ctrlyoke-bundle-snapshot-");
    source = path.join(root, "source");
    target = path.join(root, "target");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(target, { recursive: true });
  });

  teardown(() => removeTempDir(root));

  function snapshotWithPaths(): RunSettingsSnapshot {
    return {
      ...captureRunSettingsSnapshot(),
      mcpServers: [
        {
          id: "local",
          command: path.join(source, "bin", "server"),
          args: [path.join(source, "data")],
          env: { API_TOKEN: SECRET },
        },
      ],
      hooks: [{ event: "stop", command: path.join(source, "hooks", "a.sh") }],
    };
  }

  async function initGit(options: { targetHasBase?: boolean } = {}) {
    await execGit(["init"], { cwd: source });
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: source,
    });
    await execGit(["config", "user.name", "Test"], { cwd: source });
    await execGit(["commit", "--allow-empty", "-m", "base"], { cwd: source });
    await fs.rm(target, { recursive: true, force: true });
    if (options.targetHasBase === false) {
      // An unrelated repository: the run's base commit is missing, so the
      // import keeps its runtime but cannot continue.
      await fs.mkdir(target, { recursive: true });
      await execGit(["init"], { cwd: target });
      await execGit(["config", "user.email", "test@example.com"], {
        cwd: target,
      });
      await execGit(["config", "user.name", "Test"], { cwd: target });
      await execGit(["commit", "--allow-empty", "-m", "unrelated"], {
        cwd: target,
      });
      return;
    }
    // The importing workspace holds the commit the run continues from.
    await execGit(["clone", source, target]);
  }

  const readRoot = async (address: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }) =>
    JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(target, address.workflowKey, address.runRef),
        "utf8"
      )
    ) as WorkingFile;

  /** A started inline child under a root that has `state`. */
  async function publishTree(state: ExecutionState) {
    const wrapper = inlineWrapperStep("p1", [{ stepId: "c1", prompt: "one" }]);
    const published = await publishRootRun(source, {
      steps: [wrapper, { prompt: "pending", _runtime: { stepId: "p2" } }],
      state,
      currentIndex: 1,
      settingsSnapshot: snapshotWithPaths(),
    });
    const childPath: ChildRunPath = [
      { segment: childSegmentOfInlineSegment("p1"), attempt: 1 },
    ];
    await writeJoinedChildRunFixture({
      stateRoot: source,
      ...published,
      child: childPath,
      wrapper,
      state: EXECUTION_STATES.COMPLETED,
    });
    return { ...published, childPath };
  }

  const exportTree = (tree: { workflowKey: WorkflowKey; runRef: RunRef }) =>
    exportRunBundle({
      stateRoot: source,
      workspaceRoot: source,
      ...tree,
      bundleDir: path.join(root, "snap.ctrlyokerun"),
      exportedByVersion: "test",
      homeDir: root,
    });

  test("the snapshot's paths are portable and its secrets redacted in the bundle, and come back native and anchored", async () => {
    await initGit();
    const tree = await publishTree(EXECUTION_STATES.STOPPED);
    const exported = await exportTree(tree);
    assert.strictEqual(exported.continuable, true);

    const runtimeText = await fs.readFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.RUNTIME),
      "utf8"
    );
    assert.ok(!runtimeText.includes(source), "no exporter path");
    assert.ok(!runtimeText.includes(await fs.realpath(source)));
    assert.ok(!runtimeText.includes(SECRET), "secret redacted");
    const bundled = JSON.parse(runtimeText) as WorkingFile;
    assert.deepStrictEqual(bundled._runtime?.settingsSnapshot?.hooks, [
      { event: "stop", command: `${BUNDLE_WORKSPACE_TOKEN}/hooks/a.sh` },
    ]);

    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const stored = await readRoot(imported);
    const snapshot = stored._runtime?.settingsSnapshot;
    assert.deepStrictEqual(snapshot?.hooks, [
      { event: "stop", command: path.join(target, "hooks", "a.sh") },
    ]);
    const server = (
      snapshot?.mcpServers as unknown as {
        command: string;
        args: string[];
        env: Record<string, string>;
      }[]
    )[0];
    assert.strictEqual(server.command, path.join(target, "bin", "server"));
    assert.deepStrictEqual(server.args, [path.join(target, "data")]);
    assert.notStrictEqual(server.env.API_TOKEN, SECRET);
    assert.ok(!JSON.stringify(snapshot).includes(SECRET));

    // The anchor covers the imported snapshot: nothing is repaired or flagged.
    const verified = await verifyRunDefinitionFile(
      WorkflowPaths.runFilePath(target, imported.workflowKey, imported.runRef)
    );
    assert.ok(verified && !isUntrustedRunDefinition(verified.verdict));
    assert.strictEqual(
      await ensureRunSettingsSnapshot(target, imported),
      false
    );
  });

  test("a continuable import accepts a started child's settings edit", async () => {
    await initGit();
    const tree = await publishTree(EXECUTION_STATES.STOPPED);
    const exported = await exportTree(tree);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.strictEqual(imported.viewOnlyReason, undefined);

    const edited = await WorkingFileManager.updateChildPropertiesAtRun(
      target,
      childAddressOf(imported, tree.childPath),
      { model: "edited-model" },
      (await readRoot(imported)).definitionRevision ?? 1,
      { allowDeletes: true }
    );
    assert.ok(edited.effectiveRootKeys.includes("model"));
  });

  const VIEW_ONLY_MESSAGE = /This run was imported view-only: /;

  test("a view-only import refuses a started child's settings edit", async () => {
    const tree = await publishTree(EXECUTION_STATES.COMPLETED);
    const exported = await exportTree(tree);
    assert.strictEqual(exported.continuable, false);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;

    await assert.rejects(
      WorkingFileManager.updateChildPropertiesAtRun(
        target,
        childAddressOf(imported, tree.childPath),
        { model: "edited-model" },
        (await readRoot(imported)).definitionRevision ?? 1,
        { allowDeletes: true }
      ),
      VIEW_ONLY_MESSAGE
    );
  });

  test("a view-only import that keeps its runtime refuses root, step, append and child edits", async () => {
    await initGit({ targetHasBase: false });
    const tree = await publishTree(EXECUTION_STATES.STOPPED);
    const exported = await exportTree(tree);
    assert.strictEqual(exported.continuable, true);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
      changes: "checkout",
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.ok(imported.viewOnlyReason, "the import is view-only");
    const root = await readRoot(imported);
    assert.ok(root.steps?.length, "the runtime survived the import");
    const revision = root.definitionRevision ?? 1;

    await assert.rejects(
      WorkingFileManager.updatePropertiesAtRun(
        target,
        imported.workflowKey,
        imported.runRef,
        { model: "edited-model" },
        revision
      ),
      VIEW_ONLY_MESSAGE
    );
    await assert.rejects(
      RunContinuationService.editStepAtRun(
        target,
        imported,
        1,
        { updates: { prompt: "edited" } },
        revision
      ),
      VIEW_ONLY_MESSAGE
    );
    await assert.rejects(
      RunContinuationService.appendStepsToRun(
        target,
        imported,
        [{ prompt: "more" }],
        revision,
        100
      ),
      VIEW_ONLY_MESSAGE
    );
    await assert.rejects(
      WorkingFileManager.updateChildPropertiesAtRun(
        target,
        childAddressOf(imported, tree.childPath),
        { model: "edited-model" },
        revision,
        { allowDeletes: true }
      ),
      VIEW_ONLY_MESSAGE
    );
    assert.deepStrictEqual(
      (await readRoot(imported)).definitionRevision ?? 1,
      revision,
      "nothing was written"
    );
  });

  test("a view-only import refuses a pending rewind without changing its run file", async () => {
    await initGit({ targetHasBase: false });
    const tree = await publishTree(EXECUTION_STATES.STOPPED);
    const exported = await exportTree(tree);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
      changes: "checkout",
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.ok(imported.viewOnlyReason, "the import is view-only");
    const root = await readRoot(imported);
    const runFilePath = WorkflowPaths.runFilePath(
      target,
      imported.workflowKey,
      imported.runRef
    );
    const before = await fs.readFile(runFilePath);

    await assert.rejects(
      WorkingFileManager.beginPendingRewind(
        target,
        imported.workflowKey,
        imported.runRef,
        1,
        root.definitionRevision ?? 1,
        2
      ),
      VIEW_ONLY_MESSAGE
    );
    assert.deepStrictEqual(await fs.readFile(runFilePath), before);
  });

  test("a continuable import accepts a pending rewind", async () => {
    await initGit();
    const tree = await publishTree(EXECUTION_STATES.STOPPED);
    const exported = await exportTree(tree);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    assert.strictEqual(imported.viewOnlyReason, undefined);
    const root = await readRoot(imported);

    const rewind = await WorkingFileManager.beginPendingRewind(
      target,
      imported.workflowKey,
      imported.runRef,
      1,
      root.definitionRevision ?? 1,
      2
    );
    assert.strictEqual(
      rewind.workingFile._runtime?.pendingRewind?.fromStepIndex,
      1
    );
  });
});

async function listFilesRecursive(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFilesRecursive(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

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
  workspace: string,
  options: {
    steps?: WorkflowStep[];
    state?: ExecutionState;
    currentIndex?: number;
    settingsSnapshot?: RunSettingsSnapshot;
  } = {}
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
  const steps = options.steps ?? [{ prompt: "launch the child" }];
  const state = options.state ?? EXECUTION_STATES.COMPLETED;
  const workingFile = {
    steps,
    startedAt: 100,
    definitionRevision: 1,
    _runtime: {
      currentIndex: options.currentIndex ?? steps.length,
      executionState: state,
      executionEndTime: 200,
      ...(options.settingsSnapshot
        ? { settingsSnapshot: options.settingsSnapshot }
        : {}),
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
    executionState: state,
    stepCount: steps.length,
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
