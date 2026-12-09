# Settings drawer hides `ctrlyoke server` command-line overrides

- **Found:** 2026-12-09 by bug-hunt final step (pass 3)
- **Area:** `src/ui/webview-react/components/settings/settingsLayerView.ts`
- **Resolution:** fixed in this commit

## Symptom

`ctrlyoke server --port 9000 --bind 0.0.0.0 --https` serves the dashboard on
port 9000 on every interface over TLS, but the dashboard's settings drawer
Server section shows, on both scope tabs:

- port 4747, bind address 127.0.0.1 and TLS off (the file/default values);
- no IP selector, because `listensOnAllInterfaces` is false;
- no HTTPS certificate UI, because `server.tls?.enabled` is false;
- no port-fallback warning, because `ServerSection.tsx` compares
  `portFallback.requestedPort === server.port` against the file port.

`--verbose` (`diagnostics.verboseLogging`) is hidden the same way. Before
b9bdf2633 ("show each scope's own value in the settings drawer") the drawer
rendered `configService.getAll()`, which includes these overrides.

## Steps to Reproduce

1. Call `buildScopeSettingsView(full, "user")` (or `"workspace"`) with a
   `GLOBAL_SETTINGS_LOADED`-shaped payload whose `settings` has
   `server.port: 9000` from the CLI overlay and whose `settingsByScope` layers
   are empty.
2. The returned `settings.server.port` is 4747, not 9000.

(Reproduced with a temporary Vitest test.)

## Root Cause

`ctrlyoke server` puts its flags into an in-memory overlay
(`configService.setCliOverlay`, `src/cli/ServerCommand.ts` ~283).
`buildScopeSettingsView` rebuilds each tab's view as
`mergeSettingsLayers(layers.user, layers.workspace)` from `settingsByScope`,
which holds only the two settings files, and discards `full.settings`, the only
place the overlay appears. Only `MERGED_COLLECTION_KEYS` are copied back.

## Suggested Fix

Send the overlay's leaf paths (or the overlay object) to the webview with
`GLOBAL_SETTINGS_LOADED`, and in `buildScopeSettingsView` apply those paths
from `full.settings` on top of the per-scope merge. Mark the rows as set from
the command line (a source other than user/workspace) so the drawer does not
show them as that scope's own value. `server.theme` is released when edited
(it only picks the starting theme), so follow the overlay's existing release
list rather than hardcoding paths.
