import { useState } from "react";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  BUILT_IN_CONDITION_PRESETS,
  getReservedConditionPresetNames,
} from "@root/types/BuiltInConditionPresets";
import {
  SETTING_PATHS,
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
} from "@root/types/DashboardConstants";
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
    const nextLibrary = Object.fromEntries(
      Object.entries(libraryFromCombined(next)).filter(
        ([name]) => hasOwn(library, name) || !hasOwn(otherLibrary, name)
      )
    );
    const removed = Object.keys(library).filter(
      (name) => !hasOwn(nextLibrary, name)
    );
    const added = Object.keys(nextLibrary).filter(
      (name) => !hasOwn(library, name)
    );
    onUpdate(SETTING_PATHS.CONDITION_PRESETS, nextLibrary);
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
          onReset={onReset}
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
            <>
              {hasOwn(otherLibrary, name) &&
                !hasOwn(library, name) &&
                !BUILT_IN_NAMES.includes(name) && (
                  <span className="text-xs">
                    {SETTING_WRITE_SCOPE_LABELS[otherScope]}
                  </span>
                )}
              <input
                type="checkbox"
                aria-label={`Use ${name} as a default for new workflows`}
                checked={checked.includes(name)}
                onChange={(e) =>
                  writeDefaults(
                    e.target.checked
                      ? [...checked, name]
                      : checked.filter((n) => n !== name)
                  )
                }
                className="mt-0.5 w-4 h-4 accent-focus-border cursor-pointer"
              />
            </>
          )}
        />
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

  const [preConditionEnabled, setPreConditionEnabled] = useState(
    wf.preCondition !== null && wf.preCondition !== undefined
  );
  const [endConditionEnabled, setEndConditionEnabled] = useState(
    wf.endCondition !== null && wf.endCondition !== undefined
  );

  function handlePreConditionToggle(enabled: boolean) {
    setPreConditionEnabled(enabled);
    if (!enabled) {
      onUpdate("defaults.preCondition", null);
    } else {
      const initial = wf.preCondition ?? { script: "", onFail: "skipPrompt" };
      onUpdate("defaults.preCondition", initial);
    }
  }

  function handleUsageGuardToggle(enabled: boolean) {
    onUpdate(
      "defaults.usageGuard",
      enabled ? initialUsageGuard(wf.usageGuard) : null
    );
  }

  function handleEndConditionToggle(enabled: boolean) {
    setEndConditionEnabled(enabled);
    if (!enabled) {
      onUpdate("defaults.endCondition", null);
    } else {
      const initial = wf.endCondition ?? { script: "" };
      onUpdate("defaults.endCondition", initial);
    }
  }

  return (
    <div className="space-y-4">
      {/* Default Pre-Condition */}
      <div className="border border-panel-border rounded-sm p-3 group">
        <div
          className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
          title="Default pre-condition gate applied to all new workflows."
        >
          <input
            type="checkbox"
            checked={preConditionEnabled}
            onChange={(e) => handlePreConditionToggle(e.target.checked)}
            className="w-4 h-4 accent-focus-border cursor-pointer"
          />
          <ObjectSettingHeader
            path="defaults.preCondition"
            label="Default Pre-Condition"
            sources={sources}
            activeScope={activeScope}
            onReset={onReset}
          />
        </div>
        <p className="text-xs text-description-fg mb-2">
          Script gate that runs before each prompt. Prompts can override or
          disable it.
        </p>
        <AnimatedSection visible={preConditionEnabled}>
          <ScriptConditionEditor
            variant="preCondition"
            schemaPath="defaults.preCondition"
            value={(wf.preCondition ?? null) as ScriptConditionValue | null}
            onChange={(updated) => onUpdate("defaults.preCondition", updated)}
            idPrefix="global-default-pre"
          />
        </AnimatedSection>
      </div>

      {/* Default End Condition */}
      <div className="border border-panel-border rounded-sm p-3 group">
        <div
          className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg mb-1"
          title="Default end condition applied to all new workflows."
        >
          <input
            type="checkbox"
            checked={endConditionEnabled}
            onChange={(e) => handleEndConditionToggle(e.target.checked)}
            className="w-4 h-4 accent-focus-border cursor-pointer"
          />
          <ObjectSettingHeader
            path="defaults.endCondition"
            label="Default End Condition"
            sources={sources}
            activeScope={activeScope}
            onReset={onReset}
          />
        </div>
        <p className="text-xs text-description-fg mb-2">
          Use to validate each prompt&apos;s work and determine whether it
          should be re-run.
        </p>
        <AnimatedSection visible={endConditionEnabled}>
          <ScriptConditionEditor
            variant="endCondition"
            schemaPath="defaults.endCondition"
            value={(wf.endCondition ?? null) as ScriptConditionValue | null}
            onChange={(updated) => onUpdate("defaults.endCondition", updated)}
            idPrefix="global-default-end"
          />
        </AnimatedSection>
      </div>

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
