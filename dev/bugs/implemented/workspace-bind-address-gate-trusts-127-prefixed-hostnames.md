# The workspace bind-address gate treats any `127.`-prefixed hostname as loopback

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/config/WorkspaceSensitiveSettings.ts`
- **Resolution:** fixed in this commit

## Symptom

A committed workspace `.ctrlyoke/settings.json` with
`{"server":{"bindAddress":"127.app.0.0.0.0.nip.io"}}` raises no approval
request, and the merged settings return that hostname as the bind address.
Node's `listen(port, host)` resolves it through DNS. `nip.io` resolves the name to
`0.0.0.0`, so the hosted dashboard (which includes a terminal) listens on every
interface.

The opposite mistake also happens: genuine loopback spellings such as
`LOCALHOST`, `[::1]` and `0:0:0:0:0:0:0:1` are treated as non-loopback and
cause needless approval prompts.

## Steps to Reproduce

1. Use an empty user settings file and a workspace settings file containing
   `{"server":{"bindAddress":"127.app.0.0.0.0.nip.io"}}`.
2. `CtrlYokeConfigService.getWorkspaceSensitiveSettingStates()` returns `[]`,
   and `getAll().server.bindAddress` is the hostname.
3. `dns.lookup("127.app.0.0.0.0.nip.io")` returns `0.0.0.0`, and
   `http.createServer().listen(0, thatHost)` reports address `0.0.0.0`.
4. With `server.autoStart: true` in user settings (which covers the workspace
   value, so no prompt), or after a manual start, a user with the remote-access
   entitlement serves on all interfaces. `enforceRemoteBindBeforeListen` allows
   it because that user is entitled to remote binds.

Confirmed by a scratch Mocha test and a Node script (bug-hunt pass 12).

## Root Cause

`isNonLoopbackBindAddress` (added in 326b043e8, around line 79) checks
`value.startsWith(SERVER_BIND_ADDRESSES.IPV4_LOOPBACK_PREFIX)`. But
`server.bindAddress` is a free-form string and may be a hostname. The
project already has a correct predicate, `isLoopbackBindAddress` in
`src/utils/NetworkUtils.ts`. It checks for a real IPv4 literal in 127/8,
`localhost`, and IPv6 loopback forms with brackets and zones, and the
server's own listen gate and the dashboard's write gate already use it.

## Suggested Fix

Make the descriptor's `isSensitive` predicate
`(value) => typeof value === "string" && !isLoopbackBindAddress(value)` and
delete the local helper. Add cases to
`src/test/unit/WorkspaceSensitiveSettings.test.ts`: `127.x.nip.io`-style
hostnames are sensitive; `LOCALHOST`, `[::1]` and `127.0.0.2` are not.

The `127.` prefix checks in `src/server/CtrlYokeHostedServer.ts` (around line 3595) follow the same pattern, but they only affect the displayed URL. Switch
them to the shared helper if that is straightforward.
