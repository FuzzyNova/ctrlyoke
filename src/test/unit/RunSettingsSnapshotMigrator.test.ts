import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { configService } from "../../config/CtrlYokeConfigService";
import { withInlineDefinitionIdentities } from "../../core/InlineIdentity";
import {
  builtDefinitionHashOf,
  ChildRunStore,
  rebuildChildChain,
} from "../../core/orchestration/ChildRunStore";
import { readRootDefinitionForChildWrite } from "../../core/orchestration/ChildDefinitionPreflight";
import { exportRunBundle } from "../../core/orchestration/RunBundleExporter";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import { ensureRunSettingsSnapshot } from "../../core/orchestration/RunSettingsSnapshotMigrator";
import { LIVE_SETTINGS_SOURCE } from "../../core/orchestration/SettingsDefaultsSources";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  PromptFile,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  PERMISSION_MODES,
  RUN_DEFINITION_INTEGRITY,
} from "../../types/DashboardConstants";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";
import type {
  ChildRunAddress,
  ChildRunPath,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { execGit } from "../../utils/GitUtils";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { v013ChildLaunch } from "../helpers/v013ChildLaunch";

/** The v0.13.0 tree this suite installs (see its `$comment`). */
interface V013TreeFixture {
  settings: Record<string, Record<string, unknown>>;
  root: WorkingFile;
  children: { wrapper: string; launchedAt: number; settings: string }[];
}

const FIXTURE_PATH = path.resolve(
  __dirname,
  "../../../src/test/fixtures/run-trees/v0.13.0/settings-tree.json"
);

const KEY = "v013-tree" as WorkflowKey;
const RUN = "run-2026-05-01T12-00-00-000Z" as RunRef;
const ROOT: RunAddress = { workflowKey: KEY, runRef: RUN };

const CLAUDE = HARNESS_IDS.CLAUDE_CLI;
const CODEX = HARNESS_IDS.CODEX_CLI;
const COPILOT = HARNESS_IDS.COPILOT_CLI;

function childPathOf(wrapperId: string): ChildRunPath {
  return [{ segment: childSegmentOfInlineSegment(wrapperId), attempt: 1 }];
}

function addressOf(wrapperId: string): ChildRunAddress {
  return WorkflowPaths.childAddressOf(
    ROOT,
    childPathOf(wrapperId)
  ) as ChildRunAddress;
}

function useSettings(defaults: Record<string, unknown>): void {
  configService.setCliOverlay({ defaults } as never);
}

suite("migrating a v0.13.0 run tree on disk (§6.1)", () => {
  let stateRoot: string;
  let fixture: V013TreeFixture;
  /** The definition each child launched with, as v0.13.0 built it. */
  let launched: Map<
    string,
    { builtDefinitionHash: string; definition: PromptFile }
  >;
  const originalHome = process.env.CTRLYOKE_HOME;

  /**
   * Installs the fixture tree in `at`: the root run file as v0.13.0 wrote it
   * (no settings snapshot), then each child launched under its settings.
   */
  async function installTree(
    at: string,
    options: {
      childIds?: readonly string[];
      root?: WorkingFile;
      /** Settings every child launched with on top of its fixture settings. */
      launchSettings?: Record<string, unknown>;
    } = {}
  ): Promise<void> {
    const rootFile = options.root ?? fixture.root;
    await writeRootRunFixture({
      stateRoot: at,
      workflowKey: KEY,
      runRef: RUN,
      steps: rootFile.steps!,
      state: rootFile._runtime?.executionState,
      settingsSnapshot: null,
    });
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(at, KEY, RUN),
      rootFile
    );
    for (const child of fixture.children) {
      if (options.childIds && !options.childIds.includes(child.wrapper))
        continue;
      useSettings({
        ...fixture.settings[child.settings],
        ...options.launchSettings,
      });
      const wrapper = rootFile.steps!.find(
        (step) => step._runtime?.stepId === child.wrapper
      ) as SubWorkflowStep;
      const launch = v013ChildLaunch(
        {
          wrapper: {
            ...wrapper,
            workflow: withInlineDefinitionIdentities(wrapper.workflow),
          },
          inherited: {},
          displayName: "child 1",
        },
        {},
        LIVE_SETTINGS_SOURCE
      );
      launched.set(child.wrapper, {
        builtDefinitionHash: launch.inputs.builtDefinitionHash!,
        definition: launch.definition,
      });
      await writeJoinedChildRunFixture({
        stateRoot: at,
        workflowKey: KEY,
        runRef: RUN,
        child: childPathOf(child.wrapper),
        wrapper,
        launch,
        startedAt: child.launchedAt,
      });
    }
  }

  /** Every file under the run directory but the root run file, with its bytes. */
  async function treeBytesBesidesRoot(
    at: string
  ): Promise<Map<string, string>> {
    const runFile = WorkflowPaths.runFilePath(at, KEY, RUN);
    const files = new Map<string, string>();
    async function walk(dir: string): Promise<void> {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (full !== runFile)
          files.set(full, await fs.readFile(full, "utf8"));
      }
    }
    await walk(WorkflowPaths.runDir(at, KEY, RUN));
    return files;
  }

  async function storedSnapshot(
    at: string
  ): Promise<RunSettingsSnapshot | undefined> {
    const stored = JSON.parse(
      await fs.readFile(WorkflowPaths.runFilePath(at, KEY, RUN), "utf8")
    ) as WorkingFile;
    return stored._runtime?.settingsSnapshot;
  }

  async function resolvedChild(
    at: string,
    wrapperId: string
  ): Promise<PromptFile> {
    const root = await ChildRunStore.readRoot(at, ROOT);
    const chain = await ChildRunStore.readLaunchChain(at, addressOf(wrapperId));
    assert.ok(
      chain.levels.every((level) => !level.rejection && level.launch),
      "the child's launch records still verify"
    );
    const levels = rebuildChildChain(
      root.workingFile,
      addressOf(wrapperId),
      chain.levels.map((level) => level.launch!)
    );
    assert.ok(levels, `child ${wrapperId} resolves`);
    return levels.at(-1)!.definition;
  }

  setup(async () => {
    stateRoot = makeTempDir("ctrlyoke-v013-tree-");
    process.env.CTRLYOKE_HOME = path.join(stateRoot, "state-home");
    fixture = JSON.parse(await fs.readFile(FIXTURE_PATH, "utf8"));
    launched = new Map();
  });

  teardown(async () => {
    configService.setCliOverlay({});
    if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
    else process.env.CTRLYOKE_HOME = originalHome;
    await removeTempDir(stateRoot);
  });

  test("with settings unchanged, every child resolves to the definition it launched with", async () => {
    await installTree(stateRoot, { childIds: ["p1", "p2"] });
    useSettings(fixture.settings.atStart);

    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), true);

    for (const wrapperId of ["p1", "p2"]) {
      const definition = await resolvedChild(stateRoot, wrapperId);
      assert.strictEqual(
        builtDefinitionHashOf(definition),
        launched.get(wrapperId)!.builtDefinitionHash,
        `${wrapperId} resolves to what it launched with`
      );
    }
    assert.strictEqual(
      (await resolvedChild(stateRoot, "p2")).model,
      "start-codex"
    );
  });

  test("the migration writes only the root's snapshot, once, and the tree still verifies", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);
    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);
    const rootBefore = JSON.parse(await fs.readFile(runFile, "utf8"));
    const before = await treeBytesBesidesRoot(stateRoot);

    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), true);
    const migrated = await fs.readFile(runFile, "utf8");
    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), false);

    assert.strictEqual(
      await fs.readFile(runFile, "utf8"),
      migrated,
      "a second load leaves the root alone"
    );
    assert.deepStrictEqual(
      await treeBytesBesidesRoot(stateRoot),
      before,
      "no child manifest, anchor or state file is rewritten"
    );
    const rootAfter = JSON.parse(migrated);
    assert.ok(rootAfter._runtime.settingsSnapshot);
    const {
      settingsSnapshot: _added,
      schemaVersion: _a,
      ...runtimeAfter
    } = rootAfter._runtime;
    const { schemaVersion: _b, ...runtimeBefore } = rootBefore._runtime;
    assert.deepStrictEqual(runtimeAfter, runtimeBefore);
    assert.deepStrictEqual(rootAfter.steps, rootBefore.steps);
    assert.strictEqual(
      rootAfter.definitionRevision,
      rootBefore.definitionRevision
    );
    const verified = await verifyRunDefinitionFile(runFile);
    assert.ok(verified && !isUntrustedRunDefinition(verified.verdict));
    for (const wrapperId of ["p1", "p2", "p3"])
      await resolvedChild(stateRoot, wrapperId);
  });

  test("the migrated snapshot is anchored: a hand edit of it is caught", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);
    await ensureRunSettingsSnapshot(stateRoot, ROOT);
    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);

    const tampered = JSON.parse(
      await fs.readFile(runFile, "utf8")
    ) as WorkingFile;
    tampered._runtime!.settingsSnapshot!.mcpServers = ["outside-server"];
    await fs.writeFile(runFile, JSON.stringify(tampered));

    const verified = await verifyRunDefinitionFile(runFile);
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
    assert.strictEqual(
      await ensureRunSettingsSnapshot(stateRoot, ROOT),
      false,
      "a changed snapshot is left for review, not re-migrated"
    );
  });

  test("a snapshot the anchor does not cover is replaced by a migrated one, once", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);
    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);
    // A development build recorded the snapshot without anchoring it (or an
    // outside writer added one): the file holds it, the anchor does not.
    const unanchored = JSON.parse(
      await fs.readFile(runFile, "utf8")
    ) as WorkingFile;
    const forged = {
      ...structuredClone(
        (await ChildRunStore.readRoot(stateRoot, ROOT)).workingFile._runtime!
          .settingsSnapshot!
      ),
      mcpServers: ["outside-server"],
    };
    unanchored._runtime = { ...unanchored._runtime!, settingsSnapshot: forged };
    await fs.writeFile(runFile, JSON.stringify(unanchored));
    assert.strictEqual(
      (await ChildRunStore.readRoot(stateRoot, ROOT)).untrusted !== undefined,
      true
    );

    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), true);
    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), false);

    const stored = JSON.parse(
      await fs.readFile(runFile, "utf8")
    ) as WorkingFile;
    assert.deepStrictEqual(
      stored._runtime?.settingsSnapshot?.mcpServers,
      ["start-server"],
      "the unanchored snapshot is not believed"
    );
    assert.strictEqual(
      stored.definitionRevision,
      unanchored.definitionRevision
    );
    const verified = await verifyRunDefinitionFile(runFile);
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );
    assert.strictEqual(
      (await ChildRunStore.readRoot(stateRoot, ROOT)).untrusted,
      undefined
    );
    await resolvedChild(stateRoot, "p1");
  });

  test("a snapshot beside another outside change is not repaired", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);
    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);
    const edited = JSON.parse(
      await fs.readFile(runFile, "utf8")
    ) as WorkingFile;
    edited.toolPermissions = { mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL };
    edited._runtime = {
      ...edited._runtime!,
      settingsSnapshot: (await ChildRunStore.readRoot(stateRoot, ROOT))
        .workingFile._runtime!.settingsSnapshot!,
    };
    await fs.writeFile(runFile, JSON.stringify(edited));
    const bytes = await fs.readFile(runFile, "utf8");

    assert.strictEqual(await ensureRunSettingsSnapshot(stateRoot, ROOT), false);
    assert.strictEqual(await fs.readFile(runFile, "utf8"), bytes);
  });

  test("a read-only consumer builds the snapshot in memory and writes nothing", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);
    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);
    const bytes = await fs.readFile(runFile, "utf8");

    const root = await ChildRunStore.readRoot(stateRoot, ROOT);
    const definition = await resolvedChild(stateRoot, "p1");

    assert.strictEqual(root.settingsSnapshotRecorded, false);
    assert.strictEqual(
      root.workingFile._runtime?.settingsSnapshot?.defaultHarness,
      CLAUDE
    );
    assert.strictEqual(definition.model, "start-claude");
    assert.strictEqual(await fs.readFile(runFile, "utf8"), bytes);
  });

  test("with settings changed, recorded values beat current settings, and the earliest launch wins", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);

    await ensureRunSettingsSnapshot(stateRoot, ROOT);
    const snapshot = (await storedSnapshot(stateRoot))!;

    // The root's backfilled values.
    assert.strictEqual(snapshot.defaultHarness, CLAUDE);
    assert.strictEqual(snapshot.modelByHarness[CLAUDE], "start-claude");
    assert.deepStrictEqual(snapshot.mcpServers, ["start-server"]);
    // p2 (launched first) and p3 both ran codex-cli: p2's value wins.
    assert.strictEqual(snapshot.modelByHarness[CODEX], "start-codex");
    // No level ran copilot-cli: today's setting.
    assert.strictEqual(snapshot.modelByHarness[COPILOT], "later-copilot");
    assert.strictEqual(
      (await resolvedChild(stateRoot, "p3")).model,
      "start-codex"
    );
  });

  test("a model written into a child's wrapper after the migration is honored", async () => {
    await installTree(stateRoot, { childIds: ["p1"] });
    useSettings(fixture.settings.atStart);
    await ensureRunSettingsSnapshot(stateRoot, ROOT);

    const runFile = WorkflowPaths.runFilePath(stateRoot, KEY, RUN);
    const edited = JSON.parse(
      await fs.readFile(runFile, "utf8")
    ) as WorkingFile;
    (
      edited.steps![0] as SubWorkflowStep & {
        workflow: Record<string, unknown>;
      }
    ).workflow.model = "edited-model";
    await writeTrustedRunFile(runFile, edited);

    assert.strictEqual(
      (await resolvedChild(stateRoot, "p1")).model,
      "edited-model"
    );
  });

  test("a settings edit through the transaction on a migrated tree succeeds and the child resolves with it", async () => {
    await installTree(stateRoot, { childIds: ["p1", "p2"] });
    useSettings(fixture.settings.later);
    const address = addressOf("p2");
    const joined = await ChildRunStore.readJoined(stateRoot, address);
    assert.strictEqual(joined.trusted, true);
    assert.strictEqual(
      await storedSnapshot(stateRoot),
      undefined,
      "the tree starts unmigrated"
    );

    const edit = await WorkingFileManager.updateChildPropertiesAtRun(
      stateRoot,
      address,
      { model: "edited-model", mcpServers: ["edited-server"] },
      joined.workingFile.definitionRevision!
    );

    assert.deepStrictEqual(edit.result.appliedKeys, ["model", "mcpServers"]);
    assert.ok(await storedSnapshot(stateRoot), "the write migrated the root");
    const resolved = await resolvedChild(stateRoot, "p2");
    assert.strictEqual(resolved.model, "edited-model");
    assert.deepStrictEqual(resolved.mcpServers, ["edited-server"]);
    // A sibling that was not edited keeps the run-start settings.
    assert.strictEqual(
      (await resolvedChild(stateRoot, "p1")).model,
      "start-claude"
    );
  });

  test("a child definition write migrates the root under its lock", async () => {
    await installTree(stateRoot);
    useSettings(fixture.settings.later);

    const { rootFile } = await readRootDefinitionForChildWrite(
      stateRoot,
      ROOT,
      new WorkflowLineageRepository(),
      { pending: "pending", missing: "missing", untrusted: "untrusted" }
    );

    assert.strictEqual(
      rootFile._runtime?.settingsSnapshot?.defaultHarness,
      CLAUDE
    );
    assert.deepStrictEqual(
      (await storedSnapshot(stateRoot))?.modelByHarness[CODEX],
      "start-codex"
    );
  });

  test("an imported tree's recorded paths are this machine's before the migration reads them", async () => {
    const source = path.join(stateRoot, "source");
    const target = path.join(stateRoot, "target");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(target, { recursive: true });
    // A continuable bundle records the commit it continues from.
    await execGit(["init"], { cwd: source });
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: source,
    });
    await execGit(["config", "user.name", "Test"], { cwd: source });
    await execGit(["commit", "--allow-empty", "-m", "base"], { cwd: source });
    // The root authored its hooks; p1 launched with the settings' hook. The
    // root is stopped with a step left, so the bundle carries its runtime
    // (a finished run's bundle is history only).
    const root = structuredClone(fixture.root);
    root.hooks = [];
    root.steps!.push({ prompt: "left to run", _runtime: { stepId: "p4" } });
    root._runtime!.executionState = EXECUTION_STATES.STOPPED;
    await installTree(source, {
      childIds: ["p1"],
      root,
      launchSettings: {
        hooks: [
          { event: "stop", command: path.join(source, "hooks", "check.sh") },
        ],
      },
    });
    useSettings(fixture.settings.atStart);
    const exported = await exportRunBundle({
      stateRoot: source,
      workspaceRoot: source,
      workflowKey: KEY,
      runRef: RUN,
      bundleDir: path.join(stateRoot, "tree.ctrlyokerun"),
      exportedByVersion: "test",
      homeDir: stateRoot,
    });
    assert.strictEqual(exported.continuable, true);

    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const importedRoot: RunAddress = {
      workflowKey: imported.workflowKey,
      runRef: imported.runRef,
    };
    await ensureRunSettingsSnapshot(target, importedRoot);

    const stored = JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(
          target,
          imported.workflowKey,
          imported.runRef
        ),
        "utf8"
      )
    ) as WorkingFile;
    assert.deepStrictEqual(stored._runtime?.settingsSnapshot?.hooks, [
      { event: "stop", command: path.join(target, "hooks", "check.sh") },
    ]);
  });
});
