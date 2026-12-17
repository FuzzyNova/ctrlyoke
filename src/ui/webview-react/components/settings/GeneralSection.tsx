import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingToggleRow } from "../shared/SettingToggleRow";
import { SettingInputRow } from "../shared/SettingInputRow";
import { LocalNumberInput } from "../shared/LocalInputs";
import { LimitSelect } from "../shared/LimitSelect";
import { SettingColorInput } from "../shared/SettingColorInput";
import { CustomSelect } from "../shared/CustomSelect";
import {
  DEFAULT_COLLAPSED_TOOL_OUTPUT_LINE_COUNT,
  FONT_SIZE_LIMITS,
} from "@root/types/CtrlYokeSettings";
import {
  DEFAULT_FORMAT_OPTIONS_META,
  STEP_COLOR_MODE_OPTIONS_META,
  RERUN_CONFIRMATION_MODE_OPTIONS_META,
  OUTPUT_ANNOUNCEMENT_MODE_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import { STEP_COLOR_MODES } from "@root/types/DashboardConstants";
import { Button } from "../shared/Button";
import { SHOW_KEYBOARD_SHORTCUTS_SHORTCUT } from "@hooks/useKeyboardShortcutsKeyHandler";
import {
  READ_LAST_RESPONSE_SHORTCUT,
  READ_STEP_RESPONSE_SHORTCUT,
} from "@hooks/useReadLastResponseKeyHandler";
import { useKeyboardShortcutsStore } from "@store/keyboardShortcutsStore";
import { formatAltShortcut } from "@utils/platform";
import { FontSizeStepper } from "./FontSizeStepper";
import { EditorFontSizeSetting } from "./EditorFontSizeSetting";
import { SpellingSection } from "./SpellingSection";
import { MultiCheckboxDropdown } from "../shared/MultiCheckboxDropdown";
import { EVENT_KIND_OPTIONS } from "@utils/historyEventKindOptions";
import { normalizeHistoryEventKinds } from "@root/utils/HistoryEventKinds";
import { settingLabel } from "./settingsCatalog";
import { settingsSearchSection } from "./settingsSearchAnchors";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

export function GeneralSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const general = settings.settings.general;
  const ui = settings.settings.ui;
  const harnessColors = ui.harnessColors;
  const sources = settings.sources as Record<string, SettingSource>;
  const isMultiRoot = settings.isMultiRoot;

  const rowProps = { sources, onReset, activeScope };
  return (
    <div
      className="space-y-1"
      {...settingsSearchSection("general.workflowFiles")}
    >
      <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
        Workflow Files
      </h3>
      <SettingInputRow
        settingKey="general.defaultFormat"
        id="general-default-format"
        {...rowProps}
      >
        <CustomSelect
          id="general-default-format"
          value={general.defaultFormat}
          onChange={(v) => onUpdate("general.defaultFormat", v)}
          schemaPath="general.defaultFormat"
          options={toSelectOptions(
            DEFAULT_FORMAT_OPTIONS_META,
            "general.defaultFormat"
          )}
        />
      </SettingInputRow>
      <div
        className="pt-3 border-t border-panel-border mt-3"
        {...settingsSearchSection("general.sessionBehavior")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Session Behavior
        </h3>
        <SettingToggleRow
          settingKey="general.autoLoadRecentSession"
          checked={general.autoLoadRecentSession}
          onChange={(v) => onUpdate("general.autoLoadRecentSession", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="general.omitPreviouslyAttachedAgentsSkillsOnResume"
          checked={general.omitPreviouslyAttachedAgentsSkillsOnResume}
          onChange={(v) =>
            onUpdate("general.omitPreviouslyAttachedAgentsSkillsOnResume", v)
          }
          {...rowProps}
        />
      </div>
      <div
        className="pt-3 border-t border-panel-border mt-3"
        {...settingsSearchSection("general.fontSizes")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Font Sizes
        </h3>
        <SettingInputRow settingKey="ui.outputFontSize" {...rowProps}>
          <FontSizeStepper
            value={ui.outputFontSize}
            limits={FONT_SIZE_LIMITS.output}
            subject="output font size"
            onChange={(v) => onUpdate("ui.outputFontSize", v)}
          />
        </SettingInputRow>
        <EditorFontSizeSetting
          value={ui.editorFontSize}
          onUpdate={onUpdate}
          {...rowProps}
        />
      </div>
      <SpellingSection
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />
      <div
        className="pt-3 border-t border-panel-border mt-3"
        {...settingsSearchSection("general.uiPreferences")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          UI Preferences
        </h3>
        <SettingToggleRow
          settingKey="ui.showCliCommand"
          checked={ui.showCliCommand}
          onChange={(v) => onUpdate("ui.showCliCommand", v)}
          {...rowProps}
        />
        <SettingInputRow
          settingKey="ui.stepColorMode"
          id="ui-step-color-mode"
          {...rowProps}
        >
          <CustomSelect
            id="ui-step-color-mode"
            value={ui.stepColorMode}
            onChange={(v) => onUpdate("ui.stepColorMode", v)}
            schemaPath="ui.stepColorMode"
            options={toSelectOptions(
              STEP_COLOR_MODE_OPTIONS_META,
              "ui.stepColorMode"
            )}
          />
        </SettingInputRow>
        {ui.stepColorMode === STEP_COLOR_MODES.HARNESS && (
          <SettingInputRow
            settingKey="ui.harnessColors.script"
            id="ui-step-colors-script"
            {...rowProps}
          >
            <SettingColorInput
              id="ui-step-colors-script"
              value={harnessColors.script}
              onCommit={(color) => onUpdate("ui.harnessColors.script", color)}
              title="Script step color"
            />
          </SettingInputRow>
        )}
        <SettingToggleRow
          settingKey="ui.showCostEstimates"
          checked={ui.showCostEstimates}
          onChange={(v) => onUpdate("ui.showCostEstimates", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.showHeadlessPermissionWarning"
          checked={ui.showHeadlessPermissionWarning}
          onChange={(v) => onUpdate("ui.showHeadlessPermissionWarning", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.autoFocusOutputOnExecution"
          checked={ui.autoFocusOutputOnExecution}
          onChange={(v) => onUpdate("ui.autoFocusOutputOnExecution", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.openPromptsInSecondGroup"
          checked={ui.openPromptsInSecondGroup}
          onChange={(v) => onUpdate("ui.openPromptsInSecondGroup", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.respectGitignoreForCompletions"
          checked={ui.respectGitignoreForCompletions}
          onChange={(v) => onUpdate("ui.respectGitignoreForCompletions", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.autoExpandEditorWhenTyping"
          checked={ui.autoExpandEditorWhenTyping}
          onChange={(v) => onUpdate("ui.autoExpandEditorWhenTyping", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.wordWrap"
          checked={ui.wordWrap}
          onChange={(v) => onUpdate("ui.wordWrap", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.atomicContextReferences"
          checked={ui.atomicContextReferences}
          onChange={(v) => onUpdate("ui.atomicContextReferences", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.useAbsolutePathReferences"
          {...{
            description: isMultiRoot
              ? "Forced on — multiple workspace folders are open."
              : "Send absolute file paths to the harness/model instead of relative paths. Stored workflow text always stays relative.",
          }}
          checked={isMultiRoot ? true : ui.useAbsolutePathReferences}
          onChange={(v) => onUpdate("ui.useAbsolutePathReferences", v)}
          disabled={isMultiRoot}
          {...rowProps}
        />
        <SettingInputRow
          settingKey="ui.collapsedToolOutputLineCount"
          id="ui-collapsed-tool-output-line-count"
          {...rowProps}
        >
          <LocalNumberInput
            id="ui-collapsed-tool-output-line-count"
            min={1}
            value={ui.collapsedToolOutputLineCount}
            onCommit={(v) => onUpdate("ui.collapsedToolOutputLineCount", v)}
            parse={(v) => {
              const parsed = parseInt(v, 10);
              return Number.isFinite(parsed)
                ? Math.max(1, parsed)
                : DEFAULT_COLLAPSED_TOOL_OUTPUT_LINE_COUNT;
            }}
            className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
          />
        </SettingInputRow>
        <SettingInputRow
          settingKey="ui.outputHiddenEventKinds"
          id="ui-output-hidden-event-kinds"
          {...rowProps}
        >
          <MultiCheckboxDropdown
            id="ui-output-hidden-event-kinds"
            selectedValues={normalizeHistoryEventKinds(
              ui.outputHiddenEventKinds
            )}
            onChange={(values) => onUpdate("ui.outputHiddenEventKinds", values)}
            options={EVENT_KIND_OPTIONS}
            placeholder="Show every event type"
            triggerAriaLabel={settingLabel("ui.outputHiddenEventKinds")}
            dropdownMinWidth={220}
          />
        </SettingInputRow>
        <SettingInputRow
          settingKey="ui.outputVirtualizationRowThreshold"
          id="ui-output-virtualization-row-threshold"
          {...rowProps}
        >
          <LimitSelect
            id="ui-output-virtualization-row-threshold"
            label={settingLabel("ui.outputVirtualizationRowThreshold")}
            path="ui.outputVirtualizationRowThreshold"
            value={ui.outputVirtualizationRowThreshold}
            onChange={(v) => onUpdate("ui.outputVirtualizationRowThreshold", v)}
            mode="never"
            min={0}
            customFallback={200}
          />
        </SettingInputRow>
        <SettingToggleRow
          settingKey="ui.confirmDeleteOperations"
          checked={ui.confirmDeleteOperations}
          onChange={(v) => onUpdate("ui.confirmDeleteOperations", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.confirmResetOperations"
          checked={ui.confirmResetOperations}
          onChange={(v) => onUpdate("ui.confirmResetOperations", v)}
          {...rowProps}
        />
        <SettingToggleRow
          settingKey="ui.confirmContinuationDiscardOperations"
          checked={ui.confirmContinuationDiscardOperations}
          onChange={(v) =>
            onUpdate("ui.confirmContinuationDiscardOperations", v)
          }
          {...rowProps}
        />
        <SettingInputRow
          settingKey="ui.confirmRerunOperations"
          id="ui-confirm-rerun-operations"
          {...rowProps}
        >
          <CustomSelect
            id="ui-confirm-rerun-operations"
            value={ui.confirmRerunOperations}
            onChange={(v) => onUpdate("ui.confirmRerunOperations", v)}
            schemaPath="ui.confirmRerunOperations"
            options={toSelectOptions(
              RERUN_CONFIRMATION_MODE_OPTIONS_META,
              "ui.confirmRerunOperations"
            )}
          />
        </SettingInputRow>
        <SettingToggleRow
          settingKey="ui.hideGitIgnoredFiles"
          checked={ui.hideGitIgnoredFiles}
          onChange={(v) => onUpdate("ui.hideGitIgnoredFiles", v)}
          {...rowProps}
        />
      </div>
      <div
        className="pt-3 border-t border-panel-border mt-3"
        {...settingsSearchSection("general.accessibility")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Accessibility
        </h3>
        <SettingInputRow
          settingKey="ui.accessibility.outputAnnouncements"
          id="ui-accessibility-output-announcements"
          {...rowProps}
        >
          <CustomSelect
            id="ui-accessibility-output-announcements"
            value={ui.accessibility.outputAnnouncements}
            onChange={(v) =>
              onUpdate("ui.accessibility.outputAnnouncements", v)
            }
            schemaPath="ui.accessibility.outputAnnouncements"
            options={toSelectOptions(
              OUTPUT_ANNOUNCEMENT_MODE_OPTIONS_META,
              "ui.accessibility.outputAnnouncements"
            )}
          />
        </SettingInputRow>
        <SettingToggleRow
          settingKey="ui.accessibility.terminalScreenReaderMode"
          checked={ui.accessibility.terminalScreenReaderMode}
          onChange={(v) =>
            onUpdate("ui.accessibility.terminalScreenReaderMode", v)
          }
          {...rowProps}
        />
        <p className="mt-3 text-xs text-description-fg">
          {formatAltShortcut(READ_LAST_RESPONSE_SHORTCUT)} reads the last
          response. {formatAltShortcut(READ_STEP_RESPONSE_SHORTCUT)} picks a
          step to read.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-2"
          aria-keyshortcuts={SHOW_KEYBOARD_SHORTCUTS_SHORTCUT.label}
          onClick={() => useKeyboardShortcutsStore.getState().open()}
        >
          View keyboard shortcuts (
          {formatAltShortcut(SHOW_KEYBOARD_SHORTCUTS_SHORTCUT)})
        </Button>
      </div>
    </div>
  );
}
