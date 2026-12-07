import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  MESSAGE_TYPES,
  SETTING_PATHS,
  type SettingWriteScope,
} from "@root/types/DashboardConstants";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { setPresetLibraryEntry } from "@utils/presetLibraryWrites";

/**
 * Save one step preset to a library scope as the single entry
 * `stepPresets.<name>`, never the whole map, so entries an untrusted
 * workspace withholds from the dashboard survive.
 */
export function writeStepPresetLibraryEntry(
  scope: SettingWriteScope,
  name: string,
  preset: StepPreset
): void {
  setPresetLibraryEntry(
    (path, value) =>
      getVsCodeApi().postMessage({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path,
        value,
        scope,
      }),
    SETTING_PATHS.STEP_PRESETS,
    name,
    preset
  );
}
