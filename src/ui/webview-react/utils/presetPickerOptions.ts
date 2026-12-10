import {
  PRESET_PICKER_SOURCES,
  type PresetPickerSource,
} from "@root/types/DashboardConstants";

/** One preset a "pick a preset" dropdown offers. */
export interface PresetPickerEntry<T> {
  name: string;
  preset: T;
  /** Where the preset is defined; library and built-in ones are copied in. */
  source: PresetPickerSource;
}

/** Secondary text that says a library or built-in entry is copied in. */
const SOURCE_LABELS: Record<PresetPickerSource, string | undefined> = {
  [PRESET_PICKER_SOURCES.WORKFLOW]: undefined,
  [PRESET_PICKER_SOURCES.LIBRARY]: "From your library",
  [PRESET_PICKER_SOURCES.BUILT_IN]: "Built-in",
};

const has = (map: object | undefined, name: string): boolean =>
  map !== undefined && Object.prototype.hasOwnProperty.call(map, name);

/**
 * The presets a picker lists: the workflow's own first, then the library's and
 * built-ins' that the workflow doesn't define, in `library`'s order.
 * `library` is the merge `settingsPresetLibrary` builds (library on top);
 * `builtIns` only tells the two sources apart: an entry is built-in only when
 * it is the built-in object itself, so a library entry that replaces a
 * built-in is labelled as the library's. `fits` filters every entry.
 *
 * A workflow name always shadows a library or built-in one, even when the
 * workflow's preset doesn't fit the field: copying the library entry in would
 * collide with it. The library payload already withholds untrusted workspace
 * entries, so none can appear here.
 */
export function presetPickerEntries<T>(
  workflow: Readonly<Record<string, T>> | undefined,
  library: Readonly<Record<string, T>> | undefined,
  builtIns: Readonly<Record<string, unknown>>,
  fits: (preset: T) => boolean = () => true
): PresetPickerEntry<T>[] {
  const entries: PresetPickerEntry<T>[] = [];
  for (const [name, preset] of Object.entries(workflow ?? {})) {
    if (fits(preset)) {
      entries.push({ name, preset, source: PRESET_PICKER_SOURCES.WORKFLOW });
    }
  }
  for (const [name, preset] of Object.entries(library ?? {})) {
    if (has(workflow, name) || !fits(preset)) continue;
    entries.push({
      name,
      preset,
      source:
        has(builtIns, name) && builtIns[name] === preset
          ? PRESET_PICKER_SOURCES.BUILT_IN
          : PRESET_PICKER_SOURCES.LIBRARY,
    });
  }
  return entries;
}

/** The option's secondary text: the source label, then `detail`. */
export function presetPickerDescription(
  source: PresetPickerSource,
  detail?: string
): string | undefined {
  return (
    [SOURCE_LABELS[source], detail].filter(Boolean).join(" · ") || undefined
  );
}

/**
 * The library or built-in preset to copy into the workflow when `name` is
 * picked, or `undefined` when the workflow already defines `name` (its own
 * wins) or no library entry has it.
 */
export function presetToCopyIn<T>(
  name: string,
  workflow: Readonly<Record<string, T>> | undefined,
  library: Readonly<Record<string, T>> | undefined
): T | undefined {
  if (has(workflow, name) || !has(library, name)) return undefined;
  return library?.[name];
}

/**
 * What a reference resolves against while the step that holds it is still
 * being edited: the workflow's presets, then the library's and built-ins' it
 * doesn't define (saving copies them in). The same merge and shadowing as the
 * picker's list, so a workflow name wins even when it doesn't fit the field.
 */
export function resolvablePresets<T>(
  workflow: Readonly<Record<string, T>> | undefined,
  library: Readonly<Record<string, T>> | undefined
): Record<string, T> {
  return Object.fromEntries(
    presetPickerEntries(workflow, library, {}).map(({ name, preset }) => [
      name,
      preset,
    ])
  );
}
