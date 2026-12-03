import React from "react";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useUiStore } from "@store/uiStore";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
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
  conditionSourceFromValue,
  conditionSourceToValue,
  fittingPresets,
  referenceWarning,
  type ConditionPresets,
  type ConditionSource,
} from "@utils/conditionPresetUi";
import { CustomSelect, type SelectOption } from "./CustomSelect";

export interface ConditionSourceSelectProps {
  id: string;
  /** Schema path of the field this picks a source for (`endCondition`, ...). */
  schemaPath: string;
  triggerAriaLabel: string;
  /** Where the preset would be used; decides which presets fit. */
  site: ConditionUseSite;
  /** The workflow's `conditions` map. */
  conditions: ConditionPresets | undefined;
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
 * Picks where a condition comes from: inherit, none, one of the workflow's
 * presets that fits the field, or a custom script. Choosing a preset reports a
 * `preset` source for the caller to write as a `{ use }` reference.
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
  value,
  onChange,
  inheritLabel,
  allowNone = true,
  allowCustom = true,
  customLabel,
  disabled,
  triggerTitle,
}) => {
  const isMobile = useIsMobile();
  const fitting = fittingPresets(conditions, site);
  const warning =
    value.kind === CONDITION_SOURCE_KINDS.PRESET
      ? referenceWarning({ use: value.name }, conditions, site)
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
    !fitting.some(([name]) => name === value.name)
  ) {
    options.push({
      value: conditionSourceToValue(value),
      label: value.name,
      schemaPath,
      pseudo: { writes: `${schemaPath}: { use: "${value.name}" }` },
    });
  }

  return (
    <>
      <CustomSelect
        id={id}
        schemaPath={schemaPath}
        triggerAriaLabel={triggerAriaLabel}
        value={conditionSourceToValue(value)}
        onChange={(next) => onChange(conditionSourceFromValue(next))}
        options={options}
        disabled={disabled}
        triggerTitle={triggerTitle}
        warning={warning}
        warningId={warning ? `${id}-warning` : undefined}
      />
      {fitting.length === 0 && (
        <button
          type="button"
          className="text-xxs text-link-fg underline"
          onClick={() =>
            useUiStore
              .getState()
              .revealConditionPresets(undefined, { mobile: isMobile })
          }
        >
          No presets for this field
        </button>
      )}
    </>
  );
};

function pushPresetOptions(
  options: SelectOption[],
  fitting: Array<[string, ConditionPreset]>,
  schemaPath: string
): void {
  for (const [name, preset] of fitting) {
    options.push({
      value: conditionSourceToValue({
        kind: CONDITION_SOURCE_KINDS.PRESET,
        name,
      }),
      label: name,
      description: preset.script,
      schemaPath,
      pseudo: { writes: `${schemaPath}: { use: "${name}" }` },
    });
  }
}
