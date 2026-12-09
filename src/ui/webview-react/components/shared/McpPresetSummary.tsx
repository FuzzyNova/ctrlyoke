import React from "react";
import { agentVisiblePresets } from "@root/utils/McpNamedPresets";

type McpFlagged = { mcp?: boolean };
type PresetMap = Readonly<Record<string, McpFlagged>> | undefined;

/** How many presets of each kind agents can use: the workflow's own, minus `mcp: false`. */
export function countAgentPresets(maps: {
  steps: PresetMap;
  conditions: PresetMap;
  worktrees: PresetMap;
}): { step: number; condition: number; worktree: number } {
  const count = (map: PresetMap) =>
    Object.keys(agentVisiblePresets(map)).length;
  return {
    step: count(maps.steps),
    condition: count(maps.conditions),
    worktree: count(maps.worktrees),
  };
}

/** "3 step, 2 condition, and 1 worktree preset(s)", pluralized on the last noun. */
export function agentPresetCountsText(counts: {
  step: number;
  condition: number;
  worktree: number;
}): string {
  const noun = counts.worktree === 1 ? "preset" : "presets";
  return `${counts.step} step, ${counts.condition} condition, and ${counts.worktree} worktree ${noun}`;
}

interface McpPresetSummaryProps {
  counts: { step: number; condition: number; worktree: number };
  ctrlyokeAttached: boolean;
  /** Opens the Definitions page's Presets group. */
  onOpenPresets: () => void;
}

/**
 * The MCP page's summary of the workflow's catalogs (decision 7 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`): a count, not an editor. It sits under the
 * Built-in column because agents reach presets through the ctrlyoke server.
 */
export const McpPresetSummary: React.FC<McpPresetSummaryProps> = ({
  counts,
  ctrlyokeAttached,
  onOpenPresets,
}) => (
  <p
    className="px-1 text-xs text-description-fg"
    data-testid="mcp-preset-summary"
  >
    {ctrlyokeAttached
      ? `Agents can use this workflow's ${agentPresetCountsText(counts)}.`
      : `Turn on ctrlyoke to let agents use this workflow's ${agentPresetCountsText(counts)}.`}{" "}
    <button
      type="button"
      className="text-link-fg underline-offset-2 hover:underline cursor-pointer"
      onClick={onOpenPresets}
    >
      Manage presets
    </button>
  </p>
);
