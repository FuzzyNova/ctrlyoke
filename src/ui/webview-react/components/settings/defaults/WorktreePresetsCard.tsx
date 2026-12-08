import {
  applyPresetLibraryChanges,
  applyScopedPresetEdit,
  otherPresetScope,
  type ScopedWriteSetting,
} from "@utils/presetLibraryWrites";
import {
  BUILT_IN_WORKTREE_PRESETS,
  getReservedWorktreePresetNames,
} from "@root/types/BuiltInWorktreePresets";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import {
  SETTING_PATHS,
  SETTING_SCOPES,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { Button } from "../../shared/Button";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { ObjectSettingHeader } from "./ObjectSettingHeader";
import { newItemsGoToScope } from "../scopeWording";
import { WorktreePresetsEditor } from "../../shared/WorktreePresetsEditor";
import {
  combinePresetLibraries,
  PresetDefaultCheckbox,
  PRESET_DEFAULT_LABEL,
} from "../../shared/PresetDefaultCheckbox";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: ScopedWriteSetting;
  onReset: (path: string) => void;
}
const builtInNames = getReservedWorktreePresetNames();
const EMPTY_BY_SCOPE = {
  [SETTING_SCOPES.USER]: {},
  [SETTING_SCOPES.WORKSPACE]: {},
};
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
  const checked = settings.defaultWorktreePresetsByScope?.[activeScope] ?? [];
  const [containerRef, narrow] = useElementNarrow(560);
  const combined: WorktreePresets = combinePresetLibraries(
    BUILT_IN_WORKTREE_PRESETS,
    settings.worktreePresetsByScope ?? EMPTY_BY_SCOPE,
    activeScope,
    builtInNames
  );
  const writeDefaults = (names: string[]) =>
    onUpdate(SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS, names);
  const handleChange = (next: WorktreePresets) =>
    applyScopedPresetEdit({
      write: onUpdate,
      path: SETTING_PATHS.WORKTREE_PRESETS,
      defaultsPath: SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
      activeScope,
      byScope: settings.worktreePresetsByScope ?? EMPTY_BY_SCOPE,
      defaultsByScope: settings.defaultWorktreePresetsByScope ?? {},
      builtInNames,
      combined,
      next,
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
        Check a preset to copy it into every new workflow. Built-in presets can
        be duplicated. {newItemsGoToScope(activeScope)} An existing preset is
        edited where it is stored.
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
          renderLeading={(name, preset) => (
            <PresetDefaultCheckbox
              name={name}
              checked={checked}
              onChange={writeDefaults}
              description={
                preset.mode === WORKTREE_MODES.NAMED
                  ? "Every new workflow gets this worktree. Lanes from two workflows can't run in it at the same time."
                  : undefined
              }
            />
          )}
          renderDetails={(name, preset) => (
            <>
              {preset.mode === WORKTREE_MODES.NAMED && (
                <span className="text-xs text-description-fg">
                  Every new workflow gets this worktree. Lanes from two
                  workflows can't run in it at the same time.
                </span>
              )}
              {!builtInNames.includes(name) && (
                <SettingSourceBadge
                  source={hasOwn(library, name) ? activeScope : otherScope}
                />
              )}
            </>
          )}
        />
      </div>
    </div>
  );
}
