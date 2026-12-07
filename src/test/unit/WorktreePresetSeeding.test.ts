import * as assert from "assert";
import { suite, test } from "mocha";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { Log } from "../../utils/Log";
import {
  collectWorkspaceSensitiveSettingRequests,
  removeUntrustedWorkspaceSensitiveSettings,
} from "../../config/WorkspaceSensitiveSettings";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";

suite("Worktree preset defaults", () => {
  test("seeds omitted maps, respects empty maps, and warns for unknown names", () => {
    const library = ConfigurationUtils.getWorktreePresets;
    const names = ConfigurationUtils.getDefaultWorktreePresets;
    const warn = Log.warn;
    const warnings: string[] = [];
    try {
      ConfigurationUtils.getWorktreePresets = () => ({
        lane: { mode: "managed", setup: "npm ci" },
      });
      ConfigurationUtils.getDefaultWorktreePresets = () => ["lane", "missing"];
      Log.warn = (message) => {
        warnings.push(message);
      };
      assert.deepStrictEqual(
        PromptFileLoader.populateSettingsDefaults({}).worktreePresets,
        { lane: { mode: "managed", setup: "npm ci" } }
      );
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({ worktreePresets: {} })
          .worktreePresets,
        undefined
      );
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({}, false).worktreePresets,
        undefined
      );
      assert.ok(warnings.some((message) => message.includes("missing")));
    } finally {
      ConfigurationUtils.getWorktreePresets = library;
      ConfigurationUtils.getDefaultWorktreePresets = names;
      Log.warn = warn;
    }
  });
  test("requires workspace approval for both settings", () => {
    const workspace = {
      worktreePresets: { lane: { mode: "managed", setup: "npm ci" } },
      defaults: { worktreePresets: ["lane"] },
    } as PartialCtrlYokeSettings;
    const requests = collectWorkspaceSensitiveSettingRequests(workspace, {});
    assert.deepStrictEqual(
      requests.map((request) => request.settingPath),
      ["worktreePresets.lane", "defaults.worktreePresets"]
    );
    assert.ok(requests[0].summary.includes("npm ci"));
    const filtered = removeUntrustedWorkspaceSensitiveSettings(
      workspace,
      {},
      () => false
    );
    assert.strictEqual(filtered.worktreePresets, undefined);
    assert.strictEqual(filtered.defaults?.worktreePresets, undefined);
  });
});

suite("Step preset defaults", () => {
  test("copies built-in and library presets, respects explicit maps, and warns", () => {
    const library = ConfigurationUtils.getStepPresets;
    const names = ConfigurationUtils.getDefaultStepPresets;
    const warn = Log.warn;
    const warnings: string[] = [];
    try {
      ConfigurationUtils.getStepPresets = () => ({
        custom: { step: { prompt: "hello" } },
      });
      ConfigurationUtils.getDefaultStepPresets = () => [
        "fix-tests",
        "custom",
        "missing",
      ];
      Log.warn = (message) => {
        warnings.push(message);
      };
      const seeded = PromptFileLoader.populateSettingsDefaults({})
        .stepPresets as Record<string, unknown>;
      assert.ok(seeded["fix-tests"]);
      assert.deepStrictEqual(seeded.custom, { step: { prompt: "hello" } });
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({ stepPresets: {} })
          .stepPresets,
        undefined
      );
      assert.strictEqual(
        PromptFileLoader.populateSettingsDefaults({}, false).stepPresets,
        undefined
      );
      assert.ok(warnings.some((message) => message.includes("missing")));
    } finally {
      ConfigurationUtils.getStepPresets = library;
      ConfigurationUtils.getDefaultStepPresets = names;
      Log.warn = warn;
    }
  });
});
