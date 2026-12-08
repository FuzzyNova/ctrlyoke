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
import { SettingAlsoSetHint } from "./SettingAlsoSetHint";
import { useSettingLayerState } from "@components/settings/SettingsLayerContext";
import { describeInheritance } from "@components/settings/settingsLayerView";

interface Props {
  label?: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  // Optional badge + reset
  path?: string;
  settingKey?: SettingsCatalogKey;
  sources?: Record<string, SettingSource>;
  onReset?: (path: string) => void;
  activeScope?: SettingWriteScope;
}

export function SettingToggleRow({
  label,
  description,
  checked,
  onChange,
  disabled,
  path,
  settingKey,
  sources,
  onReset,
  activeScope,
}: Props) {
  const entry: SettingsCatalogEntry | undefined = settingKey
    ? SETTINGS_CATALOG[settingKey]
    : undefined;
  const resolvedLabel = entry?.label ?? label ?? "";
  const resolvedDescription = description ?? entry?.description;
  const resolvedPath = entry?.path ?? (settingKey ? undefined : path);
  const { isMatch, isActive, tokens } = useSettingMatch(settingKey);
  const source = resolvedPath && sources ? sources[resolvedPath] : undefined;
  const layer = useSettingLayerState(resolvedPath);
  const inherited =
    layer && !layer.hasOwnValue ? describeInheritance(layer) : null;

  return (
    <label
      data-settings-search-id={entry?.id}
      title={resolvedPath ? schemaTitle(resolvedPath) : resolvedDescription}
      className={`flex items-start gap-3 py-2 group ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}${isMatch ? " rounded-xs bg-list-hover-bg/50" : ""}${isActive ? " outline-solid outline-1 outline-focus-border" : ""}`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        aria-label={
          resolvedPath
            ? schemaAriaLabel(resolvedLabel, resolvedPath)
            : undefined
        }
        title={resolvedPath ? schemaTitle(resolvedPath) : undefined}
        className={`mt-0.5 w-4 h-4 accent-focus-border shrink-0 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}${inherited ? " opacity-50" : ""}`}
      />
      <span className="flex flex-col flex-1 min-w-0">
        <span className="flex items-center gap-1.5 flex-wrap">
          <span className="text-sm text-foreground">
            <HighlightedText text={resolvedLabel} tokens={tokens} />
          </span>
          {hasSettingSourceBadge(source) && (
            <SettingSourceBadge source={source} />
          )}
          {inherited && (
            <span
              className="text-xxs italic text-description-fg"
              title={inherited.text}
            >
              {inherited.label}
            </span>
          )}
          {layer?.alsoSetIn && (
            <SettingAlsoSetHint
              scope={layer.alsoSetIn}
              onSwitch={layer.setActiveScope}
            />
          )}
        </span>
        {resolvedDescription && (
          <span className="text-xs text-description-fg mt-0.5">
            <HighlightedText text={resolvedDescription} tokens={tokens} />
          </span>
        )}
      </span>
      {onReset && resolvedPath && (
        <SettingResetButton
          label={resolvedLabel}
          path={resolvedPath}
          source={source}
          activeScope={activeScope}
          onReset={onReset}
          className="shrink-0 mt-0.5"
        />
      )}
    </label>
  );
}
