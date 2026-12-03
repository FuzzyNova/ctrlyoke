import { preserveReferences } from "./structuralSharing";
import type { ResolvedConditionByUseSite } from "@root/types/ConditionPresetResolver";
/**
 * Dashboard helpers for choosing a condition source: inherit, none, a
 * workflow preset (written as a `{ use }` reference), or a custom condition.
 *
 * Shared by every editor that picks a condition (the step drawer, and the
 * workflow panel and script step editor after it), so the select values, the
 * "which presets fit" rule and the dangling-reference warnings are written once.
 */
import {
  CONDITION_PRESET_ALLOWED_ACTIONS,
  CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS,
  CONDITION_PRESET_END_ONLY_FIELDS,
  CONDITION_PRESET_NAME_PATTERN,
  CONDITION_PRESET_PARAM_PATTERN,
  CONDITION_PRESET_UNRESOLVED_REASONS,
  USE_SITE_LABELS,
  presetAllowsUseSite,
  resolveConditionPreset,
} from "@root/types/ConditionPresetResolver";
import type {
  ConditionPreset,
  ConditionPresetReference,
} from "@root/types/CtrlYokeTypes";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_ROW_SOURCES,
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
  NONE_OPTION,
  PROPERTY_EDITOR_MODES,
  type ConditionAction,
  type ConditionPresetRowSource,
  type ConditionPresetUsedAs,
  type ConditionUseSite,
} from "@root/types/DashboardConstants";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";

export const CONDITION_SOURCE_KINDS = {
  INHERIT: "inherit",
  NONE: "none",
  CUSTOM: "custom",
  PRESET: "preset",
  MIXED: "mixed",
} as const;

/** What a condition field is currently sourced from. */
export type ConditionSource =
  | {
      kind: Exclude<
        (typeof CONDITION_SOURCE_KINDS)[keyof typeof CONDITION_SOURCE_KINDS],
        typeof CONDITION_SOURCE_KINDS.PRESET
      >;
    }
  | { kind: typeof CONDITION_SOURCE_KINDS.PRESET; name: string };

/** Select value of the "(mixed)" entry of a bulk selection whose steps differ. */
export const CONDITION_SOURCE_MIXED_VALUE = "__condition_source_mixed__";

/**
 * Preset entries carry a prefix so a preset named `none` or `custom` can't
 * collide with the sentinel entries.
 */
const PRESET_OPTION_PREFIX = "preset:";

export type ConditionPresets = Readonly<Record<string, ConditionPreset>>;

/** The select value for a source. */
export function conditionSourceToValue(source: ConditionSource): string {
  switch (source.kind) {
    case CONDITION_SOURCE_KINDS.INHERIT:
      return PROPERTY_EDITOR_MODES.INHERIT;
    case CONDITION_SOURCE_KINDS.NONE:
      return NONE_OPTION;
    case CONDITION_SOURCE_KINDS.CUSTOM:
      return PROPERTY_EDITOR_MODES.CUSTOM;
    case CONDITION_SOURCE_KINDS.MIXED:
      return CONDITION_SOURCE_MIXED_VALUE;
    case CONDITION_SOURCE_KINDS.PRESET:
      return `${PRESET_OPTION_PREFIX}${source.name}`;
  }
}

/** The source a select value stands for. */
export function conditionSourceFromValue(value: string): ConditionSource {
  if (value.startsWith(PRESET_OPTION_PREFIX)) {
    return {
      kind: CONDITION_SOURCE_KINDS.PRESET,
      name: value.slice(PRESET_OPTION_PREFIX.length),
    };
  }
  switch (value) {
    case PROPERTY_EDITOR_MODES.INHERIT:
      return { kind: CONDITION_SOURCE_KINDS.INHERIT };
    case NONE_OPTION:
      return { kind: CONDITION_SOURCE_KINDS.NONE };
    case CONDITION_SOURCE_MIXED_VALUE:
      return { kind: CONDITION_SOURCE_KINDS.MIXED };
    default:
      return { kind: CONDITION_SOURCE_KINDS.CUSTOM };
  }
}

/** Whether an authored condition value is a preset reference. */
export function isConditionReference(
  value: unknown
): value is ConditionPresetReference {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { use?: unknown }).use === "string"
  );
}

