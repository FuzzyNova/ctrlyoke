import * as assert from "assert";
import {
  migrateRunSettingsSnapshot,
  type RecordedChildSettings,
} from "../../core/RunSettingsSnapshotMigration";
import {
  captureRunSettingsSnapshot,
  SnapshotSettingsSource,
} from "../../core/orchestration/SettingsDefaultsSources";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import { HARNESS_IDS } from "../../types/DashboardConstants";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";

/** Current settings: everything captured now, with `overrides` on top. */
function liveSettings(
  overrides: Partial<RunSettingsSnapshot> = {}
): SnapshotSettingsSource {
  return new SnapshotSettingsSource({
    ...captureRunSettingsSnapshot(),
    ...overrides,
  });
}

/** A v0.13.0 root run file: `authored` plus keys the loader backfilled. */
function v013Root(authored: PromptFile, backfilled: PromptFile): PromptFile {
  const root: PromptFile & {
    _runtime: { settingsDefaultedKeys: string[]; cliVarNames: string[] };
  } = {
    steps: [],
    ...backfilled,
    ...authored,
    _runtime: {
      settingsDefaultedKeys: Object.keys(backfilled),
      cliVarNames: [],
    },
  };
  return root;
}

function child(
  launchedAt: number,
  settingsDefaults: Record<string, unknown>,
  explicit: Record<string, unknown> = {}
): RecordedChildSettings {
  return { launchedAt, settingsDefaults, explicit };
}

const CLAUDE = HARNESS_IDS.CLAUDE_CLI;
const CODEX = HARNESS_IDS.CODEX_CLI;
const COPILOT = HARNESS_IDS.COPILOT_CLI;

suite("migrating a v0.13.0 run tree's settings snapshot (§6.1)", () => {
  const live = liveSettings({
    defaultHarness: COPILOT,
    modelByHarness: {
      ...captureRunSettingsSnapshot().modelByHarness,
      [CLAUDE]: "live-claude",
      [CODEX]: "live-codex",
      [COPILOT]: "live-copilot",
    },
    mcpServers: ["live-server"],
    executionMode: "interactive",
    defaultAgent: "",
  });

  test("a settings-defaulted root key gives back the value the run started with", () => {
    const root = v013Root(
      {},
      { harness: CLAUDE, model: "root-claude", mcpServers: ["root-server"] }
    );

    const snapshot = migrateRunSettingsSnapshot(root, [], live);

    assert.strictEqual(snapshot.defaultHarness, CLAUDE);
    assert.strictEqual(snapshot.modelByHarness[CLAUDE], "root-claude");
    assert.deepStrictEqual(snapshot.mcpServers, ["root-server"]);
  });

  test("an authored root key is not a setting: a child's record or current settings fill it", () => {
    const root = v013Root(
      { harness: CLAUDE, model: "authored-model", mcpServers: ["authored"] },
      {}
    );

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, { mcpServers: ["child-server"] })],
      live
    );

    assert.strictEqual(snapshot.defaultHarness, COPILOT);
    assert.strictEqual(snapshot.modelByHarness[CLAUDE], "live-claude");
    assert.deepStrictEqual(snapshot.mcpServers, ["child-server"]);
  });

  test("a started child's recorded default beats current settings", () => {
    const root = v013Root({ harness: CLAUDE }, {});

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, { executionMode: "autonomous", agent: "planner" })],
      live
    );

    assert.strictEqual(snapshot.executionMode, "autonomous");
    assert.strictEqual(snapshot.defaultAgent, "planner");
  });

  test("the root's backfilled value beats a child's record", () => {
    const root = v013Root({}, { mcpServers: ["root-server"] });

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, { mcpServers: ["child-server"] })],
      live
    );

    assert.deepStrictEqual(snapshot.mcpServers, ["root-server"]);
  });

  test("a child's value it set itself is not a setting", () => {
    const root = v013Root({ harness: CLAUDE }, {});

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, { mcpServers: ["own"] }, { mcpServers: ["own"] })],
      live
    );

    assert.deepStrictEqual(snapshot.mcpServers, ["live-server"]);
  });

  test("a model is recovered only for the harness its level ran", () => {
    const root = v013Root({}, { harness: CLAUDE, model: "root-claude" });

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, { model: "child-codex" }, { harness: CODEX })],
      live
    );

    assert.strictEqual(snapshot.modelByHarness[CLAUDE], "root-claude");
    assert.strictEqual(snapshot.modelByHarness[CODEX], "child-codex");
    // No level ran Copilot: its model is today's setting.
    assert.strictEqual(snapshot.modelByHarness[COPILOT], "live-copilot");
  });

  test("conflicting child records: the earliest launch wins", () => {
    const root = v013Root({ harness: CLAUDE }, {});

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [
        child(
          20,
          { model: "later-codex", executionMode: "later" },
          {
            harness: CODEX,
          }
        ),
        child(
          10,
          { model: "earlier-codex", executionMode: "earlier" },
          {
            harness: CODEX,
          }
        ),
      ],
      live
    );

    assert.strictEqual(snapshot.modelByHarness[CODEX], "earlier-codex");
    assert.strictEqual(snapshot.executionMode, "earlier");
  });

  test("a recorded null agent is stored as no agent", () => {
    const root = v013Root({}, { agent: null } as PromptFile);

    const snapshot = migrateRunSettingsSnapshot(root, [], live);

    assert.strictEqual(snapshot.defaultAgent, "");
  });

  test("toolPermissions: only the sub-fields settings filled in are recovered", () => {
    const root = v013Root({ harness: CLAUDE }, {});

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [
        child(
          1,
          {
            toolPermissions: {
              mode: "own-mode",
              allowedTools: ["Read"],
              deniedTools: ["Bash"],
            },
          },
          { toolPermissions: { mode: "own-mode" } }
        ),
      ],
      liveSettings({ toolPermissionMode: "default" as never })
    );

    assert.strictEqual(snapshot.toolPermissionMode, "default");
    assert.deepStrictEqual(snapshot.allowedTools, ["Read"]);
    assert.deepStrictEqual(snapshot.deniedTools, ["Bash"]);
  });

  test("the step cap, which v0.13.0 never seeded, comes from current settings", () => {
    // An authored cap is the workflow's own, not the setting the run read.
    const root = v013Root({ maxSteps: 7 }, { harness: CLAUDE });

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [child(1, {}, { maxSteps: 3 })],
      liveSettings({ maxSteps: 40 })
    );

    assert.strictEqual(snapshot.maxSteps, 40);
  });

  test("catalogs come from current settings", () => {
    const presets = { mine: { description: "x" } } as never;
    const root = v013Root({}, { harness: CLAUDE });

    const snapshot = migrateRunSettingsSnapshot(
      root,
      [],
      liveSettings({ stepPresets: presets, defaultStepPresets: ["mine"] })
    );

    assert.deepStrictEqual(snapshot.stepPresets, presets);
    assert.deepStrictEqual(snapshot.defaultStepPresets, ["mine"]);
  });

  test("every field is answered, and the result reads back through JSON unchanged", () => {
    const root = v013Root({}, { harness: CLAUDE, model: "m" });

    const snapshot = migrateRunSettingsSnapshot(root, [], live);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
    for (const field of [
      "defaultHarness",
      "modelByHarness",
      "additionalArgsByHarness",
      "executionMode",
      "conditionPresets",
      "worktreePresets",
      "stepPresets",
      "priorContext",
      "toolPermissionMode",
    ] as const) {
      assert.ok(field in snapshot, `${field} is recovered`);
    }
  });
});
