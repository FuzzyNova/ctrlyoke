# Headless `ctrlyoke server` first run: trial and activation gate

**Status:** proposal, not started.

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

### 1. A persistent trial store for Node hosts

Add `FileTrialStateStore implements LicenseTrialStateStore`, persisted as
`<ctrlyokeStateHome>/license/trial.json`:

```json
{ "schemaVersion": 1, "remoteAccessTrialStartedAt": 1765500000000 }
```

- Write it atomically with the existing helper in `src/utils/` (search for the
  atomic-write helper; don't write a new one). It is persisted state, so a
  file from a newer version stays read-only (`PersistedSchemaGuard`).
- A read error keeps the current fail-closed behavior: `readable: false`.
- Wire it into every `new LicenseService(...)` on the Node side
  (`NodeHostServices`, `ServerCommand`'s pre-start check, `LicenseCommands`) so
  they all see the same answer. Prefer a single factory
  (`createNodeLicenseService(secretStore)`) over three call sites that each
  remember to pass the store.
- **One trial per machine, not per host.** The extension should read this file
  as well, taking the earlier start time of `globalState` and the file and
  writing back to both. Otherwise a user who tried the extension's remote
  access gets a second 14 days from `ctrlyoke server` on the same machine,
  which §4(c) forbids. That makes `CompositeTrialStateStore` (earliest wins) the
  extension's store and `FileTrialStateStore` the CLI's.

With only this step, the original scenario works: `canUseRemoteAccess()` is
true while the trial is unused, so the bind is not coerced and the certificate
is generated. The trial starts at the first non-loopback request through the
existing `isClientAllowed → beginRemoteAccess` path. Starting there, instead of
at bind time, means a misconfigured server that nobody reaches doesn't burn the
trial, and it matches §2(d): "beginning when that capability is first used".

### 2. Startup banner states the remote-access situation

`ServerCommand` prints one line after the URLs, built from
`LicenseService` state. The strings go in `LICENSE_UI` (single source; the
extension's upsell already lives there).

| State                    | Line                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pro                      | none                                                                                                                                                         |
| Trial unused             | `Remote access: your 14-day trial starts when another device first opens this dashboard.`                                                                    |
| Trial active             | `Remote access trial: N days left.`                                                                                                                          |
| Trial over or unreadable | `Remote access needs Pro. Other devices that open this URL can only activate a license. To activate from this shell instead, run: ctrlyoke license activate` |
| Loopback bind, not Pro   | none (nothing remote was asked for)                                                                                                                          |

Also do this immediately, independent of the rest: whatever ships, the
localhost-fallback warning should name `ctrlyoke license activate` and
`CTRLYOKE_LICENSE_KEY_FILE`. It's a one-string change that fixes the
discoverability gap in the scenario even before the trial store lands.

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
certificate and serve TLS **even when not entitled**. Otherwise the gate takes
a license key over plain HTTP on the LAN. Encryption here protects the key; it
is not the Pro "HTTPS for remote connections" feature. This needs the license
wording in the next section. `checkHttpsRemoteAccess` then stops being a gate,
and its useful part, the message about the unreadable secret store, moves into
the banner.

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
3. **C3**: the trial names HTTPS, and there is one trial per Host Machine,
   shared by the extension and the CLI (design step 1). If counsel answers Q1
   by keeping "per installation", drop the extension's earliest-wins composite
   store and give each host its own trial.

The gate (step 3) must ship in a release that carries 2.5, never earlier.

Steps 1–2 (trial store and banner) need **no** license change and can ship
first.

## Phasing

1. **Messaging only**: the localhost-fallback warning names
   `ctrlyoke license activate` and `CTRLYOKE_LICENSE_KEY_FILE`.
2. **CLI trial**: `FileTrialStateStore`, the shared factory, the extension's
   earliest-wins composite, and the banner lines. This alone fixes the
   reported first-run scenario.
3. **LICENSE 2.5** drafted, reviewed and adopted.
4. **Gate mode and TLS in gate mode**, shipped no earlier than 2.5.

## Tests

- `LicenseService`: file store unused / active / expired / unreadable /
  newer-schema; composite takes the earliest start and writes both stores.
- `CtrlYokeHostedServer`: an unentitled remote client gets the gate HTML on a
  page route, 403 on `/ws`, `/ws/lsp`, API routes and `/cert`, and a working
  `/ws/license`. A loopback client is unaffected. A broadcast from the hub never
  reaches a `/ws/license` socket. Entitlement change sends
  `LICENSE_GATE_ENTITLED`. The rate limit triggers.
- `ServerCommand`: banner line per state. No bind coercion; certificate
  generated when `--https` is passed without entitlement (phase 4).
- UI: `LicenseGateView` renders `LicenseSection` and the purchase link, and
  reloads on `LICENSE_GATE_ENTITLED`.

## Docs and changelog

- `docs/cli/server.md`: rewrite "Activate a license at startup" (it currently
  says a fresh container cannot be activated from its own dashboard), and add
  the first-run trial and gate behavior. Update the `--bind` row.
- `docs/pro/remote-access.md`, `docs/pro/index.md`: the trial is available from
  `ctrlyoke server`; what an expired-trial remote browser sees.
- `CHANGELOG.md`: `ctrlyoke server` and remote access have shipped (v0.11.0
  and earlier), so these go under **Changed** / **Fixed** (the CLI never
  offering the §2(d) trial is a fix).
- Related: `DOCKER_SERVER_IMAGE_PLAN.md`. On a bridge network every browser is
  remote, so gate mode becomes the activation path for a fresh container.
