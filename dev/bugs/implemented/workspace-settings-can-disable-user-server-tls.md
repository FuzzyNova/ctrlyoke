# A workspace settings file can turn off the user's server TLS without asking

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/config/WorkspaceSensitiveSettings.ts`, `src/server/HostedServerOptionsFactory.ts`
- **Resolution:** fixed in this commit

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

## Decision (Nathan, 2026-12-09)

Gate it only when it's weaker than the user's own value. A workspace
`server.tls.enabled: false` needs approval only when the user's own value is
`true`. In every other case it applies silently: `false` is already the
default, so it weakens nothing the user set up. A gate on any workspace
`false` was considered and rejected as noise. A value written from the
dashboard (Settings → Server) is trusted automatically and never prompts.
While it's withheld, the user's `true` applies.

Decided together with
`workspace-public-hostname-redirects-token-url-without-approval.md` (gate
`publicHostname`). Both change the same files, so fix them in one commit.

## Suggested Fix

Ready to fix:

- Add `SERVER_TLS_ENABLED: "server.tls.enabled"` to `SETTING_PATHS` in
  `src/types/DashboardConstants.ts`. `CONFIG_KEYS.SERVER_TLS_ENABLED` already
  exists in `src/utils/ConfigurationUtils.ts`; make one of them derive from the
  other rather than duplicating the string.
- Add a `VALUE` descriptor to `SENSITIVE_WORKSPACE_SETTINGS`
  (`src/config/WorkspaceSensitiveSettings.ts`) next to the other server
  descriptors: `isSensitive: (value) => value === false`,
  `isCoveredByUser: (_workspace, user) => user !== true`,
  `summaryLabel: "Hosted server HTTPS"`, `summarize: () => "disabled"`. This is
  the same "less secure than the user's own setting" pattern the
  `defaults.sandbox` descriptors use.
- Add the path to `SERVER_SENSITIVE_SETTING_PATHS` so a dashboard write is
  auto-approved (`CtrlYokeConfigService.approveNewWorkspaceSensitiveValues`).
- Add a dated note to the decision record in
  `dev/bugs/implemented/workspace-settings-can-auto-start-server-on-all-interfaces.md`
  listing `tls.enabled` as gated when weaker than the user's own value. Update
  the `server.tls.enabled` schema description and run `npm run schema:update`.
  Handle the CHANGELOG the same way as the public-hostname bug.
- Tests in `src/test/unit/WorkspaceSensitiveSettings.test.ts`: workspace
  `false` with user `true` raises a request and the merged value stays `true`.
  Workspace `false` with the user's value unset or `false` raises none.
  Workspace `true` never raises one. Add the dashboard-write auto-approve case in
  `src/test/unit/CtrlYokeConfigService.test.ts`.
