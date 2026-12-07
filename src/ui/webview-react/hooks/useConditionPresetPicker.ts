import { useCallback, useMemo } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import { SETTINGS_CATALOG } from "../components/settings/settingsCatalog";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";

/**
 * What `ConditionSourceSelect` needs beyond the workflow's own presets: the
 * settings library with the built-ins on top (the presets it also lists), and
 * the action behind its **Manage presets…** entry, which opens the condition
 * presets card in Settings → Workflow → Definitions.
 */
export function useConditionPresetPicker(): {
  library: Record<string, ConditionPreset>;
  onManagePresets: () => void;
} {
  const libraryPresets = useSettingsStore(
    (s) => s.globalSettings.conditionPresets
  );
  const library = useMemo(
    () => settingsConditionLibrary(libraryPresets),
    [libraryPresets]
  );
  const onManagePresets = useCallback(
    () =>
      useUiStore
        .getState()
        .revealGlobalSetting(
          SETTINGS_CATALOG["landmark:definitions.conditionPresets"]
        ),
    []
  );
  return { library, onManagePresets };
}
