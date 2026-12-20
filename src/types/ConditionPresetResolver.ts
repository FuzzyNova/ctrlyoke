/**
 * Resolves a reference to a workflow's condition preset into the condition (or
 * script fields) it stands for.
 *
 * Webview-safe on purpose: the dashboard and the engine resolve references
 * with this one module, so it imports only other shared, Node-free modules
 * (`DashboardConstants`, `CtrlYokeTypes`, `RetryBudget`, `McpNamedPresets`).
 * It never throws; callers decide what an unresolved result means.
 */
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
  END_CONDITION_PROPERTIES,
  type ConditionAction,
  type ConditionPresetUsedAs,
  type ConditionUseSite,
} from "./DashboardConstants";
import type {
  ConditionPreset,
  ConditionPresetReference,
  EndCondition,
  PreCondition,
  ScriptProperties,
  ScriptStepAction,
} from "./CtrlYokeTypes";
import { resolveRetryBudgetMaxRetries } from "../utils/RetryBudget";
import { getDeclaredPreset } from "../utils/McpNamedPresets";
import {
  PRESET_NAME_PATTERN,
  unresolvedPreset,
  type PresetResolution,
} from "./PresetResolution";

/** Valid `conditions` keys (the workflow schema's `propertyNames` pattern). */
export const CONDITION_PRESET_NAME_PATTERN = PRESET_NAME_PATTERN;

/** Valid names in a preset's `params` (an environment-variable name). */
export const CONDITION_PRESET_PARAM_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Maximum size of one caller-provided environment value for a preset. */
export const CONDITION_PARAM_MAX_LENGTH = 4096;

export const CONDITION_PRESET_UNRESOLVED_REASONS = {
  UNKNOWN_PRESET: "unknownPreset",
  USED_AS_MISMATCH: "usedAsMismatch",
  RETRY_OVERRIDE_NOT_ALLOWED: "retryOverrideNotAllowed",
  PARAM_COLLIDES_WITH_ENV: "paramCollidesWithEnv",
  PARAM_MISSING: "paramMissing",
  PARAM_UNDECLARED: "paramUndeclared",
  PARAM_EMPTY: "paramEmpty",
  PARAM_TOO_LONG: "paramTooLong",
  PARAM_CONTAINS_NUL: "paramContainsNul",
  SUBSTITUTION_FAILED: "substitutionFailed",
  MAX_RETRIES_NOT_INTEGER: "maxRetriesNotInteger",
  MAX_RETRIES_EXCEEDS_PRESET: "maxRetriesExceedsPreset",
  UNRESOLVED_IN_PARENT: "unresolvedInParent",
} as const;

/**
 * Marks a reference an inline child inherited but that did not resolve in the
 * parent, the scope where it was written. The marker is the reference's `use`
 * with this prefix: a space and parentheses can never appear in a `conditions`
 * key (`^[A-Za-z][A-Za-z0-9_-]*$`), so no preset of the child can satisfy it,
 * and the marker stays a schema-valid reference that survives the working
 * file round trip.
 */
const UNRESOLVED_IN_PARENT_PREFIX = "(unresolved in parent) ";

/** The marker an inherited reference becomes when the parent cannot resolve it. */
export function markReferenceUnresolvedInParent(
  reference: ConditionPresetReference
): ConditionPresetReference {
  return { use: `${UNRESOLVED_IN_PARENT_PREFIX}${reference.use}` };
}

function unresolvedInParentName(use: string): string | undefined {
  return use.startsWith(UNRESOLVED_IN_PARENT_PREFIX)
    ? use.slice(UNRESOLVED_IN_PARENT_PREFIX.length)
    : undefined;
}

/** Whether `reference` is a marker from {@link markReferenceUnresolvedInParent}. */
export function isReferenceUnresolvedInParent(
  reference: ConditionPresetReference
): boolean {
  return unresolvedInParentName(reference.use) !== undefined;
}

export type ConditionPresetUnresolvedReason =
  (typeof CONDITION_PRESET_UNRESOLVED_REASONS)[keyof typeof CONDITION_PRESET_UNRESOLVED_REASONS];

