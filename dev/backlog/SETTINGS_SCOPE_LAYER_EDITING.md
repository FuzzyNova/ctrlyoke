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

- **Round 1 (reviewed 2026-12-08, full `npm test` green):** section 1 (scalars)
  and the shared rows.
  - Host: `CtrlYokeConfigService.getLayer(scope)` and
    `FullGlobalSettings.settingsByScope` (6bb6d7099).
  - Webview layer model: Node-free `src/utils/SettingsLayerMerge.ts` (the
    host and the drawer share one merge), `settingsLayerView.ts`
    (`buildScopeSettingsView`, `resolveSettingLayerState`,
    `describeInheritance`), `SettingsLayerContext` in the drawer, per-scope
    view for the scalar sections, Reset by the active layer's own value, the
    "also set in X" hint on `SettingInputRow`/`SettingToggleRow` (b9bdf2633).
  - Inherited visuals: text/number placeholders, dimmed toggles/selects with
    a header label, font size steppers (`SettingRowInheritanceContext`,
    `InheritedDim`) (6220d80d5).
  - Audit of controls that bypassed the shared rows: color inputs, approval
    timeout, template select, quota direction row, aggregate defaults headers,
    dimmed composite editors (cd2ab8fd9).

### Next

- **Round 2 (queued 2026-12-08):**
  1. Round 1 fix-ups (see "Found in review" below).
  2. Preset libraries: edit and rename across scopes, same-name-in-both-scopes
     behaviour (section 2).
  3. Wording pass on the scope toggle (section 3, order-of-work 4).
  4. User docs (`docs/guide/settings.md`) and CHANGELOG for sections 1–3.
- **Round 3 (if needed):** whole-spec review against the code, Playwright
  check of the drawer, move the spec to `dev/implemented/`.

### Found in review (round 1)

- `SettingInputRow` exposes its inheritance context to _every_ text/number
  input inside it, so composite editors pick up the row's state: in the mobile
  control bar editor, clearing one shortcut's label or sequence runs the row
  Reset (deleting every shortcut and the layout) and the sequence editor gets
  stuck in edit mode; in `ModelPricingEditor`, clearing the model-ID draft or a
  rate wipes all pricing overrides; while inheriting, each label input loses
  its own placeholder to the whole inherited JSON.
- The control bar row's dim and Reset follow only
  `terminal.mobileCustomShortcuts`; a layer that sets only
  `terminal.mobileBarLayout` shows as inheriting and can't be reset.
- The control bar's `needsIdBackfill` effect copies legacy (id-less) inherited
  shortcuts into the active layer on mount (pre-existing).
- `PermissionListEditor`'s blur writes the list unconditionally, so focusing
  and leaving an inheriting list copies it into the active layer
  (pre-existing).
- `commitClearedField` swallows the commit and does nothing when the row has
  no `onReset`, leaving the field empty but the value stored.
- Clearing a text field always deletes the key, so a workspace can no longer
  override a non-empty user string with `""` (see Decisions).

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
  Consumers outside the drawer keep the merged `settings`/`sources`. The
  preset libraries (`conditionPresets`, `worktreePresets`, `stepPresets`) stay
  merged inside the scope view (`MERGED_COLLECTION_KEYS`).
- The workspace layer sent to the webview is the trust-filtered one
  (`getWorkspaceSettings()`), matching `getLeafSources()`, so an untrusted
  sensitive workspace value is never shown as if it applied.
- When `workspaceLayerSharedWithUser`, only the user layer exists; the view
  is the user view and no "also set in" hint is shown. User-only settings
  (`WORKSPACE_FORBIDDEN_SETTING_ROOTS`) show the user state on both tabs.
- Open question 1 (narrow controls): the stepper and small number fields show
  the dimmed value with a short "inherited" label and put the full
  "inherits user: 14" / "default: 12" text in the tooltip. In practice every
  inheriting row shows the short label (`inherited from user` / `default`) in
  its header, with the full text as tooltip; text fields also show it as the
  placeholder. Aggregate controls (lists, objects) show the value dimmed with
  no placeholder.
- Open question 2 (no meaningful unset): every setting has a default in
  `CTRLYOKE_SETTINGS_DEFAULTS`. The audit found only enum selects whose empty
  option writes `""` on purpose (`defaults.agent` "None", `commit.harness`
  "Inherit active harness", `defaults.harness` "Auto-detect"); they stay
  explicit values, and Reset is their "inherit".
- **Clearing a text field (refines section 1).** Clearing deletes the key when
  the value the layer would inherit is already empty (default `""`/unset), and
  writes `""` otherwise, so a workspace can still override a non-empty user
  string with an empty one; Reset is always "go back to inheriting". Number
  fields always delete on clear. _Nathan: confirm, or say if clearing should
  always delete (losing the empty override)._
- `SettingsLayerMerge.ts` imports both schema JSON files to know which paths
  accept `null`, which adds them to the webview bundle. Accepted for now;
  revisit only if bundle size becomes a concern.
- The scope toggle is a released feature (v0.10.0), so the scalar behaviour
  change is a CHANGELOG **Changed** entry; preset library editing follows the
  unreleased-feature rule (rewrite its **Added** entry) where the library has
  not shipped.
