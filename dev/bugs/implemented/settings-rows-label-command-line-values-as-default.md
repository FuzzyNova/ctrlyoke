# Settings rows show command-line values as inherited defaults

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/ui/webview-react/components/settings/settingsLayerView.ts` (`resolveSettingLayerState`), `SettingsLayerContext.ts`
- **Resolution:** fixed in this commit

## Symptom

In a dashboard served by `ctrlyoke server` with a value supplied on the
command line (for example `--port 9000`, or `--tls`):

- the Port field shows empty, with the placeholder "default: …";
- the TLS and verbose-logging toggles are dimmed and labeled **default** next
  to the `cli` badge, even though the box shows the command-line value;
- when the active layer's file also sets the key, Reset is disabled, even
  though that layer has its own value to remove.

## Steps to Reproduce

1. Render a `SettingInputRow` + `LocalNumberInput` for `server.port` with a
   command-line overlay value of 9000 and empty settings layers.
2. The input renders `value=""` with a "default: …" placeholder, and the row
   shows a "default" label.

Confirmed with a scratch Vitest test (bug-hunt pass 12).

## Root Cause

6153adba5 ("show server CLI overrides in settings") made the scope view's
`settings` and `sources` include the overlay. `resolveSettingLayerState`,
however, looks only at `settingsByScope`, so a path set only on the command
line counts as inherited. `canResetSetting` reads `sources[path]`, which is
`cli`, so Reset is turned off even when the active layer's file has a value.

## Suggested Fix

Give `resolveSettingLayerState` a command-line state. Show the overlay value,
with no inherited dimming or placeholder, and base Reset on whether the
active layer's own file has a value. Cover it in
`src/ui/webview-react/test/components/settings/settingsLayerView.test.ts` and
`SettingScopeFixups.test.tsx`.
