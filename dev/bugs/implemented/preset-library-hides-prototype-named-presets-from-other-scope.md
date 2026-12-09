# Preset library hides presets named like Object.prototype members from the other scope

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/components/shared/PresetDefaultCheckbox.tsx`
- **Resolution:** fixed in this commit

## Symptom

A workspace step, condition, or worktree preset named `constructor`,
`toString`, `valueOf`, `hasOwnProperty` (all allowed by the schema's
`^[A-Za-z][A-Za-z0-9_-]*$` name pattern) doesn't appear in the settings
drawer's **User** tab preset list, and a user preset with such a name doesn't
appear on the **Workspace** tab. It can't be seen, edited, or deleted from
there, and a name collision between scopes is hidden.

## Steps to Reproduce

Executed:
`combinePresetLibraries({}, { user: { mine }, workspace: { constructor, toString, valueOf } }, "user", [])`
returns only `mine`; with `"workspace"` as the active scope it returns all four.

## Root Cause

`combinePresetLibraries` (`PresetDefaultCheckbox.tsx:52`) skips a
non-active-scope preset when `name in combined`. `in` also sees inherited
`Object.prototype` properties, so these names always look present. Same class
as `dev/bugs/implemented/linked-preset-step-treats-prototype-names-as-defined.md`.

## Suggested Fix

Use `Object.prototype.hasOwnProperty.call(combined, name)` (or `Object.hasOwn`),
and build `combined` with `Object.create(null)` or define keys safely so a
`__proto__` name can't change its prototype. Add a unit test for
`combinePresetLibraries`.
