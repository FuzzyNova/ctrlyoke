# Headless `ctrlyoke server` first run: trial and activation gate

**Status:** phases 1–2 (CLI trial and startup messaging) implemented on
2026-12-12. Phase 3 (LICENSE 2.5) adopted on 2026-12-12. Phase 4 (gate mode,
TLS in gate mode, extension host) implemented on 2026-12-12; ship it no earlier
than the first release that carries LICENSE 2.5 (0.12.0).

**Implementation notes (phase 4).** The gate page is the normal bundle booted
without the standalone shim: `buildHtml` injects `window.__ctrlyokeLicenseGate`
and `main.tsx` installs `licenseGateTransport` as `window.vscodeApi` over
`/ws/license`, so `LicenseSection` is reused through a `licenseGate` prop. The
`BindAddressFallbackInfo` chain is removed; the Server tab shows
`LICENSE_UI.REMOTE_CLIENTS_GATED` instead. Still open: the dashboard's settings
writes for `server.bindAddress` and HTTPS certificate generation in the
extension still require remote-access entitlement (`DashboardSettingsSync`), so
an unentitled extension user can't newly switch to a network bind from the UI;
decide whether that should open up now that the gate exists.

## Problem

A user starts `ctrlyoke server --bind <LAN IP> --https` on a headless Ubuntu
box for the first time, with no license activated. Today:

1. `checkHttpsRemoteAccess` refuses to generate the LAN certificate.
2. `CtrlYokeHostedServer.enforceRemoteBindBeforeListen` coerces the bind
   address to `127.0.0.1`.
3. The server starts on localhost, where nothing can reach it. The machine has
   no browser.

The user's only path into the dashboard is then `ssh -L` port forwarding,
which LICENSE 2.4 §1 names explicitly as Remote Dashboard Access, so it needs
Pro or a trial. The free route that does exist, `ctrlyoke license activate`
over SSH, is not mentioned in anything the server prints.

### Root cause: the CLI never offers the trial