/** The check fields a script step takes from a preset. Step fields stay on the step. */
export type ResolvedScriptStepCheck = ScriptProperties & {
  onPass?: ScriptStepAction;
  onFail?: ScriptStepAction;
};

/** What each use site resolves to. */
export interface ResolvedConditionByUseSite {
  [CONDITION_USE_SITES.END_CONDITION]: EndCondition;
  [CONDITION_USE_SITES.PRE_CONDITION]: PreCondition;
  [CONDITION_USE_SITES.SCRIPT_STEP]: ResolvedScriptStepCheck;
}

/** Unresolved `message`s carry no caller prefix, e.g. "param 'X' must not be empty." */
export type ConditionPresetResolution<Resolved> = PresetResolution<
  Resolved,
  ConditionPresetUnresolvedReason
>;

/** The use sites a preset's `usedAs` allows. */
const USE_SITES_BY_USED_AS: Record<
  ConditionPresetUsedAs,
  readonly ConditionUseSite[]
> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: [CONDITION_USE_SITES.END_CONDITION],
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: [CONDITION_USE_SITES.PRE_CONDITION],
  [CONDITION_PRESET_USED_AS.ANY]: [
    CONDITION_USE_SITES.END_CONDITION,
    CONDITION_USE_SITES.PRE_CONDITION,
    CONDITION_USE_SITES.SCRIPT_STEP,
  ],
};

/**
 * The retry-only fields a condition preset may carry, by name. Every other
 * `usedAs` forbids them (see {@link CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS}).
 */
export const CONDITION_PRESET_END_ONLY_FIELDS = [
  END_CONDITION_PROPERTIES.MAX_RETRIES,
  END_CONDITION_PROPERTIES.RETRY_PROMPT,
  END_CONDITION_PROPERTIES.PASS_RETRY_PROMPT,
  END_CONDITION_PROPERTIES.RESUME_SESSION_ON_RETRY,
] as const;

export type ConditionPresetEndOnlyField =
  (typeof CONDITION_PRESET_END_ONLY_FIELDS)[number];

/**
 * `onPass`/`onFail` actions a preset of each `usedAs` may take. The schema's
 * `if`/`then` rules for `conditionPreset` must agree with this table; a test
 * reads the schema to check it.
 */
export const CONDITION_PRESET_ALLOWED_ACTIONS: Readonly<
  Record<ConditionPresetUsedAs, readonly ConditionAction[]>
> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: [
    CONDITION_ACTIONS.CONTINUE,
    CONDITION_ACTIONS.RETRY,
    CONDITION_ACTIONS.STOP_WORKFLOW,
  ],
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: [
    CONDITION_ACTIONS.CONTINUE,
    CONDITION_ACTIONS.SKIP_PROMPT,
    CONDITION_ACTIONS.STOP_WORKFLOW,
  ],
  [CONDITION_PRESET_USED_AS.ANY]: [
    CONDITION_ACTIONS.CONTINUE,
    CONDITION_ACTIONS.STOP_WORKFLOW,
  ],
};

/**
 * The end-only fields a preset of each `usedAs` may carry. Only an end
 * condition has any; the schema forbids them on the other two.
 */
export const CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS: Readonly<
  Record<ConditionPresetUsedAs, readonly ConditionPresetEndOnlyField[]>
> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: CONDITION_PRESET_END_ONLY_FIELDS,
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: [],
  [CONDITION_PRESET_USED_AS.ANY]: [],
};

/** The field name a caller attaches a preset to, for "attach it as ..." hints. */
export const USE_SITE_LABELS: Record<ConditionUseSite, string> = {
  [CONDITION_USE_SITES.END_CONDITION]: "an end condition",
  [CONDITION_USE_SITES.PRE_CONDITION]: "a pre-condition",
  [CONDITION_USE_SITES.SCRIPT_STEP]: "a script step",
};

const USED_AS_LABELS: Record<ConditionPresetUsedAs, string> = {
  [CONDITION_PRESET_USED_AS.END_CONDITION]: "an end condition",
  [CONDITION_PRESET_USED_AS.PRE_CONDITION]: "a pre-condition",
  [CONDITION_PRESET_USED_AS.ANY]: "any use",
};

