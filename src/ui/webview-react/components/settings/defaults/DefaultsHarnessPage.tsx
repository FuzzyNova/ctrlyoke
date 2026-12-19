import {
  PRIOR_CONTEXT_KEYWORDS,
  reasoningEffortSelectionFromValue,
  reasoningEffortSelectOptions,
  reasoningEffortValueFromSelection,
  WORKTREE_KEEP_HELP_TEXT,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import { toWorktreeObjectConfig } from "@root/utils/WorktreeConfigShape";
import { isWorktreePresetReference } from "@root/types/WorktreePresetResolver";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";
import { agentWarning, skillsWarning } from "@utils/dropdownValidation";
import { CustomSelect } from "../../shared/CustomSelect";
import { toAgentSelectOption } from "../../shared/agentSelectOptions";
import { toSkillSelectOption } from "../../shared/skillSelectOptions";
import { MultiCheckboxDropdown } from "../../shared/MultiCheckboxDropdown";
import { SettingInputRow } from "../../shared/SettingInputRow";
import { InheritedDim } from "../../shared/InheritedDim";
import { SettingRowInheritanceBoundary } from "../../shared/SettingRowInheritanceBoundary";
import { SettingToggleRow } from "../../shared/SettingToggleRow";
import { PriorContextSelect } from "../../shared/PriorContextSelect";
import { SecretGrantsEditor } from "../../shared/SecretGrantsEditor";
import {
  EXECUTION_MODE_OPTIONS_META,
  WORKTREE_SELECTION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import { HarnessesSection } from "../HarnessesSection";
import { WorktreeConfigEditor } from "../../shared/WorktreeConfigEditor";
import { settingsWorktreeLibrary } from "@root/types/SettingsDefaultWorktree";
import { SETTINGS_CATALOG } from "../settingsCatalog";
import { settingsSearchSection } from "../settingsSearchAnchors";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

export function DefaultsHarnessPage({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const wf = settings.settings.defaults;
  const worktree = isWorktreePresetReference(wf.worktree)
    ? false
    : toWorktreeObjectConfig(wf.worktree);
  const availableAgents = useSettingsStore((s) => s.availableAgents);
  const availableSkills = useSettingsStore((s) => s.availableSkills);
  const rowProps = { sources, onReset, activeScope };
  const agentWarn = agentWarning(wf.agent, availableAgents);
  const skillsWarn = skillsWarning(wf.skills, availableSkills);

  return (
    <div className="space-y-4">
      <HarnessesSection
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />
      <div
        className="border-t border-panel-border pt-4 space-y-3"
        {...settingsSearchSection("workflow.harness.execution")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Execution Defaults
        </h3>
        <SettingInputRow
          settingKey="defaults.executionMode"
          id="defaults-execution-mode"
          {...rowProps}
        >
          <CustomSelect
            id="defaults-execution-mode"
            value={wf.executionMode}
            onChange={(v) => onUpdate("defaults.executionMode", v)}
            schemaPath="defaults.executionMode"
            options={toSelectOptions(
              EXECUTION_MODE_OPTIONS_META,
              "defaults.executionMode"
            )}
          />
        </SettingInputRow>
        <SettingInputRow
          settingKey="defaults.reasoningEffort"
          id="defaults-reasoning-effort"
          {...rowProps}
        >
          <CustomSelect
            id="defaults-reasoning-effort"
            value={reasoningEffortSelectionFromValue(wf.reasoningEffort)}
            onChange={(v) =>
              onUpdate(
                "defaults.reasoningEffort",
                // A default always has a value: Harness default is null.
                reasoningEffortValueFromSelection(v) ?? null
              )
            }
            schemaPath="defaults.reasoningEffort"
            options={reasoningEffortSelectOptions(
              undefined,
              wf.reasoningEffort
            )}
          />
        </SettingInputRow>
      </div>
      <div
        className="border-t border-panel-border pt-4 space-y-3"
        {...settingsSearchSection("workflow.harness.session")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Session Defaults
        </h3>
        <SettingToggleRow
          settingKey="defaults.resumeSession"
          checked={wf.resumeSession}
          onChange={(v) => onUpdate("defaults.resumeSession", v)}
          {...rowProps}
        />
        <SettingInputRow
          settingKey="defaults.priorContext"
          id="defaults-prior-context"
          {...rowProps}
        >
          {/* The shared select, so Custom ranges and Previous N defaults
              display and edit as themselves instead of reading as "None". */}
          <InheritedDim>
            <PriorContextSelect
              id="defaults-prior-context"
              value={wf.priorContext}
              // A default always has a value: clearing a custom range means none.
              onChange={(v) =>
                onUpdate(
                  "defaults.priorContext",
                  v ?? PRIOR_CONTEXT_KEYWORDS.NONE
                )
              }
              schemaPath="defaults.priorContext"
              allowRunAddress={false}
            />
          </InheritedDim>
        </SettingInputRow>
      </div>
      <div
        className="border-t border-panel-border pt-4 space-y-3"
        {...settingsSearchSection("workflow.harness.worktree")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Worktree Defaults
        </h3>
        <SettingInputRow
          settingKey="defaults.worktree"
          id="defaults-worktree-mode"
          {...rowProps}
        >
          <span data-settings-search-id="defaults.worktree.directory" />
          <span data-settings-search-id="defaults.worktree.branch" />
          <span data-settings-search-id="defaults.worktree.base" />
          <span data-settings-search-id="defaults.worktree.setup" />
          <span data-settings-search-id="defaults.worktree.keep" />
          <span data-settings-search-id="defaults.worktree.merge" />
          <InheritedDim>
            <SettingRowInheritanceBoundary>
              <WorktreeConfigEditor
                idPrefix="defaults"
                label="Worktree mode"
                value={wf.worktree}
                options={toSelectOptions(
                  WORKTREE_SELECTION_OPTIONS_META,
                  "defaults.worktree"
                )}
                seedDefaults={undefined}
                presets={settingsWorktreeLibrary(
                  settings.settings.worktreePresets
                )}
                onChange={(next) => onUpdate("defaults.worktree", next)}
              />
            </SettingRowInheritanceBoundary>
          </InheritedDim>
          {worktree !== false && worktree.mode === WORKTREE_MODES.MANAGED && (
            <>
              <p className="text-xs text-description-fg">
                {WORKTREE_KEEP_HELP_TEXT}
              </p>
              <p className="text-xs text-description-fg">
                {SETTINGS_CATALOG["defaults.worktree.merge"].description}
              </p>
            </>
          )}
        </SettingInputRow>
      </div>
      <div
        className="border-t border-panel-border pt-4 space-y-3"
        {...settingsSearchSection("workflow.harness.agentSkill")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Agent & Skill Defaults
        </h3>
        <SettingInputRow
          settingKey="defaults.agent"
          id="defaults-agent"
          {...rowProps}
        >
          <CustomSelect
            id="defaults-agent"
            value={wf.agent || ""}
            onChange={(v) => onUpdate("defaults.agent", v)}
            schemaPath="defaults.agent"
            options={[
              { value: "", label: "None" },
              ...availableAgents.map((agent) =>
                toAgentSelectOption(agent, agent.name)
              ),
            ]}
            warning={agentWarn ?? undefined}
          />
        </SettingInputRow>
        <SettingInputRow
          settingKey="defaults.skills"
          id="defaults-skills"
          {...rowProps}
        >
          <InheritedDim>
            <MultiCheckboxDropdown
              id="defaults-skills"
              selectedValues={wf.skills}
              onChange={(values) => onUpdate("defaults.skills", values)}
              options={availableSkills.map(toSkillSelectOption)}
              placeholder="No skills selected"
              warning={skillsWarn ?? undefined}
            />
          </InheritedDim>
        </SettingInputRow>
        <SettingInputRow
          settingKey="defaults.secrets"
          id="defaults-secrets-control"
          {...rowProps}
        >
          <InheritedDim>
            <SettingRowInheritanceBoundary>
              <SecretGrantsEditor
                value={wf.secrets ?? []}
                inheritedValue={[]}
                onChange={(value) => onUpdate("defaults.secrets", value)}
                idPrefix="defaults-secrets"
                title="Secret environment-variable names granted to new workflows by default."
                hideLabel
              />
            </SettingRowInheritanceBoundary>
          </InheritedDim>
        </SettingInputRow>
      </div>
    </div>
  );
}
