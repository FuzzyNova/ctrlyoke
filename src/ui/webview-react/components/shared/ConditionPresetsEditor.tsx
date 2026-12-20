import React, { type ReactNode } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  CONDITION_PRESET_USED_AS,
  type ConditionPresetUsedAs,
} from "@root/types/DashboardConstants";
import {
  CONDITION_PRESET_EDITOR_VARIANTS,
  CONDITION_PRESET_USED_AS_CHIP_LABELS,
  CONDITION_PRESET_USED_AS_LABELS,
  blankPreset,
  changePresetUsedAs,
  normalizePresetForUsedAs,
  presetParamError,
} from "@utils/conditionPresetUi";
import { ChipListEditor } from "./ChipListEditor";
import { CustomSelect } from "./CustomSelect";
import { PresetCatalogEditor } from "./PresetCatalogEditor";
import {
  PresetDescriptionField,
  PresetDescriptionText,
} from "./PresetDescriptionControls";
import {
  HiddenFromAgentsChip,
  PresetMcpCheckbox,
  unusedHiddenPresetWarning,
} from "./PresetMcpControls";
import {
  ScriptConditionEditor,
  type ScriptConditionValue,
} from "./ScriptConditionEditor";
export interface ConditionPresetsEditorProps {
  /** The workflow's `conditions` map. */
  value: Record<string, ConditionPreset>;
  onChange: (next: Record<string, ConditionPreset>) => void;
  /**
   * References to each preset name, from `countPresetReferences`. A preset with
   * uses can't be renamed (references are never rewritten). Omit it to hide
   * the use-count chip (the settings library has no steps to count).
   */
  useCounts?: Readonly<Record<string, number>>;
  /**
   * Rows that can't be edited and offer Duplicate instead: `true` for every
   * row, or the names of some (built-ins).
   */
  readOnly?: boolean | readonly string[];
  /** The rows that offer Delete; see `PresetCatalogEditorProps`. */
  deletableNames?: readonly string[];
  /**
   * Slot before each row's name on its first line. Keep it to one small
   * control (an include checkbox): the first line also holds the name and the
   * row action, and anything wider squeezes the name.
   */
  renderLeading?: (name: string, preset: ConditionPreset) => ReactNode;
  /**
   * Slot after the used-as chip and use count, below the first line, where it
   * can wrap across the row's full width: labels and row actions such as
   * "Workflow only" with Save to library.
   */
  renderDetails?: (name: string, preset: ConditionPreset) => ReactNode;
  /**
   * Warn on an editable row that agents can't use (`mcp: false`) and nothing
   * refers to. Needs `useCounts`; the workflow panel sets it, the library
   * (which has no steps to count) doesn't.
   */
  warnUnusedHidden?: boolean;
  /** Opens this row, e.g. for "Edit preset". */
  expandedName?: string;
  /** Prefix for element ids; keep unique per mounted editor. */
  idPrefix?: string;
  /**
   * Single-column accordion (default). When false, the list sits beside the
   * editor of the selected row.
   */
  narrow?: boolean;
}

const USED_AS_OPTIONS = (
  Object.values(CONDITION_PRESET_USED_AS) as ConditionPresetUsedAs[]
).map((usedAs) => ({
  value: usedAs,
  label: CONDITION_PRESET_USED_AS_LABELS[usedAs],
}));

const LABEL_CLASS = "text-xs font-medium text-foreground";

function isUsedAs(value: string): value is ConditionPresetUsedAs {
  return (Object.values(CONDITION_PRESET_USED_AS) as string[]).includes(value);
}