/**
 * The source of a stored condition: `undefined` inherits, `null` is an
 * explicit "no condition", a `{ use }` object is a preset, anything else is a
 * custom condition.
 */
export function conditionSourceOf(value: unknown): ConditionSource {
  if (value === undefined) return { kind: CONDITION_SOURCE_KINDS.INHERIT };
  if (value === null) return { kind: CONDITION_SOURCE_KINDS.NONE };
  if (isConditionReference(value)) {
    return { kind: CONDITION_SOURCE_KINDS.PRESET, name: value.use };
  }
  return { kind: CONDITION_SOURCE_KINDS.CUSTOM };
}

/** The workflow's presets whose `usedAs` allows `site`, in map order. */
export function fittingPresets(
  conditions: ConditionPresets | undefined,
  site: ConditionUseSite
): Array<[name: string, preset: ConditionPreset]> {
  return Object.entries(conditions ?? {}).filter(([, preset]) =>
    presetAllowsUseSite(preset.usedAs, site)
  );
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The warning for a reference whose preset is missing or doesn't fit `site`,
 * or `undefined` when it resolves far enough to be shown. Other unresolved
 * reasons (a missing param, say) are the summary's to report.
 */
export function referenceWarning(
  reference: ConditionPresetReference,
  conditions: ConditionPresets | undefined,
  site: ConditionUseSite
): string | undefined {
  const result = resolveConditionPreset(conditions, reference, site);
  if (result.resolved) return undefined;
  switch (result.reason) {
    case CONDITION_PRESET_UNRESOLVED_REASONS.UNKNOWN_PRESET:
    case CONDITION_PRESET_UNRESOLVED_REASONS.UNRESOLVED_IN_PARENT:
      return `Preset '${reference.use}' isn't defined in this workflow`;
    case CONDITION_PRESET_UNRESOLVED_REASONS.USED_AS_MISMATCH:
      return sentence(
        `preset '${reference.use}' can't be used as ${USE_SITE_LABELS[site]}`
      );
    default:
      return undefined;
  }
}

/**
 * A plain condition from a reference, for Customize: the preset without
 * `usedAs` and `params`, its param values in `env`, and the reference's own
 * overrides applied. When the reference doesn't fully resolve (a param still
 * empty, say) the preset's own fields are copied with whatever params exist,
 * so Customize never loses the author's work. Undefined when the preset is
 * missing.
 */
export function customizeReference<T extends ConditionUseSite>(
  reference: ConditionPresetReference,
  conditions: ConditionPresets | undefined,
  site: T,
  defaultMaxRetries = 0
): ResolvedConditionByUseSite[T] | undefined {
  const preset = getDeclaredPreset(conditions, reference.use);
  if (!preset) return undefined;
  const result = resolveConditionPreset(
    conditions,
    reference,
    site,
    defaultMaxRetries
  );
  if (result.resolved) return { ...result.value };
  const { usedAs: _usedAs, params: _params, ...condition } = preset;
  return {
    ...condition,
    ...(reference.retryPrompt === undefined
      ? {}
      : { retryPrompt: reference.retryPrompt }),
    ...(reference.passRetryPrompt === undefined
      ? {}
      : { passRetryPrompt: reference.passRetryPrompt }),
    ...(reference.maxRetries === undefined
      ? {}
      : { maxRetries: reference.maxRetries }),
    env: { ...(preset.env ?? {}), ...(reference.params ?? {}) },
  } as ResolvedConditionByUseSite[T];
}

/** The one place that labels a preset's `usedAs`. */
export const CONDITION_PRESET_USED_AS_LABELS: Record<
  ConditionPresetUsedAs,
  string
> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: "End condition",
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: "Pre-condition",
  [CONDITION_PRESET_USED_AS.ANY]: "Any (pre, end or script step)",
};

/** Short chip text for a preset's `usedAs`. */
export const CONDITION_PRESET_USED_AS_CHIP_LABELS: Record<
  ConditionPresetUsedAs,
  string
> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: "end",
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: "pre",
  [CONDITION_PRESET_USED_AS.ANY]: "any",
};

/** The `ScriptConditionEditor` variant that edits a preset of this `usedAs`. */
export const CONDITION_PRESET_EDITOR_VARIANTS = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: CONDITION_USE_SITES.END_CONDITION,
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: CONDITION_USE_SITES.PRE_CONDITION,
  [CONDITION_PRESET_USED_AS.ANY]: CONDITION_USE_SITES.SCRIPT_STEP,
} as const satisfies Record<ConditionPresetUsedAs, ConditionUseSite>;

