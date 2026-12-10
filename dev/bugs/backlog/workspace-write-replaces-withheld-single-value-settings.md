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

## Suggested Fix

Needs a design decision, so not queued. Copying the entries-list merge is wrong
here: re-inserting withheld names into a single-value list changes its
fingerprint, and the following `approveNewWorkspaceSensitiveValues` would then
approve them. A direction:

1. The host sends the withheld paths and map-entry names (e.g. an additive
   `withheldWorkspacePaths` field on `GLOBAL_SETTINGS_LOADED`).
2. The drawer shows "workspace value pending approval" rather than "inherited",
   and asks before replacing it; the preset editors treat withheld names as taken.
3. As a backstop, `set()` refuses (or requires an explicit confirm flag for) a
   workspace write whose target holds a withheld value different from the new one.

Tests: `src/test/unit/CtrlYokeConfigService.test.ts` next to "preserves denied
and undecided hook entries…", and `src/ui/webview-react/test/utils/presetLibraryWrites.test.ts`.
