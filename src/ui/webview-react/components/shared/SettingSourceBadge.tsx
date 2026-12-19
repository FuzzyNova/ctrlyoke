import type { SettingSource } from "@root/types/WebviewMessageTypes";
import {
  SETTING_SCOPES,
  SETTING_SOURCE_CLI,
} from "@root/types/DashboardConstants";

interface Props {
  source: SettingSource;
  /** Overrides the default "Set in … config" tooltip. */
  title?: string;
}

export function SettingSourceBadge({ source, title }: Props) {
  if (source === SETTING_SCOPES.DEFAULT) return null;

  const isCli = source === SETTING_SOURCE_CLI;
  const isWorkspace = source === SETTING_SCOPES.WORKSPACE;
  const label = isCli ? "command line" : isWorkspace ? "workspace" : "user";
  return (
    <span
      className={`inline-flex items-center px-1 py-0 text-xxs font-mono font-normal normal-case tracking-normal rounded-sm border leading-[14px] ${
        isCli
          ? "text-description-fg border-description-fg/50 bg-description-fg/10"
          : isWorkspace
            ? "text-scope-workspace border-scope-workspace/50 bg-scope-workspace/10"
            : "text-scope-user border-scope-user/50 bg-scope-user/10"
      }`}
      title={
        title ??
        (isCli
          ? "Overridden by ctrlyoke server command-line flags"
          : isWorkspace
            ? "Set in workspace config"
            : "Set in user config")
      }
    >
      {label}
    </span>
  );
}
