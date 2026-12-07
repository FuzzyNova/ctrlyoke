/**
 * Which library or built-in presets a step being saved refers to that the
 * definition it is saved into does not define yet (decision 2 of
 * `UNIFIED_PRESET_LIBRARY_PLAN.md`, "In a step (copy at save)"). The result is
 * the `PresetsPatch` the save message carries, so the step and its presets
 * land in one write and one undo; the host merges it with `mergePresetsPatch`.
 *
 * A reference is patched only where it resolves against the definition the
 * step is saved into:
 *
 * - `endCondition` / `preCondition` `{ use }` and a script step's `use`
 *   resolve against the target's `conditions`;
 * - an inline child's root `worktree: { use }` resolves against the
 *   *containing* definition's `worktreePresets`, which is the target (the
 *   resolver prepares the child before it exists);
 * - nothing nested deeper is patched: a step inside a multi-step inline
 *   definition, or a single-step inline child's own condition references,
 *   resolve against that inline definition's own map, which this save does
 *   not write. A file child's definition is another file and is never
 *   written.
 *
 * A name the target already defines is never patched, even when its preset
 * does not fit the field: the workflow's name wins, and copying the library
 * one in would collide with it. A name the library lacks is left alone (the
 * editor's own unresolved-reference warning covers it).
 *
 * Webview-safe: pure, no Node or VS Code imports.
 */
import {
  isScriptStep,
  isSubWorkflowStep,
  type WorkflowStep,
} from "./CtrlYokeTypes";
import {
  PRESETS_PATCH_KINDS,
  type PresetsPatch,
  type PresetsPatchKind,
  type PresetsPatchTarget,
} from "./PresetsPatch";
import { getDeclaredPreset } from "../utils/McpNamedPresets";

/** The name a `{ use }` reference holds, or undefined for any other value. */
function referencedName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const use = (value as { use?: unknown }).use;
  return typeof use === "string" ? use : undefined;
}

type Collected = Partial<Record<PresetsPatchKind, Record<string, unknown>>>;

/**
 * The patch for one step. `workflowMaps` is the target definition's own
 * `conditions` / `worktreePresets` / `stepPresets`; `library` is the merged
 * library and built-in presets, with the library's entry winning a name both
 * hold (the caller merges them, as the pickers' option helper does).
 *
 * @returns the presets to add, or `undefined` when the step needs none.
 */
export function presetPatchForStep(
  step: WorkflowStep | undefined | null,
  workflowMaps: PresetsPatchTarget | undefined,
  library: PresetsPatchTarget | undefined
): PresetsPatch | undefined {
  return presetPatchForSteps(step ? [step] : [], workflowMaps, library);
}

/**
 * The patch for several steps saved together (a multi-select edit, a step and
 * the final step): the union of each step's patch. A name two steps both
 * need is added once.
 */
export function presetPatchForSteps(
  steps: readonly (WorkflowStep | undefined | null)[],
  workflowMaps: PresetsPatchTarget | undefined,
  library: PresetsPatchTarget | undefined
): PresetsPatch | undefined {
  const collected: Collected = {};
  const need = (kind: PresetsPatchKind, reference: unknown): void => {
    const name = referencedName(reference);
    if (name === undefined) return;
    const mapOf = (maps: PresetsPatchTarget | undefined) =>
      maps?.[kind] as Readonly<Record<string, unknown>> | undefined;
    if (getDeclaredPreset(mapOf(workflowMaps), name) !== undefined) return;
    const preset = getDeclaredPreset(mapOf(library), name);
    if (preset === undefined) return;
    (collected[kind] ??= {})[name] = structuredClone(preset);
  };

  for (const step of steps) {
    if (!step) continue;
    const conditions = PRESETS_PATCH_KINDS.CONDITIONS;
    // A script step that is a reference: `{ type: script, use }`.
    if (isScriptStep(step)) need(conditions, step);
    const fields = step as {
      endCondition?: unknown;
      preCondition?: unknown;
    };
    need(conditions, fields.endCondition);
    need(conditions, fields.preCondition);
    if (isSubWorkflowStep(step) && typeof step.workflow === "object") {
      need(PRESETS_PATCH_KINDS.WORKTREE_PRESETS, step.workflow.worktree);
    }
  }
  return Object.keys(collected).length > 0
    ? (collected as PresetsPatch)
    : undefined;
}
