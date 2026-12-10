/**
 * The linked step the Add step menu and **Save as preset…** insert (decision 10
 * of `STEP_PRESET_REFERENCES_PLAN.md`): the expansion of `{ preset, params }`
 * against the maps the step will resolve against once the same write's presets
 * patch is applied. The host adopts it with `adoptLinkedSteps`, which keeps the
 * link only when its own expansion has the same fingerprint, so this must use
 * the scope the host will have.
 */
import type {
  ConditionPreset,
  StepPreset,
  WorkflowStep,
} from "@root/types/CtrlYokeTypes";
import { buildWorkflowStepEnabledUpdate } from "./stepEnabledToggle";
import type { PresetsPatch } from "@root/types/PresetsPatch";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import {
  expandStepPresetReferences,
  isLinkedStep,
} from "@root/types/StepPresetLinks";

export interface LinkedPresetStepInput {
  name: string;
  preset: StepPreset;
  params?: Readonly<Record<string, string>>;
  /** The target definition's own maps. */
  stepPresets?: Readonly<Record<string, StepPreset>>;
  conditions?: Readonly<Record<string, ConditionPreset>>;
  /** Condition presets the write adds (the preset's carried ones). */
  conditionsPatch?: Readonly<Record<string, ConditionPreset>>;
}

export interface LinkedPresetStep {
  step: WorkflowStep;
  /** What the write adds so the reference resolves; absent keys add nothing. */
  patch: PresetsPatch;
}

/**
 * The linked step for `name`, and the presets patch that defines `name` in the
 * target when it does not yet. Returns undefined when the reference cannot
 * resolve (the caller then inserts a copy).
 */
export function buildLinkedPresetStep(
  input: LinkedPresetStepInput
): LinkedPresetStep | undefined {
  const defined =
    getDeclaredPreset(input.stepPresets, input.name) !== undefined;
  const stepPresets = defined
    ? { ...input.stepPresets }
    : { ...(input.stepPresets ?? {}), [input.name]: input.preset };
  const conditions = {
    ...(input.conditions ?? {}),
    ...(input.conditionsPatch ?? {}),
  };
  const params =
    input.params && Object.keys(input.params).length > 0
      ? { params: { ...input.params } }
      : {};
  const expanded = expandStepPresetReferences({
    steps: [{ preset: input.name, ...params }],
    stepPresets,
    ...(Object.keys(conditions).length > 0 ? { conditions } : {}),
  }).steps[0];
  if (!isLinkedStep(expanded) || expanded.presetLink.unresolved !== undefined) {
    return undefined;
  }
  const patch: PresetsPatch = {};
  if (!defined) patch.stepPresets = { [input.name]: input.preset };
  if (input.conditionsPatch && Object.keys(input.conditionsPatch).length > 0) {
    patch.conditions = { ...input.conditionsPatch };
  }
  return { step: expanded as unknown as WorkflowStep, patch };
}

/**
 * The `UPDATE_PROMPT` payload that turns the queue step at `index` into
 * `linked` (**Save as preset…** with "Link this step"). The write merges over
 * the stored step, which already holds the preset's content, so only the
 * marker and the presets patch need to travel; the host re-checks the marker
 * against the map it writes (`adoptLinkedSteps`).
 */
export function buildLinkStepUpdate(
  index: number,
  step: WorkflowStep,
  linked: LinkedPresetStep
): Record<string, unknown> {
  const update = buildWorkflowStepEnabledUpdate(step, step.enabled !== false);
  return {
    index,
    text: update.text,
    promptName: update.promptName,
    properties: {
      ...update.properties,
      presetLink: (linked.step as { presetLink?: unknown }).presetLink,
    },
    ...(update.clearProperties
      ? { clearProperties: update.clearProperties }
      : {}),
    ...linked.patch,
  };
}
