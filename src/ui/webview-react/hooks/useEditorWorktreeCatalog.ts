import { useMemo } from "react";
import type { WorktreePreset } from "@root/types/CtrlYokeTypes";
import { settingsWorktreeLibrary } from "@root/types/SettingsDefaultWorktree";
import { useSettingsStore } from "@store/settingsStore";
import { resolvablePresets } from "@utils/presetPickerOptions";

/**
 * The worktree presets an inline sub-workflow step's root `worktree: { use }`
 * resolves against while the step is being edited: the displayed workflow's
 * own `worktreePresets` (the containing definition), with the settings
 * library and built-ins under them. Saving the step copies a library one in,
 * so the editor treats it as resolved meanwhile. A file child never uses
 * this: it shows its own file's presets only.
 */
export function useEditorWorktreeCatalog(): Record<string, WorktreePreset> {
  const own = useSettingsStore((s) => s.workflowProperties.worktreePresets);
  const libraryPresets = useSettingsStore(
    (s) => s.globalSettings.worktreePresets
  );
  return useMemo(
    () => resolvablePresets(own, settingsWorktreeLibrary(libraryPresets)),
    [own, libraryPresets]
  );
}
