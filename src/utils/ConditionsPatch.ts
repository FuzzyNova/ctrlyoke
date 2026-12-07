/**
 * The `conditions` patch an inserted step preset brings with it (decision 6 of
 * `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`). Every insert path (draft queue,
 * run file, inline projection) applies it through this one function, so the
 * rule is the same everywhere and is the one `InlineWorkflowExtract` uses
 * (`decidePresetCarry` over `jsonDeepEqual`):
 *
 * - a name the target lacks is added;
 * - a name holding identical content is skipped;
 * - a name holding different content fails the whole insert.
 *
 * Callers apply the result in the same write as the step, so one undo removes
 * both and a refusal writes nothing.
 */
import type { ConditionPreset } from "../types/CtrlYokeTypes";
import { CONDITION_PRESET_NAME_PATTERN } from "../types/ConditionPresetResolver";
import {
  decidePresetCarry,
  PRESET_CARRY_DECISIONS,
} from "../types/PresetResolution";
import { getDeclaredPreset } from "./McpNamedPresets";
import { jsonDeepEqual } from "./JsonDeepEqual";
import { isRecord } from "./JsonTypeGuards";

/** A patch name the target already holds with different content. */
export class ConditionsPatchConflictError extends Error {
  constructor(readonly conditionName: string) {
    super(
      `Cannot add the step: this workflow already has a different condition preset named '${conditionName}'. Rename or remove it, then try again.`
    );
    this.name = "ConditionsPatchConflictError";
  }
}

/**
 * The target's `conditions` map after the patch, or `undefined` when the patch
 * adds nothing (absent, empty, or every name already identical). Never mutates
 * its inputs.
 *
 * @throws ConditionsPatchConflictError a name holds different content
 * @throws Error the patch is not a map of condition presets
 */
export function mergeConditionsPatch(
  existing: Readonly<Record<string, ConditionPreset>> | undefined,
  patch: unknown
): Record<string, ConditionPreset> | undefined {
  if (patch === undefined || patch === null) return undefined;
  if (!isRecord(patch)) {
    throw new Error("The conditions patch must be an object of presets.");
  }
  let merged: Record<string, ConditionPreset> | undefined;
  for (const [name, preset] of Object.entries(patch)) {
    if (!CONDITION_PRESET_NAME_PATTERN.test(name) || !isRecord(preset)) {
      throw new Error(`Invalid condition preset '${name}' in the patch.`);
    }
    const decision = decidePresetCarry(
      getDeclaredPreset(existing, name),
      preset,
      jsonDeepEqual
    );
    if (decision === PRESET_CARRY_DECISIONS.BAKE) {
      throw new ConditionsPatchConflictError(name);
    }
    if (decision === PRESET_CARRY_DECISIONS.CARRY) {
      merged ??= { ...(existing ?? {}) };
      merged[name] = structuredClone(preset) as unknown as ConditionPreset;
    }
  }
  return merged;
}
