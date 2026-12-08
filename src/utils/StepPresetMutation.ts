/**
 * The pure half of a workflow step-preset write (`SET_WORKFLOW_STEP_PRESET`):
 * validate the name and preset, then compute the workflow's next `stepPresets`
 * map. Every target (lineage draft, run file, inline projection) calls this on
 * the map it holds, so the rule is the same everywhere.
 *
 * Built-in names are NOT reserved here: a workflow's own map shadows the
 * built-ins (decision 4 of `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`); only the
 * settings library reserves them.
 */
import { CONDITION_PRESET_NAME_PATTERN } from "../types/ConditionPresetResolver";
import type { StepPreset } from "../types/CtrlYokeTypes";
import {
  STEP_PRESET_MUTATION_LABELS,
  type StepPresetMutationLabel,
} from "../types/DashboardConstants";
import { getDeclaredPreset } from "./McpNamedPresets";
import { isRecord } from "./JsonTypeGuards";
import { jsonDeepEqual } from "./JsonDeepEqual";
import { validateWorkflowSchemaValue } from "./WorkflowSchemaValidation";

/** JSON pointer of the preset definition in the bundled workflow schema. */
const STEP_PRESET_SCHEMA_POINTER = "/$defs/stepPreset";

export interface SingleStepPresetMutation {
  name: string;
  /** The preset to store, or `null` to delete the named entry. */
  preset: StepPreset | null;
  /**
   * Guard for a confirmation race: `true` requires the name to exist now
   * (a replace the author confirmed), `false` requires it to be absent (a
   * save that was shown no conflict). Omitted, the write does not care.
   */
  expectExisting?: boolean;
  /** Rename an existing entry in the same write. */
  renameFrom?: string;
}

/**
 * Replace the workflow's whole `stepPresets` map in one write, so a bulk edit
 * (Remove unused, include or uncheck a catalog row) is one undo entry. An
 * empty map removes the key.
 */
export interface StepPresetsReplacement {
  presets: Record<string, StepPreset>;
}

export type StepPresetMutation =
  SingleStepPresetMutation | StepPresetsReplacement;

/** A short description of the write, for the log. */
export function describeStepPresetMutation(change: StepPresetMutation): string {
  return "presets" in change
    ? `${Object.keys(change.presets).length} preset(s)`
    : change.name;
}

/**
 * The rename a write performs, as the old-name to new-name map the linked step
 * rewrite takes, or undefined when it renames nothing.
 */
export function stepPresetRenames(
  change: StepPresetMutation
): Record<string, string> | undefined {
  return "renameFrom" in change &&
    change.renameFrom !== undefined &&
    change.renameFrom !== change.name
    ? { [change.renameFrom]: change.name }
    : undefined;
}

export interface StepPresetMutationResult {
  /** The next map; `undefined` means the key is removed (the map is empty). */
  next: Record<string, StepPreset> | undefined;
  /** False when the write would leave the map as it is. */
  changed: boolean;
  label: StepPresetMutationLabel;
}

/**
 * @throws Error the name or preset is invalid, or `expectExisting` no longer
 *   matches the map.
 */
export function applyStepPresetMutation(
  current: Readonly<Record<string, StepPreset>> | undefined,
  mutation: StepPresetMutation
): StepPresetMutationResult {
  if ("presets" in mutation)
    return applyStepPresetsReplacement(current, mutation);
  const { name, preset, expectExisting, renameFrom } = mutation;
  if (typeof name !== "string" || !CONDITION_PRESET_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid step preset name '${String(name)}': use a letter first, then letters, digits, '_' or '-'.`
    );
  }
  if (preset !== null) {
    if (
      !isRecord(preset) ||
      !validateWorkflowSchemaValue(STEP_PRESET_SCHEMA_POINTER, preset)
    ) {
      throw new Error(`Step preset '${name}' is not a valid step preset.`);
    }
  }

  const existing = getDeclaredPreset(current, name);
  if (renameFrom !== undefined) {
    if (preset === null) throw new Error("A rename requires a preset.");
    if (!getDeclaredPreset(current, renameFrom)) {
      throw new Error(
        `Step preset '${renameFrom}' no longer exists in this workflow.`
      );
    }
    if (renameFrom !== name && existing) {
      throw new Error(`Step preset '${name}' already exists in this workflow.`);
    }
  }
  if (expectExisting !== undefined && Boolean(existing) !== expectExisting) {
    throw new Error(
      expectExisting
        ? `Step preset '${name}' no longer exists in this workflow.`
        : `Step preset '${name}' already exists in this workflow.`
    );
  }

  const label =
    preset === null
      ? STEP_PRESET_MUTATION_LABELS.DELETE
      : STEP_PRESET_MUTATION_LABELS.SAVE;
  const unchanged = {
    next:
      current && Object.keys(current).length > 0 ? { ...current } : undefined,
    changed: false,
    label,
  };
  if (
    preset === null ? !existing : existing && jsonDeepEqual(existing, preset)
  ) {
    return unchanged;
  }
  let next: Record<string, StepPreset>;
  if (renameFrom !== undefined && renameFrom !== name) {
    // Keep the entry in the same slot so renaming doesn't move it to the end.
    next = Object.fromEntries(
      Object.entries(current ?? {}).map(([key, value]) =>
        key === renameFrom ? [name, structuredClone(preset!)] : [key, value]
      )
    );
  } else {
    next = { ...(current ?? {}) };
    if (preset === null) {
      delete next[name];
    } else {
      next[name] = structuredClone(preset);
    }
  }
  return {
    next: Object.keys(next).length > 0 ? next : undefined,
    changed: true,
    label,
  };
}

function applyStepPresetsReplacement(
  current: Readonly<Record<string, StepPreset>> | undefined,
  { presets }: StepPresetsReplacement
): StepPresetMutationResult {
  if (!isRecord(presets)) {
    throw new Error("Step presets must be an object keyed by preset name.");
  }
  for (const [name, preset] of Object.entries(presets)) {
    if (!CONDITION_PRESET_NAME_PATTERN.test(name)) {
      throw new Error(
        `Invalid step preset name '${name}': use a letter first, then letters, digits, '_' or '-'.`
      );
    }
    if (
      !isRecord(preset) ||
      !validateWorkflowSchemaValue(STEP_PRESET_SCHEMA_POINTER, preset)
    ) {
      throw new Error(`Step preset '${name}' is not a valid step preset.`);
    }
  }
  const next = structuredClone(presets);
  const nextOrUndefined = Object.keys(next).length > 0 ? next : undefined;
  const changed = !jsonDeepEqual(current ?? {}, next);
  return {
    next: changed
      ? nextOrUndefined
      : current && Object.keys(current).length > 0
        ? { ...current }
        : undefined,
    changed,
    label: STEP_PRESET_MUTATION_LABELS.REPLACE,
  };
}
