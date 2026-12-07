import type { WorktreeConfig, WorktreePresets } from "./CtrlYokeTypes";
import { WORKTREE_MODES } from "./DashboardConstants";
import { normalizeNamedWorktreeBranch } from "../utils/BranchName";
import { toWorktreeObjectConfig } from "../utils/WorktreeConfigShape";

/** Conflict warnings for each named preset, using the engine's branch normalization. */
export function worktreePresetWarnings(
  presets: Readonly<WorktreePresets>,
  worktree: WorktreeConfig | undefined
): Record<string, string[]> {
  const warnings: Record<string, string[]> = Object.create(null) as Record<
    string,
    string[]
  >;
  const root = toWorktreeObjectConfig(worktree, presets);
  const rootBranch =
    root !== false && root.mode === WORKTREE_MODES.NAMED
      ? normalizeNamedWorktreeBranch(root.branch)
      : "";
  const entries = Object.entries(presets).flatMap(([name, preset]) =>
    preset.mode === WORKTREE_MODES.NAMED
      ? [{ name, branch: normalizeNamedWorktreeBranch(preset.branch) }]
      : []
  );
  for (const { name, branch } of entries) {
    if (!branch || branch.includes("{{")) continue;
    const messages: string[] = [];
    if (branch === rootBranch)
      messages.push(
        `This branch is the workflow's own worktree; lanes from this preset cannot run while the workflow holds it.`
      );
    const others = entries
      .filter((entry) => entry.name !== name && entry.branch === branch)
      .map((entry) => entry.name);
    if (others.length)
      messages.push(
        `This branch is also used by preset${others.length === 1 ? "" : "s"} ${others.join(", ")}.`
      );
    if (messages.length) warnings[name] = messages;
  }
  return { ...warnings };
}
