import {
  CONDITION_ACTIONS,
  CONDITION_USE_SITES,
  SETTING_PATHS,
} from "@root/types/DashboardConstants";
import {
  isConditionPresetReference,
  settingsConditionLibrary,
  type DefaultConditionSite,
} from "@root/types/SettingsDefaultConditions";
import {
  CONDITION_SOURCE_KINDS,
  conditionSourceOf,
  type ConditionSource,
} from "@utils/conditionPresetUi";
import { useUiStore } from "@store/uiStore";
import { SETTINGS_CATALOG } from "../settingsCatalog";
import { ConditionSourceSelect } from "../../shared/ConditionSourceSelect";
import { PresetReferenceSummary } from "../../shared/PresetReferenceSummary";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import {
  AnimatedSection,
  ErrorBehaviorEditor,
  ScriptConditionEditor,
  type ScriptConditionValue,
  UsageGuardEditor,
  initialUsageGuard,
  InheritedDim,
} from "../../shared";
import { ObjectSettingHeader } from "./ObjectSettingHeader";
import { settingsSearchSection } from "../settingsSearchAnchors";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

/** The settings path, empty custom value and editor variant for each site. */
const DEFAULT_CONDITION_FIELDS = {
  [CONDITION_USE_SITES.PRE_CONDITION]: {
    key: "preCondition",
    path: SETTING_PATHS.DEFAULTS_PRE_CONDITION,
    emptyCustom: { script: "", onFail: CONDITION_ACTIONS.SKIP_PROMPT },
  },
  [CONDITION_USE_SITES.END_CONDITION]: {
    key: "endCondition",
    path: SETTING_PATHS.DEFAULTS_END_CONDITION,
    emptyCustom: { script: "" },
  },
} as const;

const PRESETS_CARD_TARGET =
  SETTINGS_CATALOG["landmark:definitions.conditionPresets"];

/**
 * A default pre- or end condition: None, a built-in or library preset that
 * fits the field (stored as a `{ use }` reference, settings v3), or a custom
 * condition. The same source select as the workflow properties panel, without
 * Inherit: a settings default has nothing above it.
 */
