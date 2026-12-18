import { buildChildDefinitionBase } from "../../core/ChildDefinitionBuilder";
import {
  builtDefinitionHashOf,
  resolveChildLaunch,
} from "../../core/orchestration/ChildRunStore";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import type { SettingsDefaultsSource } from "../../types/RunSettingsSnapshot";
import type {
  ChildDefinitionInputs,
  ChildDefinitionSeed,
} from "../../types/SubWorkflowTypes";

/**
 * A joined child's launch as a v0.13.0 ctrlyoke recorded it: the launch
 * record (its `settingsDefaults` computed from `settings` against the
 * child's own values, exactly what a launch records today) and the
 * definition it ran with, built by the frozen-record rule (the recorded
 * defaults assigned over the wrapper's body). For fixtures of a run tree
 * started before run trees had a settings snapshot.
 */
export function v013ChildLaunch(
  seed: ChildDefinitionSeed,
  hostVars: Readonly<Record<string, string>>,
  settings: SettingsDefaultsSource,
  options: { testIsolation?: boolean } = {}
): { inputs: ChildDefinitionInputs; definition: PromptFile } {
  const { inputs } = resolveChildLaunch(seed, hostVars, settings, options);
  // v0.13.0 assigned the recorded defaults over the built body, last.
  const definition = Object.assign(
    buildChildDefinitionBase(seed.wrapper, inputs, options),
    inputs.settingsDefaults,
    {
      _runtime: {
        settingsDefaultedKeys: Object.keys(inputs.settingsDefaults),
        cliVarNames: Object.keys(inputs.hostVars),
      },
    }
  );
  return {
    inputs: {
      ...inputs,
      builtDefinitionHash: builtDefinitionHashOf(definition),
    },
    definition,
  };
}
