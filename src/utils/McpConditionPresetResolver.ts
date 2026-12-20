import type {
  ConditionPresetReference,
  EndCondition,
  PreCondition,
  WorkingFile,
} from "../types/CtrlYokeTypes";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "../types/DashboardConstants";
import {
  COMMITTED_CONDITION_PRESET_NAME,
  MADE_COMMITS_CONDITION_PRESET_NAME,
} from "../types/BuiltInConditionPresets";
import { resolveRetryBudgetMaxRetries } from "./RetryBudget";
import {
  MCP_WORKFLOW_STATUS_TOOL_NAME,
  MCP_EDIT_STEP_TOOL_NAME,
  type McpConditionPresetSummary,
} from "./McpToolDefinitions";
import {
  promptFirstLinePreview,
  STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS,
} from "./TextUtils";
import {
  CONDITION_PRESET_UNRESOLVED_REASONS,
  resolveConditionPreset,
} from "../types/ConditionPresetResolver";
import {
  agentVisiblePresets,
  formatDeclaredPresetList,
  getDeclaredPreset,
} from "./McpNamedPresets";

type ConditionField =
  | typeof CONDITION_USE_SITES.END_CONDITION
  | typeof CONDITION_USE_SITES.PRE_CONDITION;

/**
 * Describe every preset the workflow declares, in declaration order. This is
 * the only way an MCP caller learns which names `use` accepts, so the
 * orchestrator can tell "no presets" apart from "presets it has not seen".
 */
export function summarizeMcpConditionPresets(
  workingFile: WorkingFile,
  defaultMaxRetries: number
): McpConditionPresetSummary[] {
  return Object.entries(agentVisiblePresets(workingFile.conditions)).map(
    ([name, preset]) => ({
      name,
      ...(preset.description ? { description: preset.description } : {}),
      usedAs: preset.usedAs,
      script: promptFirstLinePreview(
        preset.script,
        STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS
      ),
      params: [...(preset.params ?? [])],
      maxRetries: resolveRetryBudgetMaxRetries(preset, defaultMaxRetries),
    })
  );
}

/** "committed, inspect (params: BUG_FILE)", or "none". */
function formatPresetList(workingFile: WorkingFile): string {
  return formatDeclaredPresetList(
    agentVisiblePresets(workingFile.conditions),
    (name, preset) =>
      preset.params && preset.params.length > 0
        ? `${name} (params: ${preset.params.join(", ")})`
        : name
  );
}

/**
 * Presets lane guidance recommends, best first. A lane's job is to change
 * code, so a preset that also requires a new commit comes before the plain
 * clean-tree check.
 */
const LANE_RECOMMENDED_PRESET_NAMES = [
  MADE_COMMITS_CONDITION_PRESET_NAME,
  COMMITTED_CONDITION_PRESET_NAME,
] as const;

function formatIndexList(indices: readonly number[]): string {
  return `${indices.length === 1 ? "Step" : "Steps"} ${indices.join(", ")}`;
}

/**
 * Warning for appended steps that run with no end condition at all while the
 * workflow declares presets one of them could have attached. Lanes (D14) are
 * listed too and get their own sentence: a lane runs in its own worktree, so
 * a clean-tree preset can gate it even as a parallel member, and it should
 * carry one. Returns undefined when there is nothing to warn about.
 */
export function formatUngatedAppendedStepsWarning(
  workingFile: WorkingFile,
  ungatedIndices: readonly number[],
  ungatedLaneIndices: readonly number[] = []
): string | undefined {
  const indices = [...new Set([...ungatedIndices, ...ungatedLaneIndices])].sort(
    (a, b) => a - b
  );
  if (
    indices.length === 0 ||
    Object.keys(agentVisiblePresets(workingFile.conditions)).length === 0
  ) {
    return undefined;
  }
  const warning = `${formatIndexList(indices)} will run with no end condition, but this workflow declares condition presets: ${formatPresetList(workingFile)}. To gate a step, call ${MCP_EDIT_STEP_TOOL_NAME} with updates.endCondition: { "use": "<name>" }; ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists each preset under metadata.conditionPresets.`;
  if (ungatedLaneIndices.length === 0) return warning;
  const lanes = [...ungatedLaneIndices].sort((a, b) => a - b);
  const recommendedName = LANE_RECOMMENDED_PRESET_NAMES.find((name) =>
    getDeclaredPreset(agentVisiblePresets(workingFile.conditions), name)
  );
  const recommended = recommendedName
    ? ` such as { "use": "${recommendedName}" }`
    : "";
  const check =
    recommendedName === MADE_COMMITS_CONDITION_PRESET_NAME
      ? "checks a commit was made"
      : "checks the work was committed";
  const lanePhrase =
    lanes.length === 1
      ? "is a lane and runs in its own worktree, so it"
      : "are lanes and run in their own worktree, so they";
  return `${warning} ${formatIndexList(lanes)} ${lanePhrase} should carry an end condition${recommended} that ${check}.`;
}

/**
 * Resolve an MCP preset reference into an ordinary, immutable step condition.
 * Agent-supplied params are marked literal so `{{var}}` substitution skips them.
 */
export function materializeMcpConditionPreset(
  workingFile: WorkingFile,
  field: ConditionField,
  reference: ConditionPresetReference,
  defaultMaxRetries = 0
): EndCondition | PreCondition {
  const result = resolveConditionPreset(
    agentVisiblePresets(workingFile.conditions),
    reference,
    field,
    defaultMaxRetries
  );
  if (!result.resolved) {
    throw new Error(
      result.reason === CONDITION_PRESET_UNRESOLVED_REASONS.UNKNOWN_PRESET
        ? `${field}: unknown condition preset '${reference.use}'. Available presets: ${formatPresetList(workingFile)}. ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists each preset under metadata.conditionPresets.`
        : `${field}: ${result.message}`
    );
  }
  const literalEnvKeys = Object.keys(reference.params ?? {});
  return {
    ...result.value,
    ...(literalEnvKeys.length > 0 ? { mcpLiteralEnvKeys: literalEnvKeys } : {}),
  };
}

/** Materialize a script step from an agent-selected preset. */
export function materializeMcpScriptPreset(
  workingFile: WorkingFile,
  reference: ConditionPresetReference
) {
  const result = resolveConditionPreset(
    agentVisiblePresets(workingFile.conditions),
    reference,
    CONDITION_USE_SITES.SCRIPT_STEP
  );
  if (!result.resolved) {
    const usable = Object.fromEntries(
      Object.entries(agentVisiblePresets(workingFile.conditions)).filter(
        ([, preset]) => preset.usedAs === CONDITION_PRESET_USED_AS.ANY
      )
    );
    const list = formatDeclaredPresetList(usable, (name, preset) =>
      preset.params?.length
        ? `${name} (params: ${preset.params.join(", ")})`
        : name
    );
    const hint = `Available script presets: ${list}. ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists each preset under metadata.conditionPresets.`;
    throw new Error(`scriptStep: ${result.message} ${hint}`);
  }
  const keys = Object.keys(reference.params ?? {});
  return {
    ...result.value,
    ...(keys.length ? { mcpLiteralEnvKeys: keys } : {}),
  };
}
