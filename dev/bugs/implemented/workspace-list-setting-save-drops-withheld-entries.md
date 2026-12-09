# Saving workspace hooks or MCP servers in the dashboard deletes committed entries the user hasn't approved

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/config/CtrlYokeConfigService.ts`, `src/config/WorkspaceSensitiveSettings.ts`
- **Resolution:** fixed in this commit

## Symptom

A repo commits `defaults.hooks` (or `defaults.mcpServers`) in
`.ctrlyoke/settings.json`. The user has denied some entries, or chose **Ask me
later** for them. When they add, edit or remove any hook or MCP server on the
Settings page's **Workspace** tab, ctrlyoke rewrites the list without the
withheld entries. Teammates' committed hooks or servers disappear from a
version-controlled file, and nothing in the UI says so. The loss only shows up
later in a diff.

If every workspace entry is withheld, the Workspace tab shows the user's own
inherited list instead. Saving it writes the user's personal hooks into the
repo file and deletes all the committed ones.

## Steps to Reproduce

1. Workspace `.ctrlyoke/settings.json` has
   `defaults.hooks: [A "echo teammate-allowed", E "echo teammate-denied"]`.
   Allow A and deny E (or leave E undecided).
2. Open Settings → Workflow Defaults → Hooks on the **Workspace** tab. Only A is
   listed.
3. Add hook N "echo mine".
4. The file now holds `[A, N]`. Expected `[A, E, N]`, with E still denied.

Reproduced against the compiled config service with a real
`FileConfigBackend` and an in-memory trust store: `getLayer("workspace")`
returned only `[A]`, and `set("defaults.hooks", [A, N], "workspace")` left
the file as `[A, N]`.

## Root Cause

`CtrlYokeConfigService.getLayer("workspace")` (`CtrlYokeConfigService.ts:358`)
returns the trust-filtered workspace layer, with withheld entries removed by
`removeUntrustedWorkspaceSensitiveSettings`
(`WorkspaceSensitiveSettings.ts:583`), so an unapproved value never looks
active. `DashboardSettingsSync` sends that filtered layer as
`settingsByScope.workspace`, and `buildScopeSettingsView`
(`src/ui/webview-react/components/settings/settingsLayerView.ts`) builds the
Workspace tab from it. The list editors (`DefaultsHooksPage.tsx`,
`DefaultsMcpPage.tsx`, and `McpManagerSection.tsx`'s default toggle) then
write the whole visible array back, and `CtrlYokeConfigService.set` writes it
over the raw file value. `approveNewWorkspaceSensitiveValues` already expects
pending entries to survive a re-save (it avoids approving them), but the
dashboard never has them to re-save.

## Suggested Fix

Merge on write in the host, so the fix covers every caller:

- In `CtrlYokeConfigService.set`, for a workspace-scope write whose path is an
  `entries`-shaped sensitive setting (the `SENSITIVE_WORKSPACE_SETTINGS`
  descriptors with `SENSITIVE_SETTING_SHAPES.ENTRIES`: `defaults.hooks` and
  `defaults.mcpServers`), find the raw file entries the
  trust filter currently withholds and add back any that the written value
  doesn't already contain, keeping their original order where practical.
- Put the "which entries are withheld" logic next to
  `removeUntrustedWorkspaceSensitiveSettings` in
  `WorkspaceSensitiveSettings.ts`, so it uses the same descriptors and
  request keys.
- Check whether a whole-object write to the `MAP`-shaped
  `defaults.additionalArgs` can drop a withheld key the same way. If the
  dashboard only writes per-key paths there, leave it alone.
- Withheld entries must stay withheld: don't approve them in
  `approveNewWorkspaceSensitiveValues`.
- A workspace **Reset** of the setting (deleting the key) is an explicit
  removal and should still delete the whole value.

Tests: `src/test/unit/CtrlYokeConfigService.test.ts` with a real
`FileConfigBackend` and the fake trust store. Assert that a denied entry and an
undecided entry each survive a workspace write of the filtered list plus a new
entry, stay unapproved, and are still filtered out of `getLayer`.
