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
  test("lists a preset's description only when it has one", () => {
    const file = {
      startedAt: 1,
      definitionRevision: 1,
      steps: [],
      conditions: {
        described: {
          usedAs: "endCondition",
          script: "true",
          description: "Checks the tree",
        },
        plain: { usedAs: "endCondition", script: "true" },
      },
    } as WorkingFile;
    const [described, plain] = summarizeMcpConditionPresets(file, 0);
    assert.strictEqual(described.description, "Checks the tree");
    assert.ok(!("description" in plain));
  });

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

suite("formatUngatedAppendedStepsWarning lane recommendation", () => {
  const withConditions = (names: string[]): WorkingFile =>
    ({
      startedAt: 1,
      definitionRevision: 1,
      steps: [],
      conditions: Object.fromEntries(
        names.map((name) => [name, { usedAs: "endCondition", script: "true" }])
      ),
    }) as WorkingFile;

  test("recommends committed when only committed is declared", () => {
    const warning = formatUngatedAppendedStepsWarning(
      withConditions(["committed"]),
      [],
      [1]
    );
    assert.ok(warning?.includes('such as { "use": "committed" }'));
    assert.ok(warning?.endsWith("that checks the work was committed."));
  });

  test("recommends made-commits when both are declared", () => {
    const warning = formatUngatedAppendedStepsWarning(
      withConditions(["committed", "made-commits"]),
      [],
      [1]
    );
    assert.ok(warning?.includes('such as { "use": "made-commits" }'));
    assert.ok(!warning?.includes('such as { "use": "committed" }'));
    assert.ok(warning?.endsWith("that checks a commit was made."));
  });

  test("recommends nothing when neither is declared", () => {
    const warning = formatUngatedAppendedStepsWarning(
      withConditions(["inspect"]),
      [],
      [1]
    );
    assert.ok(warning);
    assert.ok(!warning.includes("such as"));
    assert.ok(
      warning.endsWith("an end condition that checks the work was committed.")
    );
  });
});
