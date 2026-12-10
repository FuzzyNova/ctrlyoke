# A workspace settings file can turn off the user's server TLS without asking

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/config/WorkspaceSensitiveSettings.ts`, `src/server/HostedServerOptionsFactory.ts`
- **Severity:** medium

## Symptom

The user's own settings have `server.bindAddress: "0.0.0.0"` and
`server.tls.enabled: true` with their certificate. A cloned repo commits
`{"server":{"tls":{"enabled":false}}}`. The merged `tls.enabled` becomes
false and no approval is requested. `createHostedServerOptions` then serves
plain HTTP on the LAN, and the access token travels unencrypted.

Confirmed with a scratch test (bug-hunt pass 12): no request is raised,
merged `tls.enabled` is false, and `bindAddress` stays `0.0.0.0`.

## Root Cause

The 326b043e8 gate covers `autoStart`, `bindAddress` and the certificate
paths, but `SENSITIVE_WORKSPACE_SETTINGS` has no descriptor for
`server.tls.enabled`. The decision record in
`dev/bugs/implemented/workspace-settings-can-auto-start-server-on-all-interfaces.md`
doesn't list it as either gated or ungated.

## Suggested Fix

Needs Nathan's decision, because it adds an approval prompt. Mark
`server.tls.enabled` sensitive when the workspace value is `false` and the
user's value is `true`. This is the same "less secure than the user's own
setting" pattern the `defaults.sandbox` descriptors use. Dashboard writes are
auto-approved by the existing special case if the path is added to its list.
