export const PRESET_DEFAULT_LABEL = "Add to new workflows";

/** A default selection shared by settings preset libraries. */
export function PresetDefaultCheckbox({
  name,
  checked,
  onChange,
  description,
}: {
  name: string;
  checked: readonly string[];
  onChange: (names: string[]) => void;
  description?: string;
}) {
  return (
    <input
      type="checkbox"
      aria-label={`Add ${name} to new workflows`}
      title={description}
      checked={checked.includes(name)}
      onChange={(event) =>
        onChange(
          event.target.checked
            ? [...checked, name]
            : checked.filter((item) => item !== name)
        )
      }
      className="w-4 h-4 shrink-0 accent-focus-border cursor-pointer"
    />
  );
}

/** Keep edits in the active scope, excluding built-ins and other-scope previews. */
export function scopedPresetLibraryAfterEdit<T>(
  next: Record<string, T>,
  library: Record<string, T>,
  otherLibrary: Record<string, T>,
  builtInNames: readonly string[]
): Record<string, T> {
  const has = (map: object, name: string) =>
    Object.prototype.hasOwnProperty.call(map, name);
  return Object.fromEntries(
    Object.entries(next).filter(
      ([name]) =>
        !builtInNames.includes(name) &&
        (has(library, name) || !has(otherLibrary, name))
    )
  );
}
