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
}: {
  path: string;
  label: string;
  sources: Record<string, SettingSource>;
  activeScope: SettingWriteScope;
  onReset: (path: string) => void;
}) {
  const source = sources[path];

  return (
    <div className="flex items-center gap-1.5">
      <span>{label}</span>
      {hasSettingSourceBadge(source) && <SettingSourceBadge source={source} />}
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
