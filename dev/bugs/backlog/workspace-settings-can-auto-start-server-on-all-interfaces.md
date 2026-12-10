# A workspace settings file can auto-start the hosted server on all interfaces

- **Found:** 2026-12-09 by bug-hunt final step (pass 6)
- **Area:** `src/utils/SettingsLayerMerge.ts`, `src/config/CtrlYokeConfigService.ts`, `src/extension.ts`
- **Severity:** medium

## Symptom

A repository's committed `.ctrlyoke/settings.json` can contain
`{"server": {"autoStart": true, "bindAddress": "0.0.0.0"}}`. Opening that
repo in VS Code then starts the hosted dashboard at activation, quietly, as
plain HTTP on every network interface. That dashboard includes a terminal.
The user is never asked.

What limits it: every request still needs the random per-workspace token, and
a non-loopback bind needs the Pro remote-access entitlement. Without it,
`enforceRemoteBindBeforeListen` falls back to localhost.

## Steps to Reproduce

1. Use an empty user settings file and a workspace settings file containing
   `{"server":{"autoStart":true,"bindAddress":"0.0.0.0"}}`.
2. Read the merged settings through `CtrlYokeConfigService`. The merged
   `server` has `autoStart: true` and `bindAddress: "0.0.0.0"`, and
   `tls.enabled` stays false.
3. `src/extension.ts` (around line 2044) starts the server at activation when
   `server.autoStart` is on.

## Root Cause

`WORKSPACE_FORBIDDEN_SETTING_ROOTS` (`SettingsLayerMerge.ts`, around line 103)
does not include `server.autoStart`, `server.bindAddress`,
`server.publicHostname` or `server.tls`, and `WorkspaceSensitiveSettings.ts`
does not gate them behind approval. The settings docs justify user-only
settings as ones that "describe your machine rather than the project", which
fits whether and where this machine listens.

## Suggested Fix

Needs a product decision, because it changes which settings a workspace may
set:

- **Option A:** make these keys user-only. Add them to
  `WORKSPACE_FORBIDDEN_SETTING_ROOTS`, add a refusal branch for each in
  `CtrlYokeConfigService.set()` so a workspace write isn't silently saved and
  then ignored, and list them in the docs' user-only settings.
- **Option B:** gate them as sensitive workspace settings that need approval.

The server port and icon colors look deliberately per-workspace and can stay
as they are.
