import React, { type ReactNode } from "react";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { getStepType } from "@root/types/CtrlYokeTypes";
import { getReservedStepPresetNames } from "@root/types/BuiltInStepPresets";
import {
  STEP_TYPES,
  TEMPLATE_VARIABLE_TYPES,
} from "@root/types/DashboardConstants";
import { STEP_PRESET_PARAM_NAME_PATTERN } from "@root/utils/TemplatePlaceholders";
import { stepPresetFirstLine } from "@utils/stepPresetSummary";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { LocalTextInput } from "./LocalInputs";
import { PresetCatalogEditor } from "./PresetCatalogEditor";
import {
  HiddenFromAgentsChip,
  PresetMcpCheckbox,
  unusedHiddenPresetWarning,
} from "./PresetMcpControls";

type Params = NonNullable<StepPreset["params"]>;
type Param = Params[string];

export interface StepPresetsEditorProps {
  presets: Record<string, StepPreset>;
  onChange: (next: Record<string, StepPreset>) => void;
  onRenamePreset?: (from: string, to: string, preset: StepPreset) => void;
  references?: Readonly<Record<string, readonly string[]>>;
  readOnly?: boolean | readonly string[];
  /** Extra row content, such as the scope label of another scope's entry. */
  renderDetails?: (name: string, preset: StepPreset) => ReactNode;
  /** Leading control of a row, such as the panel's include checkbox. */
  renderLeading?: (name: string, preset: StepPreset) => ReactNode;
  /**
   * Opens a preset's step in the step editor. Rows offer an **Edit step**
   * button only when this is given and the row is editable.
   */
  onEditStep?: (name: string) => void;
  /** Rows that offer Delete; see `PresetCatalogEditor`. */
  deletableNames?: readonly string[];
  /** Names a preset may not take; default the built-ins (the library reserves them). */
  reservedNames?: readonly string[];
  /** Offer the "Add preset" form (default true). */
  canCreate?: boolean;
  /**
   * Warn on an editable row agents cannot use and nothing references.
   */
  warnUnusedHidden?: boolean;
  useCounts?: Readonly<Record<string, number>>;
  idPrefix?: string;
  narrow?: boolean;
}

/** Input styling without a width, for controls that share a row. */
const INPUT_BASE_CLASS =
  "px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50";
const INPUT_CLASS = `w-full ${INPUT_BASE_CLASS}`;
const LABEL_CLASS = "text-xs font-medium text-foreground";
const CHIP =
  "rounded-sm border border-border px-1 text-xxs text-description-fg";

const PARAM_TYPES = [
  TEMPLATE_VARIABLE_TYPES.TEXT,
  TEMPLATE_VARIABLE_TYPES.FILE,
  TEMPLATE_VARIABLE_TYPES.DIRECTORY,
  TEMPLATE_VARIABLE_TYPES.SELECT,
] as const;

/** An editable step preset starts as an empty-prompt step, which loads with a warning. */
const newPreset = (): StepPreset => ({ step: { prompt: "" } });

/** Drop `key` from an object when `value` is empty, else set it. */
function withOptional<T extends object>(
  base: T,
  key: keyof T,
  value: unknown
): T {
  const next = { ...base };
  if (value === undefined || value === "") delete next[key];
  else (next as Record<keyof T, unknown>)[key] = value;
  return next;
}

export function paramNameError(
  name: string,
  existing: readonly string[],
  ignore?: string
): string | undefined {
  if (name === "") return "Enter a param name.";
  if (!STEP_PRESET_PARAM_NAME_PATTERN.test(name))
    return "Use letters, digits and '_', starting with a letter.";
  if (name !== ignore && existing.includes(name))
    return `'${name}' is already a param.`;
  return undefined;
}

