import * as assert from "assert";
import { suite, test, teardown } from "mocha";
import {
  canSaveWorktreeReferenceAsDefault,
  resolveDefaultWorktree,
  settingsWorktreeLibrary,
} from "../../types/SettingsDefaultWorktree";
import { WorktreePresetUnresolvedError } from "../../types/WorktreePresetResolver";
import type { WorktreePresets } from "../../types/CtrlYokeTypes";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { Log } from "../../utils/Log";
import { resolveWorktreeSelection } from "../../utils/WorktreeResolution";

const LIBRARY: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs" },
};

suite("Settings default worktree preset", () => {
  suite("resolveDefaultWorktree", () => {
    test("passes a non-reference through", () => {
      assert.deepStrictEqual(resolveDefaultWorktree(false, LIBRARY), {
        value: false,
      });
      assert.deepStrictEqual(
        resolveDefaultWorktree({ mode: "managed" }, undefined),
        { value: { mode: "managed" } }
      );
    });

    test("resolves a library and a built-in preset to copies", () => {
      const library = resolveDefaultWorktree({ use: "lane" }, LIBRARY);
      assert.deepStrictEqual(library.value, LIBRARY.lane);
      assert.notStrictEqual(library.value, LIBRARY.lane);
      assert.deepStrictEqual(
        resolveDefaultWorktree({ use: "merge-back" }, undefined).value,
        { mode: "managed", merge: true }
      );
    });

    test("a library entry named like a built-in replaces it", () => {
      assert.deepStrictEqual(
        settingsWorktreeLibrary({ isolated: { mode: "named", branch: "x" } })
          .isolated,
        { mode: "named", branch: "x" }
      );
    });

    test("an unknown name stays a reference with the run-start message", () => {
      assert.deepStrictEqual(resolveDefaultWorktree({ use: "gone" }, LIBRARY), {
        value: { use: "gone" },
        unresolved:
          "defaults.worktree: Preset 'gone' isn't defined in this workflow.",
      });
    });
  });

  suite("canSaveWorktreeReferenceAsDefault", () => {
    test("needs settings to know the name, identical to the workflow's copy", () => {
      assert.ok(canSaveWorktreeReferenceAsDefault("isolated", undefined, {}));
      assert.ok(canSaveWorktreeReferenceAsDefault("lane", undefined, LIBRARY));
      assert.ok(
        canSaveWorktreeReferenceAsDefault(
          "lane",
          { lane: { ...LIBRARY.lane } },
          LIBRARY
        )
      );
      assert.ok(
        !canSaveWorktreeReferenceAsDefault(
          "lane",
          { lane: { mode: "managed" } },
          LIBRARY
        )
      );
      assert.ok(!canSaveWorktreeReferenceAsDefault("mine", LIBRARY, {}));
      assert.ok(
        !canSaveWorktreeReferenceAsDefault("constructor", undefined, {})
      );
    });
  });

  suite("ConfigurationUtils.getDefaultWorktree", () => {
    const setting = ConfigurationUtils.getDefaultWorktreeSetting;
    const library = ConfigurationUtils.getWorktreePresets;
    const warn = Log.warn;
    teardown(() => {
      ConfigurationUtils.getDefaultWorktreeSetting = setting;
      ConfigurationUtils.getWorktreePresets = library;
      Log.warn = warn;
    });

    function configure(value: unknown, presets: WorktreePresets = {}): void {
      ConfigurationUtils.getDefaultWorktreeSetting = () => value as never;
      ConfigurationUtils.getWorktreePresets = () => presets;
    }

    test("a library reference resolves at run start", () => {
      configure({ use: "docs" }, LIBRARY);
      const resolution = resolveWorktreeSelection(
        undefined,
        ConfigurationUtils.getDefaultWorktree()
      );
      assert.deepStrictEqual(resolution.config, LIBRARY.docs);
    });

    test("a built-in reference resolves at run start", () => {
      configure({ use: "merge-back" });
      const resolution = resolveWorktreeSelection(
        undefined,
        ConfigurationUtils.getDefaultWorktree()
      );
      assert.deepStrictEqual(resolution.config, {
        mode: "managed",
        merge: true,
      });
    });

    test("the raw getter keeps the authored reference", () => {
      configure({ use: "lane" }, LIBRARY);
      assert.deepStrictEqual(ConfigurationUtils.getDefaultWorktreeSetting(), {
        use: "lane",
      });
    });

    test("an unknown name fails run start instead of using the plain checkout", () => {
      const warnings: string[] = [];
      Log.warn = (message) => {
        warnings.push(message);
      };
      configure({ use: "gone-from-test" }, LIBRARY);
      assert.throws(
        () =>
          resolveWorktreeSelection(
            undefined,
            ConfigurationUtils.getDefaultWorktree()
          ),
        (error: Error) =>
          error instanceof WorktreePresetUnresolvedError &&
          error.message ===
            "defaults.worktree: Preset 'gone-from-test' isn't defined in this workflow."
      );
      assert.ok(warnings.some((message) => message.includes("gone-from-test")));
    });

    test("an authored workflow worktree never reads the default", () => {
      configure({ use: "gone" }, LIBRARY);
      assert.deepStrictEqual(
        resolveWorktreeSelection(
          { mode: "managed" },
          ConfigurationUtils.getDefaultWorktree()
        ).config,
        { mode: "managed" }
      );
    });
  });
});
