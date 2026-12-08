import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import type { SettingWriteScope } from "@root/types/WebviewMessageTypes";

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

/**
 * Built-ins, then the user library, then the workspace library, so a preset
 * keeps its position when the settings scope is switched. A name present in
 * both libraries takes the active scope's definition.
 */
export function combinePresetLibraries<T>(
  builtIns: Record<string, T>,
  byScope: Record<SettingWriteScope, Record<string, T>>,
  activeScope: SettingWriteScope,
  builtInNames: readonly string[]
): Record<string, T> {
  const combined: Record<string, T> = { ...builtIns };
  for (const scope of [
    SETTING_SCOPES.USER,
    SETTING_SCOPES.WORKSPACE,
  ] as const) {
    for (const [name, preset] of Object.entries(byScope[scope])) {
      if (builtInNames.includes(name)) continue;
      // Assigning an existing key keeps its first position.
      if (scope === activeScope || !(name in combined)) {
        combined[name] = preset;
      }
    }
  }
  return combined;
}
