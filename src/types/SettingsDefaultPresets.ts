/**
 * Preset-kind-agnostic helpers for settings defaults that name a built-in or
 * library preset (`{ use: <name> }`). Conditions and worktrees share them; the
 * per-kind modules (`SettingsDefaultConditions`, `SettingsDefaultWorktree`)
 * bind the built-ins and the resolver.
 *
 * Webview-safe: imports only shared, Node-free modules.
 */
import { stableStringify } from "../utils/StableJson";

type PresetMap<T> = Readonly<Record<string, Readonly<T>>>;

/**
 * The presets a settings default can name: the built-ins with the library on
 * top. A library entry named like a built-in replaces it. Built-in names are
 * deliberately not reserved, so adding a built-in in a later release never
 * invalidates a settings file (no schema bump) and never changes what an
 * existing library entry of that name means. Built-ins keep their position;
 * an unshadowed entry is the built-in object itself, so callers can tell the
 * two apart by identity (`presetPickerEntries`).
 */
export function settingsPresetLibrary<T>(
  builtIns: PresetMap<T>,
  library: PresetMap<T> | undefined
): Record<string, T> {
  return { ...builtIns, ...(library ?? {}) } as Record<string, T>;
}

/**
 * Whether a workflow's reference to `name` can be saved as a settings default
 * meaning the same thing: settings know a built-in or library preset of that
 * name (`settingsPresets`), and the workflow's own copy (if any) is identical.
 */
export function canSavePresetReferenceAsDefault<T>(
  name: string,
  workflowPresets: PresetMap<T> | undefined,
  settingsPresets: PresetMap<T>
): boolean {
  if (!Object.prototype.hasOwnProperty.call(settingsPresets, name)) {
    return false;
  }
  if (
    !workflowPresets ||
    !Object.prototype.hasOwnProperty.call(workflowPresets, name)
  ) {
    return true;
  }
  return (
    stableStringify(workflowPresets[name]) ===
    stableStringify(settingsPresets[name])
  );
}
