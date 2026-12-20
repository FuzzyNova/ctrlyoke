import React from "react";
import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { presetAllowsUseSite } from "@root/types/ConditionPresetResolver";
import {
  NONE_OPTION,
  PROPERTY_EDITOR_MODES,
  type ConditionUseSite,
} from "@root/types/DashboardConstants";
import {
  CONDITION_SELECTION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import {
  CONDITION_SOURCE_KINDS,
  CONDITION_SOURCE_MIXED_VALUE,
  conditionPresetPickerDetail,
  conditionSourceFromValue,
  conditionSourceToValue,
  referenceWarning,
  type ConditionPresets,
  type ConditionSource,
} from "@utils/conditionPresetUi";
import { USE_SITE_LABELS } from "@root/types/ConditionPresetResolver";
import { MANAGE_PRESETS_LABEL } from "@utils/addStepMenu";
import { noPresetsOption } from "@utils/presetSourceValue";
import {
  presetPickerDescription,
  presetPickerEntries,
  resolvablePresets,
  type PresetPickerEntry,
} from "@utils/presetPickerOptions";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { CustomSelect, type SelectOption } from "./CustomSelect";

/** Value of the action entry that opens the library; never reported as a source. */
const MANAGE_PRESETS_VALUE = "manage-presets";

export interface ConditionSourceSelectProps {
  id: string;
  /** Schema path of the field this picks a source for (`endCondition`, ...). */
  schemaPath: string;
  triggerAriaLabel: string;
  /** Where the preset would be used; decides which presets fit. */
  site: ConditionUseSite;
  /** The workflow's `conditions` map. */
  conditions: ConditionPresets | undefined;
  /**
   * The settings library with the built-ins on top
   * (`settingsConditionLibrary`). Its presets the workflow doesn't define are
   * listed after the workflow's own, with their source as secondary text.
   * Absent lists the workflow's presets only.
   */
  library?: ConditionPresets;
  /**
   * A step context: a reference the workflow lacks resolves against `library`
   * too, because saving the step copies that preset in. Absent (the workflow
   * level, which copies at pick) warns for a reference the workflow lacks.
   */
  libraryResolves?: boolean;
  /**
   * Opens the condition preset library. Present adds a **Manage presets…**
   * entry while no preset fits the field.
   */
  onManagePresets?: () => void;
  value: ConditionSource;
  onChange: (source: ConditionSource) => void;
  /** Present means the Inherit entry exists, with this label. */
  inheritLabel?: string;
  /** Whether the None entry exists. Defaults to true. */
  allowNone?: boolean;
  /** Whether the Custom entry exists. Defaults to true. */
  allowCustom?: boolean;
  /** Label of the Custom entry. Defaults to the schema's "Custom". */
  customLabel?: string;
  disabled?: boolean;
  triggerTitle?: string;
}

/**
 * Picks where a condition comes from: inherit, none, a preset that fits the
 * field (the workflow's own, then the library's), or a custom script. Choosing
 * a preset reports a `preset` source for the caller to write as a `{ use }`
 * reference; copying a library preset into the workflow is the caller's.
 *
 * A reference whose preset is missing or doesn't fit stays selectable under
 * its own name and carries the shared dropdown warning instead of being
 * silently replaced.
 */
export const ConditionSourceSelect: React.FC<ConditionSourceSelectProps> = ({
  id,
  schemaPath,
  triggerAriaLabel,
  site,
  conditions,
  library,
  libraryResolves = false,
  onManagePresets,
  value,
  onChange,
  inheritLabel,
  allowNone = true,
  allowCustom = true,
  customLabel,
  disabled,
  triggerTitle,
}) => {
  const fitting = presetPickerEntries(
    conditions,
    library,
    BUILT_IN_CONDITION_PRESETS,
    (preset) => presetAllowsUseSite(preset.usedAs, site)
  );
  const warning =
    value.kind === CONDITION_SOURCE_KINDS.PRESET
      ? referenceWarning(
          { use: value.name },
          libraryResolves ? resolvablePresets(conditions, library) : conditions,
          site,
          fitting.some((entry) => entry.name === value.name)
        )
      : undefined;

  const meta = Object.fromEntries(
    toSelectOptions(CONDITION_SELECTION_OPTIONS_META, schemaPath).map((o) => [
      o.value,
      o,
    ])
  );
  const options: SelectOption[] = [];
  if (value.kind === CONDITION_SOURCE_KINDS.MIXED) {
    options.push({ value: CONDITION_SOURCE_MIXED_VALUE, label: "(mixed)" });
  }
  if (inheritLabel !== undefined) {
    options.push({
      ...meta[PROPERTY_EDITOR_MODES.INHERIT],
      label: inheritLabel,
    });
  }
  if (allowNone) {
    options.push({
      ...meta[NONE_OPTION],
      pseudo: { writes: `${schemaPath}: null` },
    });
  }
  pushPresetOptions(options, fitting, schemaPath);
  if (fitting.length === 0) {
    options.push(
      noPresetsOption(
        `No condition preset can be used as ${USE_SITE_LABELS[site]}`
      )
    );
    if (onManagePresets) {
      options.push({
        value: MANAGE_PRESETS_VALUE,
        label: MANAGE_PRESETS_LABEL,
      });
    }
  }
  if (allowCustom || value.kind === CONDITION_SOURCE_KINDS.CUSTOM) {
    options.push({
      ...meta[PROPERTY_EDITOR_MODES.CUSTOM],
      disabled: !allowCustom,
      ...(customLabel === undefined ? {} : { label: customLabel }),
      pseudo: { writes: `${schemaPath}: { script: "<value>" }` },
    });
  }
  // Keep a dangling or non-fitting reference visible under its own name.
  if (
    value.kind === CONDITION_SOURCE_KINDS.PRESET &&
    !fitting.some((entry) => entry.name === value.name)
  ) {
    options.push({
      value: conditionSourceToValue(value),
      label: value.name,
      schemaPath,
      pseudo: { writes: `${schemaPath}: { use: "${value.name}" }` },
    });
  }

  return (
    <CustomSelect
      id={id}
      schemaPath={schemaPath}
      triggerAriaLabel={triggerAriaLabel}
      value={conditionSourceToValue(value)}
      onChange={(next) => {
        if (next === MANAGE_PRESETS_VALUE) onManagePresets?.();
        else onChange(conditionSourceFromValue(next));
      }}
      options={options}
      disabled={disabled}
      triggerTitle={triggerTitle}
      warning={warning}
      warningId={warning ? `${id}-warning` : undefined}
    />
  );
};

function pushPresetOptions(
  options: SelectOption[],
  fitting: PresetPickerEntry<ConditionPreset>[],
  schemaPath: string
): void {
  for (const { name, preset, source } of fitting) {
    options.push({
      value: conditionSourceToValue({
        kind: CONDITION_SOURCE_KINDS.PRESET,
        name,
      }),
      label: name,
      description: presetPickerDescription(
        source,
        conditionPresetPickerDetail(preset)
      ),
      schemaPath,
      pseudo: { writes: `${schemaPath}: { use: "${name}" }` },
    });
  }
}
