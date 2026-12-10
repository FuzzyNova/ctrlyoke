import {
  applyPresetLibraryChanges,
  applyScopedPresetEdit,
  otherPresetScope,
  type ScopedWriteSetting,
} from "@utils/presetLibraryWrites";
import { BUILT_IN_WORKTREE_PRESETS } from "@root/types/BuiltInWorktreePresets";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import { SETTING_PATHS, SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { useSettingsStore } from "@store/settingsStore";
import { Button } from "../../shared/Button";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { ObjectSettingHeader } from "./ObjectSettingHeader";
import { newItemsGoToScope } from "../scopeWording";
import { WorktreePresetsEditor } from "../../shared/WorktreePresetsEditor";
import {
  combinePresetLibraries,
  PresetDefaultCheckbox,
  PRESET_DEFAULT_LABEL,
  unreplacedBuiltInNames,
  usePresetDefaultSelection,
} from "../../shared/PresetDefaultCheckbox";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: ScopedWriteSetting;
  onReset: (path: string) => void;
}
const EMPTY_BY_SCOPE = {
  [SETTING_SCOPES.USER]: {},
  [SETTING_SCOPES.WORKSPACE]: {},
};
const EMPTY_WITHHELD_NAMES: readonly string[] = [];
const hasOwn = (map: object, name: string) =>
  Object.prototype.hasOwnProperty.call(map, name);

export function WorktreePresetsCard({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const library = settings.worktreePresetsByScope?.[activeScope] ?? {};
  const otherScope = otherPresetScope(activeScope);
  const { checked } = usePresetDefaultSelection(
    activeScope,
    SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
    settings.defaultWorktreePresetsByScope ?? {}
  );
  const [containerRef, narrow] = useElementNarrow(560);
  // A library entry named like a built-in replaces it; the rest stay read-only.
  const byScope = settings.worktreePresetsByScope ?? EMPTY_BY_SCOPE;
  const combined: WorktreePresets = combinePresetLibraries(
    BUILT_IN_WORKTREE_PRESETS,
    byScope,
    activeScope
  );
  const builtInNames = unreplacedBuiltInNames(
    BUILT_IN_WORKTREE_PRESETS,
    byScope
  );
  const withheldWorkspaceNames = useSettingsStore(
    (state) =>
      state.withheldWorkspaceSettings.find(
        (item) => item.settingPath === SETTING_PATHS.WORKTREE_PRESETS
      )?.entryNames ?? EMPTY_WITHHELD_NAMES
  );
  const writeDefaults = (names: string[]) =>
    onUpdate(SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS, names);
  const handleChange = (next: WorktreePresets) =>
    applyScopedPresetEdit({
      write: onUpdate,
      path: SETTING_PATHS.WORKTREE_PRESETS,
      defaultsPath: SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
      activeScope,
      byScope,
      defaultsByScope: settings.defaultWorktreePresetsByScope ?? {},
      builtInNames,
      combined,
      next,
      withheldWorkspaceNames,
    });
  const header = (path: string, label: string) => (
    <ObjectSettingHeader
      path={path}
      label={label}
      showSourceBadge={path !== SETTING_PATHS.WORKTREE_PRESETS}
      sources={sources}
      activeScope={activeScope}
      onReset={
        path === SETTING_PATHS.WORKTREE_PRESETS
          ? () => applyPresetLibraryChanges(onUpdate, path, library, {})
          : onReset
      }
    />
  );
  return (
    <div
      className="border border-panel-border rounded-sm p-3 group"
      data-settings-search-id="landmark:definitions.worktreePresets"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1">
        {header(SETTING_PATHS.WORKTREE_PRESETS, "Worktree presets")}
      </div>
      <p className="text-xs text-description-fg mb-2">
        Checked presets are added to each new workflow you create, so its steps
        can use them. Existing workflows aren&apos;t changed. Built-in presets
        can be duplicated. {newItemsGoToScope(activeScope)} An existing preset
        is edited where it is stored.
      </p>
      <div
        className="text-xs text-description-fg mb-2"
        data-settings-search-id="landmark:definitions.defaultWorktreePresets"
      >
        {header(SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS, PRESET_DEFAULT_LABEL)}
      </div>
      {checked
        .filter((name) => !hasOwn(combined, name))
        .map((name) => (
          <div
            key={name}
            className="flex items-center gap-2 text-xs text-warning-fg"
          >
            <span className="flex-1">Unknown preset '{name}' is ignored</span>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Remove unknown preset ${name}`}
              onClick={() => writeDefaults(checked.filter((n) => n !== name))}
            >
              Remove
            </Button>
          </div>
        ))}
      <div ref={containerRef}>
        <WorktreePresetsEditor
          idPrefix="global-worktree-presets"
          presets={combined}
          onChange={handleChange}
          narrow={narrow}
          deletableNames={Object.keys(combined).filter(
            (name) => !builtInNames.includes(name)
          )}
          readOnly={builtInNames}
          renderLeading={(name) => (
            <PresetDefaultCheckbox
              name={name}
              checked={checked}
              onChange={writeDefaults}
              path={SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS}
            />
          )}
          renderDetails={(name) =>
            !builtInNames.includes(name) && (
              <SettingSourceBadge
                source={hasOwn(library, name) ? activeScope : otherScope}
              />
            )
          }
        />
      </div>
    </div>
  );
}
