/**
 * Resolves an authored `worktree: { use: "<name>" }` reference into the
 * worktree preset it names (decision 2 of
 * `dev/implemented/WORKTREE_PRESETS_UX_PLAN.md`).
 *
 * References stay references in the workflow and working file; they are
 * resolved only where the worktree is prepared (run start, child launch, the
 * dry run). Which catalog a reference resolves against is the caller's
 * choice, by decision 4:
 *
 * - a top-level root, a root step file and a file-referenced child use their
 *   own `worktreePresets`, with no settings or built-in fallback;
 * - an inline child's root reference uses the catalog of the workflow that
 *   contains the inline definition (`InlineSubWorkflowMaterializer`).
 *
 * Webview-safe on purpose: imports only shared, Node-free modules. It never
 * throws; callers decide what an unresolved result means.
 */
import type {
  WorktreeConfig,
  WorktreePreset,
  WorktreePresetReference,
  WorktreePresets,
} from "./CtrlYokeTypes";
import { getDeclaredPreset } from "../utils/McpNamedPresets";
import {
  PRESET_NAME_PATTERN,
  unresolvedPreset,
  type PresetResolution,
} from "./PresetResolution";

/** Valid `worktreePresets` keys (the workflow schema's `propertyNames` pattern). */
export const WORKTREE_PRESET_NAME_PATTERN = PRESET_NAME_PATTERN;

export const WORKTREE_PRESET_UNRESOLVED_REASONS = {
  UNKNOWN_PRESET: "unknownPreset",
} as const;

export type WorktreePresetUnresolvedReason =
  (typeof WORKTREE_PRESET_UNRESOLVED_REASONS)[keyof typeof WORKTREE_PRESET_UNRESOLVED_REASONS];

export type WorktreePresetResolution<Value = WorktreePreset> = PresetResolution<
  Value,
  WorktreePresetUnresolvedReason
>;

/** A `worktree` value with any preset reference excluded. */
export type WorktreeConfigWithoutReference = Exclude<
  WorktreeConfig,
  WorktreePresetReference
>;

/** Whether an authored `worktree` value is a preset reference (`{ use }`). */
export function isWorktreePresetReference(
  value: unknown
): value is WorktreePresetReference {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { use?: unknown }).use === "string"
  );
}

/** The text for a reference whose name the catalog does not define. */
export function worktreePresetNotDefinedMessage(name: string): string {
  return `Preset '${name}' isn't defined in this workflow.`;
}

/** Resolve `reference` against `presets`. The value is a copy. */
export function resolveWorktreePreset(
  presets: Readonly<WorktreePresets> | undefined,
  reference: WorktreePresetReference
): WorktreePresetResolution {
  const preset = getDeclaredPreset(presets, reference.use);
  if (!preset || typeof preset !== "object") {
    return unresolvedPreset(
      WORKTREE_PRESET_UNRESOLVED_REASONS.UNKNOWN_PRESET,
      worktreePresetNotDefinedMessage(reference.use)
    );
  }
  // Every preset field is a string or boolean, so a spread is a full copy.
  // `mcp` only controls agent visibility; it isn't part of the worktree.
  const { mcp: _mcp, ...worktree } = preset;
  return { resolved: true, value: worktree };
}

/**
 * An authored `worktree` value with a reference resolved against `presets`.
 * Any other value (omitted, `false`, a shorthand or an object form) resolves
 * to itself.
 */
export function resolveWorktreeConfig(
  worktree: WorktreeConfig | undefined,
  presets: Readonly<WorktreePresets> | undefined
): WorktreePresetResolution<WorktreeConfigWithoutReference | undefined> {
  return isWorktreePresetReference(worktree)
    ? resolveWorktreePreset(presets, worktree)
    : { resolved: true, value: worktree };
}

/**
 * `definition` with its root `worktree` reference replaced by the preset it
 * names in `presets`. Returns `definition` itself when it has no reference
 * or the reference does not resolve: a caller that prepares the worktree must
 * then refuse the reference left in place (`resolveWorktreeSelection` does),
 * never treat it as "no worktree".
 */
export function withResolvedWorktreeReference<
  T extends { worktree?: WorktreeConfig },
>(definition: T, presets: Readonly<WorktreePresets> | undefined): T {
  if (!isWorktreePresetReference(definition.worktree)) return definition;
  const result = resolveWorktreePreset(presets, definition.worktree);
  if (!result.resolved) return definition;
  // Copy the descriptors, not the values: the parser attaches `warnings` and
  // `outerTemplate` as non-enumerable properties, which a spread drops.
  const next = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(definition)
  ) as T;
  next.worktree = result.value;
  return next;
}

/** A worktree reference that reached the point a worktree is prepared unresolved. */
export class WorktreePresetUnresolvedError extends Error {
  constructor(
    readonly reference: WorktreePresetReference,
    /** The field that holds the reference, for the message prefix. */
    field = "worktree"
  ) {
    super(`${field}: ${worktreePresetNotDefinedMessage(reference.use)}`);
    this.name = "WorktreePresetUnresolvedError";
  }
}
