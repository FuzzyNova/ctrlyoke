import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import {
  AUTO_DETECT_HARNESS,
  HARNESS_DISPLAY_ORDER,
  HARNESS_INFO,
  INHERIT_DEFAULT_OPTION,
  pickFirstAvailableHarness,
  reasoningEffortSelectionFromValue,
  reasoningEffortValueFromSelection,
} from "@root/types/DashboardConstants";
import { reasoningEffortPickerOptions } from "@utils/reasoningEffortPicker";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  CustomSelect,
  HarnessDropdown,
  LocalAdditionalArgsEditor,
} from "@components/shared";
import { DROPDOWN_NAMESPACES } from "../../types/dropdownNamespaces";
import { LocalTextInput } from "../shared/LocalInputs";
import { SettingInputRow } from "../shared/SettingInputRow";
import { InheritedDim } from "../shared/InheritedDim";
import { SettingColorInput } from "../shared/SettingColorInput";
import { getHarnessStepColorPickerValue } from "@utils/stepColor";
import { settingsSearchSection } from "./settingsSearchAnchors";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

const EMPTY_HIDDEN_VALUES: string[] = [];

export function HarnessesSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const models = settings.settings.defaults.models;
  const additionalArgs = settings.settings.defaults.additionalArgs;
  const reasoningEfforts = settings.settings.defaults.reasoningEfforts ?? {};
  const harnessColors = settings.settings.ui.harnessColors;
  const sources = settings.sources as Record<string, SettingSource>;
  const getModelsForHarness = useSettingsStore((s) => s.getModelsForHarness);
  const harnessStatus = useSettingsStore((s) => s.harnessStatus);
  const detectedHarness = pickFirstAvailableHarness(
    (harnessId) => harnessStatus[harnessId]?.available === true
  );
  const hiddenDropdownOptions = useUiStore((s) => s.hiddenDropdownOptions);
  const hideHarness = useUiStore((s) => s.hideDropdownOption);
  const unhideHarness = useUiStore((s) => s.unhideDropdownOption);
  const rowProps = { sources, onReset, activeScope };
  const hiddenHarnesses =
    hiddenDropdownOptions[DROPDOWN_NAMESPACES.HARNESS] ?? EMPTY_HIDDEN_VALUES;
  return (
    <div className="space-y-4">
      <SettingInputRow
        settingKey="defaults.harness"
        id="harness-active"
        {...rowProps}
      >
        <InheritedDim>
          <HarnessDropdown
            id="harness-active"
            schemaPath="defaults.harness"
            value={settings.settings.defaults.harness || INHERIT_DEFAULT_OPTION}
            onChange={(value) =>
              onUpdate(
                "defaults.harness",
                value === INHERIT_DEFAULT_OPTION ? AUTO_DETECT_HARNESS : value
              )
            }
            showDefault={true}
            defaultLabel={
              detectedHarness
                ? `Auto-detect (${HARNESS_INFO[detectedHarness].name})`
                : "Auto-detect (first installed)"
            }
            showStatus={false}
            hiddenValues={hiddenHarnesses}
            onHideOption={(value) =>
              hideHarness(DROPDOWN_NAMESPACES.HARNESS, value)
            }
            onUnhideOption={(value) =>
              unhideHarness(DROPDOWN_NAMESPACES.HARNESS, value)
            }
            triggerAriaLabel="Choose active harness"
            triggerTitle="Choose the default active harness"
          />
        </InheritedDim>
      </SettingInputRow>
      <div
        className="space-y-4"
        {...settingsSearchSection("workflow.harness.modelDefaults")}
      >
        <div className="border-t border-panel-border pt-4">
          <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
            Model, Reasoning Effort & Extra Args Defaults
          </h3>
        </div>
        <p className="text-xs text-description-fg -mt-2">
          Configure the default model, reasoning effort and additional CLI args
          for each harness. These are used when no workflow-level override is
          set.
        </p>
        <div className="space-y-4">
          {HARNESS_DISPLAY_ORDER.map((harnessId) => {
            const info = HARNESS_INFO[harnessId as keyof typeof HARNESS_INFO];
            const currentModel =
              (models as Record<string, string | undefined>)[harnessId] ?? "";
            const discoveredModels = getModelsForHarness(harnessId);
            const currentEffort = reasoningEfforts[harnessId] ?? null;

            return (
              <div
                key={harnessId}
                className="border border-panel-border rounded-sm p-3 space-y-2"
              >
                <div className="text-sm font-medium text-foreground">
                  {info.name}
                </div>
                <SettingInputRow
                  settingKey={`defaults.models.${harnessId}`}
                  id={`model-${harnessId}`}
                  {...rowProps}
                >
                  {discoveredModels.length > 0 ? (
                    <CustomSelect
                      id={`model-${harnessId}`}
                      value={currentModel}
                      onChange={(v) =>
                        onUpdate(`defaults.models.${harnessId}`, v || undefined)
                      }
                      schemaPath={`defaults.models.${harnessId}`}
                      options={discoveredModels}
                    />
                  ) : (
                    <LocalTextInput
                      id={`model-${harnessId}`}
                      value={currentModel}
                      onCommit={(v) =>
                        onUpdate(`defaults.models.${harnessId}`, v || undefined)
                      }
                      placeholder="Enter model ID"
                      className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
                    />
                  )}
                </SettingInputRow>
                <SettingInputRow
                  settingKey={`defaults.reasoningEfforts.${harnessId}`}
                  id={`reasoning-effort-${harnessId}`}
                  {...rowProps}
                >
                  {/* A default always has a value: None is null, never Inherit.
                      Levels follow this harness's default model. */}
                  <CustomSelect
                    id={`reasoning-effort-${harnessId}`}
                    value={reasoningEffortSelectionFromValue(currentEffort)}
                    onChange={(v) =>
                      onUpdate(
                        `defaults.reasoningEfforts.${harnessId}`,
                        reasoningEffortValueFromSelection(v) ?? null
                      )
                    }
                    schemaPath={`defaults.reasoningEfforts.${harnessId}`}
                    options={reasoningEffortPickerOptions({
                      harness: harnessId,
                      model: currentModel || undefined,
                      models: discoveredModels,
                      inherited: undefined,
                      current: currentEffort,
                    })}
                  />
                </SettingInputRow>
                <SettingInputRow
                  settingKey={`defaults.additionalArgs.${harnessId}`}
                  id={`extra-args-${harnessId}`}
                  {...rowProps}
                >
                  <InheritedDim>
                    <LocalAdditionalArgsEditor
                      id={`extra-args-${harnessId}`}
                      harnessId={harnessId}
                      value={
                        (additionalArgs as Record<string, string | undefined>)[
                          harnessId
                        ] ?? ""
                      }
                      onCommit={(v) =>
                        onUpdate(
                          `defaults.additionalArgs.${harnessId}`,
                          v || undefined
                        )
                      }
                      className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
                    />
                  </InheritedDim>
                </SettingInputRow>
                <SettingInputRow
                  settingKey={`ui.harnessColors.byHarness.${harnessId}`}
                  id={`step-color-${harnessId}`}
                  {...rowProps}
                >
                  <SettingColorInput
                    id={`step-color-${harnessId}`}
                    value={
                      harnessColors.byHarness[harnessId] ??
                      getHarnessStepColorPickerValue(harnessId)
                    }
                    onCommit={(color) =>
                      onUpdate(`ui.harnessColors.byHarness.${harnessId}`, color)
                    }
                    title={`${info.name} color`}
                  />
                </SettingInputRow>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
