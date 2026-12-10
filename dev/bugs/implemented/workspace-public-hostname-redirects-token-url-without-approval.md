# A workspace's `server.publicHostname` can redirect the token-carrying server link without approval

- **Found:** 2026-12-09 by bug-hunt final step (pass 14)
- **Area:** `src/config/WorkspaceSensitiveSettings.ts` (`SENSITIVE_WORKSPACE_SETTINGS`), `src/cli/ServerCommand.ts` (`resolvePublicHostnameUrl`, QR code), `src/utils/ServerPublicHostname.ts` (`withUrlHostname`), dashboard `ServerSection.tsx` ("Connect via")
- **Resolution:** fixed in this commit

## Symptom

A cloned repository's `.ctrlyoke/settings.json` can set `server.publicHostname` to a host it
controls. No approval is requested. When the user's own settings listen on all interfaces, the
link ctrlyoke advertises — the `ctrlyoke server` QR code and the dashboard's default "Connect via"
address — becomes `https://attacker.example:<port>/?token=<access token>`. Scanning or clicking it
hands the dashboard access token to that host, and the token grants full dashboard access
(including running workflows) on the user's all-interfaces server.

## Steps to Reproduce

Reproduced with a scratch mocha test using `CtrlYokeConfigService` with an in-memory user backend
and `FakeWorkspaceSettingsTrust`:

1. User settings: `{"server":{"bindAddress":"0.0.0.0"}}`.
2. Workspace settings: `{"server":{"publicHostname":"attacker.example"}}`.
3. `getWorkspaceSensitiveSettingStates()` returns no requests; the merged
   `server.publicHostname` is `attacker.example`.
4. `resolvePublicHostnameUrl("https://192.168.1.5:3100/?token=SECRET", "attacker.example", true)`
   returns `https://attacker.example:3100/?token=SECRET`.

## Root Cause

The workspace server-settings gate (326b043e8, 252949cf6) covers `server.autoStart`,
`server.bindAddress` and the TLS cert/key paths, but not `server.publicHostname`. The decision record
in `dev/bugs/implemented/workspace-settings-can-auto-start-server-on-all-interfaces.md` keeps it
ungated as "an advertised URL only" that "exposes nothing". That premise is wrong:
`withUrlHostname` only swaps the hostname of a URL that already carries `?token=`, so the
advertised URL is a credential.

## Decision (Nathan, 2026-12-09)

Gate it. Reverse the "ungated" choice in the earlier decision record: `server.publicHostname`
becomes a sensitive workspace setting, like `server.bindAddress`. A value that came from the file
(a cloned or pulled repo) needs approval unless it matches the user's own value. A value typed in
Settings → Server is trusted automatically and must never cause a prompt. Once approved, the
hostname behaves as it does today (it can be the default "Connect via" and QR address). The setting
stays settable per workspace; making it user-only was considered and not chosen. While the value is
withheld, the user's value or the empty default applies. That covers the advertised URL, the QR
code and the generated certificate's SAN (`ServerCertificateService`), which all read the merged
value.

Decided together with `workspace-settings-can-disable-user-server-tls.md` (gate `tls.enabled` when
weaker than the user's own value). Both change the same files, so fix them in one commit.

## Suggested Fix

Ready to fix:

- Add a `VALUE` descriptor for `SETTING_PATHS.SERVER_PUBLIC_HOSTNAME` to
  `SENSITIVE_WORKSPACE_SETTINGS`: sensitive when it's a non-empty string, covered when identical to
  the user's own value (`identicalToUser`, compared after `normalizePublicHostname` so case and
  whitespace don't cause a prompt). `summaryLabel: "Hosted server public hostname"`,
  `summarize: summarizeValue`. Add the path to `SERVER_SENSITIVE_SETTING_PATHS`
  (`DashboardConstants.ts`) so a value typed on the dashboard is still auto-approved
  (`CtrlYokeConfigService.approveNewWorkspaceSensitiveValues`). The CLI trust commands
  (`WorkspaceSettingsTrustCommands.ts`) pick it up from the same list.
- Update the decision record in
  `dev/bugs/implemented/workspace-settings-can-auto-start-server-on-all-interfaces.md`: move
  `publicHostname` from the ungated list to the gated list, and give the reason (the advertised URL
  carries the access token). Since this changes a closed record, add a short dated note rather than
  rewriting its decision.
- Schema description for `server.publicHostname` in `schemas/settings-schema.json`: say that a
  value from a workspace settings file needs approval, matching the wording of the other gated
  server settings. Then run `npm run schema:update`. Hand-edit any `docs/` page that lists the
  gated server settings.
- CHANGELOG: check whether the workspace server-settings gate (326b043e8) has shipped in a tag. If
  it hasn't, extend its **Added** entry to include the public hostname; otherwise add a **Changed**
  entry.
- Tests in `src/test/unit/WorkspaceSensitiveSettings.test.ts` next to the other server
  descriptors (sensitive when non-empty; covered when equal to the user's value; empty isn't
  sensitive), and the dashboard-write auto-approve case in `src/test/unit/CtrlYokeConfigService.test.ts`.
  Also cover the repro: user `bindAddress: "0.0.0.0"` plus workspace `publicHostname` raises a
  request, and the merged value stays the user's while it's pending.
