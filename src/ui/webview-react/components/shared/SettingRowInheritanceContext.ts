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
  /** Deletes the key from the active layer (the row's Reset). */
  clear?: () => void;
}

export const SettingRowInheritanceContext =
  createContext<SettingRowInheritance | null>(null);

export function useSettingRowInheritance(): SettingRowInheritance | null {
  return useContext(SettingRowInheritanceContext);
}

/**
 * Resolves a text/number field's committed text. Inside the drawer, clearing
 * the field deletes the key (an inheriting field has nothing to delete) rather
 * than writing "" or 0. Returns `true` when it handled the commit.
 */
export function commitClearedField(
  inheritance: SettingRowInheritance | null,
  raw: string
): boolean {
  if (!inheritance || raw.trim() !== "") return false;
  if (!inheritance.inheriting) inheritance.clear?.();
  return true;
}
