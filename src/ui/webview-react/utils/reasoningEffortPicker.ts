import {
  isHarnessId,
  reasoningEffortLabel,
  reasoningEffortSelectOptions,
  REASONING_EFFORT_LEVELS,
  REASONING_EFFORT_SELECTIONS,
  REASONING_EFFORT_UI_LABELS,
  type HarnessId,
} from "@root/types/DashboardConstants";
import { harnessScopedFallbackLabel } from "./harnessScopedFallback";
import type { ModelOption } from "@store/settingsStore";
import {
  acceptedReasoningEfforts,
  modelDefaultReasoningEffort,
} from "@root/utils/ReasoningEffortSupport";

interface ReasoningEffortPickerInput {
  /** Harness the step or workflow resolves to (step → workflow → defaults). */
  harness: HarnessId | string;
  /** Model it resolves to; empty or undefined when none is chosen. */
  model: string | undefined;
  /** The resolved harness's model list, carrying each model's levels. */
  models: readonly ModelOption[];
  /** What Inherit resolves to; `undefined` omits the Inherit option. */
  inherited: string | null | undefined;
  /** The level stored on this step or workflow. */
  current: string | null | undefined;
  /**
   * A step's harness (null for a bulk selection on several) and the
   * workflow's: the Inherit entry reads "Default (…)" when they differ, as
   * Model's does, since the step then uses its own harness's default.
   */
  fallbackHarnesses?: { step: HarnessId | null; workflow: HarnessId };
}

/**
 * Options for the Effort select of the step drawer and the workflow panel:
 * the resolved model's levels, else the harness's, else every known level,
 * with "None (harness default: <model default>)" when the model reports one. A
 * stored level the model doesn't offer stays selectable and is marked.
 */
export function reasoningEffortPickerOptions({
  harness,
  model,
  models,
  inherited,
  current,
  fallbackHarnesses,
}: ReasoningEffortPickerInput): { value: string; label: string }[] {
  const lookup = isHarnessId(harness) ? { [harness]: models } : undefined;
  const options = lookup
    ? reasoningEffortSelectOptions(
        inherited,
        current,
        acceptedReasoningEfforts(harness as HarnessId, model, lookup),
        modelDefaultReasoningEffort(lookup, harness as HarnessId, model),
        true
      )
    : // A workflow variable ("${harness}") resolves only at run time, so no list is known.
      reasoningEffortSelectOptions(
        inherited,
        current,
        REASONING_EFFORT_LEVELS,
        undefined,
        true
      );
  if (!fallbackHarnesses || inherited === undefined) return options;
  const valueLabel =
    inherited === null
      ? REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT
      : reasoningEffortLabel(inherited);
  return options.map((option) =>
    option.value === REASONING_EFFORT_SELECTIONS.INHERIT
      ? {
          ...option,
          label: harnessScopedFallbackLabel(
            fallbackHarnesses.step,
            fallbackHarnesses.workflow,
            valueLabel
          ),
        }
      : option
  );
}