const ParamRow: React.FC<{
  id: string;
  name: string;
  param: Param;
  siblings: readonly string[];
  readOnly: boolean;
  onChange: (param: Param) => void;
  onRename: (to: string) => string | undefined;
  onRemove: () => void;
}> = ({
  id,
  name,
  param,
  siblings,
  readOnly,
  onChange,
  onRename,
  onRemove,
}) => {
  const [error, setError] = React.useState<string>();
  const type = param.type ?? TEMPLATE_VARIABLE_TYPES.TEXT;
  const required = param.default === undefined;
  return (
    <div
      className="flex flex-col gap-1 rounded-sm border border-border p-2"
      data-testid={`${id}-param-${name}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <LocalTextInput
          className={`${INPUT_BASE_CLASS} min-w-0 flex-1 font-mono`}
          aria-label={`Param name ${name}`}
          value={name}
          readOnly={readOnly}
          onCommit={(next) => {
            const trimmed = next.trim();
            const problem = paramNameError(trimmed, siblings, name);
            setError(problem ?? onRename(trimmed));
          }}
        />
        <select
          aria-label={`Type of param ${name}`}
          className={`${INPUT_BASE_CLASS} w-24 shrink-0`}
          value={type}
          disabled={readOnly}
          onChange={(event) => {
            const next = event.target.value as (typeof PARAM_TYPES)[number];
            const updated = withOptional(
              { ...param },
              "type",
              next === TEMPLATE_VARIABLE_TYPES.TEXT ? undefined : next
            );
            if (next !== TEMPLATE_VARIABLE_TYPES.SELECT) delete updated.options;
            if (next !== TEMPLATE_VARIABLE_TYPES.TEXT) delete updated.multiline;
            onChange(updated);
          }}
        >
          {PARAM_TYPES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        {required && (
          <span className={`${CHIP} shrink-0 whitespace-nowrap`}>Required</span>
        )}
        {!readOnly && (
          <Button
            size="sm"
            variant="secondary"
            className="shrink-0"
            aria-label={`Remove param ${name}`}
            title="Remove param"
            onClick={onRemove}
          >
            <Icon name="trash" />
          </Button>
        )}
      </div>
      {error && (
        <span role="alert" className="text-xs text-error-fg">
          {error}
        </span>
      )}
      <LocalTextInput
        className={INPUT_CLASS}
        aria-label={`Description of param ${name}`}
        placeholder="Description"
        value={param.description ?? ""}
        readOnly={readOnly}
        onCommit={(next) =>
          onChange(withOptional({ ...param }, "description", next.trim()))
        }
      />
      <LocalTextInput
        className={INPUT_CLASS}
        aria-label={`Default of param ${name}`}
        placeholder="Default (leave empty to require a value)"
        value={param.default ?? ""}
        readOnly={readOnly}
        onCommit={(next) =>
          onChange(withOptional({ ...param }, "default", next))
        }
      />
      {type === TEMPLATE_VARIABLE_TYPES.SELECT && (
        <LocalTextInput
          className={INPUT_CLASS}
          aria-label={`Options of param ${name}`}
          placeholder="Options, comma separated"
          value={(param.options ?? []).join(", ")}
          readOnly={readOnly}
          onCommit={(next) => {
            const options = next
              .split(",")
              .map((option) => option.trim())
              .filter(Boolean);
            onChange(
              withOptional(
                { ...param },
                "options",
                options.length > 0 ? options : undefined
              )
            );
          }}
        />
      )}
      {type === TEMPLATE_VARIABLE_TYPES.TEXT && (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={param.multiline === true}
            disabled={readOnly}
            onChange={(event) =>
              onChange(
                withOptional(
                  { ...param },
                  "multiline",
                  event.target.checked ? true : undefined
                )
              )
            }
            className="w-4 h-4 accent-focus-border"
          />
          Multiline
        </label>
      )}
    </div>
  );
};

const ParamsEditor: React.FC<{
  id: string;
  preset: StepPreset;
  readOnly: boolean;
  onChange: (preset: StepPreset) => void;
}> = ({ id, preset, readOnly, onChange }) => {
  const params = preset.params ?? {};
  const names = Object.keys(params);
  const [newName, setNewName] = React.useState("");
  const [newError, setNewError] = React.useState<string>();
  const isWorkflow = getStepType(preset.step) === STEP_TYPES.WORKFLOW;
  const setParams = (next: Params) =>
    onChange(
      withOptional(
        { ...preset },
        "params",
        Object.keys(next).length > 0 ? next : undefined
      )
    );
  const add = () => {
    const trimmed = newName.trim();
    const problem = paramNameError(trimmed, names);
    if (problem) {
      setNewError(problem);
      return;
    }
    setParams({ ...params, [trimmed]: {} });
    setNewName("");
    setNewError(undefined);
  };
  return (
    <div className="flex flex-col gap-1">
      <span className={LABEL_CLASS}>Params</span>
      <p className="text-xxs text-description-fg">
        Write <span className="font-mono">{"{name}"}</span> in the step's text
        to place a value. A param with no default is required when the preset is
        added.
      </p>
      {isWorkflow && (
        <p className="text-xs text-description-fg">
          A workflow preset can't declare params.
        </p>
      )}
      {names.length === 0 && !isWorkflow && (
        <p className="text-xs text-description-fg">No params.</p>
      )}
      {names.map((name) => (
        <ParamRow
          key={name}
          id={id}
          name={name}
          param={params[name]}
          siblings={names}
          readOnly={readOnly}
          onChange={(param) => setParams({ ...params, [name]: param })}
          onRename={(to) => {
            if (to === name) return undefined;
            setParams(
              Object.fromEntries(
                names.map((n) => [n === name ? to : n, params[n]])
              )
            );
            return undefined;
          }}
          onRemove={() => {
            const next = { ...params };
            delete next[name];
            setParams(next);
          }}
        />
      ))}
      {!readOnly && !isWorkflow && (
        <form
          className="flex items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <div className="min-w-0 flex-1">
            <input
              type="text"
              className={INPUT_CLASS}
              aria-label="New param name"
              placeholder="New param name"
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                setNewError(undefined);
              }}
            />
            {newError && (
              <span role="alert" className="text-xs text-error-fg">
                {newError}
              </span>
            )}
          </div>
          <Button type="submit" size="sm">
            Add param
          </Button>
        </form>
      )}
    </div>
  );
};

export const StepPresetsEditor: React.FC<StepPresetsEditorProps> = ({
  presets,
  onChange,
  onRenamePreset,
  references,
  readOnly,
  renderDetails,
  renderLeading,
  onEditStep,
  deletableNames,
  reservedNames = getReservedStepPresetNames(),
  canCreate,
  warnUnusedHidden,
  useCounts,
  idPrefix = "step-presets",
  narrow = true,
}) => {
  const readOnlyNames =
    readOnly === true ? Object.keys(presets) : readOnly || [];
  return (
    <PresetCatalogEditor<StepPreset>
      useCounts={useCounts}
      value={presets}
      onChange={onChange}
      onRenamePreset={onRenamePreset}
      references={references}
      narrow={narrow}
      idPrefix={idPrefix}
      readOnly={readOnly}
      renderDetails={renderDetails}
      renderLeading={renderLeading}
      reservedNames={reservedNames}
      deletableNames={deletableNames}
      canCreate={canCreate}
      rowWarning={
        warnUnusedHidden
          ? (name, preset) =>
              unusedHiddenPresetWarning(preset, useCounts?.[name] ?? 0)
          : undefined
      }
      createPreset={newPreset}
      renameLockedTitle={(uses) => `Used ${uses} times`}
      emptyText="No step presets yet. Add one here, or use Save as preset on a step."
      emptyEditorText="Add a preset to edit it here."
      renderSummary={(_name, preset) => (
        <>
          <span className={CHIP}>{getStepType(preset.step)}</span>
          <HiddenFromAgentsChip preset={preset} />
          {preset.description && (
            <span className="text-xs text-description-fg">
              {preset.description}
            </span>
          )}
        </>
      )}
      renderPreview={(_name, preset) => {
        const line = stepPresetFirstLine(preset.step);
        return line ? (
          <span
            className="block w-full truncate font-mono text-xs text-description-fg"
            title={line}
          >
            {line}
          </span>
        ) : null;
      }}
      renderEditor={(name, preset, rowReadOnly, update, rowId) => (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${rowId}-description`} className={LABEL_CLASS}>
              Description
            </label>
            <LocalTextInput
              id={`${rowId}-description`}
              className={INPUT_CLASS}
              value={preset.description ?? ""}
              readOnly={rowReadOnly}
              onCommit={(next) =>
                update(withOptional({ ...preset }, "description", next.trim()))
              }
            />
          </div>
          <PresetMcpCheckbox
            name={name}
            preset={preset}
            readOnly={rowReadOnly}
            onChange={update}
          />
          <ParamsEditor
            id={rowId}
            preset={preset}
            readOnly={rowReadOnly}
            onChange={update}
          />
          {onEditStep && !rowReadOnly && !readOnlyNames.includes(name) && (
            <div>
              <Button
                size="sm"
                title="Opens the preset in the step editor. Saving it updates every linked step that has not started."
                onClick={() => onEditStep(name)}
              >
                Edit step
              </Button>
            </div>
          )}
        </>
      )}
    />
  );
};
