/**
 * Step presets as `append_step` and `workflow_status` expose them to an agent.
 *
 * Lookup is `StepPresetMaterializer`'s, restricted to what an agent may queue
 * (`forMcp`: no built-ins, nothing with `mcp: false`): the target workflow's
 * own `stepPresets`, then the workspace library (trusted workspaces only, which
 * `ConfigurationUtils.getStepPresetLibrary` enforces), then the user library.
 * The preset is copied into the queue as an ordinary step; an agent supplies
 * only its params, a display name and, for a prompt preset, a worktree preset.
 */
import {
  getStepType,
  type ConditionPreset,
  type PromptStep,
  type StepPreset,
  type WorkflowStep,
  type WorkingFile,
} from "../types/CtrlYokeTypes";
import {
  CONDITION_USE_SITES,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  type ConditionUseSite,
} from "../types/DashboardConstants";
import { resolveConditionPreset } from "../types/ConditionPresetResolver";
import {
  findStepPreset,
  listStepPresets,
  materializeStepPreset,
  STEP_PRESET_SOURCES,
  type StepPresetCatalogs,
} from "../types/StepPresetMaterializer";
import { BUILT_IN_STEP_PRESETS } from "../types/BuiltInStepPresets";
import { ConfigurationUtils } from "./ConfigurationUtils";
import { getDeclaredPreset } from "./McpNamedPresets";
import {
  MCP_WORKFLOW_STATUS_TOOL_NAME,
  type McpAppendPresetStepInput,
  type McpStepPresetSummary,
} from "./McpToolDefinitions";

/** The library an agent's lookup reads, one map per scope. */
export interface McpStepPresetLibrary {
  user?: Readonly<Record<string, StepPreset>>;
  workspace?: Readonly<Record<string, StepPreset>>;
}

function catalogsFor(
  workingFile: WorkingFile,
  library: McpStepPresetLibrary
): StepPresetCatalogs {
  return {
    workflow: workingFile.stepPresets,
    workspace: library.workspace,
    user: library.user,
  };
}

function formatParams(preset: StepPreset): string {
  const params = Object.entries(preset.params ?? {});
  if (params.length === 0) return "no params";
  return `params: ${params
    .map(([name, meta]) =>
      meta.default === undefined ? `${name} (required)` : `${name} (optional)`
    )
    .join(", ")}`;
}

/** "fix-tests (no params); merge (params: branch (required))", or "none". */
function formatUsablePresets(catalogs: StepPresetCatalogs): string {
  const entries = listStepPresets(catalogs, { forMcp: true });
  if (entries.length === 0) return "none";
  return entries
    .map(({ name, preset }) => `${name} (${formatParams(preset)})`)
    .join("; ");
}

/**
 * Describe every step preset an agent may queue, in lookup order with
 * shadowed names omitted. An empty list tells the caller there are none.
 */
export function summarizeMcpStepPresets(
  workingFile: WorkingFile,
  library: McpStepPresetLibrary = ConfigurationUtils.getStepPresetLibrary()
): McpStepPresetSummary[] {
  return listStepPresets(catalogsFor(workingFile, library), {
    forMcp: true,
  }).map(({ name, source, preset }) => ({
    name,
    type: getStepType(preset.step),
    ...(preset.description ? { description: preset.description } : {}),
    source:
      source === STEP_PRESET_SOURCES.WORKFLOW
        ? STEP_PRESET_SOURCES.WORKFLOW
        : "library",
    params: Object.entries(preset.params ?? {}).map(([paramName, meta]) => ({
      name: paramName,
      ...(meta.description ? { description: meta.description } : {}),
      required: meta.default === undefined,
    })),
  }));
}

export interface McpMaterializedStepPreset {
  /** The step to queue; a lane when the item named a worktree preset. */
  step: WorkflowStep;
  /** Condition presets to add to the target's `conditions` with the step. */
  conditionsPatch: Record<string, ConditionPreset>;
}

