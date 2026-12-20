import { BUILT_IN_CONDITION_PRESETS } from "../types/BuiltInConditionPresets";
import { BUILT_IN_STEP_PRESETS } from "../types/BuiltInStepPresets";
import { BUILT_IN_WORKTREE_PRESETS } from "../types/BuiltInWorktreePresets";
import { seedPresets } from "../types/PresetSeeding";
import type { ConditionPreset, PromptFile } from "../types/CtrlYokeTypes";
import {
  CONDITION_USE_SITES,
  PROMPT_PROPERTIES,
  WORKFLOW_PROPERTY_KEYS,
  type HarnessId,
} from "../types/DashboardConstants";
import {
  RUN_SETTINGS_SNAPSHOT_FIELDS,
  TOOL_PERMISSION_SNAPSHOT_FIELDS,
  type SettingsDefaultsSource,
  type ToolPermissionSnapshotField,
} from "../types/RunSettingsSnapshot";
import {
  seedDefaultCondition,
  type DefaultConditionSetting,
  type DefaultConditionSite,
} from "../types/SettingsDefaultConditions";
import { Log } from "../utils/Log";
import { normalizeAgentSelection } from "./WorkflowStepSanitizer";

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

/**
 * Workflow-level keys besides the execution properties that settings can
 * default or that a workflow's defaults depend on.
 */
const WORKFLOW_CATALOG_KEYS = [
  "vars",
  "conditions",
  "worktreePresets",
  "stepPresets",
  "finalStep",
] as const;

/**
 * The defaults that are merged objects rather than whole values: the default
 * holds the explicit value with what settings fill in, so it replaces the
 * explicit one.
 */
const MERGED_DEFAULT_KEYS = [
  PROMPT_PROPERTIES.TOOL_PERMISSIONS,
  "conditions",
] as const;

/**
 * The workflow-level properties of a definition that settings defaults are
 * computed against (its execution properties and catalogs).
 */
export function workflowPropertiesOf(
  promptFile: PromptFile
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const root = promptFile as Record<string, unknown>;
  for (const key of [...WORKFLOW_PROPERTY_KEYS, ...WORKFLOW_CATALOG_KEYS]) {
    if (root[key] !== undefined) properties[key] = root[key];
  }
  return properties;
}

/**
 * Build an object of default values from global settings for any
 * ExecutionProperties not already provided in `explicitValues`. Pure over
 * `source`: the live settings, or a run's stored snapshot
 * (`SnapshotSettingsSource`). `toolPermissions` and `conditions` come back as
 * the explicit value merged with what settings fill in.
 */
