/**
 * Step presets as pure functions: which preset a name resolves to, how a
 * preset becomes an ordinary queue step, and how a step becomes a preset.
 *
 * A preset is copied into a workflow when it is used (decision 1 of
 * `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`); the step it produces never refers
 * back to the preset. The dashboard (Add step menu) and the MCP server
 * (`append_step`) both call this module, so it is webview-safe: no Node
 * imports, and catalogs arrive as plain inputs. It never reads settings.
 */
import {
  assertNever,
  getStepType,
  isScriptStepReference,
  type ConditionPreset,
  type StepPreset,
  type WorkflowStep,
} from "./CtrlYokeTypes";
import {
  CONDITION_USE_SITES,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  type ConditionUseSite,
} from "./DashboardConstants";
import {
  CONDITION_PARAM_MAX_LENGTH,
  CONDITION_PRESET_PARAM_PATTERN,
  resolveConditionPreset,
} from "./ConditionPresetResolver";
import {
  conditionPresetsEquivalent,
  decidePresetCarry,
  PRESET_CARRY_DECISIONS,
} from "./PresetResolution";
import { getDeclaredPreset } from "../utils/McpNamedPresets";
import { stripRunOnlyStepContent } from "../utils/InlineWorkflowDefinitionWalker";
import {
  extractTemplatePlaceholders,
  replaceTemplatePlaceholders,
  STEP_PRESET_PARAM_PATTERN,
} from "../utils/TemplatePlaceholders";

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/** Where an effective step preset comes from, in lookup order. */
export const STEP_PRESET_SOURCES = {
  WORKFLOW: "workflow",
  WORKSPACE: "workspace",
  USER: "user",
  BUILT_IN: "builtIn",
} as const;

export type StepPresetSource =
  (typeof STEP_PRESET_SOURCES)[keyof typeof STEP_PRESET_SOURCES];

type StepPresetCatalog = Readonly<Record<string, StepPreset>>;

/** The catalogs a lookup reads. A missing catalog is an empty one. */
export interface StepPresetCatalogs {
  /** The workflow's own `stepPresets` map. */
  workflow?: StepPresetCatalog;
  /** Workspace-scope library (`stepPresets` in workspace settings). */
  workspace?: StepPresetCatalog;
  /** User-scope library. */
  user?: StepPresetCatalog;
  /** Built-ins; the caller passes `BUILT_IN_STEP_PRESETS`. */
  builtIns?: StepPresetCatalog;
}

export interface StepPresetEntry {
  name: string;
  source: StepPresetSource;
  preset: StepPreset;
}

export interface StepPresetLookupOptions {
  /**
   * Only workflow presets that do not set `mcp: false`.
   */
  forMcp?: boolean;
}

const LOOKUP_ORDER: readonly (readonly [
  StepPresetSource,
  keyof StepPresetCatalogs,
])[] = [
  [STEP_PRESET_SOURCES.WORKFLOW, "workflow"],
  [STEP_PRESET_SOURCES.WORKSPACE, "workspace"],
  [STEP_PRESET_SOURCES.USER, "user"],
  [STEP_PRESET_SOURCES.BUILT_IN, "builtIns"],
];

/**
 * The effective presets in lookup order (workflow, workspace, user, built-in).
 * The first catalog holding a name wins; shadowed entries are dropped, never
 * merged. Within a catalog, declaration order is kept.
 */
export function listStepPresets(
  catalogs: StepPresetCatalogs,
  options: StepPresetLookupOptions = {}
): StepPresetEntry[] {
  const seen = new Set<string>();
  const entries: StepPresetEntry[] = [];
  for (const [source, key] of LOOKUP_ORDER) {
    if (options.forMcp && source !== STEP_PRESET_SOURCES.WORKFLOW) continue;
    for (const [name, preset] of Object.entries(catalogs[key] ?? {})) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (options.forMcp && preset.mcp === false) continue;
      entries.push({ name, source, preset });
    }
  }
  return entries;
}

