import { createContext, useContext } from "react";
import type { SettingsCatalogKey } from "./settingsCatalog";

interface SettingsSearchContextValue {
  matchIds: ReadonlySet<string>;
  activeMatchId: string | null;
}

const INACTIVE_SETTINGS_SEARCH: SettingsSearchContextValue = {
  matchIds: new Set(),
  activeMatchId: null,
};

export const SettingsSearchContext = createContext<SettingsSearchContextValue>(
  INACTIVE_SETTINGS_SEARCH
);

/**
 * Whether a setting row matches the open search. The matched words
 * themselves are highlighted by `useSettingsSearchHighlights`.
 */
export function useSettingMatch(settingKey?: SettingsCatalogKey) {
  const { matchIds, activeMatchId } = useContext(SettingsSearchContext);
  const isMatch = !!settingKey && matchIds.has(settingKey);
  return { isMatch, isActive: isMatch && activeMatchId === settingKey };
}
