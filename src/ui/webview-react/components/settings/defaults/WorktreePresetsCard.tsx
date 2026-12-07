import { applyPresetLibraryChanges } from "@utils/presetLibraryWrites";
import {
  BUILT_IN_WORKTREE_PRESETS,
  getReservedWorktreePresetNames,
} from "@root/types/BuiltInWorktreePresets";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import {
  SETTING_PATHS,
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { Button } from "../../shared/Button";
import {
  SettingResetButton,
  hasSettingSourceBadge,
} from "../../shared/SettingResetButton";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { WorktreePresetsEditor } from "../../shared/WorktreePresetsEditor";
import {
  PresetDefaultCheckbox,
  scopedPresetLibraryAfterEdit,
} from "../../shared/PresetDefaultCheckbox";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}
const builtInNames = getReservedWorktreePresetNames();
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
  const otherScope =
    activeScope === SETTING_SCOPES.USER
      ? SETTING_SCOPES.WORKSPACE
      : SETTING_SCOPES.USER;
  const otherLibrary = settings.worktreePresetsByScope?.[otherScope] ?? {};
  const checked = settings.defaultWorktreePresetsByScope?.[activeScope] ?? [];
  const [containerRef, narrow] = useElementNarrow(560);
  const withoutBuiltIns = (map: WorktreePresets) =>
    Object.fromEntries(
      Object.entries(map).filter(([name]) => !builtInNames.includes(name))
    );
  const combined: WorktreePresets = {
    ...BUILT_IN_WORKTREE_PRESETS,
    ...withoutBuiltIns(otherLibrary),
    ...withoutBuiltIns(library),
  };
  const writeDefaults = (names: string[]) =>
    onUpdate(SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS, names);
  const handleChange = (next: WorktreePresets) => {
    const nextLibrary = scopedPresetLibraryAfterEdit(
      next,
      library,
      otherLibrary,
      builtInNames
    );
    const removed = Object.keys(library).filter(
      (name) => !hasOwn(nextLibrary, name)
    );
    const added = Object.keys(nextLibrary).filter(
      (name) => !hasOwn(library, name)
    );
    applyPresetLibraryChanges(
      onUpdate,
      SETTING_PATHS.WORKTREE_PRESETS,
      library,
      nextLibrary
    );
    if (
      removed.length === 1 &&
      added.length === 1 &&
      checked.includes(removed[0])
    ) {
      writeDefaults([
        ...new Set(
          checked.map((name) => (name === removed[0] ? added[0] : name))
        ),
      ]);
    }
  };
  const header = (path: string, label: string) => (
    <div className="flex items-center gap-1.5">
      <span>{label}</span>
      {hasSettingSourceBadge(sources[path]) && (
        <SettingSourceBadge source={sources[path]} />
      )}
      <SettingResetButton
        label={label}
        path={path}
        source={sources[path]}
        activeScope={activeScope}
        onReset={
          path === SETTING_PATHS.WORKTREE_PRESETS
            ? () => applyPresetLibraryChanges(onUpdate, path, library, {})
            : onReset
        }
      />
    </div>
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
        be duplicated.
      </p>
      <div
        className="text-xs text-description-fg mb-2"
        data-settings-search-id="landmark:definitions.defaultWorktreePresets"
      >
        {header(
          SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
          "Default for new workflows"
        )}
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
          readOnly={[
            ...builtInNames,
            ...Object.keys(otherLibrary).filter(
              (name) => !hasOwn(library, name)
            ),
          ]}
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
              {hasOwn(otherLibrary, name) &&
                !hasOwn(library, name) &&
                !builtInNames.includes(name) && (
                  <span className="text-xs text-description-fg">
                    {SETTING_WRITE_SCOPE_LABELS[otherScope]}
                  </span>
                )}
            </>
          )}
        />
      </div>
    </div>
  );
}