/** The `usedAs` whose rule governs a `ScriptConditionEditor` variant. */
const USED_AS_BY_EDITOR_VARIANT = {
  [CONDITION_USE_SITES.END_CONDITION]: CONDITION_PRESET_USED_AS.END_CONDITION,
  [CONDITION_USE_SITES.PRE_CONDITION]: CONDITION_PRESET_USED_AS.PRE_CONDITION,
  [CONDITION_USE_SITES.SCRIPT_STEP]: CONDITION_PRESET_USED_AS.ANY,
} as const satisfies Record<ConditionUseSite, ConditionPresetUsedAs>;

/** The `onPass`/`onFail` actions an editor for `site` offers. */
export function allowedActionsForUseSite(
  site: ConditionUseSite
): readonly ConditionAction[] {
  return CONDITION_PRESET_ALLOWED_ACTIONS[USED_AS_BY_EDITOR_VARIANT[site]];
}

/**
 * The preset made valid for its own `usedAs`: end-only fields dropped unless the
 * kind allows them, actions the kind doesn't allow dropped, and an `any` preset
 * given the `onFail` it requires.
 */
export function normalizePresetForUsedAs(
  preset: ConditionPreset
): ConditionPreset {
  const next: ConditionPreset = { ...preset };
  const allowed = CONDITION_PRESET_ALLOWED_ACTIONS[next.usedAs] ?? [];
  if (next.onPass !== undefined && !allowed.includes(next.onPass)) {
    delete next.onPass;
  }
  if (next.onFail !== undefined && !allowed.includes(next.onFail)) {
    delete next.onFail;
  }
  const allowedEndOnly =
    CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS[next.usedAs] ?? [];
  for (const field of CONDITION_PRESET_END_ONLY_FIELDS) {
    if (!allowedEndOnly.includes(field)) delete next[field];
  }
  if (
    next.usedAs === CONDITION_PRESET_USED_AS.ANY &&
    next.onFail === undefined
  ) {
    next.onFail = CONDITION_ACTIONS.STOP_WORKFLOW;
  }
  return next;
}

/** The preset changed to `usedAs`, with the fields the new kind forbids removed. */
export function changePresetUsedAs(
  preset: ConditionPreset,
  usedAs: ConditionPresetUsedAs
): ConditionPreset {
  return normalizePresetForUsedAs({ ...preset, usedAs });
}

/** A blank preset to start editing from. */
export function blankPreset(): ConditionPreset {
  return { usedAs: CONDITION_PRESET_USED_AS.END_CONDITION, script: "" };
}

/**
 * Why `name` can't be a preset name, or `undefined` when it can. `existing` is
 * every name already in the map; `ignore` is the name being renamed.
 */
export function presetNameError(
  name: string,
  existing: readonly string[],
  ignore?: string
): string | undefined {
  if (name === "") return "Enter a preset name.";
  if (!CONDITION_PRESET_NAME_PATTERN.test(name)) {
    return "Use letters, digits, '-' and '_', starting with a letter.";
  }
  if (name !== ignore && existing.includes(name)) {
    return `A preset named '${name}' already exists.`;
  }
  return undefined;
}

/**
 * Why `param` can't be added to `preset`, or `undefined` when it can. A param
 * is an environment-variable name and may not collide with the preset's `env`.
 */
export function presetParamError(
  param: string,
  preset: ConditionPreset
): string | undefined {
  if (!CONDITION_PRESET_PARAM_PATTERN.test(param)) {
    return "Use letters, digits and '_', starting with a letter or '_'.";
  }
  if (preset.env && Object.prototype.hasOwnProperty.call(preset.env, param)) {
    return `'${param}' is already set in this preset's env.`;
  }
  return undefined;
}

/** A name for a copy of `name` that no entry of `existing` uses. */
export function uniqueCopyName(
  name: string,
  existing: readonly string[]
): string {
  const base = `${name}Copy`;
  if (!existing.includes(base)) return base;
  let n = 2;
  while (existing.includes(`${base}${n}`)) n += 1;
  return `${base}${n}`;
}

