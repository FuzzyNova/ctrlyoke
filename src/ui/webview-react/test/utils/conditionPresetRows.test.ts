import { describe, expect, it } from "vitest";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { CONDITION_PRESET_ROW_SOURCES } from "@root/types/DashboardConstants";
import {
  buildPresetRows,
  togglePresetRow,
  workflowConditionsFromRows,
} from "@utils/conditionPresetUi";

const preset = (script: string): ConditionPreset => ({
  usedAs: "endCondition",
  script,
});

describe("preset rows", () => {
  it("orders built-in, library, workflow-only and lets a built-in win a clash", () => {
    const rows = buildPresetRows(
      { mine: preset("m"), committed: preset("edited") },
      { committed: preset("lib"), lib: preset("l") }
    );
    expect(rows.map((r) => [r.name, r.source, r.included])).toEqual([
      ["committed", CONDITION_PRESET_ROW_SOURCES.BUILT_IN, true],
      ["lib", CONDITION_PRESET_ROW_SOURCES.LIBRARY, false],
      ["mine", CONDITION_PRESET_ROW_SOURCES.WORKFLOW_ONLY, true],
    ]);
    expect(rows[0].preset.script).toBe("edited");
    expect(rows[1].preset.script).toBe("l");
  });

  it("toggles by copying in and removing", () => {
    const rows = buildPresetRows({}, { lib: preset("l") });
    const lib = rows.find((r) => r.name === "lib")!;
    const added = togglePresetRow({}, lib, true);
    expect(added.lib).toEqual(preset("l"));
    expect(added.lib).not.toBe(lib.sourcePreset);
    expect(togglePresetRow(added, lib, false)).toEqual({});
  });

  it("keeps previews out of the workflow and renames in place", () => {
    const workflow = { a: preset("a"), b: preset("b") };
    const rows = buildPresetRows(workflow, { lib: preset("l") });
    const edited = Object.fromEntries(rows.map((r) => [r.name, r.preset]));
    expect(workflowConditionsFromRows(workflow, rows, edited)).toEqual(
      workflow
    );
    const renamed = Object.fromEntries(
      Object.entries(edited).map(([n, p]) => [n === "a" ? "c" : n, p])
    );
    expect(
      Object.keys(workflowConditionsFromRows(workflow, rows, renamed))
    ).toEqual(["c", "b"]);
    const duplicated = { ...edited, libCopy: preset("l") };
    expect(
      Object.keys(workflowConditionsFromRows(workflow, rows, duplicated))
    ).toEqual(["a", "b", "libCopy"]);
  });
});
