# Reset is enabled for user-only settings on the settings drawer's Workspace tab, and fails

- **Found:** 2026-12-09 by bug-hunt final step (pass 16)
- **Area:** `src/ui/webview-react/components/settings/settingsLayerView.ts` (`resolveSettingLayerState`)
- **Resolution:** fixed in this commit

## Symptom

User-only settings (the `WORKSPACE_FORBIDDEN_SETTING_ROOTS`, e.g. `worktrees.root`,
`storage.runHistoryLocation`, `usageTracking.enabled`, `languageServers.*`) can
only live in the user settings file. On the Workspace tab, when the user file
sets one of them, its row's Reset icon is enabled, even where the control is
disabled with "user-scoped" text. Clicking Reset posts `UPDATE_GLOBAL_SETTING`
with `scope: workspace`; `CtrlYokeConfigService.set()` throws "… cannot be
written at workspace scope" and the user sees an error toast.

Before cd2ab8fd9 the rows passed `sources[path]` (`user`), so Reset was disabled.

## Steps to Reproduce

1. Set `storage.runHistoryLocation` (or `usageTracking.enabled`) in
   `~/.ctrlyoke/settings.json`.
2. Open the settings drawer and switch to the Workspace tab.
3. The row's Reset icon is enabled; clicking it shows an error toast.

Confirmed with a scratch Vitest test rendering `SettingToggleRow`
(`usageTracking.enabled`) and `SettingInputRow` (`storage.runHistoryLocation`) on
the workspace tab: Reset was not disabled and `onReset` was called.

## Root Cause

`resolveSettingLayerState` (around line 173) returns the user layer's state for a
forbidden path on the Workspace tab, including `hasLayerValue: true`. The rows
(`components/shared/SettingToggleRow.tsx:99`, `SettingInputRow.tsx:115`) pass
`source={layer?.hasLayerValue ? activeScope : source}`, so `canResetSetting`
sees `workspace === workspace`. `hasLayerValue` is documented as "the active
layer's file has a value that Reset can remove", which the workspace file never
does for these keys.

## Suggested Fix

In the forbidden branch, return
`{ ...userState, hasLayerValue: false, alsoSetIn: undefined }` when the scope is
workspace. Keep `hasOwnValue: true` so the control still shows the user value
without an "inherited" label. Test in
`src/ui/webview-react/test/components/settings/SettingsScopeAudit.test.tsx`
("user-only settings"), plus a unit assertion in `settingsLayerView.test.ts`.
