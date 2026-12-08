import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import type { UserHookConfig } from "@root/types/CtrlYokeTypes";
import { HooksEditor } from "../../shared/HooksEditor";
import { SettingInputRow } from "../../shared/SettingInputRow";
import { InheritedDim } from "../../shared/InheritedDim";
import { SettingRowInheritanceBoundary } from "../../shared/SettingRowInheritanceBoundary";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

export function DefaultsHooksPage({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const hooks = settings.settings.defaults.hooks as UserHookConfig[];
  const rowProps = { sources, onReset, activeScope };

  return (
    <div className="space-y-4">
      <SettingInputRow settingKey="defaults.hooks" {...rowProps}>
        <InheritedDim>
          <SettingRowInheritanceBoundary>
            <HooksEditor
              schemaPath="defaults.hooks"
              value={hooks.length > 0 ? hooks : null}
              onChange={(value) => onUpdate("defaults.hooks", value ?? [])}
              showDefault={false}
            />
          </SettingRowInheritanceBoundary>
        </InheritedDim>
      </SettingInputRow>
    </div>
  );
}
