import type { SettingWriteScope } from "@root/types/WebviewMessageTypes";
import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import { jsonDeepEqual } from "@root/utils/JsonDeepEqual";

/** Write individual library entries so unseen or concurrently changed entries survive. */
type WriteSetting = (path: string, value: unknown) => void;

/** A settings write that can target a scope other than the one being viewed. */
export type ScopedWriteSetting = (
  path: string,
  value: unknown,
  scope?: SettingWriteScope
) => void;

function entryPath(path: string, name: string): string {
  if (name.includes(".")) throw new Error("Preset names cannot contain a dot");
  return `${path}.${name}`;
}

export function setPresetLibraryEntry(
  write: WriteSetting,
  path: string,
  name: string,
  value: unknown
): void {
  write(entryPath(path, name), value);
}

export function deletePresetLibraryEntry(
  write: WriteSetting,
  path: string,
  name: string
): void {
  write(entryPath(path, name), undefined);
}

export function applyPresetLibraryChanges<T>(
  write: WriteSetting,
  path: string,
  before: Readonly<Record<string, T>>,
  after: Readonly<Record<string, T>>
): void {
  // Validate all names before sending any writes.
  for (const name of [...Object.keys(before), ...Object.keys(after)])
    entryPath(path, name);
  for (const [name, value] of Object.entries(after)) {
    if (
      !Object.prototype.hasOwnProperty.call(before, name) ||
      !jsonDeepEqual(before[name], value)
    ) {
      setPresetLibraryEntry(write, path, name, value);
    }
  }
  for (const name of Object.keys(before)) {
    if (!Object.prototype.hasOwnProperty.call(after, name))
      deletePresetLibraryEntry(write, path, name);
  }
}

const has = (map: object, name: string): boolean =>
  Object.prototype.hasOwnProperty.call(map, name);

/** The scope a library edit made in `scope` leaves untouched. */
export function otherPresetScope(scope: SettingWriteScope): SettingWriteScope {
  return scope === SETTING_SCOPES.USER
    ? SETTING_SCOPES.WORKSPACE
    : SETTING_SCOPES.USER;
}

export interface ScopedPresetEdit<T> {
  write: ScopedWriteSetting;
  /** Library path, e.g. `stepPresets`; entries are written as `<path>.<name>`. */
  path: string;
  /** The `defaults.*` list of preset names that follows a rename. */
  defaultsPath: string;
  activeScope: SettingWriteScope;
  byScope: Readonly<Record<SettingWriteScope, Readonly<Record<string, T>>>>;
  defaultsByScope: Readonly<
    Partial<Record<SettingWriteScope, readonly string[]>>
  >;
  /**
   * The read-only built-in rows: built-ins no library entry replaces
   * (`unreplacedBuiltInNames`). Edits to them are never written.
   */
  builtInNames: readonly string[];
  /** The merged list the editor showed (built-ins, user, workspace). */
  combined: Readonly<Record<string, T>>;
  /** The merged list after the editor's change. */
  next: Readonly<Record<string, T>>;
  /** Hidden workspace entries are reserved and must be explicitly confirmed. */
  withheldWorkspaceNames?: readonly string[];
}

/**
 * Route one editor change of the merged preset list to the scopes it belongs
 * to, writing single entries only. An existing entry is edited, renamed and
 * deleted in the scope that holds it (the active scope when both do); a new
 * entry (Add, Duplicate) goes to the active scope. A rename whose target name
 * the holding scope already uses is dropped; the editor refuses that first.
 * Defaults lists that named the old name follow a rename.
 */
export function applyScopedPresetEdit<T>(edit: ScopedPresetEdit<T>): void {
  const {
    write,
    path,
    activeScope,
    byScope,
    builtInNames,
    combined,
    next,
    withheldWorkspaceNames = [],
  } = edit;
  const other = otherPresetScope(activeScope);
  const writeTo = (scope: SettingWriteScope, name: string, value: unknown) =>
    scope === activeScope
      ? write(entryPath(path, name), value)
      : write(entryPath(path, name), value, scope);
  const holderOf = (name: string): SettingWriteScope | undefined =>
    has(byScope[activeScope], name)
      ? activeScope
      : has(byScope[other], name)
        ? other
        : undefined;
  const editable = (name: string) => !builtInNames.includes(name);
  const removed = Object.keys(combined).filter(
    (name) => editable(name) && !has(next, name)
  );
  const added = Object.keys(next).filter(
    (name) => editable(name) && !has(combined, name)
  );

  if (activeScope === SETTING_SCOPES.WORKSPACE) {
    const withheldName = added.find((name) =>
      withheldWorkspaceNames.includes(name)
    );
    if (withheldName) {
      // The drawer intercepts this attempted write and asks before sending the
      // explicit replace flag. Do not emit the other edits in this change.
      write(entryPath(path, withheldName), next[withheldName]);
      return;
    }
  }

  if (removed.length === 1 && added.length === 1) {
    const [from] = removed;
    const [to] = added;
    const holder = holderOf(from);
    if (!holder || has(byScope[holder], to)) return;
    writeTo(holder, to, next[to]);
    writeTo(holder, from, undefined);
    // The holder's list follows; so does the active list when it pointed at
    // a copy that no longer exists under the old name anywhere.
    const goneEverywhere = !has(byScope[otherPresetScope(holder)], from);
    for (const scope of [activeScope, other]) {
      const names = edit.defaultsByScope[scope] ?? [];
      if (!names.includes(from) || !(scope === holder || goneEverywhere)) {
        continue;
      }
      const renamed = [...new Set(names.map((n) => (n === from ? to : n)))];
      if (scope === activeScope) write(edit.defaultsPath, renamed);
      else write(edit.defaultsPath, renamed, scope);
    }
  } else {
    for (const name of removed) {
      const holder = holderOf(name);
      if (holder) writeTo(holder, name, undefined);
    }
    for (const name of added) writeTo(activeScope, name, next[name]);
  }
  for (const [name, value] of Object.entries(next)) {
    const holder = holderOf(name);
    if (
      editable(name) &&
      holder &&
      has(combined, name) &&
      !jsonDeepEqual(combined[name], value)
    ) {
      writeTo(holder, name, value);
    }
  }
}
