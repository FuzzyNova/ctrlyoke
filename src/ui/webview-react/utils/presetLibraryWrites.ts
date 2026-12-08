import type { SettingWriteScope } from "@root/types/WebviewMessageTypes";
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

/**
 * Delete the entries the user removed that exist only in the other scope's
 * library. Entries in the active library are removed by the ordinary
 * `applyPresetLibraryChanges` diff, which is what makes an entry present in
 * both scopes go from the active one first.
 */
export function deleteOtherScopeOnlyEntries(
  write: ScopedWriteSetting,
  path: string,
  otherScope: SettingWriteScope,
  library: Readonly<Record<string, unknown>>,
  otherLibrary: Readonly<Record<string, unknown>>,
  remaining: Readonly<Record<string, unknown>>
): void {
  const has = (map: object, name: string) =>
    Object.prototype.hasOwnProperty.call(map, name);
  for (const name of Object.keys(otherLibrary)) {
    if (!has(library, name) && !has(remaining, name)) {
      write(entryPath(path, name), undefined, otherScope);
    }
  }
}
