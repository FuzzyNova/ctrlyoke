import { createContext, useContext } from "react";
import type {
  InheritanceText,
  InheritedFrom,
} from "@components/settings/settingsLayerView";

/**
 * What a settings row tells the controls inside it about the active scope
 * layer. `SettingInputRow` provides it only inside the settings drawer, so a
 * control rendered anywhere else sees `null` and behaves as it always did.
 */
export interface SettingRowInheritance extends InheritanceText {
  /** The active layer does not set this key; the control shows what it inherits. */
  inheriting: boolean;
  /** Where the inherited value comes from: the user layer or the default. */
  inheritedFrom: InheritedFrom;
  /** The value the layer would inherit is unset or empty (`""`). */
  inheritedEmpty: boolean;
  /** Deletes the key from the active layer (the row's Reset). */
  clear?: () => void;
}

export const SettingRowInheritanceContext =
  createContext<SettingRowInheritance | null>(null);

export function useSettingRowInheritance(): SettingRowInheritance | null {
  return useContext(SettingRowInheritanceContext);
}

/** How an emptied field resolves: a text field may keep an explicit `""`. */
export const CLEARED_FIELD_KINDS = {
  TEXT: "text",
  NUMBER: "number",
} as const;
export type ClearedFieldKind =
  (typeof CLEARED_FIELD_KINDS)[keyof typeof CLEARED_FIELD_KINDS];

/**
 * Resolves a text/number field's committed text. Inside the drawer, clearing
 * a field deletes the key (an inheriting field has nothing to delete).
 * Exception: a text field whose inherited value is non-empty keeps the empty
 * string as an explicit override (a workspace can blank a user's string), so
 * the caller's normal commit writes `""`. Returns `true` when it handled the
 * commit. A row without a Reset (`clear`) cannot delete, so it never handles.
 */
export function commitClearedField(
  inheritance: SettingRowInheritance | null,
  raw: string,
  kind: ClearedFieldKind = CLEARED_FIELD_KINDS.TEXT
): boolean {
  if (!inheritance || raw.trim() !== "") return false;
  if (inheritance.inheriting) return true;
  if (!inheritance.clear) return false;
  if (kind === CLEARED_FIELD_KINDS.TEXT && !inheritance.inheritedEmpty) {
    return false;
  }
  inheritance.clear();
  return true;
}
