import {
  BUILT_IN_STEP_PRESETS,
  getReservedStepPresetNames,
} from "@root/types/BuiltInStepPresets";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  SETTING_PATHS,
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
} from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { openPresetInEditor } from "@utils/presetEditor";
import {
  applyPresetLibraryChanges,
  deleteOtherScopeOnlyEntries,
  type ScopedWriteSetting,
} from "@utils/presetLibraryWrites";
import {
  combinePresetLibraries,
  PresetDefaultCheckbox,
  PRESET_DEFAULT_LABEL,
  scopedPresetLibraryAfterEdit,
} from "../shared/PresetDefaultCheckbox";
import { Button } from "../shared/Button";
import { SettingSourceBadge } from "../shared/SettingSourceBadge";
import { ObjectSettingHeader } from "./defaults/ObjectSettingHeader";
import { StepPresetsEditor } from "../shared/StepPresetsEditor";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: ScopedWriteSetting;
  onReset: (path: string) => void;
}

const builtInNames = getReservedStepPresetNames();
const hasOwn = (map: object, name: string) =>
  Object.prototype.hasOwnProperty.call(map, name);

/**
 * Settings → Workflow → Definitions, Step presets card: the built-ins
 * (read-only, duplicable), the active scope's library (editable) and the
 * other scope's entries (read-only, labelled). Every change is written one library entry at a time
 * (`stepPresets.<name>`), never as the whole map. **Edit step** opens an
 * editable preset's step in the step editor, which saves it back.
 */
export function StepPresetsSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const library = settings.stepPresetsByScope?.[activeScope] ?? {};
  const checked = settings.defaultStepPresetsByScope?.[activeScope] ?? [];
  const writeDefaults = (names: string[]) =>
    onUpdate(SETTING_PATHS.DEFAULTS_STEP_PRESETS, names);
  const otherScope =
    activeScope === SETTING_SCOPES.USER
      ? SETTING_SCOPES.WORKSPACE
      : SETTING_SCOPES.USER;
  const otherLibrary = settings.stepPresetsByScope?.[otherScope] ?? {};
  const [containerRef, narrow] = useElementNarrow(560);
  const combined = combinePresetLibraries<StepPreset>(
    BUILT_IN_STEP_PRESETS,
    settings.stepPresetsByScope ?? {
      [SETTING_SCOPES.USER]: {},
      [SETTING_SCOPES.WORKSPACE]: {},
    },
    activeScope,
    builtInNames
  );
  const path = SETTING_PATHS.STEP_PRESETS;
  const handleChange = (next: Record<string, StepPreset>) => {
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
    applyPresetLibraryChanges(onUpdate, path, library, nextLibrary);
    deleteOtherScopeOnlyEntries(
      onUpdate,
      path,
      otherScope,
      library,
      otherLibrary,
      next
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
  return (
    <div
      className="space-y-3 border border-panel-border rounded-sm p-3 group"
      data-settings-search-id="landmark:definitions.stepPresets"
      data-testid="step-presets-section"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase text-description-fg">
        <ObjectSettingHeader
          path={path}
          label="Step presets"
          showSourceBadge={false}
          sources={sources}
          activeScope={activeScope}
          onReset={() => applyPresetLibraryChanges(onUpdate, path, library, {})}
        />
      </div>
      <p className="text-xs text-description-fg">
        Saved steps you can add from the Add step menu, or that an orchestrator
        agent can queue by name. A preset is copied into a workflow when it is
        used. Built-in presets can be duplicated. Entries are saved to{" "}
        {SETTING_WRITE_SCOPE_LABELS[activeScope]} settings.
      </p>
      <div
        data-settings-search-id="landmark:definitions.defaultStepPresets"
        className="text-xs text-description-fg"
      >
        <ObjectSettingHeader
          path={SETTING_PATHS.DEFAULTS_STEP_PRESETS}
          label={PRESET_DEFAULT_LABEL}
          sources={sources}
          activeScope={activeScope}
          onReset={onReset}
        />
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
              onClick={() =>
                writeDefaults(checked.filter((item) => item !== name))
              }
            >
              Remove
            </Button>
          </div>
        ))}
      <div ref={containerRef}>
        <StepPresetsEditor
          idPrefix="global-step-presets"
          presets={combined}
          onChange={handleChange}
          onEditStep={(name) => {
            const preset = hasOwn(library, name) ? library[name] : undefined;
            if (preset) openPresetInEditor(activeScope, name, preset);
          }}
          narrow={narrow}
          deletableNames={Object.keys(combined).filter(
            (name) => !builtInNames.includes(name)
          )}
          readOnly={[
            ...builtInNames,
            ...Object.keys(otherLibrary).filter(
              (name) => !hasOwn(library, name)
            ),
          ]}
          renderLeading={(name) => (
            <PresetDefaultCheckbox
              name={name}
              checked={checked}
              onChange={writeDefaults}
            />
          )}
          renderDetails={(name) =>
            builtInNames.includes(name) ? (
              <span className="text-xs text-description-fg">Built-in</span>
            ) : (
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
