import {
  USE_SITE_LABELS,
  presetAllowsUseSite,
  type ResolvedConditionByUseSite,
} from "@root/types/ConditionPresetResolver";
import type {
  ConditionPreset,
  ConditionPresetReference,
} from "@root/types/CtrlYokeTypes";
import {
  CONDITION_ACTIONS,
  CONDITION_USE_SITES,
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
  UNLIMITED_LIMIT,
  type ConditionUseSite,
} from "@root/types/DashboardConstants";
import { describeComparison } from "@root/utils/ScriptComparison";
import { formatRetryDenominator, isUnlimited } from "@root/utils/LimitUtils";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { resolveRetryBudgetMaxRetries } from "@root/utils/RetryBudget";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import {
  customizeReference,
  type ConditionPresets,
} from "@utils/conditionPresetUi";
import { ActionButton } from "./ActionButton";
import { LocalNumberInput, LocalTextInput, LocalTextarea } from "./LocalInputs";

export interface PresetReferenceSummaryProps<T extends ConditionUseSite> {
  reference: ConditionPresetReference;
  conditions: ConditionPresets | undefined;
  site: T;
  onChange: (next: ConditionPresetReference) => void;
  /**
   * Receives the plain condition the reference stands for (no `usedAs` or
   * `params`, param values in `env`). The caller writes it and switches its
   * source select to Custom.
   */
  onCustomize: (condition: ResolvedConditionByUseSite[T]) => void;
  /** Prefix for input ids. */
  idPrefix: string;
  disabled?: boolean;
  /**
   * Where Edit preset goes. Defaults to the workflow properties panel's
   * presets section; the settings page passes its own library card.
   */
  onEditPreset?: () => void;
  /** Tooltip for Edit preset, matching where `onEditPreset` goes. */
  editPresetTitle?: string;
}

const INPUT_CLASS =
  "w-full px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50";
const LABEL_CLASS = "text-xs font-medium text-foreground";

/** The `onFail` a preset behaves with at `site` when it doesn't set one. */
function effectiveOnFail(
  preset: ConditionPreset,
  site: ConditionUseSite,
  retryLimit: number
): string {
  if (preset.onFail) return preset.onFail;
  if (
    site === CONDITION_USE_SITES.END_CONDITION &&
    preset.retryPrompt &&
    retryLimit !== 0
  ) {
    return CONDITION_ACTIONS.RETRY;
  }
  return site === CONDITION_USE_SITES.PRE_CONDITION
    ? CONDITION_ACTIONS.SKIP_PROMPT
    : CONDITION_ACTIONS.STOP_WORKFLOW;
}

/** The reference with `key` set, or removed when `value` is empty. */
function withField(
  reference: ConditionPresetReference,
  key: Exclude<keyof ConditionPresetReference, "use">,
  value: ConditionPresetReference[typeof key] | undefined
): ConditionPresetReference {
  const next: ConditionPresetReference = { ...reference };
  delete next[key];
  return value === undefined || value === ""
    ? next
    : ({ ...next, [key]: value } as ConditionPresetReference);
}

/**
 * Read-only view of the preset a `{ use }` reference points at, plus the only
 * fields a reference may set: one input per declared param and, for an end
 * condition, the retry overrides. The reference stays a reference; Customize is
 * the explicit way to a tweakable copy, and Edit preset opens the workflow
 * properties panel (or `onEditPreset`).
 */
