/**
 * Settings `defaults.endCondition`/`preCondition` may name a built-in or
 * library preset (`{ use: <name> }`, settings v3). This module turns such a
 * default into what each consumer needs:
 *
 * - `resolveDefaultCondition`: the plain condition, for everything that reads
 *   the default as a fallback (property resolution, previews, the panel's
 *   Custom seed). Settings resolve against built-ins and the library, never a
 *   workflow's map.
 * - `seedDefaultCondition`: what a new run's working file gets. A reference
 *   stays a reference so the run follows the preset, and the preset is copied
 *   into the run's `conditions` so it resolves there (decision 4: a reference
 *   resolves only against its own workflow's map). When the workflow already
 *   defines a different preset under that name, the resolved condition is
 *   written instead, as Extract does for a baked inherited reference.
 *
 * Webview-safe: imports only shared, Node-free modules.
 */
import { BUILT_IN_CONDITION_PRESETS } from "./BuiltInConditionPresets";
import {
  USE_SITE_LABELS,
  resolveConditionPreset,
  type ResolvedConditionByUseSite,
} from "./ConditionPresetResolver";
import type {
  ConditionPreset,
  ConditionPresetReference,
} from "./CtrlYokeTypes";
import { CONDITION_USE_SITES } from "./DashboardConstants";
import { stableStringify } from "../utils/StableJson";

/** The two condition fields a settings default exists for. */
export type DefaultConditionSite =
  | typeof CONDITION_USE_SITES.END_CONDITION
  | typeof CONDITION_USE_SITES.PRE_CONDITION;

/** A stored settings default: a condition, a preset reference, or none. */
export type DefaultConditionSetting<Site extends DefaultConditionSite> =
  | ResolvedConditionByUseSite[Site]
  | ConditionPresetReference
  | null
  | undefined;

type PresetMap = Readonly<Record<string, Readonly<ConditionPreset>>>;

/** Whether an authored condition value is a preset reference. */
export function isConditionPresetReference(
  value: unknown
): value is ConditionPresetReference {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { use?: unknown }).use === "string"
  );
}

/**
 * The presets a settings default can name: the library with built-ins on top
 * (built-in names are reserved, so a hand-edited library entry never wins).
 */
export function settingsConditionLibrary(
  library: PresetMap | undefined
): Record<string, ConditionPreset> {
  return { ...(library ?? {}), ...BUILT_IN_CONDITION_PRESETS } as Record<
    string,
    ConditionPreset
  >;
}

/**
 * Whether a workflow's reference to `name` can be saved as a settings default
 * meaning the same thing: settings know a built-in or library preset of that
 * name, and the workflow's own copy (if any) is identical to it.
 */
export function canSaveReferenceAsDefault(
  name: string,
  workflowConditions: PresetMap | undefined,
  library: PresetMap | undefined
): boolean {
  const presets = settingsConditionLibrary(library);
  if (!Object.prototype.hasOwnProperty.call(presets, name)) return false;
  if (
    !workflowConditions ||
    !Object.prototype.hasOwnProperty.call(workflowConditions, name)
  ) {
    return true;
  }
  return (
    stableStringify(workflowConditions[name]) === stableStringify(presets[name])
  );
}

function unresolvedMessage(site: DefaultConditionSite, message: string) {
  return `Default ${USE_SITE_LABELS[site]}: ${message}`;
}

/**
 * The plain condition a settings default stands for. A reference that can't
 * be resolved (unknown name, wrong `usedAs`, bad params) comes back as
 * `undefined` with a message, so a fallback never applies a half-resolved
 * gate.
 */
export function resolveDefaultCondition<Site extends DefaultConditionSite>(
  value: DefaultConditionSetting<Site>,
  site: Site,
  library: PresetMap | undefined
): {
  value: ResolvedConditionByUseSite[Site] | null | undefined;
  unresolved?: string;
} {
  if (!isConditionPresetReference(value)) {
    return { value: value as ResolvedConditionByUseSite[Site] | null };
  }
  const result = resolveConditionPreset(
    settingsConditionLibrary(library),
    value,
    site
  );
  return result.resolved
    ? { value: result.value }
    : { value: undefined, unresolved: unresolvedMessage(site, result.message) };
}

/**
 * What a new run's working file gets for a settings default, given the
 * `conditions` map the run will have.
 *
 * - A plain condition or `null` is written as is.
 * - A reference whose preset the run doesn't define is written as is, with
 *   the preset copied into `conditions`.
 * - A reference to a preset the run defines identically is written as is.
 * - A reference to a name the run defines differently is written as the
 *   resolved condition, so the run gets the gate the settings chose.
 * - A reference that settings can't resolve is written as is and reported:
 *   the run then reports it like any dangling reference, and never silently
 *   drops the gate.
 */
export function seedDefaultCondition<Site extends DefaultConditionSite>(
  value: DefaultConditionSetting<Site>,
  site: Site,
  library: PresetMap | undefined,
  conditions: Readonly<Record<string, ConditionPreset>> | undefined
): {
  condition: ResolvedConditionByUseSite[Site] | ConditionPresetReference | null;
  conditions: Readonly<Record<string, ConditionPreset>> | undefined;
  warning?: string;
} {
  if (!isConditionPresetReference(value)) {
    return {
      condition: (value ?? null) as ResolvedConditionByUseSite[Site] | null,
      conditions,
    };
  }
  const resolved = resolveDefaultCondition(value, site, library);
  if (resolved.unresolved !== undefined) {
    return { condition: value, conditions, warning: resolved.unresolved };
  }
  const name = value.use;
  const preset = settingsConditionLibrary(library)[name];
  const own =
    conditions && Object.prototype.hasOwnProperty.call(conditions, name)
      ? conditions[name]
      : undefined;
  if (own === undefined) {
    return {
      condition: value,
      conditions: { ...(conditions ?? {}), [name]: structuredClone(preset) },
    };
  }
  if (stableStringify(own) === stableStringify(preset)) {
    return { condition: value, conditions };
  }
  return {
    condition: resolved.value as ResolvedConditionByUseSite[Site],
    conditions,
  };
}
