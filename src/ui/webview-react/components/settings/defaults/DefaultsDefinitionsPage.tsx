import type { ScopedWriteSetting } from "@utils/presetLibraryWrites";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { StepPresetsSection } from "../StepPresetsSection";
import { ConditionPresetsCard } from "./ConditionPresetsCard";
import { WorktreePresetsCard } from "./WorktreePresetsCard";
import { settingsSearchSection } from "../settingsSearchAnchors";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: ScopedWriteSetting;
  onReset: (path: string) => void;
}

/**
 * Settings → Workflow → Definitions: the preset libraries every workflow can
 * draw on, and which presets new workflows start with. Variables have no
 * settings default, so the page says where they live.
 */
export function DefaultsDefinitionsPage(props: Props) {
  return (
    <div
      className="space-y-4"
      {...settingsSearchSection("workflow.definitions.presets")}
    >
      <p className="text-xs text-description-fg">
        Variables are set on each workflow.
      </p>
      <div className="border-t border-panel-border pt-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Presets
        </h3>
        <ConditionPresetsCard {...props} />
        <WorktreePresetsCard {...props} />
        <StepPresetsSection {...props} />
      </div>
    </div>
  );
}
