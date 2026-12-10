import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { describe, expect, it } from "vitest";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { PRESET_ROW_SOURCES } from "@root/types/DashboardConstants";
import {
  buildPresetRows,
  togglePresetRow,
  workflowPresetsFromRows,
} from "@utils/presetRows";

const preset = (script: string): ConditionPreset => ({
  usedAs: "endCondition",
  script,
});

describe("preset rows", () => {
  it("orders built-in, library, workflow-only and lets a library entry replace a built-in", () => {
    const rows = buildPresetRows(
      BUILT_IN_CONDITION_PRESETS,
      { mine: preset("m"), committed: preset("edited") },
      { committed: preset("lib"), lib: preset("l") }
    );
    expect(rows.map((r) => [r.name, r.source, r.included])).toEqual([
      ["committed", PRESET_ROW_SOURCES.LIBRARY, true],
      ["made-commits", PRESET_ROW_SOURCES.BUILT_IN, false],
      ["clean-tree", PRESET_ROW_SOURCES.BUILT_IN, false],
      ["no-git-operation", PRESET_ROW_SOURCES.BUILT_IN, false],
      ["no-conflict-markers", PRESET_ROW_SOURCES.BUILT_IN, false],
      ["lib", PRESET_ROW_SOURCES.LIBRARY, false],
      ["mine", PRESET_ROW_SOURCES.WORKFLOW_ONLY, true],
    ]);
    expect(rows[0].preset.script).toBe("edited");
    expect(rows[0].sourcePreset?.script).toBe("lib");
    expect(rows[5].preset.script).toBe("l");
  });

  it("lists every built-in and lets a library entry replace a new one", () => {
    const rows = buildPresetRows(
      BUILT_IN_CONDITION_PRESETS,
      {},
      { "made-commits": preset("lib") }
    );
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        "committed",
        "made-commits",
        "clean-tree",
        "no-git-operation",
        "no-conflict-markers",
      ])
    );
    const madeCommits = rows.find((r) => r.name === "made-commits")!;
    expect(madeCommits.source).toBe(PRESET_ROW_SOURCES.LIBRARY);
    expect(madeCommits.preset.script).toBe("lib");
    const cleanTree = rows.find((r) => r.name === "clean-tree")!;
    expect(cleanTree.source).toBe(PRESET_ROW_SOURCES.BUILT_IN);
  });

  it("toggles by copying in and removing", () => {
    const rows = buildPresetRows(
      BUILT_IN_CONDITION_PRESETS,
      {},
      { lib: preset("l") }
    );
    const lib = rows.find((r) => r.name === "lib")!;
    const added = togglePresetRow({}, lib, true);
    expect(added.lib).toEqual(preset("l"));
    expect(added.lib).not.toBe(lib.sourcePreset);
    expect(togglePresetRow(added, lib, false)).toEqual({});
  });

  it("keeps previews out of the workflow and renames in place", () => {
    const workflow = { a: preset("a"), b: preset("b") };
    const rows = buildPresetRows(BUILT_IN_CONDITION_PRESETS, workflow, {
      lib: preset("l"),
    });
    const edited = Object.fromEntries(rows.map((r) => [r.name, r.preset]));
    expect(workflowPresetsFromRows(workflow, rows, edited)).toEqual(workflow);
    const renamed = Object.fromEntries(
      Object.entries(edited).map(([n, p]) => [n === "a" ? "c" : n, p])
    );
    expect(
      Object.keys(workflowPresetsFromRows(workflow, rows, renamed))
    ).toEqual(["c", "b"]);
    const duplicated = { ...edited, libCopy: preset("l") };
    expect(
      Object.keys(workflowPresetsFromRows(workflow, rows, duplicated))
    ).toEqual(["a", "b", "libCopy"]);
  });
});
