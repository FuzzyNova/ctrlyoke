/**
 * Type guards for worktree preset references. The resolver that turns a
 * reference into the worktree it stands for builds on these (stage 1.3 of
 * `dev/backlog/WORKTREE_PRESETS_UX_PLAN.md`).
 *
 * Webview-safe: imports only shared, Node-free modules.
 */
import type { WorktreeConfig, WorktreePresetReference } from "./CtrlYokeTypes";

/** Valid `worktreePresets` keys (the workflow schema's `propertyNames` pattern). */
export const WORKTREE_PRESET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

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

/** A `worktree` value with any preset reference excluded. */
export type WorktreeConfigWithoutReference = Exclude<
  WorktreeConfig,
  WorktreePresetReference
>;
