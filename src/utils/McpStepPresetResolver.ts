/**
 * Step presets as `append_step` and `workflow_status` expose them to an agent.
 *
 * Lookup uses only the workflow's presets that are available to agents.
 * The queued step stays linked to the preset (`STEP_PRESET_REFERENCES_PLAN.md`
 * decision 13), so the author's later preset fixes reach it until it starts;
 * an agent supplies only its params, a display name and, for a prompt preset,
 * a worktree preset. A script preset whose params become literal env values
 * is the one copy, because a reference cannot carry `mcpLiteralEnvKeys`.
 */
import {
  getStepType,
  type ConditionPreset,
  type PromptStep,
  type StepPreset,
  type SubWorkflowStep,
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
  type StepPresetCatalogs,
} from "../types/StepPresetMaterializer";
import {
  expandStepPresetReferences,
  isLinkedStep,
} from "../types/StepPresetLinks";
import { BUILT_IN_STEP_PRESETS } from "../types/BuiltInStepPresets";
import { ConfigurationUtils } from "./ConfigurationUtils";
import { getDeclaredPreset } from "./McpNamedPresets";
import {
  MCP_WORKFLOW_STATUS_TOOL_NAME,
  type McpAppendPresetStepInput,
  type McpStepPresetSummary,
} from "./McpToolDefinitions";

function catalogsFor(workingFile: WorkingFile): StepPresetCatalogs {
  return { workflow: workingFile.stepPresets };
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
  workingFile: WorkingFile
): McpStepPresetSummary[] {
  return listStepPresets(catalogsFor(workingFile), {
    forMcp: true,
  }).map(({ name, preset }) => ({
    name,
    type: getStepType(preset.step),
    ...(preset.description ? { description: preset.description } : {}),
    source: "workflow",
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
  defaultMaxRetries: number = ConfigurationUtils.getDefaultMaxRetries()
): McpMaterializedStepPreset {
  const catalogs = catalogsFor(workingFile);
  const usable = () =>
    `Available step presets: ${formatUsablePresets(catalogs)}. ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists them under metadata.stepPresets.`;
  const entry = findStepPreset(item.preset, catalogs, { forMcp: true });
  if (!entry) {
    const builtIn = getDeclaredPreset(BUILT_IN_STEP_PRESETS, item.preset);
    throw new Error(
      `preset: unknown step preset '${item.preset}'. ${usable()}${builtIn ? " Built-in presets are available to agents only once copied into the workflow's stepPresets." : ""}`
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

/**
 * The linked step an `append_step` `{ preset }` item queues, in the form the
 * read boundary gives it (expanded, carrying its `presetLink`), so the append
 * path validates it like any step and the write boundary stores
 * `{ preset, params, name? }`. With `worktree` it is a lane whose inline root
 * is the reference plus the worktree preset's copy; the lane resolves against
 * the parent's map (decision 2).
 *
 * `materialized` is the copy {@link materializeMcpStepPreset} built for the
 * same item. Returns undefined when the step must stay a copy: a script
 * preset whose params became literal env values.
 *
 * @throws Error when the expansion cannot resolve, which the copy's
 *   materialization would already have reported.
 */
export function linkMcpPresetStep(
  workingFile: WorkingFile,
  item: McpAppendPresetStepInput,
  materialized: WorkflowStep
): WorkflowStep | undefined {
  if (
    !item.worktree &&
    (materialized as { mcpLiteralEnvKeys?: string[] }).mcpLiteralEnvKeys?.length
  ) {
    return undefined;
  }
  const params =
    item.params && Object.keys(item.params).length > 0
      ? { params: { ...item.params } }
      : {};
  let reference: Record<string, unknown>;
  if (item.worktree) {
    const wrapper = materialized as SubWorkflowStep;
    const root = wrapper.workflow as { worktree?: unknown };
    reference = {
      type: STEP_TYPES.WORKFLOW,
      // Only the agent's own name goes on the wrapper: the preset's display
      // fields stay with the linked root, so a later preset edit reaches them.
      ...(item.name === undefined ? {} : { name: item.name }),
      workflow: {
        preset: item.preset,
        ...params,
        worktree: structuredClone(root.worktree),
      },
    };
  } else {
    reference = {
      preset: item.preset,
      ...params,
      ...(item.name === undefined ? {} : { name: item.name }),
    };
  }
  const expanded = expandStepPresetReferences({
    steps: [reference],
    ...(workingFile.stepPresets
      ? { stepPresets: workingFile.stepPresets }
      : {}),
    ...(workingFile.conditions ? { conditions: workingFile.conditions } : {}),
  }).steps[0] as unknown as WorkflowStep;
  const link = isLinkedStep(expanded)
    ? expanded.presetLink
    : isLinkedStep((expanded as SubWorkflowStep).workflow)
      ? (
          (expanded as SubWorkflowStep).workflow as {
            presetLink: { unresolved?: string };
          }
        ).presetLink
      : undefined;
  if (!link || link.unresolved !== undefined) {
    throw new Error(
      `preset: step preset '${item.preset}' could not be linked${link?.unresolved ? `: ${link.unresolved}` : "."}`
    );
  }
  return expanded;
}
