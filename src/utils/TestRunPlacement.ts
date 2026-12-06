import type {
  ManagedWorktreeConfig,
  WorktreeConfig,
  WorktreeObjectConfig,
  WorktreePresets,
} from "../types/CtrlYokeTypes";
import { WORKTREE_MODES } from "../types/DashboardConstants";
import { resolveWorktreeConfig } from "../types/WorktreePresetResolver";
import { toWorktreeObjectConfig } from "./WorktreeConfigShape";

/**
 * Checkout isolation for a Test run (I11), single-sourced for the launcher
 * (the test root) and the sub-workflow runner (every descendant launch).
 *
 * A fresh managed worktree never merges and carries only the `base` and
 * `setup` of the worktree it stands in for. A named worktree is never reused:
 * it becomes a managed one with the named worktree's `base` and `setup`.
 * `keep` is `true` for a test root, whose worktree outlives the run so its
 * result can be inspected, and the authored value for a descendant.
 */
export function isolatedManagedWorktree(
  source: Pick<WorktreeObjectConfig, "base" | "setup">,
  keep: boolean | undefined
): ManagedWorktreeConfig {
  return {
    mode: WORKTREE_MODES.MANAGED,
    ...(source.base ? { base: source.base } : {}),
    ...(source.setup ? { setup: source.setup } : {}),
    merge: false,
    ...(keep !== undefined ? { keep } : {}),
  };
}

/**
 * A descendant of a Test run, from its definition as materialized or parsed:
 *
 * - no `worktree` key inherits the launching run's checkout, which is already
 *   the test tree's, so it stays as it is;
 * - `worktree: false` would select the workspace checkout, so the key is
 *   dropped and the child inherits the test tree's execution checkout;
 * - a managed worktree keeps its `base`/`setup` and never merges;
 * - a named worktree becomes a fresh managed one;
 * - a preset reference is isolated as the preset it names in the
 *   definition's own catalog (an inline child's arrives already resolved
 *   against its parent's); one that names no preset is left for the launch
 *   or run start to refuse.
 *
 * Returns the same object when nothing changes, else a copy.
 */
export function isolateDescendantWorktree<
  T extends { worktree?: WorktreeConfig; worktreePresets?: WorktreePresets },
>(definition: T): T {
  if (!Object.prototype.hasOwnProperty.call(definition, "worktree")) {
    return definition;
  }
  if (
    !resolveWorktreeConfig(definition.worktree, definition.worktreePresets)
      .resolved
  ) {
    return definition;
  }
  const config = toWorktreeObjectConfig(
    definition.worktree,
    definition.worktreePresets
  );
  // Copy the descriptors, not the values: the parser attaches `warnings` and
  // `outerTemplate` as non-enumerable properties, which a spread drops.
  const next = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(definition)
  ) as T;
  if (config === false) {
    delete next.worktree;
    return next;
  }
  next.worktree = isolatedManagedWorktree(
    config,
    config.mode === WORKTREE_MODES.MANAGED ? config.keep : undefined
  );
  return next;
}