/** The effective preset named `name`, or undefined. Own properties only. */
export function findStepPreset(
  name: string,
  catalogs: StepPresetCatalogs,
  options: StepPresetLookupOptions = {}
): StepPresetEntry | undefined {
  for (const [source, key] of LOOKUP_ORDER) {
    if (options.forMcp && source !== STEP_PRESET_SOURCES.WORKFLOW) continue;
    const preset = getDeclaredPreset(catalogs[key], name);
    if (!preset) continue;
    if (options.forMcp && preset.mcp === false) return undefined;
    return { name, source, preset };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Materialize
// ---------------------------------------------------------------------------

export interface MaterializeStepPresetOptions {
  /** Values for the preset's declared params, by name. */
  params?: Readonly<Record<string, string>>;
  /** The target workflow's `conditions`, for the carry-in rule. */
  workflowConditions?: Readonly<Record<string, ConditionPreset>>;
  /** The preset's name, used only in error messages. */
  name?: string;
  /** The user's retry default, applied when a baked end condition needs one. */
  defaultMaxRetries?: number;
  /**
   * Bake a carried condition preset the workflow lacks into the step instead
   * of returning it in `conditionsPatch`. Expanding a linked step in place
   * uses this: a read must never change the workflow's own maps.
   */
  bakeMissingConditions?: boolean;
}

export interface MaterializedStepPreset {
  /** A fresh step, free of any link to the preset. */
  step: WorkflowStep;
  /** Condition presets to add to the target workflow's `conditions`. */
  conditionsPatch: Record<string, ConditionPreset>;
  /**
   * Env/param keys that carry caller-supplied values (script presets only).
   * MCP callers record them in `mcpLiteralEnvKeys` so they skip `{{var}}`
   * substitution.
   */
  literalEnvKeys: string[];
}

function describeParams(preset: StepPreset): string {
  const declared = Object.entries(preset.params ?? {});
  if (declared.length === 0) return "none";
  return declared
    .map(([name, meta]) =>
      meta.default === undefined
        ? `${name} (required)`
        : `${name} (optional, default ${JSON.stringify(meta.default)})`
    )
    .join(", ");
}

function presetError(
  options: MaterializeStepPresetOptions,
  problem: string,
  preset: StepPreset
): Error {
  const label = options.name ? `step preset '${options.name}'` : "step preset";
  return new Error(`${label}: ${problem} Params: ${describeParams(preset)}.`);
}

/**
 * The value for every declared param: the supplied one, else its default.
 * A blank supplied value counts as missing, so a default applies and a
 * required param is reported.
 */
function resolveParamValues(
  preset: StepPreset,
  options: MaterializeStepPresetOptions
): Record<string, string> {
  const declared = preset.params ?? {};
  const supplied = options.params ?? {};
  const has = (obj: object, key: string) =>
    Object.prototype.hasOwnProperty.call(obj, key);

  const unknown = Object.keys(supplied).filter((name) => !has(declared, name));
  if (unknown.length > 0) {
    throw presetError(
      options,
      `unknown param${unknown.length > 1 ? "s" : ""} ${unknown.map((n) => `'${n}'`).join(", ")}.`,
      preset
    );
  }

  const values: Record<string, string> = {};
  const missing: string[] = [];
  const badOption: string[] = [];
  for (const [name, meta] of Object.entries(declared)) {
    const given = has(supplied, name) ? supplied[name] : undefined;
    const value =
      given !== undefined && given.trim() !== "" ? given : meta.default;
    if (
      value === undefined ||
      (value.trim() === "" && meta.default === undefined)
    ) {
      missing.push(name);
      continue;
    }
    if (
      meta.options &&
      meta.options.length > 0 &&
      !meta.options.includes(value)
    ) {
      badOption.push(`'${name}' must be one of ${meta.options.join(", ")}`);
      continue;
    }
    values[name] = value;
  }
  if (missing.length > 0) {
    throw presetError(
      options,
      `missing required param${missing.length > 1 ? "s" : ""} ${missing.map((n) => `'${n}'`).join(", ")}.`,
      preset
    );
  }
  if (badOption.length > 0) {
    throw presetError(options, `${badOption.join("; ")}.`, preset);
  }
  return values;
}

/** Script params become env entries, so they need env-safe names and values. */
function assertScriptParamValues(
  preset: StepPreset,
  options: MaterializeStepPresetOptions,
  values: Readonly<Record<string, string>>
): void {
  for (const [name, value] of Object.entries(values)) {
    if (!CONDITION_PRESET_PARAM_PATTERN.test(name)) {
      throw presetError(
        options,
        `param '${name}' cannot be used by a script step because it is not a valid environment variable name.`,
        preset
      );
    }
    if (value.includes("\0")) {
      throw presetError(
        options,
        `param '${name}' must not contain NUL.`,
        preset
      );
    }
    if (value.length > CONDITION_PARAM_MAX_LENGTH) {
      throw presetError(
        options,
        `param '${name}' must be at most ${CONDITION_PARAM_MAX_LENGTH} characters.`,
        preset
      );
    }
  }
}

function assertNoCollisions(
  preset: StepPreset,
  options: MaterializeStepPresetOptions,
  existing: Readonly<Record<string, string>> | undefined,
  names: readonly string[],
  field: string
): void {
  for (const name of names) {
    if (existing && Object.prototype.hasOwnProperty.call(existing, name)) {
      throw presetError(
        options,
        `param '${name}' collides with the step's own ${field} entry.`,
        preset
      );
    }
  }
}

type StepRecord = Record<string, unknown>;

function isReference(value: unknown): value is { use: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { use?: unknown }).use === "string"
  );
}