/** Whether a preset declared as `usedAs` may be used at `site`. */
export function presetAllowsUseSite(
  usedAs: ConditionPresetUsedAs,
  site: ConditionUseSite
): boolean {
  return USE_SITES_BY_USED_AS[usedAs]?.includes(site) ?? false;
}

/** The fields of a preset that describe or govern it rather than its check. */
type PresetOnlyField = "params" | "usedAs" | "mcp" | "description";

/**
 * A preset's own condition: everything but its preset-only fields. `usedAs`
 * and `params` govern where and how it is attached, `mcp` controls agent
 * visibility and `description` is help text; none is part of the condition.
 */
export function presetConditionFields(
  preset: ConditionPreset
): Omit<ConditionPreset, PresetOnlyField> {
  const {
    params: _params,
    usedAs: _usedAs,
    mcp: _mcp,
    description: _description,
    ...condition
  } = preset;
  return condition;
}

function unresolved<Resolved>(
  reason: ConditionPresetUnresolvedReason,
  message: string
): ConditionPresetResolution<Resolved> {
  return unresolvedPreset(reason, message);
}

function usedAsMismatchMessage(
  name: string,
  usedAs: ConditionPresetUsedAs
): string {
  // Only a non-`any` preset can mismatch, and its `usedAs` is the field name.
  return `preset '${name}' is used as ${USED_AS_LABELS[usedAs] ?? String(usedAs)}; attach it as ${usedAs}.`;
}

function checkParams(
  preset: ConditionPreset,
  reference: ConditionPresetReference
): ConditionPresetResolution<never> | undefined {
  const declaredParams = preset.params ?? [];
  const suppliedParams = reference.params ?? {};
  const env = preset.env ?? {};
  const has = (obj: object, key: string) =>
    Object.prototype.hasOwnProperty.call(obj, key);

  for (const name of declaredParams) {
    if (has(env, name)) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_COLLIDES_WITH_ENV,
        `preset '${reference.use}' declares param '${name}' that collides with its own env; the preset cannot be attached.`
      );
    }
    if (!has(suppliedParams, name)) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_MISSING,
        `preset '${reference.use}' requires param '${name}'.`
      );
    }
  }
  for (const name of Object.keys(suppliedParams)) {
    if (!declaredParams.includes(name)) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_UNDECLARED,
        `param '${name}' is not declared by preset '${reference.use}'. Declared params: ${declaredParams.length > 0 ? declaredParams.join(", ") : "none"}.`
      );
    }
    const value = suppliedParams[name];
    if (value.length === 0) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_EMPTY,
        `param '${name}' must not be empty.`
      );
    }
    if (value.length > CONDITION_PARAM_MAX_LENGTH) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_TOO_LONG,
        `param '${name}' must be at most ${CONDITION_PARAM_MAX_LENGTH} characters.`
      );
    }
    if (value.includes("\0")) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.PARAM_CONTAINS_NUL,
        `param '${name}' must not contain NUL.`
      );
    }
  }
  return undefined;
}

/** The retry-only overrides a reference carries, by name. */
function suppliedRetryOverrides(reference: ConditionPresetReference): string[] {
  return (["retryPrompt", "passRetryPrompt", "maxRetries"] as const).filter(
    (key) => reference[key] !== undefined
  );
}

/**
 * Resolve `reference` against `conditions` for use at `site`.
 *
 * `defaultMaxRetries` is the user's retry default; it applies to an end
 * condition that gains a retry prompt. Supplied params become `env` entries;
 * whether they are exempt from `{{var}}` substitution is the caller's choice
 * (MCP marks them literal, authored references do not).
 */
