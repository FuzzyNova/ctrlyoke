import { applyPresetLibraryChanges } from "@utils/presetLibraryWrites";
import {
  PresetDefaultCheckbox,
  scopedPresetLibraryAfterEdit,
} from "../../shared/PresetDefaultCheckbox";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  BUILT_IN_CONDITION_PRESETS,
  getReservedConditionPresetNames,
} from "@root/types/BuiltInConditionPresets";
import {
  CONDITION_ACTIONS,
  CONDITION_USE_SITES,
  SETTING_PATHS,
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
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
  SettingResetButton,
  UsageGuardEditor,
  initialUsageGuard,
} from "../../shared";
import { ConditionPresetsEditor } from "../../shared/ConditionPresetsEditor";
import { Button } from "../../shared/Button";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { SettingSourceBadge } from "../../shared/SettingSourceBadge";
import { hasSettingSourceBadge } from "../../shared/SettingResetButton";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

function ObjectSettingHeader({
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

/** Width below which the presets card keeps the single-column accordion. */
const PRESETS_WIDE_THRESHOLD_PX = 560;
const BUILT_IN_NAMES = getReservedConditionPresetNames();
const BUILT_IN_PRESETS = BUILT_IN_CONDITION_PRESETS as Readonly<
  Record<string, ConditionPreset>
>;

function hasOwn(map: object, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, name);
}

/** Library entries after an edit of the combined (built-in + library) list. */
function libraryFromCombined(
  combined: Record<string, ConditionPreset>
): Record<string, ConditionPreset> {
  return Object.fromEntries(
    Object.entries(combined).filter(([name]) => !BUILT_IN_NAMES.includes(name))
  );
}

function ConditionPresetsCard({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const sources = settings.sources as Record<string, SettingSource>;
  const library = settings.conditionPresetsByScope?.[activeScope] ?? {};
  const otherScope =
    activeScope === SETTING_SCOPES.USER
      ? SETTING_SCOPES.WORKSPACE
      : SETTING_SCOPES.USER;
  const otherLibrary = settings.conditionPresetsByScope?.[otherScope] ?? {};
  const checked = settings.defaultConditionsByScope?.[activeScope] ?? [];
  const [containerRef, narrow] = useElementNarrow(PRESETS_WIDE_THRESHOLD_PX);
  // Built-ins are listed first and win over a hand-edited library entry of the
  // same name (decision 7); the schema reserves their names.
  const combined: Record<string, ConditionPreset> = {
    ...BUILT_IN_PRESETS,
    ...libraryFromCombined(otherLibrary),
    ...libraryFromCombined(library),
  };
  const unknownNames = checked.filter((name) => !hasOwn(combined, name));

  function writeDefaults(names: string[]) {
    onUpdate(SETTING_PATHS.DEFAULTS_CONDITIONS, names);
  }

  function handleChange(next: Record<string, ConditionPreset>) {
    const nextLibrary = scopedPresetLibraryAfterEdit(
      next,
      library,
      otherLibrary,
      BUILT_IN_NAMES
    );
    const removed = Object.keys(library).filter(
      (name) => !hasOwn(nextLibrary, name)
    );
    const added = Object.keys(nextLibrary).filter(
      (name) => !hasOwn(library, name)
    );
    applyPresetLibraryChanges(
      onUpdate,
      SETTING_PATHS.CONDITION_PRESETS,
      library,
      nextLibrary
    );
    // A rename is one name leaving and one arriving: the default follows it.
    if (
      removed.length === 1 &&
      added.length === 1 &&
      checked.includes(removed[0])
    ) {
      writeDefaults([
        ...new Set(checked.map((n) => (n === removed[0] ? added[0] : n))),
      ]);
    }
  }

  return (
    <div
      className="border border-panel-border rounded-sm p-3 group"
      data-settings-search-id="landmark:validation.conditionPresets"
    >
      <div
        className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
        title="Reusable condition presets for workflows."
      >
        <ObjectSettingHeader
          path={SETTING_PATHS.CONDITION_PRESETS}
          label="Condition Presets"
          sources={sources}
          activeScope={activeScope}
          onReset={() =>
            applyPresetLibraryChanges(
              onUpdate,
              SETTING_PATHS.CONDITION_PRESETS,
              library,
              {}
            )
          }
        />
      </div>
      <p className="text-xs text-description-fg mb-2">
        Named gates a workflow can attach to its steps. Check a preset to copy
        it into every new workflow; existing workflows are not changed. Built-in
        presets can&apos;t be edited, but you can duplicate one.
      </p>
      <div
        className="flex items-center gap-1.5 text-xs text-description-fg mb-2"
        data-settings-search-id="landmark:validation.defaultConditionPresets"
      >
        <span>Default for new workflows</span>
        {hasSettingSourceBadge(sources[SETTING_PATHS.DEFAULTS_CONDITIONS]) && (
          <SettingSourceBadge
            source={sources[SETTING_PATHS.DEFAULTS_CONDITIONS]}
          />
        )}
        <SettingResetButton
          label="Default Condition Presets"
          path={SETTING_PATHS.DEFAULTS_CONDITIONS}
          source={sources[SETTING_PATHS.DEFAULTS_CONDITIONS]}
          activeScope={activeScope}
          onReset={onReset}
        />
      </div>
      {unknownNames.length > 0 && (
        <ul
          className="mb-2 flex flex-col gap-1"
          data-testid="condition-presets-unknown"
        >
          {unknownNames.map((name) => (
            <li
              key={name}
              className="flex items-center gap-2 rounded-sm border border-border px-2 py-1 text-xs text-warning-fg"
            >
              <span className="min-w-0 flex-1">
                Unknown preset &apos;{name}&apos; is ignored
              </span>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Remove unknown preset ${name}`}
                onClick={() => writeDefaults(checked.filter((n) => n !== name))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div ref={containerRef}>
        <ConditionPresetsEditor
          idPrefix="global-condition-presets"
          value={combined}
          onChange={handleChange}
          readOnly={[
            ...BUILT_IN_NAMES,
            ...Object.keys(otherLibrary).filter(
              (name) => !hasOwn(library, name)
            ),
          ]}
          narrow={narrow}
          renderLeading={(name) => (
            <PresetDefaultCheckbox
              name={name}
              checked={checked}
              onChange={writeDefaults}
            />
          )}
          renderDetails={(name) =>
            hasOwn(otherLibrary, name) &&
            !hasOwn(library, name) &&
            !BUILT_IN_NAMES.includes(name) && (
              <span className="text-xs text-description-fg">
                {SETTING_WRITE_SCOPE_LABELS[otherScope]}
              </span>
            )
          }
        />
      </div>
    </div>
  );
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
  SETTINGS_CATALOG["landmark:validation.conditionPresets"];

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
    <div className="border border-panel-border rounded-sm p-3 group">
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
        />
      </div>
      <p className="text-xs text-description-fg mb-2">{description}</p>
      <div className="space-y-3">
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
            editPresetTitle="Edit this preset in Condition Presets below."
          />
        )}
      </div>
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
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />

      <ConditionPresetsCard
        settings={settings}
        activeScope={activeScope}
        onUpdate={onUpdate}
        onReset={onReset}
      />

      {/* Default Error Behavior */}
      <div className="border border-panel-border rounded-sm p-3 group">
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
          />
        </div>
        <p className="text-xs text-description-fg mb-3">
          What to do if the harness process crashes, errors, or exits early:
          stop, retry, or continue.
        </p>
        <ErrorBehaviorEditor
          schemaPath="defaults.errorBehavior"
          value={wf.errorBehavior}
          onChange={(updated) => onUpdate("defaults.errorBehavior", updated)}
          idPrefix="global-default-error"
        />
      </div>

      {/* Default Quota Guard */}
      <div className="border border-panel-border rounded-sm p-3 group">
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
          />
        </div>
        <p className="text-xs text-description-fg mb-2">
          Pause between steps before a harness runs out of quota, and resume
          when its window resets. Applies to every workflow that doesn&apos;t
          set its own quota guard.
        </p>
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
      </div>
    </div>
  );
}
