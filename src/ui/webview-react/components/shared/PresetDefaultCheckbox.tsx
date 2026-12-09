import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import type { SettingWriteScope } from "@root/types/WebviewMessageTypes";
import { useSettingLayerState } from "@components/settings/SettingsLayerContext";
import { InheritedDim } from "./InheritedDim";

export const PRESET_DEFAULT_LABEL = "Add to new workflows";

/** Effective defaults plus the layer's inheritance state for one preset list. */
export function usePresetDefaultSelection(
  activeScope: SettingWriteScope,
  path: string,
  ownByScope: Partial<Record<SettingWriteScope, readonly string[]>>
): { checked: readonly string[]; inheriting: boolean } {
  const layer = useSettingLayerState(path);
  if (layer) {
    return {
      checked:
        ((layer.hasOwnValue ? layer.ownValue : layer.inheritedValue) as
          readonly string[] | undefined) ?? [],
      inheriting: !layer.hasOwnValue,
    };
  }
  return {
    checked: ownByScope[activeScope] ?? [],
    inheriting: false,
  };
}

/** A default selection shared by settings preset libraries. */
export function PresetDefaultCheckbox({
  name,
  checked,
  onChange,
  path,
}: {
  name: string;
  checked: readonly string[];
  onChange: (names: string[]) => void;
  path?: string;
}) {
  return (
    <InheritedDim path={path}>
      <input
        type="checkbox"
        aria-label={`Add ${name} to new workflows`}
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
    </InheritedDim>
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
  const combined: Record<string, T> = Object.assign(
    Object.create(null),
    builtIns
  );
  for (const scope of [
    SETTING_SCOPES.USER,
    SETTING_SCOPES.WORKSPACE,
  ] as const) {
    for (const [name, preset] of Object.entries(byScope[scope])) {
      if (builtInNames.includes(name)) continue;
      // Assigning an existing key keeps its first position.
      if (
        scope === activeScope ||
        !Object.prototype.hasOwnProperty.call(combined, name)
      ) {
        combined[name] = preset;
      }
    }
  }
  return combined;
}
