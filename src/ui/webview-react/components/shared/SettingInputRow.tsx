import { useMemo, type ReactNode } from "react";
import type {
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingSourceBadge } from "./SettingSourceBadge";
import {
  hasSettingSourceBadge,
  SettingResetButton,
} from "./SettingResetButton";
import { schemaAriaLabel, schemaTitle } from "@utils/schemaPropertyLabels";
import {
  SETTINGS_CATALOG,
  type SettingsCatalogEntry,
  type SettingsCatalogKey,
} from "@components/settings/settingsCatalog";
import { useSettingMatch } from "@components/settings/SettingsSearchContext";
import { HighlightedText } from "./HighlightedText";
import { SettingLayerHints } from "./SettingLayerHints";
import { useSettingLayerState } from "@components/settings/SettingsLayerContext";
import { describeInheritance } from "@components/settings/settingsLayerView";
import {
  SettingRowInheritanceContext,
  type SettingRowInheritance,
} from "./SettingRowInheritanceContext";

interface Props {
  label?: string;
  description?: string;
  id?: string;
  path?: string;
  settingKey?: SettingsCatalogKey;
  sources?: Record<string, SettingSource>;
  onReset?: (path: string) => void;
  /**
   * Other settings this row edits together with `settingKey`. The row counts
   * as set (dim off, Reset enabled) when the active layer sets any of them.
   */
  extraPaths?: readonly string[];
  activeScope?: SettingWriteScope;
  children: ReactNode;
}

export function SettingInputRow({
  label,
  description,
  id,
  path,
  settingKey,
  sources,
  onReset,
  extraPaths,
  activeScope,
  children,
}: Props) {
  const entry: SettingsCatalogEntry | undefined = settingKey
    ? SETTINGS_CATALOG[settingKey]
    : undefined;
  const resolvedLabel = entry?.label ?? label ?? "";
  const resolvedDescription = description ?? entry?.description;
  const resolvedPath = entry?.path ?? (settingKey ? undefined : path);
  const { isMatch, isActive, tokens } = useSettingMatch(settingKey);
  const source = resolvedPath && sources ? sources[resolvedPath] : undefined;
  const layer = useSettingLayerState(resolvedPath, extraPaths);
  const inheritance = useMemo<SettingRowInheritance | null>(() => {
    if (!layer || !resolvedPath) return null;
    return {
      ...describeInheritance(layer),
      inheriting: !layer.hasOwnValue,
      inheritedFrom: layer.inheritedFrom,
      inheritedEmpty:
        layer.inheritedValue === undefined ||
        layer.inheritedValue === null ||
        layer.inheritedValue === "",
      clear: onReset ? () => onReset(resolvedPath) : undefined,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields read
  }, [
    resolvedPath,
    layer?.hasOwnValue,
    layer?.inheritedFrom,
    layer?.inheritedValue,
    onReset,
  ]);

  return (
    <div
      className={`group${isMatch ? " rounded-xs bg-list-hover-bg/50" : ""}${isActive ? " outline-solid outline-1 outline-focus-border" : ""}`}
      data-settings-search-id={entry?.id}
    >
      <div className="flex items-center gap-1.5 mb-1">
        <label
          htmlFor={id}
          title={resolvedPath ? schemaTitle(resolvedPath) : resolvedDescription}
          className="text-xs text-description-fg"
        >
          <HighlightedText text={resolvedLabel} tokens={tokens} />
          {resolvedPath && (
            <span className="sr-only">
              {schemaAriaLabel(resolvedLabel, resolvedPath).slice(
                resolvedLabel.length
              )}
            </span>
          )}
        </label>
        {hasSettingSourceBadge(source) && (
          <SettingSourceBadge source={source} />
        )}
        <SettingLayerHints layer={layer} />
        {onReset && resolvedPath && (
          <SettingResetButton
            label={resolvedLabel}
            path={resolvedPath}
            source={
              layer?.hasOwnValue && extraPaths?.length ? activeScope : source
            }
            activeScope={activeScope}
            onReset={onReset}
          />
        )}
      </div>
      <SettingRowInheritanceContext.Provider value={inheritance}>
        {children}
      </SettingRowInheritanceContext.Provider>
      {resolvedDescription && (
        <p className="text-xs text-description-fg mt-1">
          <HighlightedText text={resolvedDescription} tokens={tokens} />
        </p>
      )}
    </div>
  );
}
