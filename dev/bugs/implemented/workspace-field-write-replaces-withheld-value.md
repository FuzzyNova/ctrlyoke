# Workspace field write silently replaces a withheld value

- **Found:** 2026-12-10 by the bug-drain final step (Claude Code) while reviewing the withheld-replacement fix
- **Area:** `src/config/WorkspaceSensitiveSettings.ts`, `src/ui/webview-react/components/settings/settingsLayerView.ts`
- **Resolution:** fixed in this commit

## Symptom

`workspace-write-replaces-withheld-single-value-settings` made a Workspace-scope
write refuse to replace a pending or denied workspace value without an explicit
confirm. The check only covered writes _at_ the withheld path or at a parent of
it. A write to a field _inside_ a withheld whole value went through silently
and rewrote the committed value.

The dashboard does exactly this: the Permissions page writes
`defaults.toolPermissions.mode`, `.allowedTools` and `.deniedTools`, not the
whole `defaults.toolPermissions` object. The drawer showed no withheld label on
those fields and never asked to confirm.

## Steps to Reproduce

1. Commit `.ctrlyoke/settings.json` with
   `{ "defaults": { "toolPermissions": { "mode": "dangerouslyAllowAll" } } }`
   and leave it pending (or deny it).
2. In Settings → Workspace → Workflow Defaults → Permissions, change the mode.
3. The committed `dangerouslyAllowAll` is overwritten with no confirm. A denied
   value loses its denial, because the edited value has a new fingerprint.

The same applies to a field inside a withheld preset entry
(`conditionPresets.<name>.script`).

## Root Cause

`findWithheldWorkspaceReplacement` (called from `CtrlYokeConfigService.set`)
skipped every withheld request whose path was not the written path or below it.
The drawer's matcher had the same gap, and `resolveSettingLayerState` matched
only the exact path. `approveNewWorkspaceSensitiveValues` already refuses to
auto-approve a value edited from inside, so no value became trusted; the defect
was the silent change to the committed file.

## Fix

- Host: a write inside a withheld value is refused when it changes the value at
  the written path; writing the field's current value still goes through, and
  `replaceWithheld: true` performs it. The edited value stays pending, because
  the rest of it is still committed content.
- Dashboard: one matcher, `findWithheldWorkspaceSetting`, mirrors the host. It
  matches the withheld path, fields inside it, parents of it, and withheld preset
  entries and their fields. The drawer uses it for the confirm and the layer
  state uses it for the "Workspace value pending approval/denied" label.

Tests: "refuses a field write inside a pending or denied value unless
confirmed" in `src/test/unit/CtrlYokeConfigService.test.ts`, and
`findWithheldWorkspaceSetting` in
`src/ui/webview-react/test/components/settings/settingsLayerView.test.ts`.
