/**
 * The preset catalogs a step brings with it when it is written into a
 * workflow: the library or built-in presets the step refers to that the target
 * definition does not define yet (decision 2 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`). Applied in the same write as the step, by
 * `mergePresetsPatch` (`src/utils/PresetsPatch.ts`).
 *
 * Webview-safe: types and constants only.
 */
import type {
  ConditionPreset,
  StepPreset,
  WorktreePreset,
} from "./CtrlYokeTypes";

/** The workflow keys a patch can carry, in the order they are applied. */
export const PRESETS_PATCH_KINDS = {
  CONDITIONS: "conditions",
  WORKTREE_PRESETS: "worktreePresets",
  STEP_PRESETS: "stepPresets",
} as const;

export type PresetsPatchKind =
  (typeof PRESETS_PATCH_KINDS)[keyof typeof PRESETS_PATCH_KINDS];

/** Every kind, in application (and error-reporting) order. */
export const PRESETS_PATCH_KIND_LIST: readonly PresetsPatchKind[] =
  Object.values(PRESETS_PATCH_KINDS);

/** What each kind is called in an error message. */
export const PRESETS_PATCH_KIND_LABELS: Record<PresetsPatchKind, string> = {
  [PRESETS_PATCH_KINDS.CONDITIONS]: "condition preset",
  [PRESETS_PATCH_KINDS.WORKTREE_PRESETS]: "worktree preset",
  [PRESETS_PATCH_KINDS.STEP_PRESETS]: "step preset",
};

/**
 * Presets to add, by kind. Every field is optional. Message payloads carry the
 * three maps as top-level fields of this same shape. A type alias, not an
 * interface, so a merged patch is assignable to the root-property record a
 * definition write takes.
 */
export type PresetsPatch = {
  conditions?: Record<string, ConditionPreset>;
  worktreePresets?: Record<string, WorktreePreset>;
  stepPresets?: Record<string, StepPreset>;
};

/** The preset maps a definition holds, as a patch is merged against them. */
export type PresetsPatchTarget = Readonly<PresetsPatch>;

/** What a patch is written with, as an error message names it. */
export const PRESETS_PATCH_ACTIONS = {
  ADD_STEP: "add the step",
  SAVE_STEP: "save the step",
  SAVE_FINAL_STEP: "save the final step",
  UPDATE_STEPS: "update the steps",
  UPDATE_PROPERTIES: "update workflow properties",
} as const;

export type PresetsPatchAction =
  (typeof PRESETS_PATCH_ACTIONS)[keyof typeof PRESETS_PATCH_ACTIONS];