/**
 * Carry the condition presets a step refers to into the target workflow
 * (decision 6), by the same rule `InlineWorkflowExtract` applies: absent in
 * the workflow → add to the patch; identical → nothing; a different preset of
 * that name → bake the resolved condition into the step. A reference the
 * preset did not carry stays as written.
 */
function carryConditions(
  step: StepRecord,
  preset: StepPreset,
  preset_: MaterializeStepPresetOptions,
  patch: Record<string, ConditionPreset>
): void {
  const carriedCatalog = preset.conditions;
  if (!carriedCatalog) return;
  const defaultMaxRetries = preset_.defaultMaxRetries ?? 0;

  const handle = (
    reference: { use: string },
    site: ConditionUseSite
  ): { baked: unknown } | undefined => {
    const carried = getDeclaredPreset(carriedCatalog, reference.use);
    if (!carried) return undefined;
    const decision = decidePresetCarry(
      getDeclaredPreset(preset_.workflowConditions, reference.use),
      carried,
      conditionPresetsEquivalent
    );
    if (
      decision === PRESET_CARRY_DECISIONS.CARRY &&
      !preset_.bakeMissingConditions
    ) {
      patch[reference.use] = structuredClone(carried);
      return undefined;
    }
    if (decision === PRESET_CARRY_DECISIONS.KEEP) return undefined;
    const resolution = resolveConditionPreset(
      { [reference.use]: carried },
      reference,
      site,
      defaultMaxRetries
    );
    if (!resolution.resolved) {
      throw presetError(
        preset_,
        `condition preset '${reference.use}' cannot be baked in: ${resolution.message}`,
        preset
      );
    }
    return { baked: structuredClone(resolution.value) };
  };

  const sites = [
    [PROMPT_PROPERTIES.END_CONDITION, CONDITION_USE_SITES.END_CONDITION],
    [PROMPT_PROPERTIES.PRE_CONDITION, CONDITION_USE_SITES.PRE_CONDITION],
  ] as const;
  for (const [key, site] of sites) {
    const value = step[key];
    if (!isReference(value)) continue;
    const result = handle(value, site);
    if (result) step[key] = result.baked;
  }

  if (getStepType(step) === STEP_TYPES.SCRIPT && isReference(step)) {
    const result = handle(step, CONDITION_USE_SITES.SCRIPT_STEP);
    if (result) {
      const record: StepRecord = step;
      delete record.use;
      delete record.params;
      Object.assign(record, result.baked);
    }
  }
}

/**
 * Turn a preset into a fresh queue step.
 *
 * - Prompt step: declared `{param}` placeholders are replaced in `prompt` and
 *   `name`, with `TemplateManager`'s semantics (`{file:x}`/`{text:x}`, a value
 *   after `@` is quoted). Undeclared `{word}` and `{{var}}` stay as written.
 * - Script step: declared placeholders in existing `env` or reference `params`
 *   values are substituted. Inline params without an env placeholder become
 *   env entries and are listed in `literalEnvKeys`.
 * - Script step that references a condition preset never gains param-named
 *   entries; values stay within its declared reference params.
 * - Workflow step: params are not supported, so a preset declaring any throws.
 *
 * Throws an `Error` listing every param and whether it is required when the
 * values are unusable. The preset is never mutated.
 */
