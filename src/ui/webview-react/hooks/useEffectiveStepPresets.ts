import { useMemo } from "react";
import {
  selectOwnStepPresets,
  selectStepPresetScope,
  useSettingsStore,
} from "@store/settingsStore";
import {
  listStepPresets,
  type StepPresetEntry,
} from "@root/types/StepPresetMaterializer";
import { BUILT_IN_STEP_PRESETS } from "@root/types/BuiltInStepPresets";

/**
 * The step presets the Add step menu offers for the workflow on screen, in
 * lookup order: the workflow's own map, the workspace library, the user
 * library, then the built-ins. The first catalog holding a name wins and the
 * others are hidden (never merged).
 *
 * "The workflow's own map" is the displayed target's: inside an inline
 * projection the store's workflow properties are the inline definition's, so
 * its map is the one used. The workspace library arrives already trusted-only
 * (an untrusted workspace's entries are withheld by the host).
 */
export function useEffectiveStepPresets(): StepPresetEntry[] {
  const workflow = useSettingsStore(selectOwnStepPresets);
  const workspace = useSettingsStore((s) =>
    selectStepPresetScope(s, "workspace")
  );
  const user = useSettingsStore((s) => selectStepPresetScope(s, "user"));
  return useMemo(
    () =>
      listStepPresets({
        workflow,
        workspace,
        user,
        builtIns: BUILT_IN_STEP_PRESETS,
      }),
    [workflow, workspace, user]
  );
}
