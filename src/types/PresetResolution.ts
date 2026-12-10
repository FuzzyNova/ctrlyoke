/**
 * The result shape every author-declared preset catalog (`conditions`,
 * `worktreePresets`) resolves a reference to. Resolvers never throw; callers
 * decide what an unresolved result means (a load warning, a dry-run
 * diagnostic, or a failure where the value is needed).
 *
 * Webview-safe: imports only JSON-safe helpers.
 */
import { jsonDeepEqual } from "../utils/JsonDeepEqual";

/**
 * Valid preset names, for every kind (the workflow schema's `propertyNames`
 * pattern on `conditions`, `worktreePresets` and `stepPresets`): a letter, then
 * letters, digits, `_` or `-`.
 */
export const PRESET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

export type PresetResolution<Value, Reason extends string> =
  | { resolved: true; value: Value }
  | {
      resolved: false;
      reason: Reason;
      /** Reason text without any caller prefix. */
      message: string;
    };

/** An unresolved {@link PresetResolution}. */
export function unresolvedPreset<Reason extends string>(
  reason: Reason,
  message: string
): { resolved: false; reason: Reason; message: string } {
  return { resolved: false, reason, message };
}

/**
 * What to do with a preset a reference names when it moves to a scope whose
 * catalog may already hold that name (Extract, Copy):
 *
 * - `carry`: the scope lacks the name, so copy the preset in and keep the
 *   reference;
 * - `keep`: the scope holds an identical preset, so just keep the reference;
 * - `bake`: the scope holds a different preset of that name, so the reference
 *   would resolve to the wrong one; write the resolved value instead.
 */
export const PRESET_CARRY_DECISIONS = {
  CARRY: "carry",
  KEEP: "keep",
  BAKE: "bake",
} as const;

export type PresetCarryDecision =
  (typeof PRESET_CARRY_DECISIONS)[keyof typeof PRESET_CARRY_DECISIONS];

/** Compare condition preset bodies while ignoring agent visibility metadata. */
export function conditionPresetsEquivalent(a: unknown, b: unknown): boolean {
  const withoutMcp = (value: unknown): unknown => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return value;
    }
    const body = { ...(value as Record<string, unknown>) };
    delete body.mcp;
    return body;
  };
  return jsonDeepEqual(withoutMcp(a), withoutMcp(b));
}

/** Decide how `preset` moves into a catalog that holds `existing` under its name. */
export function decidePresetCarry(
  existing: unknown,
  preset: unknown,
  isEqual: (a: unknown, b: unknown) => boolean
): PresetCarryDecision {
  if (existing === undefined) return PRESET_CARRY_DECISIONS.CARRY;
  return isEqual(existing, preset)
    ? PRESET_CARRY_DECISIONS.KEEP
    : PRESET_CARRY_DECISIONS.BAKE;
}
