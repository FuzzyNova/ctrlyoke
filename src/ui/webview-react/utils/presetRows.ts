import { preserveReferences } from "./structuralSharing";
import {
  PRESET_ROW_SOURCES,
  type PresetRowSource,
} from "@root/types/DashboardConstants";

/** One row of the properties panel's presets section. */
export interface PresetRow<T> {
  name: string;
  /** Where the name comes from; a library entry replaces a built-in of its name. */
  source: PresetRowSource;
  /** Whether the workflow's preset map holds this name. */
  included: boolean;
  /** What the row shows: the workflow's own copy when included, else the source entry. */
  preset: T;
  /** The built-in or library entry to copy in; absent for a workflow-only row. */
  sourcePreset?: T;
  differs: boolean;
}

/**
 * The union of built-in, library and workflow presets, in that order (built-ins,
 * then library, then workflow-only). A library entry named like a built-in
 * replaces it, keeping the built-in's position (`settingsPresetLibrary`).
 */
export function buildPresetRows<T>(
  builtIns: Readonly<Record<string, T>>,
  workflow: Readonly<Record<string, T>> | undefined,
  library: Readonly<Record<string, T>> | undefined
): PresetRow<T>[] {
  const own = workflow ?? {};
  const rows: PresetRow<T>[] = [];
  const seen = new Set<string>();
  const add = (name: string, source: PresetRowSource, sourcePreset?: T) => {
    if (seen.has(name)) return;
    seen.add(name);
    const included = Object.prototype.hasOwnProperty.call(own, name);
    rows.push({
      name,
      source,
      included,
      preset: included ? own[name] : (sourcePreset as T),
      differs:
        included &&
        sourcePreset !== undefined &&
        preserveReferences(sourcePreset, own[name]) !== sourcePreset,
      ...(sourcePreset === undefined ? {} : { sourcePreset }),
    });
  };
  for (const [name, preset] of Object.entries(builtIns)) {
    if (library && Object.prototype.hasOwnProperty.call(library, name)) {
      add(name, PRESET_ROW_SOURCES.LIBRARY, library[name]);
    } else {
      add(name, PRESET_ROW_SOURCES.BUILT_IN, preset);
    }
  }
  for (const [name, preset] of Object.entries(library ?? {})) {
    add(name, PRESET_ROW_SOURCES.LIBRARY, preset);
  }
  for (const name of Object.keys(own)) {
    add(name, PRESET_ROW_SOURCES.WORKFLOW_ONLY);
  }
  return rows;
}

/** The names of rows the workflow alone defines, the only ones offering Delete. */
export function workflowOnlyPresetNames<T>(
  rows: readonly PresetRow<T>[]
): string[] {
  return rows
    .filter((row) => row.source === PRESET_ROW_SOURCES.WORKFLOW_ONLY)
    .map((row) => row.name);
}

/** The workflow's map with `name` copied in from its source row, or removed. */
export function togglePresetRow<T>(
  workflow: Readonly<Record<string, T>> | undefined,
  row: PresetRow<T>,
  include: boolean
): Record<string, T> {
  const next = { ...(workflow ?? {}) };
  if (!include) {
    delete next[row.name];
  } else if (row.sourcePreset) {
    next[row.name] = structuredClone(row.sourcePreset);
  }
  return next;
}

/**
 * The workflow's map after the editor reports `edited`, the map of every row.
 * Only included rows and new names are kept, so previews of built-in and
 * library entries never leak into the workflow. Existing names keep their
 * position, and a rename of one included row takes its old slot.
 */
export function workflowPresetsFromRows<T>(
  workflow: Readonly<Record<string, T>> | undefined,
  rows: readonly PresetRow<T>[],
  edited: Readonly<Record<string, T>>
): Record<string, T> {
  const own = workflow ?? {};
  const previews = new Set(
    rows.filter((row) => !row.included).map((row) => row.name)
  );
  const kept = Object.entries(edited).filter(([name]) => !previews.has(name));
  const keptNames = new Set(kept.map(([name]) => name));
  const removed = Object.keys(own).filter((name) => !keptNames.has(name));
  const added = kept.filter(
    ([name]) => !Object.prototype.hasOwnProperty.call(own, name)
  );
  const renameTo =
    removed.length === 1 && added.length === 1
      ? { from: removed[0], to: added[0][0] }
      : undefined;
  const result: Record<string, T> = {};
  for (const name of Object.keys(own)) {
    if (keptNames.has(name)) result[name] = edited[name];
    else if (renameTo?.from === name) result[renameTo.to] = edited[renameTo.to];
  }
  for (const [name, preset] of kept) {
    if (!(name in result)) result[name] = preset;
  }
  return result;
}
