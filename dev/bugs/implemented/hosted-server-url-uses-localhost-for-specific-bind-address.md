# Hosted server URL says `localhost` when bound to a specific address

- **Found:** 2026-12-09 by bug-hunt final step (pass 2)
- **Area:** `src/server/CtrlYokeHostedServer.ts`
- **Resolution:** fixed in this commit

## Symptom

`ctrlyoke server --bind <addr>` (and `server.bindAddress`) accepts any address,
as `docs/cli/server.md` documents ("Bind address; defaults to `127.0.0.1`.
Non-loopback addresses require Pro remote access."). When the address is a
specific non-loopback IP, such as a LAN or Tailscale address, the server listens
only on that IP but reports its URL as `http://localhost:<port>/?token=…`. So:

- the CLI banner, QR code and `--open` (`src/cli/ServerCommand.ts`) all point at
  a URL that refuses the connection, and a phone scanning the QR code can't
  reach it;
- the extension's `SERVER_STARTED` message and running-server URL
  (`src/extension.ts`) are wrong, and the "Connect via" address list is empty;
- the sibling-server URL from `buildPublicUrl()` is wrong the same way.

## Steps to Reproduce

1. With remote access available, run `ctrlyoke server --bind 192.168.1.20`
   (any non-loopback address on the machine).
2. The printed URL is `http://localhost:<port>/?token=…`.
3. Opening it fails: nothing listens on loopback.

## Root Cause

`listen()`'s `onListening` (`src/server/CtrlYokeHostedServer.ts` ~3469-3474)
and `buildPublicUrl()` (~3579-3587) both compute:

```ts
const availableIps =
  this.bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES
    ? this.getLanIps()
    : [];
const host = availableIps[0] ?? "localhost";
```

Every bind address other than `0.0.0.0` falls back to `localhost`.
`getProbeHost()` in the same file already handles a specific address correctly
(it returns the bind address itself); only the URL builders don't.

## Suggested Fix

Add one shared private helper (e.g. `resolvePublicHosts()`) used by both
`onListening` and `buildPublicUrl()`: LAN IPs for `0.0.0.0`; `localhost` for
loopback addresses and `::`; otherwise the bind address itself, bracketed if it
is IPv6. Set `availableIps` to `[bindAddress]` for a specific non-loopback
address so "Connect via" lists it. Cover it in
`src/test/unit/CtrlYokeHostedServer.test.ts` with a specific loopback alias
such as `127.0.0.2` (Linux/macOS may need it skipped if the alias is not
configured; a stubbed address that asserts the URL builder output is enough).

Related, not part of this fix: `ServerCertificateService.generate(...)` only adds
LAN IPs to the certificate when binding to `0.0.0.0`, so `--https` on a specific
IP may also fail host verification.
