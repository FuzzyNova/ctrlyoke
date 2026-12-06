/**
 * Select-value encoding shared by every "pick a preset" dropdown
 * (`ConditionSourceSelect`, `WorktreeConfigEditor`). Preset entries carry a
 * prefix so a preset named `none`, `custom` or `managed` can't collide with
 * the sentinel entries of the same select.
 */
const PRESET_OPTION_PREFIX = "preset:";

/** The select value of the entry for preset `name`. */
export function presetOptionValue(name: string): string {
  return `${PRESET_OPTION_PREFIX}${name}`;
}

/** The preset name a select value stands for, or undefined for a sentinel entry. */
export function presetNameFromOptionValue(value: string): string | undefined {
  return value.startsWith(PRESET_OPTION_PREFIX)
    ? value.slice(PRESET_OPTION_PREFIX.length)
    : undefined;
}
