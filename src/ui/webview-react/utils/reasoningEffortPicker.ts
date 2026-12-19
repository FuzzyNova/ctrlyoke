import {
  isHarnessId,
  reasoningEffortSelectOptions,
  REASONING_EFFORT_LEVELS,
  type HarnessId,
} from "@root/types/DashboardConstants";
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
}

/**
 * Options for the Effort select of the step drawer and the workflow panel:
 * the resolved model's levels, else the harness's, else every known level,
 * with "Harness default (<model default>)" when the model reports one. A
 * stored level the model doesn't offer stays selectable and is marked.
 */
export function reasoningEffortPickerOptions({
  harness,
  model,
  models,
  inherited,
  current,
}: ReasoningEffortPickerInput): { value: string; label: string }[] {
  // A workflow variable ("${harness}") resolves only at run time, so no list is known.
  if (!isHarnessId(harness)) {
    return reasoningEffortSelectOptions(
      inherited,
      current,
      REASONING_EFFORT_LEVELS,
      undefined,
      true
    );
  }
  const lookup = { [harness]: models };
  return reasoningEffortSelectOptions(
    inherited,
    current,
    acceptedReasoningEfforts(harness, model, lookup),
    modelDefaultReasoningEffort(lookup, harness, model),
    true
  );
}
