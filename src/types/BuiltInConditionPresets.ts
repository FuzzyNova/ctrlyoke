import { CONDITION_PRESET_USED_AS } from "./DashboardConstants";
import type { ConditionPreset } from "./CtrlYokeTypes";

export const COMMITTED_CONDITION_PRESET_NAME = "committed";

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_CONDITION_PRESETS: Readonly<
  Record<string, Readonly<ConditionPreset>>
> = Object.freeze({
  [COMMITTED_CONDITION_PRESET_NAME]: Object.freeze({
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain 2>&1",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt:
      "You left uncommitted changes. Finish the work, make sure the project's tests pass, and commit your own files with a plain conventional commit message.\n\n$endCondition:stdout",
  } satisfies ConditionPreset),
});

export function getReservedConditionPresetNames(): string[] {
  return Object.keys(BUILT_IN_CONDITION_PRESETS);
}

/** Merge template-declared built-ins with authored conditions. */
export function effectiveTemplateConditions(
  template: Record<string, unknown>,
  strict = false
): unknown {
  const meta = template._templateMeta;
  const names =
    meta && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>).conditions
      : undefined;
  const authored = template.conditions;
  if (!Array.isArray(names)) return authored;
  const builtIns: Record<string, unknown> = {};
  for (const name of names) {
    if (
      typeof name !== "string" ||
      !Object.prototype.hasOwnProperty.call(BUILT_IN_CONDITION_PRESETS, name)
    ) {
      if (strict)
        throw new Error(`Unknown built-in condition preset: ${String(name)}`);
      continue;
    }
    builtIns[name] = { ...BUILT_IN_CONDITION_PRESETS[name] };
  }
  if (
    authored !== undefined &&
    (authored === null ||
      typeof authored !== "object" ||
      Array.isArray(authored))
  ) {
    return authored;
  }
  return { ...builtIns, ...(authored as Record<string, unknown> | undefined) };
}

/** Copy checked presets into a new workflow, reporting stale names. */
export function seedConditionPresets(
  library: Readonly<Record<string, ConditionPreset>>,
  names: readonly string[]
): { conditions: Record<string, ConditionPreset>; unknownNames: string[] } {
  const conditions: Record<string, ConditionPreset> = {};
  const unknownNames: string[] = [];
  for (const name of names) {
    const preset = Object.prototype.hasOwnProperty.call(
      BUILT_IN_CONDITION_PRESETS,
      name
    )
      ? BUILT_IN_CONDITION_PRESETS[name]
      : Object.prototype.hasOwnProperty.call(library, name)
        ? library[name]
        : undefined;
    if (preset) conditions[name] = structuredClone(preset);
    else unknownNames.push(name);
  }
  return { conditions, unknownNames };
}

/** Reset to seeded presets while preserving every referenced workflow copy. */
export function resetConditions(
  current: Readonly<Record<string, ConditionPreset>> | undefined,
  seeded: Readonly<Record<string, ConditionPreset>>,
  useCounts: Readonly<Record<string, number>>
): Record<string, ConditionPreset> {
  const result = { ...seeded };
  for (const [name, preset] of Object.entries(current ?? {})) {
    if ((useCounts[name] ?? 0) > 0) result[name] = preset;
  }
  return result;
}
