import React, { useEffect, useState, type ReactNode } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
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
  presetNameError,
  presetParamError,
  renamePreset,
  uniqueCopyName,
} from "@utils/conditionPresetUi";
import { Button } from "./Button";
import { ChipListEditor } from "./ChipListEditor";
import { CustomSelect } from "./CustomSelect";
import { FieldDiagnostic } from "./FieldDiagnostic";
import { Icon } from "./Icon";
import { LocalTextInput } from "./LocalInputs";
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

const INPUT_CLASS =
  "w-full px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50";
const LABEL_CLASS = "text-xs font-medium text-foreground";

function isUsedAs(value: string): value is ConditionPresetUsedAs {
  return (Object.values(CONDITION_PRESET_USED_AS) as string[]).includes(value);
}

function describeUseCount(count: number): string {
  return count === 0 ? "unused" : count === 1 ? "1 use" : `${count} uses`;
}

/**
 * A vertical list of accordion rows, one per condition preset, that edits a
 * workflow's `conditions` map. Controlled and single column so it fits the
 * narrow properties panel. Deleting a preset is allowed while steps reference
 * it (the caller shows the dangling warnings); renaming is not, because
 * references are never rewritten.
 */
export const ConditionPresetsEditor: React.FC<ConditionPresetsEditorProps> = ({
  value,
  onChange,
  useCounts,
  readOnly = false,
  renderLeading,
  renderDetails,
  expandedName,
  idPrefix = "condition-presets",
  narrow = true,
}) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(expandedName === undefined ? [] : [expandedName])
  );
  const [selected, setSelected] = useState<string | undefined>(expandedName);
  const [newName, setNewName] = useState("");
  const [newNameError, setNewNameError] = useState<string>();
  const names = Object.keys(value);

  useEffect(() => {
    if (expandedName === undefined) return;
    setSelected(expandedName);
    setExpanded((prev) =>
      prev.has(expandedName) ? prev : new Set(prev).add(expandedName)
    );
  }, [expandedName]);

  const isReadOnly = (name: string): boolean =>
    Array.isArray(readOnly) ? readOnly.includes(name) : readOnly === true;
  const editable = readOnly !== true;

  const toggle = (name: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  const setPreset = (name: string, preset: ConditionPreset) =>
    onChange({ ...value, [name]: preset });

  const open = (name: string) => {
    setSelected(name);
    setExpanded((prev) => new Set(prev).add(name));
  };

  const rename = (from: string, to: string): string | undefined => {
    const error = presetNameError(to, names, from);
    if (error) return error;
    if (to === from) return undefined;
    onChange(renamePreset(value, from, to));
    setSelected((prev) => (prev === from ? to : prev));
    setExpanded((prev) => {
      if (!prev.has(from)) return prev;
      const next = new Set(prev);
      next.delete(from);
      next.add(to);
      return next;
    });
    return undefined;
  };

  const remove = (name: string) => {
    const next = { ...value };
    delete next[name];
    onChange(next);
    setExpanded((prev) => {
      if (!prev.has(name)) return prev;
      const rest = new Set(prev);
      rest.delete(name);
      return rest;
    });
  };

  const duplicate = (name: string) => {
    const copy = uniqueCopyName(name, names);
    onChange({ ...value, [copy]: structuredClone(value[name]) });
    open(copy);
  };

  const add = () => {
    const trimmed = newName.trim();
    const error = presetNameError(trimmed, names);
    if (error) {
      setNewNameError(error);
      return;
    }
    onChange({ ...value, [trimmed]: blankPreset() });
    open(trimmed);
    setNewName("");
    setNewNameError(undefined);
  };

  const wide = !narrow;
  const activeName =
    selected !== undefined && names.includes(selected) ? selected : names[0];

  const renderBody = (name: string) => {
    const preset = value[name];
    const rowId = `${idPrefix}-${name}`;
    const rowReadOnly = isReadOnly(name);
    const uses = useCounts?.[name] ?? 0;
    return (
      <div
        id={`${rowId}-body`}
        role="region"
        aria-labelledby={`${rowId}-header`}
        className="flex flex-col gap-3 px-2 py-2"
        data-testid={`${idPrefix}-body-${name}`}
      >
        <PresetNameField
          id={`${rowId}-name`}
          name={name}
          readOnly={rowReadOnly}
          uses={uses}
          onRename={(to) => rename(name, to)}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={`${rowId}-used-as`} className={LABEL_CLASS}>
            Used as
          </label>
          <CustomSelect
            id={`${rowId}-used-as`}
            triggerAriaLabel={`Used as for ${name}`}
            value={preset.usedAs}
            disabled={rowReadOnly}
            options={USED_AS_OPTIONS}
            onChange={(next) => {
              if (isUsedAs(next)) {
                setPreset(name, changePresetUsedAs(preset, next));
              }
            }}
          />
        </div>
        <ScriptConditionEditor
          key={`${name}:${preset.usedAs}`}
          value={preset as ScriptConditionValue}
          variant={CONDITION_PRESET_EDITOR_VARIANTS[preset.usedAs]}
          idPrefix={rowId}
          narrow={narrow}
          disabled={rowReadOnly}
          onChange={(updated) =>
            setPreset(
              name,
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
          readOnly={rowReadOnly}
          onChange={(params) => {
            const next = { ...preset };
            if (params.length === 0) delete next.params;
            else next.params = params;
            setPreset(name, next);
          }}
        />
      </div>
    );
  };

  const renderRow = (name: string) => {
    const preset = value[name];
    const rowId = `${idPrefix}-${name}`;
    const isOpen = wide ? name === activeName : expanded.has(name);
    const rowReadOnly = isReadOnly(name);
    const uses = useCounts?.[name] ?? 0;
    return (
      <div
        key={name}
        className={`rounded-sm border bg-input-bg/30 ${
          wide && isOpen ? "border-focus-border" : "border-border"
        }`}
        data-testid={`${idPrefix}-row-${name}`}
      >
        {/* Line 1 is only [leading][chevron][name][action], so the name keeps
            its room however many details the row carries; everything else
            wraps across the full width below it. */}
        <div className="flex items-center gap-2 px-2 pt-1.5">
          {renderLeading?.(name, preset)}
          <button
            type="button"
            id={`${rowId}-header`}
            {...(wide
              ? { "aria-current": isOpen ? ("true" as const) : undefined }
              : {
                  "aria-expanded": isOpen,
                  "aria-controls": `${rowId}-body`,
                })}
            aria-label={`${name} preset`}
            onClick={() => (wide ? setSelected(name) : toggle(name))}
            className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left"
          >
            {!wide && (
              <Icon
                name="chevron-right"
                className={`shrink-0 transition-transform duration-150 ${
                  isOpen ? "rotate-90" : ""
                }`}
              />
            )}
            <span className="min-w-0 truncate text-sm font-medium" title={name}>
              {name}
            </span>
          </button>
          {!rowReadOnly && editable && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Delete preset ${name}`}
              title={
                uses > 0
                  ? `Delete preset (${describeUseCount(uses)} will show a warning)`
                  : "Delete preset"
              }
              onClick={() => remove(name)}
            >
              <Icon name="trash" />
            </Button>
          )}
          {rowReadOnly && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Duplicate preset ${name}`}
              title="Duplicate preset"
              onClick={() => duplicate(name)}
            >
              <Icon name="copy" />
            </Button>
          )}
        </div>
        <div className="flex flex-col gap-1 px-2 pb-1.5 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className="rounded-sm border border-border px-1 text-xxs text-description-fg"
              data-testid={`${rowId}-used-as-chip`}
            >
              {CONDITION_PRESET_USED_AS_CHIP_LABELS[preset.usedAs] ??
                String(preset.usedAs)}
            </span>
            {useCounts !== undefined && (
              <span className="text-xxs text-description-fg">
                {describeUseCount(uses)}
              </span>
            )}
            {renderDetails?.(name, preset)}
          </div>
          <span
            className="block w-full truncate font-mono text-xs text-description-fg"
            data-testid={`${rowId}-script`}
          >
            {preset.script}
          </span>
        </div>
        {!wide && isOpen && (
          <div className="border-t border-border">{renderBody(name)}</div>
        )}
      </div>
    );
  };

  const addForm = editable && (
    <form
      // The wide layout's list column is too narrow to share a line with the
      // button: the input shrank until it looked like a second button.
      className={
        wide ? "flex flex-col items-start gap-2" : "flex items-start gap-2"
      }
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <div className={wide ? "w-full min-w-0" : "min-w-0 flex-1"}>
        <label htmlFor={`${idPrefix}-new-name`} className="sr-only">
          New preset name
        </label>
        <input
          id={`${idPrefix}-new-name`}
          type="text"
          className={INPUT_CLASS}
          placeholder="New preset name"
          value={newName}
          aria-invalid={newNameError ? "true" : undefined}
          aria-describedby={
            newNameError ? `${idPrefix}-new-name-error` : undefined
          }
          onChange={(event) => {
            setNewName(event.target.value);
            setNewNameError(undefined);
          }}
        />
        {newNameError && (
          <FieldDiagnostic
            id={`${idPrefix}-new-name-error`}
            diagnostics={[
              {
                severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
                message: newNameError,
              },
            ]}
            className="mt-1"
          />
        )}
      </div>
      <Button type="submit" size="sm">
        Add preset
      </Button>
    </form>
  );

  const list = (
    <div className="flex flex-col gap-2" data-testid={`${idPrefix}-list`}>
      {names.length === 0 && (
        <p className="text-xs text-description-fg">No condition presets.</p>
      )}
      {names.map(renderRow)}
      {addForm}
    </div>
  );

  if (!wide) return list;
  return (
    <div
      className="flex items-start gap-3"
      data-testid={`${idPrefix}-wide-layout`}
    >
      <div className="w-2/5 min-w-0 shrink-0">{list}</div>
      <div
        className="min-w-0 flex-1 rounded-sm border border-border"
        data-testid={`${idPrefix}-editor`}
      >
        {activeName === undefined ? (
          <p className="px-2 py-2 text-xs text-description-fg">
            Add a preset to edit it here.
          </p>
        ) : (
          renderBody(activeName)
        )}
      </div>
    </div>
  );
};

const PresetNameField: React.FC<{
  id: string;
  name: string;
  readOnly: boolean;
  uses: number;
  onRename: (to: string) => string | undefined;
}> = ({ id, name, readOnly, uses, onRename }) => {
  const [error, setError] = useState<string>();
  // Renaming is only offered while nothing references the preset.
  const locked = readOnly || uses > 0;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={LABEL_CLASS}>
        Name
      </label>
      <LocalTextInput
        id={id}
        className={INPUT_CLASS}
        value={name}
        readOnly={locked}
        title={
          uses > 0
            ? `Used by ${uses} ${uses === 1 ? "step" : "steps"}; change those references before renaming`
            : undefined
        }
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onValueChange={() => setError(undefined)}
        onCommit={(next) => setError(onRename(next.trim()))}
      />
      {error && (
        <FieldDiagnostic
          id={`${id}-error`}
          diagnostics={[
            {
              severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
              message: error,
            },
          ]}
        />
      )}
    </div>
  );
};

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