export const ConditionPresetsEditor: React.FC<ConditionPresetsEditorProps> = ({
  warnUnusedHidden,
  ...props
}) => (
  <PresetCatalogEditor
    {...props}
    rowWarning={
      warnUnusedHidden
        ? (name, preset) =>
            unusedHiddenPresetWarning(preset, props.useCounts?.[name] ?? 0)
        : undefined
    }
    idPrefix={props.idPrefix ?? "condition-presets"}
    createPreset={blankPreset}
    renameLockedTitle={(uses) =>
      `Used by ${uses} ${uses === 1 ? "step" : "steps"}; change those references before renaming`
    }
    emptyText="No condition presets."
    emptyEditorText="Add a preset to edit it here."
    renderSummary={(_name, preset, rowId) => (
      <>
        <span
          className="rounded-sm border border-border px-1 text-xxs text-description-fg"
          data-testid={`${rowId}-used-as-chip`}
        >
          {CONDITION_PRESET_USED_AS_CHIP_LABELS[preset.usedAs] ??
            String(preset.usedAs)}
        </span>
        <HiddenFromAgentsChip preset={preset} />
        <PresetDescriptionText
          preset={preset}
          testId={`${rowId}-description-text`}
        />
      </>
    )}
    renderPreview={(_name, preset, rowId) => (
      <span
        className="block w-full truncate font-mono text-xs text-description-fg"
        data-testid={`${rowId}-script`}
      >
        {preset.script}
      </span>
    )}
    renderEditor={(name, preset, readOnly, onChange, rowId) => (
      <>
        <PresetDescriptionField
          rowId={rowId}
          preset={preset}
          readOnly={readOnly}
          onChange={onChange}
        />
        <PresetMcpCheckbox
          name={name}
          preset={preset}
          readOnly={readOnly}
          onChange={onChange}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={`${rowId}-used-as`} className={LABEL_CLASS}>
            Used as
          </label>
          <CustomSelect
            id={`${rowId}-used-as`}
            triggerAriaLabel={`Used as for ${name}`}
            value={preset.usedAs}
            disabled={readOnly}
            options={USED_AS_OPTIONS}
            onChange={(next) => {
              if (isUsedAs(next)) onChange(changePresetUsedAs(preset, next));
            }}
          />
        </div>
        <ScriptConditionEditor
          key={`${name}:${preset.usedAs}`}
          value={preset as ScriptConditionValue}
          variant={CONDITION_PRESET_EDITOR_VARIANTS[preset.usedAs]}
          idPrefix={rowId}
          narrow={props.narrow ?? true}
          disabled={readOnly}
          onChange={(updated) =>
            onChange(
              normalizePresetForUsedAs({
                ...(updated as ConditionPreset),
                usedAs: preset.usedAs,
                ...(preset.params === undefined
                  ? {}
                  : { params: preset.params }),
              })
            )
          }
        />
        <PresetParams
          id={`${rowId}-params`}
          name={name}
          preset={preset}
          readOnly={readOnly}
          onChange={(params) => {
            const next = { ...preset };
            if (params.length === 0) delete next.params;
            else next.params = params;
            onChange(next);
          }}
        />
      </>
    )}
  />
);

const PresetParams: React.FC<{
  id: string;
  name: string;
  preset: ConditionPreset;
  readOnly: boolean;
  onChange: (params: string[]) => void;
}> = ({ id, name, preset, readOnly, onChange }) => {
  const params = preset.params ?? [];
  if (readOnly) {
    return params.length === 0 ? null : (
      <p className="text-xs text-description-fg">
        Params: <span className="font-mono">{params.join(", ")}</span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <span className={LABEL_CLASS}>Params</span>
      <p className="text-xxs text-description-fg">
        Environment variables an agent or a reference supplies; quote each in
        the script.
      </p>
      <ChipListEditor<string>
        items={params}
        inputId={id}
        inputLabel={`Add param to ${name}`}
        placeholder="PARAM_NAME"
        emptyText="No params."
        emptyInputError="Enter a param name."
        duplicateError={(item) => `'${item}' is already a param.`}
        removeLabel={(item) => `Remove param ${item}`}
        testIdPrefix={`${id}-chip`}
        parse={(trimmed) => {
          const error = presetParamError(trimmed, preset);
          return error ? { error } : { value: trimmed };
        }}
        onAdd={(item) => onChange([...params, item])}
        onRemove={(item) => onChange(params.filter((p) => p !== item))}
      />
    </div>
  );
};
