import { setPresetLibraryEntry } from "@utils/presetLibraryWrites";
import { useState } from "react";
import {
  PRESET_ROW_SOURCES,
  MESSAGE_TYPES,
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
  type SettingWriteScope,
} from "@root/types/DashboardConstants";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useSettingsStore } from "@store/settingsStore";
import type { PresetRow } from "@utils/presetRows";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { ManagerConfirmModal } from "./ManagerUi";
import { CustomSelect } from "./CustomSelect";

interface PresetIncludeCheckboxProps<T> {
  row: PresetRow<T>;
  /** Include the preset in (or remove it from) the workflow's `conditions`. */
  onToggleInclude: (include: boolean) => void;
  uses?: number;
  referenceNames?: readonly string[];
}

/**
 * The leading control of a built-in or library row in the workflow properties
 * panel's presets section: whether the preset is included in this workflow.
 */
export function PresetIncludeCheckbox<T>({
  row,
  onToggleInclude,
  uses = 0,
  referenceNames,
}: PresetIncludeCheckboxProps<T>) {
  const [confirming, setConfirming] = useState(false);
  // A workflow-only preset has nothing to include it from: it is removed with
  // Delete. The spacer keeps its name aligned with the checked rows.
  if (row.source === PRESET_ROW_SOURCES.WORKFLOW_ONLY) {
    return <span aria-hidden="true" className="w-4 h-4 shrink-0" />;
  }
  return (
    <>
      <input
        type="checkbox"
        aria-label={`Include ${row.name} in this workflow`}
        checked={row.included}
        onChange={(e) => {
          if (!e.target.checked && uses > 0) setConfirming(true);
          else onToggleInclude(e.target.checked);
        }}
        className="w-4 h-4 shrink-0 accent-focus-border cursor-pointer"
      />
      {confirming && (
        <ManagerConfirmModal
          title="Remove preset from workflow?"
          confirmLabel="Remove"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onToggleInclude(false);
          }}
        >
          {uses} {uses === 1 ? "reference uses" : "references use"} '{row.name}
          '.{" "}
          {referenceNames ? (
            <>
              Linked steps: {referenceNames.join(", ")}. Removing it detaches
              those steps.
            </>
          ) : (
            "Removing it leaves those references unresolved."
          )}
        </ManagerConfirmModal>
      )}
    </>
  );
}

export interface PresetLibraryDescriptor<T> {
  settingsPath: string;
  perScope: (
    settings: FullGlobalSettings
  ) =>
    | Partial<
        Record<SettingWriteScope, Readonly<Record<string, T>> | undefined>
      >
    | undefined;
  scopeAriaLabel: (name: string) => string;
}

interface PresetRowControlsProps<T> {
  row: PresetRow<T>;
  library: PresetLibraryDescriptor<T>;
  /** Replace the workflow's copy with the built-in or library entry. */
  onReset: () => void;
  unused?: boolean;
}

/**
 * The detail controls of a row in the workflow properties panel's presets
 * section, shown below the row's name: the "Differs from built-in/library"
 * badge with Reset, and the "Workflow only" label with Save to library.
 *
 * Save to library owns its own state. It requests a fresh global settings
 * payload and enables Save only once a new one arrives, so the scope selection reflects current settings.
 */
export function PresetRowControls<T>({
  row,
  onReset,
  library,
  unused,
}: PresetRowControlsProps<T>) {
  const vscode = useVsCodeApi();
  const fullGlobalSettings = useSettingsStore((s) => s.fullGlobalSettings);
  const globalSettingsReadOnly = useSettingsStore(
    (s) => s.globalSettingsReadOnly
  );
  const [saving, setSaving] = useState(false);
  const [settingsBeforeLoad, setSettingsBeforeLoad] =
    useState<typeof fullGlobalSettings>();
  const [scope, setScope] = useState<SettingWriteScope>(SETTING_SCOPES.USER);

  const { name } = row;
  const perScope = fullGlobalSettings && library.perScope(fullGlobalSettings);
  const canSave =
    !globalSettingsReadOnly &&
    !!perScope &&
    fullGlobalSettings !== settingsBeforeLoad;

  const save = () => {
    if (
      !canSave ||
      row.source !== PRESET_ROW_SOURCES.WORKFLOW_ONLY ||
      !row.included
    ) {
      return;
    }
    setPresetLibraryEntry(
      (path, value) =>
        vscode.postMessage({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          path,
          value,
          scope,
        }),
      library.settingsPath,
      name,
      row.preset
    );
    setSaving(false);
  };

  const startSaving = () => {
    setScope(SETTING_SCOPES.USER);
    setSettingsBeforeLoad(fullGlobalSettings);
    vscode.postMessage({ type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST });
    setSaving(true);
  };

  return (
    <>
      {unused && <span className="text-xxs text-description-fg">Unused</span>}
      {row.differs && row.sourcePreset && (
        <span className="rounded-sm bg-warning/15 px-1 text-xs text-warning">
          Differs from{" "}
          {row.source === PRESET_ROW_SOURCES.BUILT_IN ? "built-in" : "library"}{" "}
          <button type="button" className="underline" onClick={onReset}>
            Reset
          </button>
        </span>
      )}
      {row.source === PRESET_ROW_SOURCES.WORKFLOW_ONLY && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-description-fg">
          <span>Workflow only</span>
          {saving ? (
            <>
              <CustomSelect
                value={scope}
                onChange={(next) => setScope(next as SettingWriteScope)}
                options={[
                  SETTING_SCOPES.USER,
                  ...(fullGlobalSettings?.workspaceLayerSharedWithUser
                    ? []
                    : [SETTING_SCOPES.WORKSPACE]),
                ].map((value) => ({
                  value,
                  label: SETTING_WRITE_SCOPE_LABELS[value],
                }))}
                triggerAriaLabel={library.scopeAriaLabel(name)}
              />
              <button type="button" disabled={!canSave} onClick={save}>
                Save
              </button>
              <button type="button" onClick={() => setSaving(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="underline" onClick={startSaving}>
              Save to library
            </button>
          )}
        </div>
      )}
    </>
  );
}