function DefaultConditionCard<Site extends DefaultConditionSite>({
  site,
  label,
  title,
  description,
  idPrefix,
  searchId,
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props & {
  site: Site;
  label: string;
  title: string;
  description: string;
  idPrefix: string;
  searchId: string;
}) {
  const sources = settings.sources as Record<string, SettingSource>;
  const { key, path, emptyCustom } = DEFAULT_CONDITION_FIELDS[site];
  const value = settings.settings.defaults[key] ?? null;
  const presets = settingsConditionLibrary(settings.settings.conditionPresets);
  const source = conditionSourceOf(value);
  const selectId = `${idPrefix}-mode`;

  function handleSourceChange(next: ConditionSource) {
    if (next.kind === CONDITION_SOURCE_KINDS.NONE) onUpdate(path, null);
    if (next.kind === CONDITION_SOURCE_KINDS.PRESET)
      onUpdate(path, { use: next.name });
    if (next.kind === CONDITION_SOURCE_KINDS.CUSTOM)
      onUpdate(path, emptyCustom);
  }

  return (
    <div
      className="border border-panel-border rounded-sm p-3 group"
      {...settingsSearchSection(searchId)}
    >
      <div
        className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
        title={title}
      >
        <ObjectSettingHeader
          path={path}
          label={label}
          sources={sources}
          activeScope={activeScope}
          onReset={onReset}
          layerHints
        />
      </div>
      <p className="text-xs text-description-fg mb-2">{description}</p>
      <InheritedDim path={path} className="space-y-3">
        <ConditionSourceSelect
          id={selectId}
          schemaPath={path}
          triggerAriaLabel={label}
          site={site}
          conditions={presets}
          value={source}
          onChange={handleSourceChange}
        />
        <AnimatedSection
          visible={source.kind === CONDITION_SOURCE_KINDS.CUSTOM}
        >
          {value !== null && !isConditionPresetReference(value) && (
            <ScriptConditionEditor
              variant={site}
              schemaPath={path}
              value={value as ScriptConditionValue}
              onChange={(updated) => onUpdate(path, updated)}
              idPrefix={idPrefix}
            />
          )}
        </AnimatedSection>
        {isConditionPresetReference(value) && (
          <PresetReferenceSummary
            reference={value}
            conditions={presets}
            site={site}
            onChange={(next) => onUpdate(path, next)}
            onCustomize={(condition) => onUpdate(path, condition)}
            idPrefix={idPrefix}
            onEditPreset={() =>
              useUiStore.getState().revealGlobalSetting(PRESETS_CARD_TARGET)
            }
            editPresetTitle="Edit this preset in Condition Presets on the Definitions page."
          />
        )}
      </InheritedDim>
    </div>
  );
}

export function DefaultsValidationPage({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const wf = settings.settings.defaults;

  function handleUsageGuardToggle(enabled: boolean) {
    onUpdate(
      "defaults.usageGuard",
      enabled ? initialUsageGuard(wf.usageGuard) : null
    );
  }

  return (
    <div className="space-y-4">
      <DefaultConditionCard
        site={CONDITION_USE_SITES.PRE_CONDITION}
        label="Default Pre-Condition"
        title="Default pre-condition gate applied to all new workflows."
        description="Script gate that runs before each prompt. Prompts can override or disable it."
        idPrefix="global-default-pre"
        searchId="workflow.validation.preCondition"
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />

      <DefaultConditionCard
        site={CONDITION_USE_SITES.END_CONDITION}
        label="Default End Condition"
        title="Default end condition applied to all new workflows."
        description="Use to validate each prompt's work and determine whether it should be re-run."
        idPrefix="global-default-end"
        searchId="workflow.validation.endCondition"
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />

      {/* Default Error Behavior */}
      <div
        className="border border-panel-border rounded-sm p-3 group"
        {...settingsSearchSection("workflow.validation.errorBehavior")}
      >
        <div
          className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
          title="Default harness failure policy applied to all new workflows."
        >
          <ObjectSettingHeader
            path="defaults.errorBehavior"
            label="Default Error Behavior"
            sources={sources}
            activeScope={activeScope}
            onReset={onReset}
            layerHints
          />
        </div>
        <p className="text-xs text-description-fg mb-3">
          What to do if the harness process crashes, errors, or exits early:
          stop, retry, or continue.
        </p>
        <InheritedDim path="defaults.errorBehavior">
          <ErrorBehaviorEditor
            schemaPath="defaults.errorBehavior"
            value={wf.errorBehavior}
            onChange={(updated) => onUpdate("defaults.errorBehavior", updated)}
            idPrefix="global-default-error"
          />
        </InheritedDim>
      </div>

      {/* Default Quota Guard */}
      <div
        className="border border-panel-border rounded-sm p-3 group"
        {...settingsSearchSection("workflow.validation.quotaGuard")}
      >
        <div
          className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
          title="Default quota guard for workflows that set none of their own."
        >
          <input
            type="checkbox"
            aria-label="Enable Default Quota Guard"
            checked={wf.usageGuard != null}
            onChange={(e) => handleUsageGuardToggle(e.target.checked)}
            className="w-4 h-4 accent-focus-border cursor-pointer"
          />
          <ObjectSettingHeader
            path="defaults.usageGuard"
            label="Default Quota Guard"
            sources={sources}
            activeScope={activeScope}
            onReset={onReset}
            layerHints
          />
        </div>
        <p className="text-xs text-description-fg mb-2">
          Pause between steps before a harness runs out of quota, and resume
          when its window resets. Applies to every workflow that doesn&apos;t
          set its own quota guard.
        </p>
        <InheritedDim path="defaults.usageGuard">
          <AnimatedSection visible={wf.usageGuard != null}>
            {wf.usageGuard && (
              <UsageGuardEditor
                value={wf.usageGuard}
                onChange={(updated) => onUpdate("defaults.usageGuard", updated)}
                schemaPath="defaults.usageGuard"
                idPrefix="global-default-usage-guard"
              />
            )}
          </AnimatedSection>
        </InheritedDim>
      </div>
    </div>
  );
}
