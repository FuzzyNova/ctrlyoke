# A Workspace-tab write silently replaces a committed workspace value that is pending approval

- **Found:** 2026-12-09 by bug-hunt final step (pass 16)
- **Area:** `src/config/CtrlYokeConfigService.ts` (`set`), `src/config/WorkspaceSensitiveSettings.ts` (`getWithheldWorkspaceSensitiveEntries`), `src/ui/DashboardSettingsSync.ts`
- **Severity:** medium

## Symptom

88d328c68 (`dev/bugs/implemented/workspace-list-setting-save-drops-withheld-entries.md`)
stopped a Workspace-tab save from dropping withheld (pending or denied) entries,
but only for entries-list settings (`defaults.hooks`, `defaults.mcpServers`). The
same data loss still happens for single-value sensitive settings and for preset
library entries, which recent commits made editable from either scope:

- **`defaults.conditions` / `defaults.stepPresets` / `defaults.worktreePresets`:**
  the repo commits `defaults.conditions: ["teamA", "teamB"]`, still pending
  approval, and the user's own list is `["mine"]`. The Workspace tab shows the
  inherited `["mine"]`. Ticking "x" writes `["mine", "x"]` to the workspace
  file: the teammates' committed list is gone from a version-controlled file,
  the user's personal defaults are now in it, and the new value is auto-approved.
- **Preset libraries (`conditionPresets`, `stepPresets`, `worktreePresets`):** the
  repo commits `conditionPresets.deploy`, still pending, so the editor hides it.
  `applyScopedPresetEdit` checks duplicate names only against the visible lists,
  so Add, Duplicate or a rename to `deploy` on the Workspace tab overwrites the
  committed entry with no warning.

## Steps to Reproduce

Confirmed with scratch Mocha tests using a real `FileConfigBackend` and
`FakeWorkspaceSettingsTrust`:

1. Workspace file has pending `defaults.conditions: ["teamA","teamB"]`; call
   `set("defaults.conditions", ["mine","x"], "workspace")`. The file now holds
   `["mine","x"]`.
2. Workspace file has pending `conditionPresets.deploy: {script: "./team-deploy.sh"}`;
   call `set("conditionPresets.deploy", {script: "./mine.sh"}, "workspace")`.
   The committed entry is overwritten.

## Root Cause

The dashboard receives trust-filtered workspace values (`getLayer("workspace")` /
`getScoped`, `DashboardSettingsSync.ts` ~1197-1231), so a withheld value simply
looks absent. `set()` merges withheld values back only for array-of-entries
settings (`CtrlYokeConfigService.ts` ~474-498);
`getWithheldWorkspaceSensitiveEntries` returns `[]` for anything else.

## Decision (Nathan, 2026-12-09)

Show the withheld state and ask before replacing it. Editing isn't blocked:
replacing a committed workspace value is a legitimate action, and a denied value
would otherwise leave the setting uneditable at Workspace scope forever. The
replacement must be explicit, though, and never silent. Do not copy the
entries-list merge: re-inserting withheld names into a single-value list
changes its fingerprint, and the following `approveNewWorkspaceSensitiveValues`
would then approve them. The "backstop only" option was considered and rejected
as poor UX.

## Suggested Fix

Ready to fix:

1. **Host → dashboard signal.** Add an additive, optional field to the
   `GLOBAL_SETTINGS_LOADED` payload (`DashboardSettingsSync.ts`), for example
   `withheldWorkspaceSettings`. It lists each withheld (pending or denied)
   setting path and, for map settings (`conditionPresets`, `stepPresets`,
   `worktreePresets`), the withheld entry names. Each item carries whether it is
   pending or denied. Compute it in `WorkspaceSensitiveSettings.ts` alongside
   `getWithheldWorkspaceSensitiveEntries`, so one function decides what is
   withheld. Send names and states only, never the withheld values themselves.
   Re-send it whenever trust decisions change.
2. **Drawer.** For a withheld single-value setting, the Workspace tab shows
   "Workspace value pending approval" (or "Workspace value denied") instead of
   "Inherited". The first edit at Workspace scope opens a confirm: "This
   replaces the value committed in `.ctrlyoke/settings.json`. Replace it?" On
   confirm, the write goes out with an explicit replace flag (item 4).
3. **Preset editors.** `applyScopedPresetEdit` (and the Add, Duplicate and
   rename name checks) treat withheld names as taken at Workspace scope, with a
   message saying a committed preset with that name is pending approval or was
   denied. Replacing it on purpose goes through the same confirm and flag.
4. **Backstop in `set()`.** In `CtrlYokeConfigService.set` (scope `workspace`),
   refuse a write whose target path, or map entry, holds a withheld value
   different from the new value, unless the caller passes an explicit
   `replaceWithheld: true` option. The refusal is a typed error that the
   dashboard shows as an ordinary settings-write failure. The existing
   entries-list merge for `defaults.hooks`/`defaults.mcpServers` is unchanged.
   Once a confirmed replace has written the new value,
   `approveNewWorkspaceSensitiveValues` approves the new value (the user typed
   it). The old value's decision record no longer matters.
5. Keep the webview message contract additive: the new payload field is
   optional, and the new write option defaults to off.

Tests: `src/test/unit/CtrlYokeConfigService.test.ts` next to "preserves denied
and undecided hook entries…". Cover both repros: the refusal without the flag,
the replace with it, and the new value approved afterwards.
`src/ui/webview-react/test/utils/presetLibraryWrites.test.ts` covers withheld
names treated as taken. Add a dashboard test for the drawer's pending/denied
label and the confirm.

Tests: `src/test/unit/CtrlYokeConfigService.test.ts` next to "preserves denied
and undecided hook entries…", and `src/ui/webview-react/test/utils/presetLibraryWrites.test.ts`.

## Progress

- Items 1, 4 and 5 are done: `getWithheldWorkspaceSensitiveSettings` exposes
  withheld paths, states and map entry names without values;
  `WithheldWorkspaceSettingReplacementError` refuses silent replacements; and
  the optional `replaceWithheld` write option defaults off. The host sends the
  additive withheld summary with full settings and refreshes it after trust
  decisions change.
