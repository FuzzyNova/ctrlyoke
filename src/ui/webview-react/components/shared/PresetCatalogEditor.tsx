import React, { useEffect, useState, type ReactNode } from "react";
import { COMPATIBILITY_DIAGNOSTIC_SEVERITIES } from "@root/types/DashboardConstants";
import {
  presetNameError,
  renamePreset,
  uniqueCopyName,
} from "@utils/presetCatalog";
import {
  dropdownBorderClass,
  dropdownWarningClass,
  dropdownWarningIcon,
} from "@utils/dropdownValidation";
import { Button } from "./Button";
import { FieldDiagnostic } from "./FieldDiagnostic";
import { Icon } from "./Icon";
import { LocalTextInput } from "./LocalInputs";
import { ManagerConfirmModal } from "./ManagerUi";

const INPUT_CLASS =
  "w-full px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50";
const LABEL_CLASS = "text-xs font-medium text-foreground";
function describeUseCount(count: number): string {
  return count === 0 ? "unused" : count === 1 ? "1 use" : `${count} uses`;
}
export interface PresetCatalogEditorProps<T> {
  value: Record<string, T>;
  onChange: (next: Record<string, T>) => void;
  useCounts?: Readonly<Record<string, number>>;
  onRenamePreset?: (from: string, to: string, preset: T) => void;
  references?: Readonly<Record<string, readonly string[]>>;
  readOnly?: boolean | readonly string[];
  /**
   * The rows that offer Delete (every row offers Duplicate). The properties
   * panel passes its workflow-only rows, since a built-in or library row is
   * removed with its include checkbox. Omitted, every editable row offers
   * Delete.
   */
  deletableNames?: readonly string[];
  renderLeading?: (name: string, preset: T) => ReactNode;
  /**
   * A warning for an editable row, shown with the shared warning border.
   * Never asked of a read-only (preview) row.
   */
  rowWarning?: (name: string, preset: T) => string | undefined;
  renderDetails?: (name: string, preset: T) => ReactNode;
  renderSummary?: (name: string, preset: T, rowId: string) => ReactNode;
  renderPreview?: (name: string, preset: T, rowId: string) => ReactNode;
  renderEditor: (
    name: string,
    preset: T,
    readOnly: boolean,
    onChange: (preset: T) => void,
    rowId: string
  ) => ReactNode;
  createPreset: () => T;
  reservedNames?: readonly string[];
  renameLockedTitle: (uses: number) => string;
  expandedName?: string;
  idPrefix: string;
  narrow?: boolean;
  /** Offer the "Add preset" form (default true). */
  canCreate?: boolean;
  emptyText: string;
  emptyEditorText: string;
}
export function PresetCatalogEditor<T>({
  value,
  onChange,
  useCounts,
  onRenamePreset,
  references,
  readOnly = false,
  deletableNames,
  renderLeading,
  rowWarning,
  renderDetails,
  renderSummary,
  renderPreview,
  renderEditor,
  createPreset,
  reservedNames = [],
  renameLockedTitle,
  expandedName,
  idPrefix,
  narrow = true,
  canCreate = true,
  emptyText,
  emptyEditorText,
}: PresetCatalogEditorProps<T>) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(expandedName === undefined ? [] : [expandedName])
  );
  const [selected, setSelected] = useState<string | undefined>(expandedName);
  const [newName, setNewName] = useState("");
  const [newNameError, setNewNameError] = useState<string>();
  const names = Object.keys(value);
  const [confirmation, setConfirmation] = useState<{
    name: string;
    isRename: boolean;
    apply: () => void;
  }>();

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

  const setPreset = (name: string, preset: T) =>
    onChange({ ...value, [name]: preset });

  const open = (name: string) => {
    setSelected(name);
    setExpanded((prev) => new Set(prev).add(name));
  };

  const rename = (from: string, to: string): string | undefined => {
    const error = presetNameError(to, names, from, reservedNames);
    if (error) return error;
    if (to === from) return undefined;
    const apply = () => {
      if (onRenamePreset) onRenamePreset(from, to, value[from]);
      else onChange(renamePreset(value, from, to));
      setSelected((prev) => (prev === from ? to : prev));
      setExpanded((prev) => {
        if (!prev.has(from)) return prev;
        const next = new Set(prev);
        next.delete(from);
        next.add(to);
        return next;
      });
    };
    if (references?.[from]?.length) {
      setConfirmation({ name: from, isRename: true, apply });
    } else apply();
    return undefined;
  };

  const remove = (name: string) => {
    const next = { ...value };
    delete next[name];
    const apply = () => {
      onChange(next);
      setExpanded((prev) => {
        if (!prev.has(name)) return prev;
        const rest = new Set(prev);
        rest.delete(name);
        return rest;
      });
    };
    if (references?.[name]?.length)
      setConfirmation({ name, isRename: false, apply });
    else apply();
  };

  const duplicate = (name: string) => {
    const copy = uniqueCopyName(name, [...names, ...reservedNames]);
    onChange({ ...value, [copy]: structuredClone(value[name]) });
    open(copy);
  };

  const add = () => {
    const trimmed = newName.trim();
    const error = presetNameError(trimmed, names, undefined, reservedNames);
    if (error) {
      setNewNameError(error);
      return;
    }
    onChange({ ...value, [trimmed]: createPreset() });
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
          uses={references ? 0 : uses}
          renameLockedTitle={renameLockedTitle}
          onRename={(to) => rename(name, to)}
        />
        {renderEditor(
          name,
          preset,
          rowReadOnly,
          (next) => setPreset(name, next),
          rowId
        )}
      </div>
    );
  };

  const renderRow = (name: string) => {
    const preset = value[name];
    const rowId = `${idPrefix}-${name}`;
    const isOpen = wide ? name === activeName : expanded.has(name);
    const rowReadOnly = isReadOnly(name);
    const uses = useCounts?.[name] ?? 0;
    const canDelete = deletableNames
      ? deletableNames.includes(name)
      : !rowReadOnly && editable;
    const warning = rowReadOnly ? undefined : rowWarning?.(name, preset);
    return (
      <div
        key={name}
        className={`rounded-sm border bg-input-bg/30 ${
          warning
            ? dropdownBorderClass(warning)
            : wide && isOpen
              ? "border-focus-border"
              : "border-border"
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
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Duplicate preset ${name}`}
            title="Duplicate preset"
            onClick={() => duplicate(name)}
          >
            <Icon name="copy" />
          </Button>
          {canDelete && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Delete preset ${name}`}
              title={
                uses > 0
                  ? references !== undefined
                    ? `Delete preset (detaches ${uses} linked ${uses === 1 ? "step" : "steps"})`
                    : `Delete preset (${describeUseCount(uses)} will show a warning)`
                  : "Delete preset"
              }
              onClick={() => remove(name)}
            >
              <Icon name="trash" />
            </Button>
          )}
        </div>
        <div className="flex flex-col gap-1 px-2 pb-1.5 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {renderSummary?.(name, preset, rowId)}
            {useCounts !== undefined &&
              (uses > 0 || (!rowReadOnly && !renderDetails)) && (
                <span className="text-xxs text-description-fg">
                  {describeUseCount(uses)}
                </span>
              )}
            {renderDetails?.(name, preset)}
          </div>
          {renderPreview?.(name, preset, rowId)}
          {warning && (
            <span
              className={`text-xs ${dropdownWarningClass(warning)}`}
              data-testid={`${rowId}-warning`}
            >
              <Icon name={dropdownWarningIcon()} /> {warning}
            </span>
          )}
        </div>
        {!wide && isOpen && (
          <div className="border-t border-border">{renderBody(name)}</div>
        )}
      </div>
    );
  };

  const addForm = editable && canCreate && (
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
        <p className="text-xs text-description-fg">{emptyText}</p>
      )}
      {names.map(renderRow)}
      {addForm}
    </div>
  );

  const modal = confirmation && (
    <ManagerConfirmModal
      title={`${confirmation.isRename ? "Rename" : "Delete"} preset?`}
      confirmLabel={confirmation.isRename ? "Rename" : "Delete"}
      onCancel={() => setConfirmation(undefined)}
      onConfirm={() => {
        confirmation.apply();
        setConfirmation(undefined);
      }}
    >
      Linked steps using '{confirmation.name}':{" "}
      {references?.[confirmation.name]?.join(", ")}.
      {!confirmation.isRename &&
        " Deleting it detaches those steps and keeps them as full steps."}
    </ManagerConfirmModal>
  );
  if (!wide)
    return (
      <>
        {list}
        {modal}
      </>
    );
  return (
    <div
      className="flex items-start gap-3"
      data-testid={`${idPrefix}-wide-layout`}
    >
      {modal}
      <div className="w-2/5 min-w-0 shrink-0">{list}</div>
      <div
        className="min-w-0 flex-1 rounded-sm border border-border"
        data-testid={`${idPrefix}-editor`}
      >
        {activeName === undefined ? (
          <p className="px-2 py-2 text-xs text-description-fg">
            {emptyEditorText}
          </p>
        ) : (
          renderBody(activeName)
        )}
      </div>
    </div>
  );
}

const PresetNameField: React.FC<{
  id: string;
  name: string;
  readOnly: boolean;
  uses: number;
  renameLockedTitle: (uses: number) => string;
  onRename: (to: string) => string | undefined;
}> = ({ id, name, readOnly, uses, renameLockedTitle, onRename }) => {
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
        title={uses > 0 ? renameLockedTitle(uses) : undefined}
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
