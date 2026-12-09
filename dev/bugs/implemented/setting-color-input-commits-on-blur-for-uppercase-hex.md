# Color setting picker writes a value just from being focused when the color has uppercase hex

- **Found:** 2026-12-09 by bug-hunt final step (pass 3)
- **Area:** `src/ui/webview-react/components/shared/SettingColorInput.tsx`
- **Resolution:** fixed in this commit

## Symptom

Focusing a color picker in the settings drawer and then blurring it (or opening
the native picker and cancelling) writes the color to that scope's settings
file whenever the current value has uppercase hex digits. An inheriting layer
then gains an explicit value and stops inheriting. The component's own doc
comment says this must not happen ("an inheriting layer must not gain an
explicit value just because the picker was focused").

The defaults are uppercase (`ICON_BG_COLOR_DEFAULT = "#3994BC"`,
`ICON_FG_COLOR_DEFAULT = "#051923"` in `src/types/IconColorDefaults.ts`), so
the Server section's two icon color pickers hit this on every focus. Any
hand-written uppercase or 3-digit hex color elsewhere does too.

## Steps to Reproduce

1. Render `<SettingColorInput value={ICON_BG_COLOR_DEFAULT} onCommit={fn} />`.
2. Fire `focus` then `blur` on the input without changing it.
3. `onCommit` is called once with `"#3994bc"`.

(Reproduced with a temporary Vitest test. The existing audit test uses a
lowercase `#112233`, so it does not catch this.)

## Root Cause

A browser always reports an `<input type="color">` value as lowercase
`#rrggbb`. `onBlur` compares that normalized value with the raw setting
string: `if (e.target.value !== value) onCommit(e.target.value);`. A
difference in letter case (or `#abc` vs `#aabbcc`) counts as a change.

## Suggested Fix

Commit on blur only when the user actually changed the color: set a "dirty"
flag in `onChange` (reset when `value` changes) and commit on blur only when it
is set and the new value differs from the normalized form of `value`. At
minimum compare case-insensitively. Add a test with an uppercase value and with
a 3-digit hex value.
