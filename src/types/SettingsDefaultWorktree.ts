/**
 * Settings `defaults.worktree` may name a built-in or library preset
 * (`{ use: <name> }`, decision 13 of `WORKTREE_PRESETS_UX_PLAN.md`). The
 * default is a run-start fallback and is never seeded into a working file, so
 * the reference is resolved where the default is read, against the settings
 * library plus built-ins, and nothing is copied into a run's
 * `worktreePresets`.
 *
 * Webview-safe: imports only shared, Node-free modules.
 */
import { BUILT_IN_WORKTREE_PRESETS } from "./BuiltInWorktreePresets";
import type {
  WorktreeDefaultConfig,
  WorktreePreset,
  WorktreePresets,
} from "./CtrlYokeTypes";
import {
  canSavePresetReferenceAsDefault,
  settingsPresetLibrary,
} from "./SettingsDefaultPresets";
import {
  isWorktreePresetReference,
  resolveWorktreePreset,
  worktreePresetNotDefinedMessage,
} from "./WorktreePresetResolver";

/** The presets a settings worktree default can name. */
export function settingsWorktreeLibrary(
  library: Readonly<WorktreePresets> | undefined
): Record<string, WorktreePreset> {
  return settingsPresetLibrary<WorktreePreset>(
    BUILT_IN_WORKTREE_PRESETS,
    library
  );
}

/** Whether a workflow's reference to `name` can become the settings default. */
export function canSaveWorktreeReferenceAsDefault(
  name: string,
  workflowPresets: Readonly<WorktreePresets> | undefined,
  library: Readonly<WorktreePresets> | undefined
): boolean {
  return canSavePresetReferenceAsDefault<WorktreePreset>(
    name,
    workflowPresets,
    settingsWorktreeLibrary(library)
  );
}

/**
 * The plain worktree a settings default stands for. A reference whose name
 * neither the library nor the built-ins define comes back unchanged with a
 * message: the caller must refuse it at run start rather than fall back to the
 * plain checkout (`resolveWorktreeSelection` does, with this same text).
 */
export function resolveDefaultWorktree(
  value: WorktreeDefaultConfig | undefined,
  library: Readonly<WorktreePresets> | undefined
): { value: WorktreeDefaultConfig | undefined; unresolved?: string } {
  if (!isWorktreePresetReference(value)) return { value };
  const result = resolveWorktreePreset(settingsWorktreeLibrary(library), value);
  return result.resolved
    ? { value: result.value }
    : {
        value,
        unresolved: `defaults.worktree: ${worktreePresetNotDefinedMessage(value.use)}`,
      };
}