`LicenseService.readRemoteAccessTrial()` returns `{ readable: false }` when no
`trialState` store is wired. Only `src/extension.ts` passes one
(`context.globalState`). `NodeHostServices` and `ServerCommand` construct
`new LicenseService(secretStore)` without one. So for every CLI host
`canUseRemoteAccess()` and `beginRemoteAccess()` return `false`, and the
14-day trial promised by LICENSE §2(d) ("Each new installation of the Software
includes a one-time, fourteen (14) day evaluation trial") is unreachable from
`ctrlyoke server`. Commit `a42d29eaf` closed this deliberately: before that
commit, a missing store counted as an unstarted trial, so the LAN stayed open
forever. The missing piece is a persistent trial store for Node hosts, not a
looser check.

## Goals

- First run on a headless host, with the trial unused: the server binds where
  it was asked to, with HTTPS if asked, and the user's laptop browser opens the
  full dashboard. The trial starts then.
- After the trial ends (or with trial state unreadable): the server still
  binds where it was asked to. A remote browser that has the token sees **only**
  an activation page (license status, key entry, offline file import, purchase
  link). A loopback browser still gets the full free dashboard.
- Activating from that page switches the same browser tab to the full
  dashboard without restarting the server.
- The terminal output always names the free routes: `ctrlyoke license
activate`, `CTRLYOKE_LICENSE_KEY_FILE`, and Remote Session use.

## Non-goals

- Server-side (Keygen) trial tracking per machine fingerprint. A fresh
  container with a new `CTRLYOKE_HOME` gets a new trial, as a fresh VS Code
  profile does today. §4(c) covers trial restarts contractually. Revisit only
  if abuse shows up.
- Any change to what Pro gates once the user is in the full dashboard.

## Design

### 1. A persistent trial store for Node hosts (done)

Implemented in `src/license/CliTrialState.ts`, with the trial constants and
days-left arithmetic in the Node-free `src/license/RemoteAccessTrial.ts` (shared
with the dashboard's License tab).

- `FileTrialStateStore` persists `<ctrlyokeStateHome>/license/trial.json` as a
  versioned store (`PERSISTED_STORES.REMOTE_ACCESS_TRIAL`, fixture under
  `src/test/fixtures/formats/remote-access-trial/v1/`):

  ```json
  {
    "schemaVersion": 1,
    "values": { "ctrlyoke.remoteAccessTrialStartedAt": 1765500000000 }
  }
  ```

  A missing file reads as "no trial yet". A malformed or unreadable file
  throws, so `LicenseService` fails closed. A newer-version file reads but
  refuses writes. Reads go to disk until a value appears, because another
  process on the machine may start the trial.

- `createNodeLicenseService(secretStore)` is the only way Node hosts build the
  service (`NodeHostServices`, `ServerCommand`'s pre-start check,
  `LicenseCommands`).
- **One trial per installation.** LICENSE 2.5 §2(d) counts the extension and
  the CLI on a machine as separate installations, so they keep separate trials:
  the extension in `globalState`, every CLI copy in this file. An earlier
  version of this step shared one trial across both (earliest start wins). It
  was reverted because counsel advised that applying a per-machine trial to
  copies obtained under v2.4 would need affirmative acceptance (memo Q1/R1).

With only this step, the original scenario works: `canUseRemoteAccess()` is
true while the trial is unused, so the bind is not coerced and the certificate
is generated. The trial starts at the first non-loopback request through the
existing `isClientAllowed → beginRemoteAccess` path. Starting there, instead of
at bind time, means a misconfigured server that nobody reaches doesn't burn the
trial, and it matches §2(d): "beginning when that capability is first used".

### 2. Startup banner states the remote-access situation (done)

`resolveRemoteAccessStatus` and `formatRemoteAccessStatus` in
`src/cli/ServerCommand.ts` add one line above "Press Ctrl+C" in the banner. The
states are `REMOTE_ACCESS_STATUSES` and the strings are in `LICENSE_UI`
(`DashboardConstants.ts`). A loopback bind never reads the license.

| State                    | Line                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loopback bind            | none (nothing remote was asked for)                                                                                                                                   |
| Pro                      | none                                                                                                                                                                  |
| Trial unused             | `LICENSE_UI.SERVER_REMOTE_TRIAL_AVAILABLE`                                                                                                                            |
| Trial active             | `Remote access trial: N days left.`                                                                                                                                   |
| Trial over or unreadable | `LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED`: the dashboard accepts only this machine; run `ctrlyoke license activate` or set `CTRLYOKE_LICENSE_KEY_FILE`; pricing link. |

`ctrlyoke server` passes `onRemoteAccessBlocked` through
`createNodeHostedServer`. It suppresses the generic upsell during startup,
because the banner reports it, and prints the blocked line for a refusal after
startup, such as a trial that ends while the server runs.

**Phase 4 changes the blocked line.** Once remote clients get the activation
page instead of the localhost fallback, the line becomes "Other devices that
open this URL can only activate a license…".

### 3. Activation gate mode for unentitled remote clients

Replace "coerce bind to localhost" with "bind as asked, gate remote clients".
The server decides per request, as `isClientAllowed` already does:

| Client                  | Entitled (Pro / trial) | Not entitled             |
| ----------------------- | ---------------------- | ------------------------ |
| Loopback                | full dashboard         | full dashboard (Free)    |
| Remote, valid token     | full dashboard         | **activation gate only** |
| Remote, no or bad token | 401 page               | 401 page (unchanged)     |

**Enforce it on the server.** A React flag alone is not enough, because
the main WebSocket's state snapshots and broadcasts carry workflow content,
prompts, terminal output, and file contents. The gate must be unreachable from
those paths:

- **Routes.** `continueIfClientAllowed` today answers 403 for an unentitled
  remote client. For page routes (`requireTokenForPage`) it instead serves the
  dashboard entry HTML with a bootstrap flag `hostedAccess: "license-gate"`.
  JSON API routes, `/ws`, `/ws/lsp`, the workspace viewer, push subscription,
  and `/cert` continue to answer 403.
- **A separate socket.** Add `/ws/license`, handled by a small
  `HostedLicenseGateEndpoint` that owns its own `WebSocketServer`. Gated
  clients connect there and never reach `this.wss` or the broadcast hub, so no
  workflow message can leak to them through a forgotten filter. It accepts only
  `ACTIVATE_LICENSE_KEY`, `IMPORT_LICENSE_FILE`, `REQUEST_LICENSE_MACHINES` and
  `DEACTIVATE_LICENSE_MACHINE` (an explicit typed allow-list), and sends only
  license state (`licenseAccess`, machines, action results) and a
  `LICENSE_GATE_ENTITLED` message.
- **Handlers.** Share them with `DashboardMessageRouter`'s existing license
  handlers: extract the license message handling into one module both endpoints
  call, so the gate does not reimplement activation.
- **Rate limit** activation messages per socket (for example 5 a minute).
  Without the token nobody gets this far, but a leaked token now reaches a
  Keygen-calling endpoint even without Pro.
- **On success**, `onDidChangeEntitlement` fires. The gate endpoint sends
  `LICENSE_GATE_ENTITLED`, and the client reloads into the full dashboard.
  Because the server is already bound to the requested address, no restart is
  needed.

**Client.** When the bootstrap flag is `license-gate`, `App` renders a
`LicenseGateView` instead of the dashboard shell and connects to `/ws/license`.
The view contains:

- one sentence: "Remote access to this dashboard needs ctrlyoke Pro. Your
  free trial on this machine has ended."
- the existing `LicenseSection`, unchanged (it already handles the
  standalone case: "Activating applies to the machine running ctrlyoke, not
  this browser", and the paste-blob import path);
- the free alternatives: run `ctrlyoke license activate` on the server, or use
  the dashboard on the machine itself.

`LicenseSection` talks through `useVsCodeApi().postMessage`. The gate supplies
the same API backed by the license socket, so the component needs no fork.

### 4. HTTPS in gate mode

If `--https` (or `server.tls.enabled`) was requested, generate the
certificate and serve TLS **even when not entitled**. Encryption here protects
the key; it is not the Pro "HTTPS for Remote Dashboard Access" feature
(LICENSE 2.5 §§1, 2(e)). `checkHttpsRemoteAccess` then stops being a gate, and
its useful part, the message about the unreadable secret store, moves into the
banner.

**Over plain HTTP the gate never accepts credentials.** Counsel's checklist
requires HTTPS or "a secure licensing route". A gate served over HTTP to a
remote client shows license status, disables the key field and the license-file
import (the server also rejects `ACTIVATE_LICENSE_KEY` and
`IMPORT_LICENSE_FILE` from such a socket), and tells the user to run
`ctrlyoke license activate` in a terminal on the machine, or restart the server
with `--https`. Loopback clients are unaffected.

### 5. The extension host

`CtrlYokeHostedServer` is shared, so the extension's `ctrlyoke.enableServer`
gets gate mode too. `BindAddressFallbackInfo` and its two consumers
(`src/extension.ts`, `NodeHostServices`) go away or turn into a "remote clients
are gated" notice. The upsell notification (`notifyRemoteAccessBlocked`)
stays, and fires on the first gated request.

## Licensing: LICENSE 2.4 does not permit the gate as written

Under 2.4, a browser on another device loading anything the hosted server
serves is "loading or interacting with the Hosted Dashboard", which is Remote
Dashboard Access. That is a Pro Tier capability, and §4(c) forbids using it
without Pro or an active trial. So a user whose trial has ended would breach
the License by opening the activation page the software offers them. The
licensor could argue implied permission, but the contradiction should not ship.
LICENSE 2.5 fixes this. The draft is at `dev/active/LICENSE_2.5_DRAFT.md`, and
the counsel memo with the proposed wording and open questions is at
`dev/active/LICENSE_2.5_LAWYER_REVIEW.md`. In summary:

1. **C1**: defines a "License Activation Page", excludes it from the Hosted
   Dashboard (and so from Remote Dashboard Access), and lists it in the Free
   Tier. The gate must show only what that definition allows: license status,
   key entry or file import, the activated-machines list, and purchase links.
   It must never show anything from the user's workspace.
2. **C2**: HTTPS is Pro only "for Remote Dashboard Access", so TLS on the gate
   is free.
3. **C3**: the trial names HTTPS and stays per installation, with the
   extension and the CLI counted as separate installations (round 2 change
   R1). Generating certificates while the trial is unused doesn't start it
   (R3). The startup certificate generation in `ServerCommand` relies on that.
4. **When the page appears (R2)**: only when no Pro License covers the
   installation and its trial has ended or can't be verified. With an unused
   trial, a remote client gets the full dashboard and starts the trial. The
   gate must follow that rule, or the trial could never start.

The gate (step 3) must ship in a release that carries 2.5, never earlier.

Steps 1–2 (trial store and banner) need **no** license change and can ship
first.

## Phasing

1. **Messaging** (done): the startup line names `ctrlyoke license activate`
   and `CTRLYOKE_LICENSE_KEY_FILE`.
2. **CLI trial** (done): `FileTrialStateStore`, `createNodeLicenseService`,
   and the banner lines. This alone fixes the reported first-run scenario.
3. **LICENSE 2.5**: counsel's round 1 is done; the round 2 changes (R1–R4 in
   the memo) await final approval. Adopt per `legal/README.md`. It can be
   published as soon as it is approved, ahead of phase 4.
4. **Gate mode and TLS in gate mode** (sections 3–5), shipped no earlier than
   2.5, in 0.12.0.

## Tests

- Done for phases 1–2: `CliTrialState.test.ts` (file store, LicenseService
  on the file store, days left) and `ServerCommand.test.ts`
  (status per state, banner placement).
- Phase 4, `CtrlYokeHostedServer`: an unentitled remote client gets the gate HTML on a
  page route, 403 on `/ws`, `/ws/lsp`, API routes and `/cert`, and a working
  `/ws/license`. A loopback client is unaffected. A broadcast from the hub never
  reaches a `/ws/license` socket. Entitlement change sends
  `LICENSE_GATE_ENTITLED`. The rate limit triggers. Over plain HTTP the gate
  socket rejects key and license-file messages. With an unused trial a remote
  client gets the dashboard, not the gate.
- `ServerCommand`: banner line per state. No bind coercion; certificate
  generated when `--https` is passed without entitlement (phase 4).
- UI: `LicenseGateView` renders `LicenseSection` and the purchase link, and
  reloads on `LICENSE_GATE_ENTITLED`.

## Docs and changelog

- Done for phases 1–2: `docs/cli/server.md` (trial on first network bind,
  terminal activation for headless hosts, `--bind` row), `docs/pro/index.md`
  (separate extension and CLI trials, where the CLI's is kept, and why another
  home folder or container doesn't get a new one), and `CHANGELOG.md`
  **Changed** / **Fixed** under Unreleased.
- Phase 4: `docs/cli/server.md` and `docs/pro/remote-access.md` describe what
  an expired-trial remote browser sees (the activation page), and "Activate a
  license at startup" gains the browser route. Rewrite the phase 1–2 changelog
  entries if they are still unreleased then; otherwise add new ones.
- Related: `DOCKER_SERVER_IMAGE_PLAN.md`. On a bridge network every browser is
  remote, so gate mode becomes the activation path for a fresh container.
