/**
 * Copy selected presets into a new workflow, reporting unknown names. A library
 * entry named like a built-in replaces it (see `settingsPresetLibrary`).
 */
export function seedPresets<T>(
  builtIns: Readonly<Record<string, Readonly<T>>>,
  library: Readonly<Record<string, T>>,
  names: readonly string[]
): { presets: Record<string, T>; unknownNames: string[] } {
  const presets: Record<string, T> = {};
  const unknownNames: string[] = [];
  for (const name of names) {
    const preset = Object.prototype.hasOwnProperty.call(library, name)
      ? library[name]
      : Object.prototype.hasOwnProperty.call(builtIns, name)
        ? builtIns[name]
        : undefined;
    if (preset) presets[name] = structuredClone(preset) as T;
    else unknownNames.push(name);
  }
  return { presets, unknownNames };
}

/** Reset to seeded presets while preserving every referenced workflow copy. */
export function resetPresets<T>(
  current: Readonly<Record<string, T>> | undefined,
  seeded: Readonly<Record<string, T>>,
  useCounts: Readonly<Record<string, number>>
): Record<string, T> {
  const result = { ...seeded };
  for (const [name, preset] of Object.entries(current ?? {})) {
    if ((useCounts[name] ?? 0) > 0) result[name] = preset;
  }
  return result;
}
