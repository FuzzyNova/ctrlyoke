import type { WorktreePreset } from "./CtrlYokeTypes";
import { effectiveTemplatePresets } from "./TemplatePresets";

/** Built-ins are copied into workflows; the originals must never be edited. */
export const BUILT_IN_WORKTREE_PRESETS: Readonly<
  Record<string, Readonly<WorktreePreset>>
> = Object.freeze({
  isolated: Object.freeze({ mode: "managed" } satisfies WorktreePreset),
  "merge-back": Object.freeze({
    mode: "managed",
    merge: true,
  } satisfies WorktreePreset),
});

export function getReservedWorktreePresetNames(): string[] {
  return Object.keys(BUILT_IN_WORKTREE_PRESETS);
}

export function effectiveTemplateWorktreePresets(
  template: Record<string, unknown>,
  strict = false
): unknown {
  return effectiveTemplatePresets(
    template,
    "worktreePresets",
    BUILT_IN_WORKTREE_PRESETS,
    "worktree",
    strict
  );
}
