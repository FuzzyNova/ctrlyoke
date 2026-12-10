/**
 * The presets patch a step brings with it (decision 6 of
 * `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`, decision 2 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`). Every write path (draft queue, run file,
 * inline projection) applies it through this one function, so the rule is the
 * same everywhere and is the one `InlineWorkflowExtract` uses
 * (`decidePresetCarry`, ignoring condition MCP visibility), for each of the
 * three catalogs:
 *
 * - a name the target lacks is added;
 * - a name holding identical content is skipped;
 * - a name holding different content fails the whole write;
 * - a `null` entry removes the name (undo of a copy-in).
 *
 * Callers apply the result in the same write as the step, so one undo removes
 * both and a refusal writes nothing. Webview-safe.
 */
import {
  PRESETS_PATCH_ACTIONS,
  PRESETS_PATCH_KIND_LABELS,
  PRESETS_PATCH_KIND_LIST,
  PRESETS_PATCH_KINDS,
  type PresetsPatch,
  type PresetsPatchAction,
  type PresetsPatchKind,
  type PresetsPatchTarget,
} from "../types/PresetsPatch";
import {
  decidePresetCarry,
  PRESET_CARRY_DECISIONS,
  PRESET_NAME_PATTERN,
  conditionPresetsEquivalent,
} from "../types/PresetResolution";
import { getDeclaredPreset } from "./McpNamedPresets";
import { jsonDeepEqual } from "./JsonDeepEqual";
import { isRecord } from "./JsonTypeGuards";

function holdsName(
  map: Readonly<Record<string, unknown>> | undefined,
  name: string
): boolean {
  return map !== undefined && Object.prototype.hasOwnProperty.call(map, name);
}

/** A patch name the target already holds with different content. */
export class PresetsPatchConflictError extends Error {
  constructor(
    readonly kind: PresetsPatchKind,
    readonly presetName: string,
    action: PresetsPatchAction = PRESETS_PATCH_ACTIONS.ADD_STEP
  ) {
    super(
      `Cannot ${action}: this workflow already has a different ${PRESETS_PATCH_KIND_LABELS[kind]} named '${presetName}'. Rename or remove it, then try again.`
    );
    this.name = "PresetsPatchConflictError";
  }
}

/**
 * The maps the patch changes, each as the target's whole map after the patch,
 * or `undefined` when the patch adds nothing (absent, empty, or every name
 * already identical). The result doubles as the root properties to write with
 * the step. Never mutates its inputs.
 *
 * @param action What the patch is written with; the conflict error names it.
 * @throws PresetsPatchConflictError a name holds different content
 * @throws Error a map in the patch is not an object of presets
 */
export function mergePresetsPatch(
  existing: PresetsPatchTarget | undefined,
  patch: unknown,
  action: PresetsPatchAction = PRESETS_PATCH_ACTIONS.ADD_STEP
): PresetsPatch | undefined {
  if (patch === undefined || patch === null) return undefined;
  if (!isRecord(patch)) {
    throw new Error("The presets patch must be an object.");
  }
  let result: PresetsPatch | undefined;
  for (const kind of PRESETS_PATCH_KIND_LIST) {
    const additions = patch[kind];
    if (additions === undefined || additions === null) continue;
    const label = PRESETS_PATCH_KIND_LABELS[kind];
    if (!isRecord(additions)) {
      throw new Error(`The ${kind} patch must be an object of presets.`);
    }
    const current = existing?.[kind] as
      Readonly<Record<string, unknown>> | undefined;
    let merged: Record<string, unknown> | undefined;
    for (const [name, preset] of Object.entries(additions)) {
      // A `null` entry removes the name: how an undo takes back a copy the
      // edit it undoes added (see `worktreePresetsPatchBetween`).
      if (preset === null) {
        if (holdsName(current, name)) {
          merged ??= { ...current };
          delete merged[name];
        }
        continue;
      }
      if (!PRESET_NAME_PATTERN.test(name) || !isRecord(preset)) {
        throw new Error(`Invalid ${label} '${name}' in the patch.`);
      }
      const decision = decidePresetCarry(
        getDeclaredPreset(current, name),
        preset,
        kind === PRESETS_PATCH_KINDS.CONDITIONS
          ? conditionPresetsEquivalent
          : jsonDeepEqual
      );
      if (decision === PRESET_CARRY_DECISIONS.BAKE) {
        throw new PresetsPatchConflictError(kind, name, action);
      }
      if (decision === PRESET_CARRY_DECISIONS.CARRY) {
        merged ??= { ...(current ?? {}) };
        merged[name] = structuredClone(preset);
      }
    }
    if (merged) {
      result ??= {};
      (result as Record<string, unknown>)[kind] = merged;
    }
  }
  return result;
}

/**
 * The patch fields of a webview message (or any record carrying them as
 * top-level keys), or `undefined` when it carries none. Values are passed on
 * unvalidated: `mergePresetsPatch` is the one validator.
 */
export function pickPresetsPatch(source: unknown): PresetsPatch | undefined {
  if (!isRecord(source)) return undefined;
  let picked: Record<string, unknown> | undefined;
  for (const kind of PRESETS_PATCH_KIND_LIST) {
    if (source[kind] === undefined || source[kind] === null) continue;
    picked ??= {};
    picked[kind] = source[kind];
  }
  return picked as PresetsPatch | undefined;
}

/** Whether a patch holds any preset to add (before it is merged). */
export function hasPresetsPatch(patch: PresetsPatch | undefined): boolean {
  return (
    patch !== undefined &&
    PRESETS_PATCH_KIND_LIST.some(
      (kind) => Object.keys(patch[kind] ?? {}).length > 0
    )
  );
}

/**
 * Fold `patch` into `accumulated` (a second patch merged over the first with
 * the same rules), for callers that collect a patch from several items.
 */
export function mergePatchIntoPatch(
  accumulated: PresetsPatch | undefined,
  patch: PresetsPatch
): PresetsPatch | undefined {
  const merged = mergePresetsPatch(accumulated, patch);
  return merged ? { ...accumulated, ...merged } : accumulated;
}

/**
 * The worktree-preset patch that moves a catalog from `current` to `restored`:
 * a `null` entry for each name only `current` holds, and the preset for each
 * name only `restored` holds. Undo and redo send it so one undo reverts a copy
 * an edit made into a containing workflow together with the edit; a name both
 * hold is left alone. Undefined when the two have the same names.
 */
export function worktreePresetsPatchBetween(
  current: Readonly<Record<string, unknown>> | undefined,
  restored: Readonly<Record<string, unknown>> | undefined
): PresetsPatch | undefined {
  const changes: Record<string, unknown> = {};
  for (const name of Object.keys(current ?? {})) {
    if (!holdsName(restored, name)) changes[name] = null;
  }
  for (const [name, preset] of Object.entries(restored ?? {})) {
    if (!holdsName(current, name)) changes[name] = preset;
  }
  if (Object.keys(changes).length === 0) return undefined;
  // `null` entries are removals, which only `mergePresetsPatch` reads.
  return { worktreePresets: changes } as PresetsPatch;
}
