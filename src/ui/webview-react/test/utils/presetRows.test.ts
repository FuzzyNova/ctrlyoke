import { describe, expect, it } from "vitest";
import { BUILT_IN_WORKTREE_PRESETS } from "@root/types/BuiltInWorktreePresets";
import type { WorktreePreset } from "@root/types/CtrlYokeTypes";
import { PRESET_ROW_SOURCES } from "@root/types/DashboardConstants";
import {
  buildPresetRows,
  togglePresetRow,
  workflowPresetsFromRows,
} from "@utils/presetRows";

describe("worktree preset rows", () => {
  it("orders sources, detects edits, copies sources and preserves rename slots", () => {
    const workflow: Record<string, WorktreePreset> = {
      isolated: { mode: "managed", merge: true },
      mine: { mode: "named", branch: "mine" },
      last: { mode: "managed" },
    };
    const library: Record<string, WorktreePreset> = {
      isolated: { mode: "named", branch: "replaces" },
      lane: { mode: "named", branch: "lane" },
    };
    const rows = buildPresetRows(BUILT_IN_WORKTREE_PRESETS, workflow, library);
    expect(rows.map((row) => row.name)).toEqual([
      "isolated",
      "merge-back",
      "lane",
      "mine",
      "last",
    ]);
    // The library entry replaces the built-in in its position.
    expect(rows[0]).toMatchObject({
      source: PRESET_ROW_SOURCES.LIBRARY,
      differs: true,
      sourcePreset: { mode: "named", branch: "replaces" },
    });
    expect(rows[1].source).toBe(PRESET_ROW_SOURCES.BUILT_IN);
    expect(rows[3].source).toBe(PRESET_ROW_SOURCES.WORKFLOW_ONLY);
    const lane = rows[2];
    const added = togglePresetRow(workflow, lane, true);
    expect(added.lane).toEqual(library.lane);
    expect(added.lane).not.toBe(lane.sourcePreset);
    const edited = Object.fromEntries(
      rows.map((row) => [
        row.name === "mine" ? "renamed" : row.name,
        row.preset,
      ])
    );
    expect(
      Object.keys(workflowPresetsFromRows(workflow, rows, edited))
    ).toEqual(["isolated", "renamed", "last"]);
  });
});
