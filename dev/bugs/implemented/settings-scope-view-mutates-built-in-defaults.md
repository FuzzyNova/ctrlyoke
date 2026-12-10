# The settings drawer's scope view writes command-line overrides into the built-in defaults

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/ui/webview-react/components/settings/settingsLayerView.ts`, `src/utils/SettingsLayerMerge.ts`
- **Resolution:** fixed in this commit

## Symptom

In a dashboard served by `ctrlyoke server`, the settings drawer permanently
changes `CTRLYOKE_SETTINGS_DEFAULTS` the first time it builds a per-scope
view. It stays changed for the life of the page.
`ServerCommand.ts` (around lines 290-298) always puts `server.port`,
`fallbackPorts`, `bindAddress`, `tls.*` and `diagnostics.verboseLogging` into
the command-line overlay, flags or not. After that:

- inherited rows say, for example, "default: 9000" (the running port) instead
  of the real default;
- every later per-scope view merges onto the changed defaults;
- after editing `--theme` and pressing Reset, the drawer shows the wrong
  default theme.

The VS Code panel has no overlay and is not affected.

## Steps to Reproduce

1. Call `buildScopeSettingsView(full, "user")` with empty user and workspace
   layers and `cliOverlayPaths: ["server.port", "server.tls.enabled",
   "diagnostics.verboseLogging"]`. Set those values in `full.settings`, for
   example port 9000 and TLS and verbose logging on.
2. Afterwards `CTRLYOKE_SETTINGS_DEFAULTS.server.port === 9000`,
   `server.tls.enabled === true` and `diagnostics.verboseLogging === true`,
   and `getSettingDefault("server.port")` returns 9000.

Confirmed with a scratch Vitest test (bug-hunt pass 12).

## Root Cause

`mergeSettingsLayers` (`SettingsLayerMerge.ts`, around line 221) starts from
`{ ...CTRLYOKE_SETTINGS_DEFAULTS }`, a shallow copy. When neither layer
sets `server`, `server.tls` or `diagnostics`, the result still shares those
nested objects with the defaults. `setPath` in `settingsLayerView.ts` (around
line 58) then walks into the shared objects and assigns into them.

## Suggested Fix

Make `mergeSettingsLayers` return a tree that shares nothing with the
defaults, for example by starting from `cloneSettingsValue(
CTRLYOKE_SETTINGS_DEFAULTS)` or an existing deep-clone helper. That protects
every caller. Also make `setPath` copy objects on the way down. Add a test
to `src/ui/webview-react/test/components/settings/settingsLayerView.test.ts`
asserting the defaults are unchanged after a view with overlay paths is
built, and a unit test in the extension suite for `mergeSettingsLayers`.