/** `value` with `from` renamed to `to`, keeping map order. */
export function renamePreset(
  value: ConditionPresets,
  from: string,
  to: string
): Record<string, ConditionPreset> {
  return Object.fromEntries(
    Object.entries(value).map(([name, preset]) => [
      name === from ? to : name,
      preset,
    ])
  );
}

/** One row of the properties panel's presets section. */
export interface PresetRow {
  name: string;
  /** Where the name comes from; built-in wins over library on a clash. */
  source: ConditionPresetRowSource;
  /** Whether the workflow's `conditions` holds this name. */
  included: boolean;
  /** What the row shows: the workflow's own copy when included, else the source entry. */
  preset: ConditionPreset;
  /** The built-in or library entry to copy in; absent for a workflow-only row. */
  sourcePreset?: ConditionPreset;
  differs: boolean;
}

/**
 * The union of built-in, library and workflow presets, in that order (built-ins,
 * then library, then workflow-only). Library entries named like a built-in are
 * ignored, as the settings schema reserves those names.
 */
export function buildPresetRows(
  workflow: ConditionPresets | undefined,
  library: ConditionPresets | undefined
): PresetRow[] {
  const own = workflow ?? {};
  const rows: PresetRow[] = [];
  const seen = new Set<string>();
  const add = (
    name: string,
    source: ConditionPresetRowSource,
    sourcePreset?: ConditionPreset
  ) => {
    if (seen.has(name)) return;
    seen.add(name);
    const included = Object.prototype.hasOwnProperty.call(own, name);
    rows.push({
      name,
      source,
      included,
      preset: included ? own[name] : (sourcePreset as ConditionPreset),
      differs:
        included &&
        sourcePreset !== undefined &&
        preserveReferences(sourcePreset, own[name]) !== sourcePreset,
      ...(sourcePreset === undefined ? {} : { sourcePreset }),
    });
  };
  const builtIns = BUILT_IN_CONDITION_PRESETS as ConditionPresets;
  for (const [name, preset] of Object.entries(builtIns)) {
    add(name, CONDITION_PRESET_ROW_SOURCES.BUILT_IN, preset);
  }
  for (const [name, preset] of Object.entries(library ?? {})) {
    add(name, CONDITION_PRESET_ROW_SOURCES.LIBRARY, preset);
  }
  for (const name of Object.keys(own)) {
    add(name, CONDITION_PRESET_ROW_SOURCES.WORKFLOW_ONLY);
  }
  return rows;
}

/** The workflow's map with `name` copied in from its source row, or removed. */
export function togglePresetRow(
  workflow: ConditionPresets | undefined,
  row: PresetRow,
  include: boolean
): Record<string, ConditionPreset> {
  const next = { ...(workflow ?? {}) };
  if (!include) {
    delete next[row.name];
  } else if (row.sourcePreset) {
    next[row.name] = structuredClone(row.sourcePreset);
  }
  return next;
}

/**
 * The workflow's map after the editor reports `edited`, the map of every row.
 * Only included rows and new names are kept, so previews of built-in and
 * library entries never leak into the workflow. Existing names keep their
 * position, and a rename of one included row takes its old slot.
 */
export function workflowConditionsFromRows(
  workflow: ConditionPresets | undefined,
  rows: readonly PresetRow[],
  edited: ConditionPresets
): Record<string, ConditionPreset> {
  const own = workflow ?? {};
  const known = new Set(rows.map((row) => row.name));
  const previews = new Set(
    rows.filter((row) => !row.included).map((row) => row.name)
  );
  const kept = Object.entries(edited).filter(
    ([name]) => !previews.has(name) || !known.has(name)
  );
  const keptNames = new Set(kept.map(([name]) => name));
  const removed = Object.keys(own).filter((name) => !keptNames.has(name));
  const added = kept.filter(
    ([name]) => !Object.prototype.hasOwnProperty.call(own, name)
  );
  const renameTo =
    removed.length === 1 && added.length === 1
      ? { from: removed[0], to: added[0][0] }
      : undefined;
  const result: Record<string, ConditionPreset> = {};
  for (const name of Object.keys(own)) {
    if (keptNames.has(name)) result[name] = edited[name];
    else if (renameTo?.from === name) result[renameTo.to] = edited[renameTo.to];
  }
  for (const [name, preset] of kept) {
    if (!(name in result)) result[name] = preset;
  }
  return result;
}
