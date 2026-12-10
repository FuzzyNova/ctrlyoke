# Hosted server advertises the public hostname when bound to one specific IP

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/server/CtrlYokeHostedServer.ts`, `src/cli/ServerCommand.ts`, `src/ui/webview-react/components/settings/ServerSection.tsx`
- **Resolution:** fixed in this commit

## Symptom

With `server.publicHostname` set and the server bound to one specific
non-loopback address (`ctrlyoke server --bind 192.168.1.20`, a Tailscale IP, or
a hand-edited `server.bindAddress`), ctrlyoke advertises
`<scheme>://<publicHostname>:<port>`:

- the CLI banner, QR code and `--open` URL use the public hostname;
- Settings → Server's **Connect via** list offers the public hostname first,
  as the default.

The `server.publicHostname` schema description says it is "Used only when the
server listens on all interfaces". With a specific bind the server is not
necessarily reachable at that name, so the advertised URL can be dead.

## Steps to Reproduce

1. Set `server.publicHostname` to `myhost.example` (with remote access
   licensed).
2. Run `ctrlyoke server --bind 192.168.1.20`.
3. The banner and QR code show `http://myhost.example:<port>/?token=…`.
   Expected: `http://192.168.1.20:<port>/?token=…`.

Derived from code; not run end to end.

## Root Cause

`79d84f918` ("fix: advertise specific hosted server bind addresses") made
`CtrlYokeHostedServer.resolvePublicHosts()` return
`availableIps: [this.bindAddress]` for a specific bind. Before it, any bind
other than `0.0.0.0` returned `availableIps: []`. Two callers still use
`availableIps.length > 0` to mean "listens on all interfaces" (their comments
say so):

- `src/cli/ServerCommand.ts` (`initial.publicHostname && lanIps.length > 0`,
  before the QR code).
- `src/ui/webview-react/components/settings/ServerSection.tsx`
  (`connectAddresses`: `publicHostname && availableIps.length > 0`).

## Suggested Fix

Gate the public hostname on an explicit all-interfaces signal instead of on a
non-empty IP list: e.g. compare the effective bind address against
`SERVER_BIND_ADDRESSES.ALL_INTERFACES` (in the CLI the server's actual bind,
which also covers the license fallback to localhost the comment mentions), and
send that flag to the webview with the server status if `ServerSection` does
not already have the effective bind address. Keep the license gate.

Tests: `src/test/unit/ServerCommand.test.ts` (specific bind plus
`publicHostname` keeps the IP URL), and a `ServerSection` test under
`src/ui/webview-react/test/` (Connect via omits the public hostname for a
specific bind and still lists it first for `0.0.0.0`).
