import { useState } from "react";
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
