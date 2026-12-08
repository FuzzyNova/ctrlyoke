# Settings drawer: edit each scope's own layer

## Problem

The Settings drawer's User / Workspace toggle does not mean the same thing
everywhere.

- **Scalar settings** (font size, timeouts, ports, toggles) show the _resolved_
  value plus a badge for the layer that won. When user and workspace both set
  a key, only the workspace value is visible. Switching to the User tab still
  shows the workspace value, so the user value cannot be seen or edited.
  `canResetSetting` also enables Reset only when `source === activeScope`, so
  the user layer cannot be reset while a workspace override exists.
- **Preset libraries** (step, condition, worktree) merge both scopes. Entries
  from the other scope were read-only; only delete now crosses scopes.
- **MCP Manager** and **Agents & Skills** are location-centric (each item lists
  every place it lives, each place has its own actions) and use the toggle only
  to pick where new items go.

Goal: once something exists, you can edit it without first picking its scope.
The toggle matters when _creating_ something (where does it live) and when
editing a scalar (which layer's value am I looking at).

## Decision

Different rules for different kinds of setting, because they behave
differently underneath.

### 1. Scalars: show the active layer's own value

- Each scope tab shows that layer's own value. A key absent from that layer's
  file means "inherits".
- When inheriting, show the inherited value as muted/placeholder text, labelled
  with the one source it actually comes from: `inherits user: 14` (workspace
  tab, user sets it) or `default: 12` (nobody sets it). Never both.
- A hint when the other layer also sets the key ("also set in user"), clickable
  to switch tabs. This is the equivalent of VS Code's "(Modified in User)".
- Reset (already present on most rows) deletes the key from the active layer.
  It must be enabled whenever the active layer has a value, not only when that
  layer is the winning source.
- Per control type:
  - Text and number fields: empty with a placeholder; typing writes the key,
    clearing or Reset deletes it.
  - Stepper (output font size): show the inherited number dimmed with an
    "inherited" label; the first +/- writes `inherited ± 1`.
  - Toggles and selects: show the inherited value dimmed with an "inherited
    from user" label; the first change writes an explicit value.
  - A three-state control (on / off / inherit) is the alternative; not chosen,
    because the Reset button already covers "go back to inheriting".

**Host work (the real cost):** `FullGlobalSettings` carries only the merged
`settings` and `sources`. Add the raw per-layer values for scalar settings,
for example `settingsByScope: Record<SettingWriteScope, DeepPartial<
CtrlYokeGlobalSettings>>`, in the same style as the existing `...ByScope`
maps. Additive, so no schema bump is needed.

**UI work:** most scalars go through a few shared rows (`SettingInputRow`,
`SettingToggleRow`, the font size stepper). The inherited visual state and the
`canResetSetting` change live there. Audit rows that bypass them.

### 2. Preset libraries: merged list, edit in place

- Keep showing both scopes, each preset with its `user` / `workspace` badge
  (`SettingSourceBadge`). Hiding the other scope would hide name collisions.
- Make every entry editable. Edits and renames write to the scope that holds
  the entry (the scope argument added to `onUpdate` is already in place and
  used by delete).
- The toggle decides where Add and Duplicate create entries.
- Same name in both scopes: one row, edits go to the active scope's copy, and
  delete removes the active scope's copy first.
- Header badge is not shown on the library headers (done).

### 3. MCP Manager, Agents & Skills

Leave the structure alone. Word the toggle consistently as "new items go to
X".

## Order of work

1. Host: per-layer scalar values in `FullGlobalSettings`.
2. Shared rows: inherited state, own-layer value, "also set in" hint, reset
   enabled by the active layer's own value. Then the font size stepper.
3. Preset libraries: edit and rename across scopes.
4. Wording pass on the scope toggle across the drawer.

## Done already

- One `SettingSourceBadge` style everywhere, including inside uppercase
  headers.
- Preset libraries list built-ins, then user, then workspace in either scope,
  and always show each preset's location.
- Trash on every non-built-in preset, removing from the scope that holds it.

## Open questions

- Does `inherits user: 14` fit in narrow controls (stepper, small number
  fields), or does the label move to the tooltip there?
- Settings with no meaningful "unset" (for example a required enum) may need
  an explicit exception.

## Progress

### Done

- Nothing implemented yet beyond "Done already" above. Pass 1 (2026-12-08)
  read the code and planned round 1.

### Next

- **Round 1 (queued 2026-12-08):** scalar layers, sections 1 and the shared
  rows.
  1. Host: `settingsByScope` in `FullGlobalSettings`
     (`DashboardSettingsSync.handleGlobalSettingsLoadRequest`, a
     `CtrlYokeConfigService.getLayer(scope)` accessor).
  2. Webview layer model: pure `settingsLayerView.ts` helpers, a
     `SettingsLayerContext` provided by `GlobalSettingsDrawer`, the drawer
     passing a per-scope view to the scalar sections, Reset enabled by the
     active layer's own value, and the "also set in X" hint on
     `SettingInputRow` / `SettingToggleRow`.
  3. Inherited visuals per control type: text/number placeholders (clearing
     deletes the key), dimmed toggles/selects with "inherited from …",
     font size steppers.
  4. Audit of settings rows and controls that bypass the shared rows.
- **Round 2:** preset libraries edit and rename across scopes (section 2),
  same-name-in-both-scopes behaviour; wording pass on the scope toggle
  (section 3, order-of-work 4); user docs and CHANGELOG.
- **Round 3 (if needed):** whole-spec review against the code, Playwright
  check of the drawer, move the spec to `dev/implemented/`.

### Decisions

- **Per-scope view instead of migrating every section.** Sections all receive
  `settings={fullSettings}` from `GlobalSettingsDrawer`. The drawer instead
  passes scalar sections a view built per active scope: `settings` is
  defaults ⊕ user on the User tab and defaults ⊕ user ⊕ workspace on the
  Workspace tab, and `sources` lists, per path, `activeScope` when the active
  layer sets it, else the layer it inherits from (`user` or default). That
  makes each control show "own value, else inherited value", makes the
  existing `canResetSetting(source === activeScope)` rule mean "the active
  layer has a value", and gives the stepper's "inherited ± 1" for free.
  Consumers outside the drawer keep the merged `settings`/`sources`.
- The workspace layer sent to the webview is the trust-filtered one
  (`getWorkspaceSettings()`), matching `getLeafSources()`, so an untrusted
  sensitive workspace value is never shown as if it applied.
- When `workspaceLayerSharedWithUser`, only the user layer exists; the view
  is the user view and no "also set in" hint is shown.
- Open question 1 (narrow controls): the stepper and small number fields show
  the dimmed value with a short "inherited" label and put the full
  "inherits user: 14" / "default: 12" text in the tooltip.
- Open question 2 (no meaningful unset): every setting has a default in
  `CTRLYOKE_SETTINGS_DEFAULTS`, so deleting a key from a layer always falls
  back to a valid value; no exceptions planned until the audit (round 1,
  step 4) finds one.
