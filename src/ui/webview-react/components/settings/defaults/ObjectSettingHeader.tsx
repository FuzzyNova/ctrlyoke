import type {
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingResetButton } from "../../shared";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { SettingLayerHints } from "../../shared/SettingLayerHints";
import { useSettingLayerState } from "../SettingsLayerContext";
import { hasSettingSourceBadge } from "../../shared/SettingResetButton";

export function ObjectSettingHeader({
  path,
  label,
  sources,
  activeScope,
  onReset,
  showSourceBadge = true,
  layerHints = false,
}: {
  path: string;
  label: string;
  sources: Record<string, SettingSource>;
  activeScope: SettingWriteScope;
  onReset: (path: string) => void;
  /** Off for libraries whose entries each carry their own scope badge. */
  showSourceBadge?: boolean;
  /**
   * Say whether the active scope layer inherits this object, and whether the
   * other layer also sets it. For an aggregate setting that is one value; the
   * preset libraries merge both scopes and leave it off.
   */
  layerHints?: boolean;
}) {
  const source = sources[path];
  const layer = useSettingLayerState(layerHints ? path : undefined);

  return (
    <div className="flex items-center gap-1.5">
      <span>{label}</span>
      {showSourceBadge && hasSettingSourceBadge(source) && (
        <SettingSourceBadge source={source} />
      )}
      <SettingLayerHints layer={layer} />
      <SettingResetButton
        label={label}
        path={path}
        source={source}
        activeScope={activeScope}
        onReset={onReset}
      />
    </div>
  );
}
