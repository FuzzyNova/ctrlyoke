import { createContext, useContext } from "react";
import type { SettingWriteScope } from "@root/types/DashboardConstants";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import {
  resolveSettingLayerState,
  type SettingLayerState,
} from "./settingsLayerView";

export interface SettingsLayerContextValue {
  /** The merged settings plus each layer's own values (`settingsByScope`). */
  full: FullGlobalSettings;
  activeScope: SettingWriteScope;
  setActiveScope: (scope: SettingWriteScope) => void;
}

/**
 * Provided by the settings drawer. Rows rendered outside it (dialogs, other
 * panels) see `null` and render exactly as they did before scope layers.
 */
export const SettingsLayerContext =
  createContext<SettingsLayerContextValue | null>(null);

/** The active layer's state for `path`, or `null` outside the drawer. */
export function useSettingLayerState(
  path: string | undefined
):
  | (SettingLayerState & { setActiveScope: (s: SettingWriteScope) => void })
  | null {
  const ctx = useContext(SettingsLayerContext);
  if (!ctx || !path || !ctx.full.settingsByScope) return null;
  return {
    ...resolveSettingLayerState(ctx.full, ctx.activeScope, path),
    setActiveScope: ctx.setActiveScope,
  };
}
