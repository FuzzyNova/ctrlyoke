/**
 * Dashboard helpers for choosing a condition source: inherit, none, a
 * workflow preset (written as a `{ use }` reference), or a custom condition.
 *
 * Shared by every editor that picks a condition (the step drawer, and the
 * workflow panel and script step editor after it), so the select values, the
 * "which presets fit" rule and the dangling-reference warnings are written once.
 */
import {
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
  NONE_OPTION,
  PROPERTY_EDITOR_MODES,
  type ConditionUseSite,
} from "@root/types/DashboardConstants";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";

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
): Record<string, unknown> | undefined {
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
  };
}
