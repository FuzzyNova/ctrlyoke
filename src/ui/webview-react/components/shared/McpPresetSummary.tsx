import React from "react";
import { MCP_SERVER_IDS } from "@root/types/DashboardConstants";
import { agentVisiblePresets } from "@root/utils/McpNamedPresets";

type McpFlagged = { mcp?: boolean };
type PresetMap = Readonly<Record<string, McpFlagged>> | undefined;

/** Whether an `mcpServers` list attaches the built-in ctrlyoke server. */
export function includesCtrlYokeServer(
  servers: readonly (string | object)[] | null | undefined
): boolean {
  return (servers ?? []).some(
    (server) =>
      server === MCP_SERVER_IDS.CTRLYOKE ||
      (typeof server === "object" &&
        server !== null &&
        (server as { id?: unknown }).id === MCP_SERVER_IDS.CTRLYOKE)
  );
}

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

/** "3 step, 2 condition and 1 worktree preset(s)", pluralised on the last noun. */
export function agentPresetSummaryText(counts: {
  step: number;
  condition: number;
  worktree: number;
}): string {
  const noun = counts.worktree === 1 ? "preset" : "presets";
  return `Agents can use ${counts.step} step, ${counts.condition} condition and ${counts.worktree} worktree ${noun}.`;
}

interface McpPresetSummaryProps {
  counts: { step: number; condition: number; worktree: number };
  ctrlyokeAttached: boolean;
  /** Opens the Definitions page's Presets group. */
  onOpenPresets: () => void;
}

/**
 * The MCP page's summary of the workflow's catalogs (decision 7 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`): a count, not an editor.
 */
export const McpPresetSummary: React.FC<McpPresetSummaryProps> = ({
  counts,
  ctrlyokeAttached,
  onOpenPresets,
}) => (
  <p className="text-xs text-description-fg" data-testid="mcp-preset-summary">
    {agentPresetSummaryText(counts)}{" "}
    {!ctrlyokeAttached &&
      "No agent can reach them: the ctrlyoke server isn't attached to this workflow. "}
    <button
      type="button"
      className="text-link-fg underline-offset-2 hover:underline cursor-pointer"
      onClick={onOpenPresets}
    >
      Manage presets
    </button>
  </p>
);
