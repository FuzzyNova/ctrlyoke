import { createContext, useContext } from "react";
import type { SettingWriteScope } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  WithheldWorkspaceSetting,
} from "@root/types/WebviewMessageTypes";
import {
  resolveSettingLayerState,
  type SettingLayerState,
} from "./settingsLayerView";

export interface SettingsLayerContextValue {
  /** The merged settings plus each layer's own values (`settingsByScope`). */
  full: FullGlobalSettings;
  withheldWorkspaceSettings?: readonly WithheldWorkspaceSetting[];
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
  path: string | undefined,
  extraPaths?: readonly string[]
):
  | (SettingLayerState & { setActiveScope: (s: SettingWriteScope) => void })
  | null {
  const ctx = useContext(SettingsLayerContext);
  if (!ctx || !path || !ctx.full.settingsByScope) return null;
  const withheld = ctx.withheldWorkspaceSettings ?? [];
  const primary = resolveSettingLayerState(
    ctx.full,
    ctx.activeScope,
    path,
    withheld
  );
  // A row that edits several settings is set when the layer sets any of them.
  const states = [
    primary,
    ...(extraPaths ?? []).map((extra) =>
      resolveSettingLayerState(ctx.full, ctx.activeScope, extra, withheld)
    ),
  ];
  const own = states.find((state) => state.hasOwnValue);
  return {
    ...primary,
    hasOwnValue: own !== undefined,
    hasLayerValue: states.some((state) => state.hasLayerValue),
    ownValue: own?.ownValue,
    alsoSetIn: states.find((state) => state.alsoSetIn)?.alsoSetIn,
    setActiveScope: ctx.setActiveScope,
  };
}
