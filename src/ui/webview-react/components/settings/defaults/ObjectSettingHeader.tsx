import type {
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingResetButton } from "../../shared";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { hasSettingSourceBadge } from "../../shared/SettingResetButton";

export function ObjectSettingHeader({
  path,
  label,
  sources,
  activeScope,
  onReset,
  showSourceBadge = true,
}: {
  path: string;
  label: string;
  sources: Record<string, SettingSource>;
  activeScope: SettingWriteScope;
  onReset: (path: string) => void;
  /** Off for libraries whose entries each carry their own scope badge. */
  showSourceBadge?: boolean;
}) {
  const source = sources[path];

  return (
    <div className="flex items-center gap-1.5">
      <span>{label}</span>
      {showSourceBadge && hasSettingSourceBadge(source) && (
        <SettingSourceBadge source={source} />
      )}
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
