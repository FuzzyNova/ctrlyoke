import * as assert from "assert";
import { suite, test } from "mocha";
import {
  BUILT_IN_CONDITION_PRESETS,
  effectiveTemplateConditions,
  getBuiltInConditionPresetNames,
} from "../../types/BuiltInConditionPresets";
import { seedPresets } from "../../types/PresetSeeding";
import {
  collectWorkspaceSensitiveSettingRequests,
  removeUntrustedWorkspaceSensitiveSettings,
} from "../../config/WorkspaceSensitiveSettings";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { CONDITION_USE_SITES } from "../../types/DashboardConstants";
import {
  canSaveReferenceAsDefault,
  resolveDefaultCondition,
  seedDefaultCondition,
  settingsConditionLibrary,
} from "../../types/SettingsDefaultConditions";

suite("Condition preset defaults", () => {
  const custom = {
    usedAs: "any" as const,
    script: "npm test",
    onFail: "stopWorkflow" as const,
  };
  test("copies built-ins and library, reporting unknown names", () => {
    const result = seedPresets(BUILT_IN_CONDITION_PRESETS, { custom }, [
      "committed",
      "custom",
      "missing",
    ]);
    assert.deepStrictEqual(result.unknownNames, ["missing"]);
    assert.deepStrictEqual(result.presets, {
      committed: BUILT_IN_CONDITION_PRESETS.committed,
      custom,
    });
    assert.notStrictEqual(result.presets.custom, custom);
    assert.deepStrictEqual(seedPresets(BUILT_IN_CONDITION_PRESETS, {}, []), {
      presets: {},
      unknownNames: [],
    });
    assert.ok(getBuiltInConditionPresetNames().includes("committed"));
  });
  test("copies every new built-in by name", () => {
    const names = [
      "made-commits",
      "clean-tree",
      "no-git-operation",
      "no-conflict-markers",
    ];
    const result = seedPresets(BUILT_IN_CONDITION_PRESETS, {}, names);
    assert.deepStrictEqual(result.unknownNames, []);
    assert.deepStrictEqual(Object.keys(result.presets), names);
    for (const name of names) {
      assert.deepStrictEqual(
        result.presets[name],
        BUILT_IN_CONDITION_PRESETS[name]
      );
      assert.notStrictEqual(
        result.presets[name],
        BUILT_IN_CONDITION_PRESETS[name]
      );
    }
  });
  test("a template's _templateMeta.conditions copies the new built-ins", () => {
    const merged = effectiveTemplateConditions({
      _templateMeta: { conditions: ["made-commits", "clean-tree"] },
    }) as Record<string, unknown>;
    assert.deepStrictEqual(merged, {
      "made-commits": BUILT_IN_CONDITION_PRESETS["made-commits"],
      "clean-tree": BUILT_IN_CONDITION_PRESETS["clean-tree"],
    });
  });
  test("defaults.conditions copies the new built-ins into a workflow", () => {
    const names = ConfigurationUtils.getDefaultConditions;
    const library = ConfigurationUtils.getConditionPresets;
    try {
      ConfigurationUtils.getConditionPresets = () => ({});
      ConfigurationUtils.getDefaultConditions = () => [
        "no-git-operation",
        "no-conflict-markers",
      ];
      assert.deepStrictEqual(
        PromptFileLoader.populateSettingsDefaults({}).conditions,
        {
          "no-git-operation": BUILT_IN_CONDITION_PRESETS["no-git-operation"],
          "no-conflict-markers":
            BUILT_IN_CONDITION_PRESETS["no-conflict-markers"],
        }
      );
    } finally {
      ConfigurationUtils.getConditionPresets = library;
      ConfigurationUtils.getDefaultConditions = names;
    }
  });
  test("a library preset named like a new built-in replaces it", () => {
    const mine = {
      usedAs: "endCondition" as const,
      script: "echo mine",
    };
    assert.deepStrictEqual(
      settingsConditionLibrary({ "made-commits": mine })["made-commits"],
      mine
    );
    assert.deepStrictEqual(
      settingsConditionLibrary({ "made-commits": mine })["clean-tree"],
      BUILT_IN_CONDITION_PRESETS["clean-tree"]
    );
    const names = ConfigurationUtils.getDefaultConditions;
    const library = ConfigurationUtils.getConditionPresets;
    try {
      ConfigurationUtils.getConditionPresets = () => ({
        "made-commits": mine,
      });
      ConfigurationUtils.getDefaultConditions = () => ["made-commits"];
      assert.deepStrictEqual(
        PromptFileLoader.populateSettingsDefaults({}).conditions,
        { "made-commits": mine }
      );
    } finally {
      ConfigurationUtils.getConditionPresets = library;
      ConfigurationUtils.getDefaultConditions = names;
    }
  });
  test("seeds only when conditions are omitted", () => {
    const library = ConfigurationUtils.getConditionPresets;
    const names = ConfigurationUtils.getDefaultConditions;
    try {
      ConfigurationUtils.getConditionPresets = () => ({ custom });
      ConfigurationUtils.getDefaultConditions = () => ["custom"];
      assert.deepStrictEqual(
        PromptFileLoader.populateSettingsDefaults({}).conditions,
        { custom }
      );
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({ conditions: {} })
          .conditions,
        undefined
      );
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({ conditions: { custom } })
          .conditions,
        undefined
      );
      ConfigurationUtils.getDefaultConditions = () => [];
      assert.ok(
        !Object.hasOwn(
          PromptFileLoader.populateSettingsDefaults({}),
          "conditions"
        )
      );
    } finally {
      ConfigurationUtils.getConditionPresets = library;
      ConfigurationUtils.getDefaultConditions = names;
    }
  });
  test("requires workspace approval for presets and selected defaults", () => {
    const workspace = {
      conditionPresets: { custom },
      defaults: { conditions: ["custom"] },
    } as PartialCtrlYokeSettings;
    const requests = collectWorkspaceSensitiveSettingRequests(workspace, {});
    assert.deepStrictEqual(
      requests.map((r) => r.settingPath),
      ["conditionPresets.custom", "defaults.conditions"]
    );
    assert.ok(requests[0].summary.includes("npm test"));
    const filtered = removeUntrustedWorkspaceSensitiveSettings(
      workspace,
      {},
      () => false
    );
    assert.strictEqual(filtered.conditionPresets, undefined);
    assert.strictEqual(filtered.defaults?.conditions, undefined);
    assert.deepStrictEqual(
      collectWorkspaceSensitiveSettingRequests(
        { defaults: { conditions: [] } },
        {}
      ),
      []
    );
  });

  suite("default conditions that name a preset (settings v3)", () => {
    const committed = BUILT_IN_CONDITION_PRESETS.committed;
    const gate = {
      usedAs: "preCondition" as const,
      script: 'test -z "$(git status --porcelain)"',
      onFail: "stopWorkflow" as const,
    };

    test("resolves against built-ins and the library", () => {
      assert.deepStrictEqual(
        resolveDefaultCondition(
          { use: "gate" },
          CONDITION_USE_SITES.PRE_CONDITION,
          { gate }
        ),
        {
          value: {
            script: gate.script,
            onFail: "stopWorkflow",
            env: {},
          },
        }
      );
      const plain = { script: "true" };
      assert.deepStrictEqual(
        resolveDefaultCondition(plain, CONDITION_USE_SITES.END_CONDITION, {}),
        { value: plain }
      );
      const missing = resolveDefaultCondition(
        { use: "missing" },
        CONDITION_USE_SITES.END_CONDITION,
        {}
      );
      assert.strictEqual(missing.value, undefined);
      assert.match(missing.unresolved ?? "", /missing/);
      const wrongSite = resolveDefaultCondition(
        { use: "committed" },
        CONDITION_USE_SITES.PRE_CONDITION,
        {}
      );
      assert.strictEqual(wrongSite.value, undefined);
      assert.ok(wrongSite.unresolved);
    });

    test("seeds the reference and copies its preset into the run", () => {
      const seeded = seedDefaultCondition(
        { use: "committed" },
        CONDITION_USE_SITES.END_CONDITION,
        {},
        { other: gate }
      );
      assert.deepStrictEqual(seeded.condition, { use: "committed" });
      assert.deepStrictEqual(seeded.conditions, { other: gate, committed });
      assert.strictEqual(seeded.warning, undefined);
    });

    test("keeps an identical workflow preset and bakes a different one", () => {
      const same = seedDefaultCondition(
        { use: "committed" },
        CONDITION_USE_SITES.END_CONDITION,
        {},
        { committed: { ...committed } }
      );
      assert.deepStrictEqual(same.condition, { use: "committed" });
      const edited = { ...committed, script: "git diff --quiet" };
      const clash = seedDefaultCondition(
        { use: "committed" },
        CONDITION_USE_SITES.END_CONDITION,
        {},
        { committed: edited }
      );
      assert.strictEqual(
        (clash.condition as { script?: string }).script,
        committed.script
      );
      assert.deepStrictEqual(clash.conditions, { committed: edited });
    });

    test("keeps a default reference when the workflow preset differs only by mcp", () => {
      const seeded = seedDefaultCondition(
        { use: "committed" },
        CONDITION_USE_SITES.END_CONDITION,
        {},
        { committed: { ...committed, mcp: false } }
      );
      assert.deepStrictEqual(seeded.condition, { use: "committed" });
      assert.deepStrictEqual(seeded.conditions, {
        committed: { ...committed, mcp: false },
      });
    });

    test("seeds an unresolvable reference as written, with a warning", () => {
      const seeded = seedDefaultCondition(
        { use: "missing" },
        CONDITION_USE_SITES.END_CONDITION,
        {},
        undefined
      );
      assert.deepStrictEqual(seeded.condition, { use: "missing" });
      assert.strictEqual(seeded.conditions, undefined);
      assert.ok(seeded.warning);
    });

    test("only offers Set as default for a preset settings know unchanged", () => {
      assert.ok(canSaveReferenceAsDefault("committed", undefined, {}));
      assert.ok(
        canSaveReferenceAsDefault(
          "committed",
          { committed: { ...committed } },
          {}
        )
      );
      assert.ok(
        !canSaveReferenceAsDefault(
          "committed",
          { committed: { ...committed, script: "x" } },
          {}
        )
      );
      assert.ok(!canSaveReferenceAsDefault("mine", { mine: gate }, {}));
      assert.ok(canSaveReferenceAsDefault("gate", { gate }, { gate }));
      assert.ok(!canSaveReferenceAsDefault("constructor", undefined, {}));
    });

    test("populateSettingsDefaults copies the preset into an explicit map", () => {
      const library = ConfigurationUtils.getConditionPresets;
      const names = ConfigurationUtils.getDefaultConditions;
      const end = ConfigurationUtils.getDefaultEndConditionSetting;
      const pre = ConfigurationUtils.getDefaultPreConditionSetting;
      try {
        ConfigurationUtils.getConditionPresets = () => ({ gate });
        ConfigurationUtils.getDefaultConditions = () => [];
        ConfigurationUtils.getDefaultEndConditionSetting = () => ({
          use: "committed",
        });
        ConfigurationUtils.getDefaultPreConditionSetting = () => ({
          use: "gate",
        });
        const explicit = { conditions: { own: custom } };
        const defaults = PromptFileLoader.populateSettingsDefaults(explicit);
        assert.deepStrictEqual(defaults.endCondition, { use: "committed" });
        assert.deepStrictEqual(defaults.preCondition, { use: "gate" });
        assert.deepStrictEqual(defaults.conditions, {
          own: custom,
          committed,
          gate,
        });
        assert.deepStrictEqual(explicit.conditions, { own: custom });

        // An authored condition wins and brings nothing in.
        const authored = PromptFileLoader.populateSettingsDefaults({
          endCondition: null,
          preCondition: null,
          conditions: {},
        });
        assert.ok(!Object.hasOwn(authored, "conditions"));
        assert.ok(!Object.hasOwn(authored, "endCondition"));

        // The resolved getter is what fallbacks and previews read.
        assert.strictEqual(
          ConfigurationUtils.getDefaultEndCondition()?.script,
          committed.script
        );
        assert.strictEqual(
          ConfigurationUtils.getDefaultMaxRetries(),
          committed.maxRetries
        );
      } finally {
        ConfigurationUtils.getConditionPresets = library;
        ConfigurationUtils.getDefaultConditions = names;
        ConfigurationUtils.getDefaultEndConditionSetting = end;
        ConfigurationUtils.getDefaultPreConditionSetting = pre;
      }
    });
  });
});
