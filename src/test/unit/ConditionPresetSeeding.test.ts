import * as assert from "assert";
import { suite, test } from "mocha";
import {
  BUILT_IN_CONDITION_PRESETS,
  getReservedConditionPresetNames,
  seedConditionPresets,
} from "../../types/BuiltInConditionPresets";
import {
  collectWorkspaceSensitiveSettingRequests,
  removeUntrustedWorkspaceSensitiveSettings,
} from "../../config/WorkspaceSensitiveSettings";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";

suite("Condition preset defaults", () => {
  const custom = {
    usedAs: "any" as const,
    script: "npm test",
    onFail: "stopWorkflow" as const,
  };
  test("copies built-ins and library, reporting unknown names", () => {
    const result = seedConditionPresets({ custom }, [
      "committed",
      "custom",
      "missing",
    ]);
    assert.deepStrictEqual(result.unknownNames, ["missing"]);
    assert.deepStrictEqual(result.conditions, {
      committed: BUILT_IN_CONDITION_PRESETS.committed,
      custom,
    });
    assert.notStrictEqual(result.conditions.custom, custom);
    assert.deepStrictEqual(seedConditionPresets({}, []), {
      conditions: {},
      unknownNames: [],
    });
    assert.ok(getReservedConditionPresetNames().includes("committed"));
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
});
