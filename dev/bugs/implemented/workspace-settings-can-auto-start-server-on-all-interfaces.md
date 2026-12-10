# A workspace settings file can auto-start the hosted server on all interfaces

- **Found:** 2026-12-09 by bug-hunt final step (pass 6)
- **Area:** `src/utils/SettingsLayerMerge.ts`, `src/config/CtrlYokeConfigService.ts`, `src/extension.ts`
- **Resolution:** fixed in this commit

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

The same gap covers `server.tls.certPath` and `server.tls.keyPath`. A workspace
file can point them at a key pair committed to the repo, so anyone who has the
repo holds the server's private key and can decrypt or impersonate the HTTPS
server the user believes is private.

The access token is not part of this: it can't be set from settings. It is a
random 256-bit value in the secret store (`src/platform/ServerTokenStore.ts`).

## Decision (Nathan, 2026-12-09)

Server settings stay settable per workspace. Different workspaces auto-starting
or not, and using different server configurations, is a core feature. **Do not
make them user-only (Option A is rejected).** Use Option B: gate them as
sensitive workspace settings. They need approval only when the value came from
the file, for example a cloned or pulled repo. A value the user sets in the
dashboard (Settings → Server, `ServerSection.tsx`) is trusted automatically and
must never cause an approval prompt.

## Suggested Fix

Add descriptors to `SENSITIVE_WORKSPACE_SETTINGS` in
`src/config/WorkspaceSensitiveSettings.ts`. A workspace write made through
ctrlyoke is already recorded as allowed by
`CtrlYokeConfigService.approveNewWorkspaceSensitiveValues`, which gives the
"dashboard edits are trusted" behavior without new plumbing.

- `server.autoStart`: sensitive when `true`; covered when the user's own value
  is `true`.
- `server.bindAddress`: sensitive when it is not a loopback address; covered
  when the user's own value is the same.
- `server.tls.certPath` and `server.tls.keyPath`: sensitive when non-empty;
  covered when the user's own value is identical. **Generate self-signed
  certificate** at workspace scope writes these paths, and must be trusted
  like any other dashboard write.

While a value is withheld, the user value or the default applies: no
auto-start, localhost, and no workspace certificate.

`server.port`, `fallbackPorts`, `publicHostname` (an advertised URL only),
`theme` and the icon colors expose nothing and stay ungated.

### Decision update (2026-12-09)

Two later decisions amend the server-settings gate above. `server.publicHostname`
is now gated because the advertised URL carries the server access token. A
workspace `server.tls.enabled: false` is gated when the user's own value is
`true`, because it weakens the user's HTTPS setting. Matching user values and
workspace values that do not weaken the user's TLS setting remain ungated.
