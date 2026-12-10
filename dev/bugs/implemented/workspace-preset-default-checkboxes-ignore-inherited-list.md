# Workspace "Add to new workflows" checkboxes ignore the inherited user list

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/components/settings/defaults/WorktreePresetsCard.tsx`, `src/ui/webview-react/components/settings/defaults/ConditionPresetsCard.tsx`, `src/ui/webview-react/components/settings/StepPresetsSection.tsx`
- **Resolution:** fixed in this commit

## Symptom

On the settings drawer's **Workspace** tab, the per-preset "Add to new
workflows" checkboxes for worktree, condition, and step presets show only the
workspace file's own `defaults.worktreePresets` / `defaults.conditions` /
`defaults.stepPresets` list. When the workspace file doesn't set the list, the
user's list applies (arrays replace across scopes), but every box shows
unchecked, with no "inherited from user" state. The first click then writes a
list with only the clicked name, silently dropping every inherited default for
this project.

This contradicts the scope-layer rule in `docs/guide/settings.md` ("Inherited
values": a control shows the inherited value dimmed, and the first change
writes on top of it).

## Steps to Reproduce

1. User `settings.json`: `worktreePresets: { docs: {...}, other: {...} }`,
   `defaults: { worktreePresets: ["docs"] }`. Workspace file sets neither.
2. Open Settings → Workspace tab → worktree presets. "docs" is unchecked, even
   though new workflows in this project do get it.
3. Check "other". The workspace file now has
   `defaults.worktreePresets: ["other"]`; "docs" is no longer added to new
   workflows here.

Executed with a Vitest render of `WorktreePresetsCard` fed by
`buildScopeSettingsView(full, "workspace")`: the scope view had
`defaults.worktreePresets: ["docs"]` (source `user`), the docs checkbox was
unchecked, and clicking "other" posted `["defaults.worktreePresets", ["other"]]`.
Condition and step presets behave the same.

## Root Cause

All three components compute
`const checked = settings.default…ByScope?.[activeScope] ?? [];`
(`WorktreePresetsCard.tsx:53`, `ConditionPresetsCard.tsx:64`,
`StepPresetsSection.tsx:61`). The host sends `[]` for a layer with no list of
its own (`DashboardSettingsSync.ts` ~1203–1231), so the inherited list is never
consulted.

## Suggested Fix

Single-source one helper/hook used by all three: take `checked` from the
active scope's view (own list, else inherited) and use
`useSettingLayerState(path)` to render the boxes as inherited ("inherited from
user") while the layer has no list. The first toggle writes the inherited list
plus or minus that one name. Keep `…ByScope` for the rename-follow logic in
`applyScopedPresetEdit`. Tests in `WorktreePresetsCard.test.tsx`,
`StepPresetsSection.test.tsx`, and `DefaultsValidationPagePresets.test.tsx`.