export function populateSettingsDefaults(
  explicitValues: Record<string, unknown>,
  seedConditions: boolean,
  source: SettingsDefaultsSource
): Record<string, unknown> {
  const effectiveHarness =
    (explicitValues.harness as HarnessId | undefined) ??
    source.read(F.DEFAULT_HARNESS);

  const defaults: Record<string, unknown> = {};

  if (explicitValues.harness === undefined) {
    defaults.harness = effectiveHarness;
  }
  if (explicitValues.model === undefined) {
    defaults.model = source.read(F.MODEL_BY_HARNESS)[effectiveHarness];
  }
  if (explicitValues.executionMode === undefined) {
    defaults.executionMode = source.read(F.EXECUTION_MODE);
  }
  if (explicitValues.agent === undefined) {
    defaults.agent = normalizeAgentSelection(source.read(F.DEFAULT_AGENT));
  }
  if (explicitValues.skills === undefined) {
    defaults.skills = source.read(F.DEFAULT_SKILLS);
  }
  if (explicitValues.resumeSession === undefined) {
    defaults.resumeSession = source.read(F.RESUME_SESSION);
  }
  if (explicitValues.mcpServers === undefined) {
    defaults.mcpServers = source.read(F.MCP_SERVERS);
  }
  if (explicitValues.hooks === undefined) {
    defaults.hooks = source.read(F.HOOKS);
  }
  const library = source.read(F.CONDITION_PRESETS);
  const explicitConditions = explicitValues.conditions as
    Record<string, ConditionPreset> | undefined;
  let conditions: Readonly<Record<string, ConditionPreset>> | undefined =
    explicitConditions;
  if (seedConditions && explicitConditions === undefined) {
    const seeded = seedPresets(
      BUILT_IN_CONDITION_PRESETS,
      library,
      source.read(F.DEFAULT_CONDITION_PRESETS)
    );
    if (seeded.unknownNames.length)
      Log.warn(
        `[PromptFileLoader] Unknown default condition presets: ${seeded.unknownNames.join(", ")}`
      );
    if (Object.keys(seeded.presets).length) conditions = seeded.presets;
  }
  // A default that names a preset brings the preset with it, even into a
  // file's own `conditions` map, so the run's reference resolves there.
  const seedDefault = (
    key: "endCondition" | "preCondition",
    site: DefaultConditionSite,
    value: DefaultConditionSetting<DefaultConditionSite>
  ) => {
    if (explicitValues[key] !== undefined) return;
    const seeded = seedDefaultCondition(value, site, library, conditions);
    if (seeded.warning) Log.warn(`[PromptFileLoader] ${seeded.warning}`);
    defaults[key] = seeded.condition;
    conditions = seeded.conditions;
  };
  seedDefault(
    "endCondition",
    CONDITION_USE_SITES.END_CONDITION,
    source.read(F.DEFAULT_END_CONDITION)
  );
  seedDefault(
    "preCondition",
    CONDITION_USE_SITES.PRE_CONDITION,
    source.read(F.DEFAULT_PRE_CONDITION)
  );
  if (conditions !== explicitConditions) defaults.conditions = conditions;
  if (seedConditions && explicitValues.worktreePresets === undefined) {
    const seeded = seedPresets(
      BUILT_IN_WORKTREE_PRESETS,
      source.read(F.WORKTREE_PRESETS),
      source.read(F.DEFAULT_WORKTREE_PRESETS)
    );
    if (seeded.unknownNames.length)
      Log.warn(
        `[PromptFileLoader] Unknown default worktree presets: ${seeded.unknownNames.join(", ")}`
      );
    if (Object.keys(seeded.presets).length)
      defaults.worktreePresets = seeded.presets;
  }
  if (seedConditions && explicitValues.stepPresets === undefined) {
    const seeded = seedPresets(
      BUILT_IN_STEP_PRESETS,
      source.read(F.STEP_PRESETS),
      source.read(F.DEFAULT_STEP_PRESETS)
    );
    if (seeded.unknownNames.length)
      Log.warn(
        `[PromptFileLoader] Unknown default step presets: ${seeded.unknownNames.join(", ")}`
      );
    if (Object.keys(seeded.presets).length)
      defaults.stepPresets = seeded.presets;
  }
  if (explicitValues.priorContext === undefined) {
    defaults.priorContext = source.read(F.PRIOR_CONTEXT);
  }
  if (explicitValues.errorBehavior === undefined) {
    defaults.errorBehavior = source.read(F.ERROR_BEHAVIOR);
  }
  if (explicitValues.maxSteps === undefined) {
    // A snapshot taken before the step cap was seeded has none; the run then
    // reads current settings at each check.
    const maxSteps = source.read(F.MAX_STEPS);
    if (maxSteps !== undefined) defaults.maxSteps = maxSteps;
  }
  if (explicitValues.usageGuard === undefined) {
    defaults.usageGuard = source.read(F.USAGE_GUARD) ?? null;
  }
  if (explicitValues.additionalArgs === undefined) {
    defaults.additionalArgs = source.read(F.ADDITIONAL_ARGS_BY_HARNESS)[
      effectiveHarness
    ];
  }
  // toolPermissions requires sub-field merging: each sub-field the workflow
  // leaves out (mode, tool lists, headless approval policy and timeout) is
  // filled from settings. null means none — don't seed. A fully-specified
  // object means nothing is missing — don't put anything in defaults.
  const explicitTP = explicitValues.toolPermissions as
    Record<string, unknown> | null | undefined;
  if (explicitTP !== null) {
    const base = typeof explicitTP === "object" && explicitTP ? explicitTP : {};
    const filled: Record<string, unknown> = {};
    for (const [field, subField] of Object.entries(
      TOOL_PERMISSION_SNAPSHOT_FIELDS
    ) as [ToolPermissionSnapshotField, string][]) {
      if (base[subField] !== undefined) continue;
      // A snapshot taken before a sub-field was seeded has no value for it;
      // the step then reads current settings at launch.
      const value = source.read(field);
      if (value !== undefined) filled[subField] = value;
    }
    if (Object.keys(filled).length > 0) {
      defaults.toolPermissions = { ...base, ...filled };
    }
  }

  return defaults;
}

/** Explicit values with settings defaults filled in (see {@link mergeSettingsDefaults}). */
export interface MergedSettingsDefaults {
  /** Every explicit value, plus each default nothing explicit set. */
  readonly values: Record<string, unknown>;
  /**
   * The keys only settings set (`_runtime.settingsDefaultedKeys`). A merged
   * object (`toolPermissions`, `conditions`) with an explicit part is the
   * workflow's own, so it is not listed.
   */
  readonly defaultedKeys: string[];
}

/**
 * The one rule for combining explicit workflow values with the output of
 * {@link populateSettingsDefaults}: an explicit value always wins, and the
 * merged objects (`toolPermissions`, `conditions`) come from the defaults,
 * which already hold the explicit part.
 */
export function mergeSettingsDefaults(
  explicitValues: Readonly<Record<string, unknown>>,
  defaults: Readonly<Record<string, unknown>>
): MergedSettingsDefaults {
  const values: Record<string, unknown> = { ...defaults, ...explicitValues };
  for (const key of MERGED_DEFAULT_KEYS) {
    if (defaults[key] !== undefined) values[key] = defaults[key];
  }
  return {
    values,
    defaultedKeys: Object.keys(defaults).filter(
      (key) => explicitValues[key] === undefined
    ),
  };
}
