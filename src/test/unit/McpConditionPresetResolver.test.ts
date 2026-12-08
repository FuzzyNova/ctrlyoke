import * as assert from "assert";
import { suite, test } from "mocha";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { resolveConditionPreset } from "../../types/ConditionPresetResolver";
import { resolveWorktreePreset } from "../../types/WorktreePresetResolver";
import {
  formatUngatedAppendedStepsWarning,
  materializeMcpConditionPreset,
  materializeMcpScriptPreset,
  summarizeMcpConditionPresets,
} from "../../utils/McpConditionPresetResolver";

suite("McpConditionPresetResolver visibility", () => {
  test("hidden presets remain available to authored references", () => {
    const file = {
      startedAt: 1,
      definitionRevision: 1,
      steps: [],
      conditions: {
        committed: {
          usedAs: "any",
          script: "true",
          onFail: "continue",
          mcp: false,
        },
        visible: { usedAs: "endCondition", script: "true" },
      },
      worktreePresets: { hidden: { mode: "managed", mcp: false } },
    } as WorkingFile;
    assert.deepStrictEqual(
      summarizeMcpConditionPresets(file, 0).map((p) => p.name),
      ["visible"]
    );
    assert.throws(
      () =>
        materializeMcpConditionPreset(file, "endCondition", {
          use: "committed",
        }),
      /Available presets: visible/
    );
    assert.throws(
      () => materializeMcpScriptPreset(file, { use: "committed" }),
      /Available script presets: none/
    );
    assert.ok(
      !formatUngatedAppendedStepsWarning(file, [], [1])?.includes(
        '"use": "committed"'
      )
    );
    assert.ok(
      resolveConditionPreset(
        file.conditions,
        { use: "committed" },
        "endCondition",
        0
      ).resolved
    );
    assert.ok(
      resolveWorktreePreset(file.worktreePresets, { use: "hidden" }).resolved
    );
  });
});
