import { CONDITION_PRESET_NAME_PATTERN } from "@root/types/ConditionPresetResolver";

/**
 * Why `name` can't be a preset name, or `undefined` when it can. `existing` is
 * every name already in the map; `ignore` is the name being renamed.
 */
export function presetNameError(
  name: string,
  existing: readonly string[],
  ignore?: string,
  reservedNames: readonly string[] = []
): string | undefined {
  if (name === "") return "Enter a preset name.";
  if (!CONDITION_PRESET_NAME_PATTERN.test(name)) {
    return "Use letters, digits, '-' and '_', starting with a letter.";
  }
  if (
    name !== ignore &&
    (existing.includes(name) || reservedNames.includes(name))
  ) {
    return `A preset named '${name}' already exists.`;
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
export function renamePreset<T>(
  value: Readonly<Record<string, T>>,
  from: string,
  to: string
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(value).map(([name, preset]) => [
      name === from ? to : name,
      preset,
    ])
  );
}
