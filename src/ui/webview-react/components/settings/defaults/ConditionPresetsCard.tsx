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
  usePresetDefaultSelection,
} from "../../shared/PresetDefaultCheckbox";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  BUILT_IN_CONDITION_PRESETS,
  getReservedConditionPresetNames,
} from "@root/types/BuiltInConditionPresets";
import { SETTING_PATHS, SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingResetButton } from "../../shared";
import { ConditionPresetsEditor } from "../../shared/ConditionPresetsEditor";
import { Button } from "../../shared/Button";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { useSettingsStore } from "@store/settingsStore";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { hasSettingSourceBadge } from "../../shared/SettingResetButton";
import { ObjectSettingHeader } from "./ObjectSettingHeader";
import { newItemsGoToScope } from "../scopeWording";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: ScopedWriteSetting;
  onReset: (path: string) => void;
}

/** Width below which the presets card keeps the single-column accordion. */
const PRESETS_WIDE_THRESHOLD_PX = 560;
const BUILT_IN_NAMES = getReservedConditionPresetNames();
const BUILT_IN_PRESETS = BUILT_IN_CONDITION_PRESETS as Readonly<
  Record<string, ConditionPreset>
>;

const EMPTY_BY_SCOPE = {
  [SETTING_SCOPES.USER]: {},
  [SETTING_SCOPES.WORKSPACE]: {},
};
const EMPTY_WITHHELD_NAMES: readonly string[] = [];

function hasOwn(map: object, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, name);
}

export function ConditionPresetsCard({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const library = settings.conditionPresetsByScope?.[activeScope] ?? {};
  const otherScope = otherPresetScope(activeScope);
  const { checked } = usePresetDefaultSelection(
    activeScope,
    SETTING_PATHS.DEFAULTS_CONDITIONS,
    settings.defaultConditionsByScope ?? {}
  );
  const [containerRef, narrow] = useElementNarrow(PRESETS_WIDE_THRESHOLD_PX);
  // Built-ins are listed first and win over a hand-edited library entry of the
  // same name (decision 7); the schema reserves their names.
  const combined = combinePresetLibraries<ConditionPreset>(
    BUILT_IN_PRESETS,
    settings.conditionPresetsByScope ?? EMPTY_BY_SCOPE,
    activeScope,
    BUILT_IN_NAMES
  );
  const withheldWorkspaceNames = useSettingsStore(
    (state) =>
      state.withheldWorkspaceSettings.find(
        (item) => item.settingPath === SETTING_PATHS.CONDITION_PRESETS
      )?.entryNames ?? EMPTY_WITHHELD_NAMES
  );
  const unknownNames = checked.filter((name) => !hasOwn(combined, name));

  function writeDefaults(names: string[]) {
    onUpdate(SETTING_PATHS.DEFAULTS_CONDITIONS, names);
  }

  function handleChange(next: Record<string, ConditionPreset>) {
    applyScopedPresetEdit({
      write: onUpdate,
      path: SETTING_PATHS.CONDITION_PRESETS,
      defaultsPath: SETTING_PATHS.DEFAULTS_CONDITIONS,
      activeScope,
      byScope: settings.conditionPresetsByScope ?? EMPTY_BY_SCOPE,
      defaultsByScope: settings.defaultConditionsByScope ?? {},
      builtInNames: BUILT_IN_NAMES,
      combined,
      next,
      withheldWorkspaceNames,
    });
  }

  return (
    <div
      className="border border-panel-border rounded-sm p-3 group"
      data-settings-search-id="landmark:definitions.conditionPresets"
    >
      <div
        className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
        title="Reusable condition presets for workflows."
      >
        <ObjectSettingHeader
          path={SETTING_PATHS.CONDITION_PRESETS}
          label="Condition Presets"
          showSourceBadge={false}
          sources={sources}
          activeScope={activeScope}
          onReset={() =>
            applyPresetLibraryChanges(
              onUpdate,
              SETTING_PATHS.CONDITION_PRESETS,
              library,
              {}
            )
          }
        />
      </div>
      <p className="text-xs text-description-fg mb-2">
        Named gates a workflow can attach to its steps. Check a preset to copy
        it into every new workflow; existing workflows are not changed. Built-in
        presets can&apos;t be edited, but you can duplicate one.{" "}
        {newItemsGoToScope(activeScope)} An existing preset is edited where it
        is stored.
      </p>
      <div
        className="flex items-center gap-1.5 text-xs text-description-fg mb-2"
        data-settings-search-id="landmark:definitions.defaultConditionPresets"
      >
        <span>{PRESET_DEFAULT_LABEL}</span>
        {hasSettingSourceBadge(sources[SETTING_PATHS.DEFAULTS_CONDITIONS]) && (
          <SettingSourceBadge
            source={sources[SETTING_PATHS.DEFAULTS_CONDITIONS]}
          />
        )}
        <SettingResetButton
          label="Default Condition Presets"
          path={SETTING_PATHS.DEFAULTS_CONDITIONS}
          source={sources[SETTING_PATHS.DEFAULTS_CONDITIONS]}
          activeScope={activeScope}
          onReset={onReset}
        />
      </div>
      {unknownNames.length > 0 && (
        <ul
          className="mb-2 flex flex-col gap-1"
          data-testid="condition-presets-unknown"
        >
          {unknownNames.map((name) => (
            <li
              key={name}
              className="flex items-center gap-2 rounded-sm border border-border px-2 py-1 text-xs text-warning-fg"
            >
              <span className="min-w-0 flex-1">
                Unknown preset &apos;{name}&apos; is ignored
              </span>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Remove unknown preset ${name}`}
                onClick={() => writeDefaults(checked.filter((n) => n !== name))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div ref={containerRef}>
        <ConditionPresetsEditor
          idPrefix="global-condition-presets"
          value={combined}
          onChange={handleChange}
          readOnly={BUILT_IN_NAMES}
          narrow={narrow}
          deletableNames={Object.keys(combined).filter(
            (name) => !BUILT_IN_NAMES.includes(name)
          )}
          renderLeading={(name) => (
            <PresetDefaultCheckbox
              name={name}
              checked={checked}
              onChange={writeDefaults}
              path={SETTING_PATHS.DEFAULTS_CONDITIONS}
            />
          )}
          renderDetails={(name) =>
            !BUILT_IN_NAMES.includes(name) && (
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