export function PresetReferenceSummary<T extends ConditionUseSite>({
  reference,
  conditions,
  site,
  onChange,
  onCustomize,
  idPrefix,
  disabled,
  onEditPreset,
  editPresetTitle = "Edit this workflow preset.",
}: PresetReferenceSummaryProps<T>) {
  const isMobile = useIsMobile();
  const defaultMaxRetries = useSettingsStore(
    (s) =>
      s.globalSettings.defaultEndCondition?.maxRetries ??
      DEFAULT_ERROR_BEHAVIOR_RETRIES
  );
  const preset = getDeclaredPreset(conditions, reference.use);
  // A missing preset has nothing to show; the source select carries the warning.
  if (!preset) return null;

  const fitsSite = presetAllowsUseSite(preset.usedAs, site);
  const isEnd = site === CONDITION_USE_SITES.END_CONDITION;
  const retryLimit = resolveRetryBudgetMaxRetries(preset, defaultMaxRetries);
  const params = preset.params ?? [];
  const suppliedParams = reference.params ?? {};
  const paramsComplete = params.every(
    (name) => (suppliedParams[name] ?? "") !== ""
  );

  const setParam = (name: string, value: string) => {
    const next = { ...suppliedParams, [name]: value };
    if (value === "") delete next[name];
    onChange(
      withField(
        reference,
        "params",
        Object.keys(next).length > 0 ? next : undefined
      )
    );
  };

  const customize = () => {
    const condition = customizeReference(
      reference,
      conditions,
      site,
      defaultMaxRetries
    );
    if (condition) onCustomize(condition);
  };

  const editPreset =
    onEditPreset ??
    (() =>
      useUiStore
        .getState()
        .revealConditionPresets(reference.use, { mobile: isMobile }));

  return (
    <div
      className="space-y-3"
      data-testid={`${idPrefix}-preset-summary`}
      aria-label={`Preset ${reference.use} as ${USE_SITE_LABELS[site]}`}
    >
      <div className="space-y-1 rounded-sm border border-input-border bg-input-bg p-2">
        <pre
          className="m-0 whitespace-pre-wrap break-all font-mono text-xs text-input-fg"
          data-testid={`${idPrefix}-preset-script`}
        >
          {preset.script}
        </pre>
        <p className="text-xxs text-description-fg">
          {describeComparison(preset)}
        </p>
        <p className="text-xxs text-description-fg">
          On pass: {preset.onPass ?? CONDITION_ACTIONS.CONTINUE} · On fail:{" "}
          {effectiveOnFail(preset, site, retryLimit)}
          {isEnd && retryLimit !== 0
            ? ` · Retries up to ${formatRetryDenominator(retryLimit)}`
            : ""}
        </p>
      </div>

      {params.map((name) => (
        <div key={name} className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-param-${name}`} className={LABEL_CLASS}>
            {name}
          </label>
          <LocalTextInput
            id={`${idPrefix}-param-${name}`}
            className={`${INPUT_CLASS} ${
              (suppliedParams[name] ?? "") === "" ? "border-warning-fg" : ""
            }`}
            value={suppliedParams[name] ?? ""}
            onCommit={(value) => setParam(name, value)}
            required
            aria-required
            disabled={disabled}
          />
        </div>
      ))}
      {!paramsComplete && (
        <p className="text-xxs text-warning-fg">
          Every param is required before this preset can run.
        </p>
      )}

      {isEnd && (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${idPrefix}-retry-prompt`} className={LABEL_CLASS}>
              Retry Prompt
            </label>
            <LocalTextarea
              id={`${idPrefix}-retry-prompt`}
              className={INPUT_CLASS}
              rows={3}
              placeholder={preset.retryPrompt ?? ""}
              value={reference.retryPrompt ?? ""}
              onCommit={(value) =>
                onChange(withField(reference, "retryPrompt", value))
              }
              disabled={disabled}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={`${idPrefix}-pass-retry-prompt`}
              className={LABEL_CLASS}
            >
              Pass Retry Prompt
            </label>
            <LocalTextarea
              id={`${idPrefix}-pass-retry-prompt`}
              className={INPUT_CLASS}
              rows={3}
              placeholder={preset.passRetryPrompt ?? ""}
              value={reference.passRetryPrompt ?? ""}
              onCommit={(value) =>
                onChange(withField(reference, "passRetryPrompt", value))
              }
              disabled={disabled}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${idPrefix}-max-retries`} className={LABEL_CLASS}>
              Max Retries
            </label>
            <LocalNumberInput
              id={`${idPrefix}-max-retries`}
              className={INPUT_CLASS}
              min={0}
              max={isUnlimited(retryLimit) ? undefined : retryLimit}
              step={1}
              allowEmpty
              placeholder={formatRetryDenominator(retryLimit)}
              value={reference.maxRetries}
              // A reference can only lower the preset's budget.
              parse={(raw) => {
                if (raw.trim() === "") return undefined;
                const n = Math.trunc(Number(raw));
                if (!Number.isFinite(n)) return undefined;
                if (isUnlimited(retryLimit)) {
                  return n < UNLIMITED_LIMIT ? UNLIMITED_LIMIT : n;
                }
                return Math.min(Math.max(n, 0), retryLimit);
              }}
              onCommit={(value) =>
                onChange(withField(reference, "maxRetries", value))
              }
              disabled={disabled}
            />
          </div>
        </>
      )}

      <div className="flex flex-wrap gap-2">
        <ActionButton
          label="Customize"
          icon="edit"
          onClick={customize}
          disabled={disabled || !fitsSite}
          title={
            fitsSite
              ? "Copy this preset into a custom condition for this step. The step stops following the preset."
              : `Preset cannot be customized because it can't be used as ${USE_SITE_LABELS[site]}.`
          }
        />
        <ActionButton
          label="Edit preset"
          icon="go-to-file"
          onClick={editPreset}
          title={editPresetTitle}
        />
      </div>
    </div>
  );
}
