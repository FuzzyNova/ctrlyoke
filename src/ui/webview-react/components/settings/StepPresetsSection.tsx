import { BUILT_IN_STEP_PRESETS } from "@root/types/BuiltInStepPresets";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { SETTING_PATHS, SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { useSettingsStore } from "@store/settingsStore";
import { openPresetInEditor } from "@utils/presetEditor";
import {
  applyPresetLibraryChanges,
  applyScopedPresetEdit,
  otherPresetScope,
  type ScopedWriteSetting,
} from "@utils/presetLibraryWrites";
import {
  combinePresetLibraries,
  PresetDefaultCheckbox,
  PRESET_DEFAULT_LABEL,
  unreplacedBuiltInNames,
  usePresetDefaultSelection,
} from "../shared/PresetDefaultCheckbox";
import { Button } from "../shared/Button";
import { SettingSourceBadge } from "../shared/SettingSourceBadge";
import { ObjectSettingHeader } from "./defaults/ObjectSettingHeader";
import { newItemsGoToScope } from "./scopeWording";
import { StepPresetsEditor } from "../shared/StepPresetsEditor";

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

/**
 * Settings → Workflow → Definitions, Step presets card: the built-ins
 * (read-only, duplicable) and both scopes' libraries, every entry editable in
 * the scope that holds it and labelled with it. Every change is written one library entry at a time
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
  const { checked } = usePresetDefaultSelection(
    activeScope,
    SETTING_PATHS.DEFAULTS_STEP_PRESETS,
    settings.defaultStepPresetsByScope ?? {}
  );
  const writeDefaults = (names: string[]) =>
    onUpdate(SETTING_PATHS.DEFAULTS_STEP_PRESETS, names);
  const otherScope = otherPresetScope(activeScope);
  const otherLibrary = settings.stepPresetsByScope?.[otherScope] ?? {};
  const [containerRef, narrow] = useElementNarrow(560);
  // A library entry named like a built-in replaces it; the rest stay read-only.
  const byScope = settings.stepPresetsByScope ?? EMPTY_BY_SCOPE;
  const combined = combinePresetLibraries<StepPreset>(
    BUILT_IN_STEP_PRESETS,
    byScope,
    activeScope
  );
  const builtInNames = unreplacedBuiltInNames(BUILT_IN_STEP_PRESETS, byScope);
  const path = SETTING_PATHS.STEP_PRESETS;
  const withheldWorkspaceNames = useSettingsStore(
    (state) =>
      state.withheldWorkspaceSettings.find((item) => item.settingPath === path)
        ?.entryNames ?? EMPTY_WITHHELD_NAMES
  );
  const handleChange = (next: Record<string, StepPreset>) =>
    applyScopedPresetEdit({
      write: onUpdate,
      path,
      defaultsPath: SETTING_PATHS.DEFAULTS_STEP_PRESETS,
      activeScope,
      byScope,
      defaultsByScope: settings.defaultStepPresetsByScope ?? {},
      builtInNames,
      combined,
      next,
      withheldWorkspaceNames,
    });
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
        used. Built-in presets can be duplicated.{" "}
        {newItemsGoToScope(activeScope)} An existing entry is edited in the
        scope that holds it.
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
            // The step editor saves back to the scope that holds the entry.
            const holder = hasOwn(library, name) ? activeScope : otherScope;
            const preset = (hasOwn(library, name) ? library : otherLibrary)[
              name
            ];
            if (preset) openPresetInEditor(holder, name, preset);
          }}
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
              path={SETTING_PATHS.DEFAULTS_STEP_PRESETS}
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