export function materializeStepPreset(
  preset: StepPreset,
  options: MaterializeStepPresetOptions = {}
): MaterializedStepPreset {
  const values = resolveParamValues(preset, options);
  const step = structuredClone(preset.step) as unknown as StepRecord;
  const conditionsPatch: Record<string, ConditionPreset> = {};
  let literalEnvKeys: string[] = [];

  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.PROMPT:
      for (const key of [PROMPT_PROPERTIES.PROMPT, PROMPT_PROPERTIES.NAME]) {
        const text = step[key];
        if (typeof text === "string") {
          step[key] = replaceTemplatePlaceholders(
            text,
            values,
            STEP_PRESET_PARAM_PATTERN
          );
        }
      }
      break;
    case STEP_TYPES.SCRIPT:
      if (Object.keys(values).length > 0) {
        assertScriptParamValues(preset, options, values);
        const reference = isScriptStepReference(
          step as unknown as Parameters<typeof isScriptStepReference>[0]
        );
        const field = reference ? "params" : "env";
        const existing = step[field] as Record<string, string> | undefined;
        const substituted: Record<string, string> = {};
        const referencedNames = new Set<string>();
        for (const [key, value] of Object.entries(existing ?? {})) {
          const placeholders = extractTemplatePlaceholders(
            value,
            STEP_PRESET_PARAM_PATTERN
          );
          for (const { name } of placeholders) {
            if (Object.prototype.hasOwnProperty.call(values, name)) {
              referencedNames.add(name);
            }
          }
          substituted[key] = replaceTemplatePlaceholders(
            value,
            values,
            STEP_PRESET_PARAM_PATTERN
          );
        }
        const addedNames = reference
          ? []
          : Object.keys(values).filter((name) => !referencedNames.has(name));
        assertNoCollisions(preset, options, existing, addedNames, field);
        if (existing || addedNames.length > 0) {
          step[field] = {
            ...substituted,
            ...Object.fromEntries(
              addedNames.map((name) => [name, values[name]])
            ),
          };
        }
        literalEnvKeys = reference
          ? []
          : [
              ...Object.keys(substituted).filter((key) => {
                const original = existing?.[key];
                return original !== undefined && original !== substituted[key];
              }),
              ...addedNames,
            ];
      }
      break;
    case STEP_TYPES.WORKFLOW:
      if (Object.keys(preset.params ?? {}).length > 0) {
        throw presetError(
          options,
          "a workflow step preset cannot declare params.",
          preset
        );
      }
      break;
    default:
      return assertNever(stepType);
  }

  carryConditions(step, preset, options, conditionsPatch);
  return {
    step: step as unknown as WorkflowStep,
    conditionsPatch,
    literalEnvKeys,
  };
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/** What the Save as preset dialog supplies beyond the step itself. */
export interface CaptureStepPresetMeta {
  description?: string;
  params?: StepPreset["params"];
  mcp?: boolean;
}

/** Fields a view or run adds to a step; a preset never keeps them. */
const VIEW_ONLY_STEP_KEYS = ["id", "status", "details"] as const;

/**
 * Build a preset from a step as it is in a queue (or the editor).
 *
 * Kept: the step as written. Stripped: `_runtime` (which holds the step id),
 * a run's `resolvedWorkflow` snapshot, and view-only fields. A step carries no
 * parallel-group membership of its own (groups are queue topology), so there
 * is nothing to strip for it. Condition presets the step refers to that
 * `workflowConditions` declares are collected into `conditions`, so an
 * inserted step never dangles.
 */
export function captureStepPreset(
  step: WorkflowStep,
  workflowConditions: Readonly<Record<string, ConditionPreset>> | undefined,
  meta: CaptureStepPresetMeta = {}
): StepPreset {
  const copy = structuredClone(
    stripRunOnlyStepContent(step as object)
  ) as StepRecord;
  for (const key of VIEW_ONLY_STEP_KEYS) delete copy[key];

  const conditions: Record<string, ConditionPreset> = {};
  const collect = (value: unknown) => {
    if (!isReference(value)) return;
    const declared = getDeclaredPreset(workflowConditions, value.use);
    if (declared) conditions[value.use] = structuredClone(declared);
  };
  collect(copy[PROMPT_PROPERTIES.END_CONDITION]);
  collect(copy[PROMPT_PROPERTIES.PRE_CONDITION]);
  if (getStepType(copy) === STEP_TYPES.SCRIPT) collect(copy);

  return {
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.params && Object.keys(meta.params).length > 0
      ? { params: structuredClone(meta.params) }
      : {}),
    ...(meta.mcp === false ? { mcp: false } : {}),
    ...(Object.keys(conditions).length > 0 ? { conditions } : {}),
    step: copy as unknown as WorkflowStep,
  };
}

/**
 * The `{word}` names a step's text holds, for the Save as preset dialog's
 * param checkboxes: a prompt step's `prompt` and `name`, an inline script's
 * `env` values, a script reference's `params` values. Distinct, in order of
 * first appearance.
 */
export function findPlaceholderCandidates(step: WorkflowStep): string[] {
  const record = step as unknown as StepRecord;
  const texts: unknown[] = [];
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.PROMPT:
      texts.push(
        record[PROMPT_PROPERTIES.PROMPT],
        record[PROMPT_PROPERTIES.NAME]
      );
      break;
    case STEP_TYPES.SCRIPT: {
      const holder = isScriptStepReference(
        step as Parameters<typeof isScriptStepReference>[0]
      )
        ? record.params
        : record.env;
      if (holder && typeof holder === "object") {
        texts.push(...Object.values(holder));
      }
      break;
    }
    case STEP_TYPES.WORKFLOW:
      break;
    default:
      return assertNever(stepType);
  }
  const names: string[] = [];
  for (const text of texts) {
    if (typeof text !== "string") continue;
    for (const { name } of extractTemplatePlaceholders(
      text,
      STEP_PRESET_PARAM_PATTERN
    )) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}