/**
 * Replace each `{ use }` end/pre condition with its resolved condition, so a
 * lane's inline definition (which has no `conditions` of its own) never
 * dangles.
 */
function bakeConditionReferences(
  step: PromptStep,
  conditions: Readonly<Record<string, ConditionPreset>>,
  defaultMaxRetries: number
): PromptStep {
  const baked: Record<string, unknown> = { ...step };
  const sites: readonly (readonly [string, ConditionUseSite])[] = [
    [PROMPT_PROPERTIES.END_CONDITION, CONDITION_USE_SITES.END_CONDITION],
    [PROMPT_PROPERTIES.PRE_CONDITION, CONDITION_USE_SITES.PRE_CONDITION],
  ];
  for (const [key, site] of sites) {
    const reference = baked[key] as { use?: unknown } | undefined;
    if (!reference || typeof reference.use !== "string") continue;
    const resolution = resolveConditionPreset(
      conditions,
      reference as { use: string },
      site,
      defaultMaxRetries
    );
    if (!resolution.resolved) {
      throw new Error(
        `${key}: condition preset '${reference.use}' cannot be used by a lane: ${resolution.message}`
      );
    }
    baked[key] = structuredClone(resolution.value);
  }
  return baked as unknown as PromptStep;
}

/**
 * Turn an `append_step` `{ preset }` item into a step and its conditions patch.
 * `wrapAsLane` is the caller's `wrapPromptStepAsLane` of the resolved worktree
 * preset, used only when the item names `worktree`; a preset that isn't a
 * prompt step refuses `worktree`.
 *
 * @throws Error naming the usable presets and their params when the name is
 *   unknown or hidden, or the params are unusable.
 */
export function materializeMcpStepPreset(
  workingFile: WorkingFile,
  item: McpAppendPresetStepInput,
  wrapAsLane?: (step: PromptStep) => WorkflowStep,
  library: McpStepPresetLibrary = ConfigurationUtils.getStepPresetLibrary(),
  defaultMaxRetries: number = ConfigurationUtils.getDefaultMaxRetries()
): McpMaterializedStepPreset {
  const catalogs = catalogsFor(workingFile, library);
  const usable = () =>
    `Available step presets: ${formatUsablePresets(catalogs)}. ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists them under metadata.stepPresets.`;
  const entry = findStepPreset(item.preset, catalogs, { forMcp: true });
  if (!entry) {
    const builtIn = getDeclaredPreset(BUILT_IN_STEP_PRESETS, item.preset);
    throw new Error(
      `preset: unknown step preset '${item.preset}'. ${usable()}${builtIn ? " Built-in presets are available to agents only once copied into the library or the workflow's stepPresets." : ""}`
    );
  }
  const preset = entry.preset;
  const type = getStepType(preset.step);
  if (item.worktree && type !== STEP_TYPES.PROMPT) {
    throw new Error(
      `preset '${item.preset}': worktree is only allowed on a prompt step preset; this one is a ${type} step.`
    );
  }
  let materialized;
  try {
    materialized = materializeStepPreset(preset, {
      params: item.params,
      workflowConditions: workingFile.conditions,
      name: item.preset,
      defaultMaxRetries,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`preset: ${message} ${usable()}`);
  }
  const step = materialized.step as unknown as Record<string, unknown>;
  if (item.name !== undefined) step.name = item.name;
  if (materialized.literalEnvKeys.length > 0) {
    step.mcpLiteralEnvKeys = materialized.literalEnvKeys;
  }
  if (!item.worktree || !wrapAsLane) {
    return {
      step: materialized.step,
      conditionsPatch: materialized.conditionsPatch,
    };
  }
  // A lane's inline definition holds no `conditions`, so carried references
  // are baked into the prompt step and nothing is added to the workflow.
  const promptStep = bakeConditionReferences(
    materialized.step as PromptStep,
    { ...(workingFile.conditions ?? {}), ...materialized.conditionsPatch },
    defaultMaxRetries
  );
  return { step: wrapAsLane(promptStep), conditionsPatch: {} };
}
