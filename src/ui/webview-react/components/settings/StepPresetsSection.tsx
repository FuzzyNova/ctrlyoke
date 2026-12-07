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
import { applyPresetLibraryChanges } from "@utils/presetLibraryWrites";
import {
  SettingResetButton,
  hasSettingSourceBadge,
} from "../shared/SettingResetButton";
import { SettingSourceBadge } from "../shared/SettingSourceBadge";
import { scopedPresetLibraryAfterEdit } from "../shared/PresetDefaultCheckbox";
import { StepPresetsEditor } from "../shared/StepPresetsEditor";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

const builtInNames = getReservedStepPresetNames();
const hasOwn = (map: object, name: string) =>
  Object.prototype.hasOwnProperty.call(map, name);
const withoutBuiltIns = (map: Record<string, StepPreset>) =>
  Object.fromEntries(
    Object.entries(map).filter(([name]) => !builtInNames.includes(name))
  );

/**
 * Settings → Workflow → Definitions, Step presets card: the built-ins
 * (read-only, duplicable), the active scope's library (editable) and the
 * other scope's entries (read-only, labelled). Every change is written one library entry at a time
 * (`stepPresets.<name>`), never as the whole map. **Edit step** opens an
 * editable preset's step in the step editor, which saves it back.
 */
export function StepPresetsSection({ settings, activeScope, onUpdate }: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const library = settings.stepPresetsByScope?.[activeScope] ?? {};
  const otherScope =
    activeScope === SETTING_SCOPES.USER
      ? SETTING_SCOPES.WORKSPACE
      : SETTING_SCOPES.USER;
  const otherLibrary = settings.stepPresetsByScope?.[otherScope] ?? {};
  const [containerRef, narrow] = useElementNarrow(560);
  const combined: Record<string, StepPreset> = {
    ...BUILT_IN_STEP_PRESETS,
    ...withoutBuiltIns(otherLibrary),
    ...withoutBuiltIns(library),
  };
  const path = SETTING_PATHS.STEP_PRESETS;
  const source = sources[path];
  const handleChange = (next: Record<string, StepPreset>) =>
    applyPresetLibraryChanges(
      onUpdate,
      path,
      library,
      scopedPresetLibraryAfterEdit(next, library, otherLibrary, builtInNames)
    );
  return (
    <div
      className="space-y-3"
      data-settings-search-id="landmark:definitions.stepPresets"
      data-testid="step-presets-section"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase text-description-fg">
        <span>Step presets</span>
        {hasSettingSourceBadge(source) && (
          <SettingSourceBadge source={source} />
        )}
        <SettingResetButton
          label="Step presets"
          path={path}
          source={source}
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
          readOnly={[
            ...builtInNames,
            ...Object.keys(otherLibrary).filter(
              (name) => !hasOwn(library, name)
            ),
          ]}
          renderDetails={(name) =>
            hasOwn(otherLibrary, name) &&
            !hasOwn(library, name) &&
            !builtInNames.includes(name) ? (
              <span className="text-xs text-description-fg">
                {SETTING_WRITE_SCOPE_LABELS[otherScope]}
              </span>
            ) : builtInNames.includes(name) ? (
              <span className="text-xs text-description-fg">Built-in</span>
            ) : null
          }
        />
      </div>
    </div>
  );
}
