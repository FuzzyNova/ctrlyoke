# Generated HTTPS certificate does not cover a specific bind address

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/server/ServerCertificateService.ts`, `src/cli/ServerCommand.ts`, `src/ui/DashboardSettingsSync.ts`
- **Resolution:** fixed in this commit

## Symptom

`ctrlyoke server --https --bind 192.168.1.20` (no `--cert`/`--key`), or
generating a certificate from Settings → Server with `server.bindAddress` set to
a specific IP, produces a certificate whose only SANs are `localhost` and
`127.0.0.1`. The server advertises `https://192.168.1.20:<port>`, and every
client, including a phone that installed and trusted the ctrlyoke CA, rejects
it with a hostname mismatch. The phone/Tailscale setup that `--bind <ip>` exists
for cannot connect over HTTPS.

## Steps to Reproduce

Executed against the compiled service:

```js
const {
  ServerCertificateService,
} = require("./out/server/ServerCertificateService");
const c = await new ServerCertificateService().generate(
  dir,
  "192.168.1.20",
  "myhost.example"
);
// The certificate now includes 192.168.1.20 as an IP SAN.
```

The certificate's SANs are `DNS:localhost, IP Address:127.0.0.1`, and
`tls.checkServerIdentity("192.168.1.20", cert)` fails with
"IP: 192.168.1.20 is not in the cert's list: 127.0.0.1".

## Root Cause

`ServerCertificateService.generate(certDir, includeLanIps, publicHostname)` adds
extra SANs only when `includeLanIps` is true. Both callers pass
`bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES`
(`ServerCommand.ts`, `DashboardSettingsSync.ts`), so a specific bind gets no
SAN for the address it actually serves on. `79d84f918` made the server
advertise that address; its bug doc
(`dev/bugs/implemented/hosted-server-url-uses-localhost-for-specific-bind-address.md`)
noted this gap as related but out of scope.

## Suggested Fix

Have `generate` take the bind address (or an explicit list of extra IP SANs)
instead of the `includeLanIps` boolean: `0.0.0.0` keeps today's LAN IPs plus
the public hostname; a specific non-loopback IPv4/IPv6 address adds that
address as an IP SAN; loopback binds add nothing. Single-source that decision
in the service so both callers pass the bind address straight through.

Tests: a `ServerCertificateService` unit test (find the existing one with
`grep -rl ServerCertificateService src/test`) asserting the specific IP is in
the SANs and `checkServerIdentity` accepts it; update the caller tests that
stub `generate`.