export function resolveConditionPreset<Site extends ConditionUseSite>(
  conditions: Readonly<Record<string, ConditionPreset>> | undefined,
  reference: ConditionPresetReference,
  site: Site,
  defaultMaxRetries = 0
): ConditionPresetResolution<ResolvedConditionByUseSite[Site]> {
  type Resolved = ResolvedConditionByUseSite[Site];
  const inheritedName = unresolvedInParentName(reference.use);
  if (inheritedName !== undefined) {
    return unresolved(
      CONDITION_PRESET_UNRESOLVED_REASONS.UNRESOLVED_IN_PARENT,
      `condition preset '${inheritedName}' is inherited from the parent workflow but does not resolve in the parent's conditions; a preset of that name in this workflow is not used.`
    );
  }
  const preset = getDeclaredPreset(conditions, reference.use);
  if (!preset) {
    return unresolved(
      CONDITION_PRESET_UNRESOLVED_REASONS.UNKNOWN_PRESET,
      `unknown condition preset '${reference.use}'.`
    );
  }
  if (!presetAllowsUseSite(preset.usedAs, site)) {
    return unresolved(
      CONDITION_PRESET_UNRESOLVED_REASONS.USED_AS_MISMATCH,
      usedAsMismatchMessage(reference.use, preset.usedAs)
    );
  }
  if (site !== CONDITION_USE_SITES.END_CONDITION) {
    const overrides = suppliedRetryOverrides(reference);
    if (overrides.length > 0) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.RETRY_OVERRIDE_NOT_ALLOWED,
        `${overrides.join(", ")} can only be set on an end condition, not on ${USE_SITE_LABELS[site]}.`
      );
    }
  }
  const paramError = checkParams(preset, reference);
  if (paramError) return paramError;

  const suppliedParams = reference.params ?? {};
  const env = { ...(preset.env ?? {}), ...suppliedParams };
  const condition = presetConditionFields(preset);

  if (site === CONDITION_USE_SITES.PRE_CONDITION) {
    return { resolved: true, value: { ...condition, env } as Resolved };
  }
  if (site === CONDITION_USE_SITES.SCRIPT_STEP) {
    const check: ResolvedScriptStepCheck = {
      script: preset.script,
      env,
      ...(preset.compareSource === undefined
        ? {}
        : { compareSource: preset.compareSource }),
      ...(preset.operator === undefined ? {} : { operator: preset.operator }),
      ...(preset.expected === undefined ? {} : { expected: preset.expected }),
      ...(preset.ignoreCase === undefined
        ? {}
        : { ignoreCase: preset.ignoreCase }),
      ...(preset.timeoutSec === undefined
        ? {}
        : { timeoutSec: preset.timeoutSec }),
      ...(preset.shell === undefined ? {} : { shell: preset.shell }),
      ...(preset.onPass === undefined
        ? {}
        : { onPass: preset.onPass as ScriptStepAction }),
      ...(preset.onFail === undefined
        ? {}
        : { onFail: preset.onFail as ScriptStepAction }),
    };
    return { resolved: true, value: check as Resolved };
  }

  const presetLimit = resolveRetryBudgetMaxRetries(preset, defaultMaxRetries);
  let maxRetries = preset.maxRetries;
  if (reference.maxRetries !== undefined) {
    if (!Number.isInteger(reference.maxRetries)) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.MAX_RETRIES_NOT_INTEGER,
        "maxRetries must be an integer."
      );
    }
    if (
      presetLimit !== -1 &&
      (reference.maxRetries === -1 || reference.maxRetries > presetLimit)
    ) {
      return unresolved(
        CONDITION_PRESET_UNRESOLVED_REASONS.MAX_RETRIES_EXCEEDS_PRESET,
        `maxRetries ${reference.maxRetries} exceeds preset '${reference.use}' limit ${presetLimit}.`
      );
    }
    maxRetries = reference.maxRetries;
  }

  const endCondition = {
    ...condition,
    env,
    ...(reference.retryPrompt === undefined
      ? {}
      : { retryPrompt: reference.retryPrompt }),
    ...(reference.passRetryPrompt === undefined
      ? {}
      : { passRetryPrompt: reference.passRetryPrompt }),
    // A preset's own retryPrompt intentionally keeps using the user's retry default.
    ...(reference.maxRetries === undefined &&
    (reference.retryPrompt !== undefined ||
      reference.passRetryPrompt !== undefined) &&
    preset.retryPrompt === undefined
      ? { maxRetries: presetLimit }
      : {}),
    ...(maxRetries === undefined ? {} : { maxRetries }),
  };
  return { resolved: true, value: endCondition as Resolved };
}
