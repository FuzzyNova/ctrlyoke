import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, suite, test } from "mocha";
import { configService } from "../../config/CtrlYokeConfigService";
import { PromptFileParser } from "../../core/PromptFileParser";
import { PromptQueue } from "../../core/PromptQueue";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "../../core/orchestration/SettingsDefaultsSources";
import { authoredWorkingRoot } from "../../utils/InlineSubWorkflowMaterializer";
import {
  HARNESS_IDS,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  HEADLESS_APPROVAL_POLICIES,
  PERMISSION_MODES,
  type HarnessId,
} from "../../types/DashboardConstants";
import {
  RUN_SETTINGS_SNAPSHOT_FIELDS,
  type RunSettingsSnapshot,
} from "../../types/RunSettingsSnapshot";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import type { SettingsDefaultsSource } from "../../types/RunSettingsSnapshot";

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

/** Fields whose "none" is `undefined`, which a JSON snapshot leaves out. */
const OPTIONAL_FIELDS: readonly string[] = [
  F.DEFAULT_END_CONDITION,
  F.DEFAULT_PRE_CONDITION,
  F.ERROR_BEHAVIOR,
  F.USAGE_GUARD,
];

/** Settings that make every snapshot field carry something distinguishable. */
const RICH_SETTINGS = {
  defaults: {
    harness: HARNESS_IDS.CODEX_CLI,
    models: {
      [HARNESS_IDS.CLAUDE_CLI]: "claude-model",
      [HARNESS_IDS.CODEX_CLI]: "codex-model",
    },
    additionalArgs: {
      [HARNESS_IDS.CLAUDE_CLI]: "--claude-flag",
      [HARNESS_IDS.CODEX_CLI]: "--codex-flag",
    },
    conditions: ["committed"],
    worktreePresets: ["feature"],
    toolPermissions: {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: ["read"],
      deniedTools: ["write"],
    },
    errorBehavior: { onError: "retry" as const, maxRetries: 2 },
    endCondition: { script: "settings-end.js", expected: "true" },
  },
};

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A source that records which snapshot fields were asked for. */
class RecordingSource implements SettingsDefaultsSource {
  readonly reads = new Set<string>();
  constructor(private readonly inner: SettingsDefaultsSource) {}
  read<Field extends keyof RunSettingsSnapshot>(
    field: Field
  ): RunSettingsSnapshot[Field] {
    this.reads.add(field);
    return this.inner.read(field);
  }
}

suite("SettingsDefaultsSources", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    configService.setCliOverlay({});
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  function snapshotDefaults(
    explicit: Record<string, unknown>,
    seedConditions: boolean,
    snapshot: RunSettingsSnapshot
  ): Record<string, unknown> {
    return PromptFileLoader.populateSettingsDefaults(
      explicit,
      seedConditions,
      new SnapshotSettingsSource(snapshot)
    );
  }

  suite("snapshot capture", () => {
    test("holds a value for every field", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      for (const field of Object.values(F)) {
        if (OPTIONAL_FIELDS.includes(field)) continue;
        assert.ok(field in snapshot, `snapshot has no ${field}`);
      }
      assert.strictEqual(snapshot.defaultHarness, HARNESS_IDS.CODEX_CLI);
    });

    test("records the model and arguments of every harness", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      const harnesses = Object.values(HARNESS_IDS);
      assert.deepStrictEqual(
        Object.keys(snapshot.modelByHarness).sort(),
        [...harnesses].sort()
      );
      assert.deepStrictEqual(
        Object.keys(snapshot.additionalArgsByHarness).sort(),
        [...harnesses].sort()
      );
      assert.strictEqual(
        snapshot.modelByHarness[HARNESS_IDS.CLAUDE_CLI],
        "claude-model"
      );
      assert.strictEqual(
        snapshot.additionalArgsByHarness[HARNESS_IDS.CODEX_CLI],
        "--codex-flag"
      );
    });

    test("is plain JSON: storing it in a run file changes nothing", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      assert.deepStrictEqual(plain(snapshot), snapshot);
    });

    test("is not affected by settings that change after it was taken", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      const before = snapshotDefaults({}, true, snapshot);
      configService.setCliOverlay({
        defaults: { harness: HARNESS_IDS.CLAUDE_CLI, models: {} },
      });
      assert.deepStrictEqual(snapshotDefaults({}, true, snapshot), before);
      assert.notDeepStrictEqual(
        PromptFileLoader.populateSettingsDefaults({}),
        before
      );
    });

    test("hands out copies, so a default cannot change the snapshot", () => {
      configService.setCliOverlay({
        defaults: { mcpServers: ["playwright"] },
      });
      const snapshot = captureRunSettingsSnapshot();
      const first = snapshotDefaults({}, true, snapshot);
      (first.mcpServers as unknown[]).push("other");
      assert.deepStrictEqual(snapshotDefaults({}, true, snapshot).mcpServers, [
        "playwright",
      ]);
    });
  });

  suite("snapshot source and live source agree", () => {
    const explicitCases: Array<[string, Record<string, unknown>]> = [
      ["no explicit values", {}],
      ["an explicit harness", { harness: HARNESS_IDS.CLAUDE_CLI }],
      [
        "an explicit harness and model",
        { harness: HARNESS_IDS.COPILOT_CLI, model: "chosen" },
      ],
      [
        "a partial explicit toolPermissions",
        { toolPermissions: { mode: PERMISSION_MODES.AUTO } },
      ],
      ["null toolPermissions", { toolPermissions: null }],
      [
        "an explicit conditions map",
        { conditions: { mine: { script: "mine.js" } } },
      ],
      ["explicit presets", { worktreePresets: {}, stepPresets: {} }],
    ];

    for (const seedConditions of [true, false]) {
      for (const [label, explicit] of explicitCases) {
        test(`${label} (seedConditions ${seedConditions})`, () => {
          configService.setCliOverlay(RICH_SETTINGS);
          const live = PromptFileLoader.populateSettingsDefaults(
            explicit,
            seedConditions
          );
          const snapshot = captureRunSettingsSnapshot();
          assert.deepStrictEqual(
            snapshotDefaults(explicit, seedConditions, snapshot),
            live
          );
          // A stored snapshot is read back from JSON.
          assert.deepStrictEqual(
            snapshotDefaults(explicit, seedConditions, plain(snapshot)),
            live
          );
        });
      }
    }

    test("a harness switch picks that harness's model and arguments", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      for (const harness of [
        HARNESS_IDS.CLAUDE_CLI,
        HARNESS_IDS.CODEX_CLI,
      ] as HarnessId[]) {
        const defaults = snapshotDefaults({ harness }, true, snapshot);
        assert.strictEqual(
          defaults.model,
          harness === HARNESS_IDS.CLAUDE_CLI ? "claude-model" : "codex-model"
        );
        assert.strictEqual(
          defaults.additionalArgs,
          harness === HARNESS_IDS.CLAUDE_CLI ? "--claude-flag" : "--codex-flag"
        );
      }
    });

    test("an explicit partial toolPermissions keeps its own sub-fields", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const defaults = snapshotDefaults(
        { toolPermissions: { allowedTools: ["mine"] } },
        true,
        captureRunSettingsSnapshot()
      );
      assert.deepStrictEqual(defaults.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["mine"],
        deniedTools: ["write"],
        headlessApprovals: HEADLESS_APPROVAL_POLICIES.DENY,
        headlessApprovalTimeoutSec: HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
      });
    });

    test("seeds the headless approval policy and timeout", () => {
      configService.setCliOverlay({
        defaults: {
          toolPermissions: {
            ...RICH_SETTINGS.defaults.toolPermissions,
            headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
            headlessApprovalTimeoutSec: 90,
          },
        },
      });
      const defaults = snapshotDefaults({}, true, captureRunSettingsSnapshot());
      assert.deepStrictEqual(defaults.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["read"],
        deniedTools: ["write"],
        headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
        headlessApprovalTimeoutSec: 90,
      });
    });

    test("a snapshot without the headless approval fields leaves them to launch", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const {
        [F.HEADLESS_APPROVALS]: _policy,
        [F.HEADLESS_APPROVAL_TIMEOUT_SEC]: _timeout,
        ...older
      } = captureRunSettingsSnapshot();
      const defaults = snapshotDefaults({}, true, older);
      assert.deepStrictEqual(defaults.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["read"],
        deniedTools: ["write"],
      });
    });

    test("seeds the step cap unless the workflow sets one", () => {
      configService.setCliOverlay({ queue: { maxSteps: 25 } });
      const snapshot = captureRunSettingsSnapshot();
      assert.strictEqual(snapshot[F.MAX_STEPS], 25);
      assert.strictEqual(snapshotDefaults({}, true, snapshot).maxSteps, 25);
      // `-1` (unlimited) and a placeholder are the workflow's own values.
      for (const maxSteps of [-1, 7, "{{cap}}"]) {
        assert.ok(
          !("maxSteps" in snapshotDefaults({ maxSteps }, true, snapshot))
        );
      }
    });

    test("a snapshot without the step cap leaves it to each check", () => {
      configService.setCliOverlay({ queue: { maxSteps: 25 } });
      const { [F.MAX_STEPS]: _maxSteps, ...older } =
        captureRunSettingsSnapshot();
      assert.ok(!("maxSteps" in snapshotDefaults({}, true, older)));
    });

    test("conditions are seeded only when asked to", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const snapshot = captureRunSettingsSnapshot();
      assert.ok(snapshotDefaults({}, true, snapshot).conditions);
      assert.strictEqual(
        snapshotDefaults({}, false, snapshot).conditions,
        undefined
      );
    });

    test("every snapshot field is something the defaults read", () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const recording = new RecordingSource(LIVE_SETTINGS_SOURCE);
      PromptFileLoader.populateSettingsDefaults({}, true, recording);
      // Reads that depend on the harness are covered by the record fields.
      for (const field of Object.values(F)) {
        assert.ok(
          recording.reads.has(field),
          `populateSettingsDefaults never reads ${field}`
        );
      }
    });
  });

  suite("root working files", () => {
    async function load(
      definition: PromptFile
    ): Promise<{ queue: PromptQueue; workingFilePath: string }> {
      const workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-settings-snapshot-")
      );
      tempDirs.push(workspaceRoot);
      const queue = new PromptQueue();
      const loader = new PromptFileLoader(new PromptFileParser(), queue);
      const workingFilePath = await loader.loadFromMemory(
        definition,
        "snapshot-root",
        workspaceRoot
      );
      if (!workingFilePath) throw new Error("working file should be created");
      return { queue, workingFilePath };
    }

    test("a new root run file carries the snapshot its defaults came from", async () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const { queue, workingFilePath } = await load({
        steps: [{ prompt: "prompt" }],
        harness: HARNESS_IDS.CLAUDE_CLI,
      });
      const workingFile = await queue.readWorkingFile(workingFilePath);
      const snapshot = workingFile._runtime?.settingsSnapshot;
      assert.ok(snapshot, "the root records its settings snapshot");
      assert.deepStrictEqual(snapshot, captureRunSettingsSnapshot());

      // The backfilled values are exactly what the snapshot produces.
      const expected = snapshotDefaults(
        { harness: HARNESS_IDS.CLAUDE_CLI },
        true,
        snapshot
      );
      const defaulted = workingFile._runtime?.settingsDefaultedKeys ?? [];
      assert.deepStrictEqual(defaulted, Object.keys(expected).sort());
      for (const key of defaulted) {
        assert.deepStrictEqual(
          (workingFile as unknown as Record<string, unknown>)[key],
          plain(expected[key]),
          key
        );
      }
    });

    test("the first snapshot wins over a later writer's", async () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const { queue, workingFilePath } = await load({
        steps: [{ prompt: "prompt" }],
      });
      const original = (await queue.readWorkingFile(workingFilePath))._runtime
        ?.settingsSnapshot;
      configService.setCliOverlay({
        defaults: { harness: HARNESS_IDS.CLAUDE_CLI },
      });
      await queue.updateWorkingFileProperties(
        {},
        { settingsSnapshot: captureRunSettingsSnapshot() }
      );
      const after = (await queue.readWorkingFile(workingFilePath))._runtime
        ?.settingsSnapshot;
      assert.deepStrictEqual(after, original);
    });

    test("an extracted or copied authored root never holds the snapshot", async () => {
      configService.setCliOverlay(RICH_SETTINGS);
      const { queue, workingFilePath } = await load({
        steps: [{ prompt: "prompt" }],
      });
      const workingFile = await queue.readWorkingFile(workingFilePath);
      assert.ok(workingFile._runtime?.settingsSnapshot);
      const authored = authoredWorkingRoot(workingFile);
      assert.ok(!("_runtime" in authored));
      assert.ok(!JSON.stringify(authored).includes("settingsSnapshot"));
    });
  });
});
