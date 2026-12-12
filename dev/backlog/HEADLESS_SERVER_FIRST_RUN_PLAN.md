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
`LICENSE_UI.REMOTE_CLIENTS_GATED` instead.

Phase 5 ([The Server tab for every client](#6-the-server-tab-for-every-client))
implemented on 2026-12-12: 6a–6e as planned, with one gap. The extension host's
restart (`ctrlyoke.restartServer`) is stop-then-start with no rollback, because
the VS Code panel is always local and can fix a setting that fails to start;
only the CLI host rolls back. Also not done: the moved-server notice shows the
new link but no QR code.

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

### 6. The Server tab for every client

**Why.** A `ctrlyoke server` user has no VS Code panel. Their only way to change
the port, bind address, public hostname or HTTPS today is `settings.json` or a
restart with different flags, because the browser dashboard hides those rows
(`!isStandalone` in `ServerSection.tsx`). Separately, the extension still
refuses those writes without remote-access entitlement, which made sense
before the activation page existed and doesn't now.

**Decided (Nathan, 2026-12-12):**

- Server settings are no longer gated on remote access. Without entitlement
  the only browser that can reach the full Server tab is a local one, and it
  keeps working after any of these changes; other devices get the activation
  page. The rows keep their "Pro feature" labels.
- Every Server tab setting is editable from a remote browser too. Most take
  effect on the next start, and a warning covers a change that could lock the
  user out.
- A remote browser can't stop the server. Every client can restart it, so a
  changed setting can take effect.

#### 6a. Remove the remote-access gates on server settings

- `DashboardSettingsSync.handleUpdateGlobalSetting`: drop the
  `isRemoteAccessWrite` check (`REMOTE_TLS_SETTING_KEYS`, a non-loopback
  `server.bindAddress`, a non-empty `server.publicHostname`). Icon colors keep
  their `isPro` check: they are a Pro feature, not remote access.
- `DashboardSettingsSync.handleGenerateServerCert`: drop the entitlement check,
  as `ctrlyoke server --https` already did in phase 4.
- `ServerSection.tsx`: drop `disabled={!licenseAccess.hasRemoteAccess}` from the
  HTTPS block, certificate generation and download, public hostname and the
  QR button. The QR code and the certificate download point at a URL that
  serves the activation page to an unentitled device, which is fine. Reword
  the upsell notes from "available with Pro" to "other devices get the
  license activation page until you activate Pro" (`LICENSE_UI`).
- Both gates shipped in 0.11.0, so this is a **Changed** entry.

#### 6b. Show the Server tab to remote browsers

The browser gets every row the panel gets, except:

| Row                                 | Remote browser                   | Why                                                                         |
| ----------------------------------- | -------------------------------- | --------------------------------------------------------------------------- |
| Stop server                         | Hidden                           | It would cut off the browser asking, with no way back from it.              |
| Start server                        | Hidden                           | A browser is only connected while the server runs.                          |
| Restart server                      | Shown                            | New (6d).                                                                   |
| Enable on launch (`autoStart`)      | Shown on the extension host only | `ctrlyoke server` never reads it. Hide it on the CLI host for every client. |
| URL, copy, QR, regenerate token     | Shown                            | Useful for opening the dashboard on a phone from a laptop browser.          |
| Port, fallback ports, bind address  | Shown                            | With the lockout warnings in 6c.                                            |
| Public hostname, HTTPS, certificate | Shown                            | With the lockout warnings in 6c.                                            |

The client needs two facts it doesn't have today, sent on connect (an additive
field on the existing settings or server-info message, not a new protocol):

- **The host kind** (`HOST_KINDS.STANDALONE` or the extension), to hide
  `autoStart` on the CLI host. The webview has no `hostKind` today.
- **Whether this browser is local** (`isLoopbackClientAddress` of its socket),
  because the lockout warnings in 6c apply only to a remote browser. A local
  browser can't lock itself out of a server it reaches over loopback.

`isStandalone` keeps meaning "this is the browser dashboard". Replace each
`!isStandalone &&` on the Server tab with a named capability, so the reason
for each hidden row is in one place.

#### 6c. Pending restart and lockout warnings

- **Pending changes.** The server records the settings it started with. When the
  saved settings differ in a restart-only field (`port`, `fallbackPorts`,
  `bindAddress`, `publicHostname`, `tls.*`, the token), the Server tab shows a
  "Restart the server to apply: <fields>" bar with the Restart button. Theme
  and icon colors apply immediately and never show it.
- **Lockout warnings**, shown next to the row and repeated in a confirmation
  when a remote browser presses Restart:
  - `bindAddress` set to a loopback address: "This device can't reconnect after
    the restart. Only a browser on <machine> can." The one change that cuts a
    remote browser off for good; recovering needs the machine's terminal.
  - `port` or `fallbackPorts`: the address changes, so bookmarks and the
    home-screen app on every device stop working.
  - `tls.enabled` turned off from an HTTPS page, or on from an HTTP page: the
    address scheme changes, and a home-screen app installed from the old
    address stops working. Turning it on: devices must trust the new
    certificate first (link to the download).
  - `publicHostname` with HTTPS: the certificate doesn't name the new host
    until it is regenerated; offer "Generate certificate" next to it.
  - Regenerate token: every device, including this one, needs the new link
    after the restart.

#### 6d. Restart server

- `HostedServerControl` gains `restart()`. The extension implements it with a
  new command, `ctrlyoke.restartServer` (an additive command ID): stop and
  start with the current settings. The Server tab in the panel shows Restart
  next to Stop while the server runs.
- The CLI host gets a `HostedServerControl` for the first time
  (`NodeHostServices` passes none today). `restart()` disposes the
  `CtrlYokeHostedServer`, re-resolves the server settings, creates a new one on
  the same hub, endpoint and orchestrator, listens, and reprints the startup
  banner (URL, QR, remote-access line) to the terminal. Workflows keep running:
  verify that nothing in `CtrlYokeHostedServer.dispose()` reaches past the
  server (it only removes its clients from the hub today).
- **A failed restart must not leave a headless machine with no server.** If
  the new `listen()` fails (port taken under `--strict-port`, an unreadable
  certificate, an address not on this machine), start again with the settings
  the server was running with, then report the failure to the terminal and to
  the clients that reconnect. Same on the extension host.
- **Sending the browser to the new address.** Before closing, the server sends
  every dashboard socket a `SERVER_RESTARTING` message with the URL it expects
  to listen on (same token unless regenerated). A client whose address is
  unchanged reconnects as it does after any drop. A client whose address
  changed shows "The server moved to <url>" with an Open link and the QR code;
  it can't probe a different origin reliably before navigating (an untrusted
  certificate fails the fetch), so it doesn't navigate on its own. With
  fallback ports the final port isn't known in advance: the message carries
  the first port it will try, and the banner on the terminal stays the source
  of truth.

#### 6e. CLI flags and the saved settings

Today `serverCommand` puts `port`, `fallbackPorts`, `bindAddress` and `tls` in
the CLI overlay whether or not a flag was passed, so a dashboard edit is saved
but the overlay keeps winning, even after a restart. Change it so the overlay
holds only the flags actually passed, and treat them like `--theme`: a starting
value that a dashboard edit releases (`setCliOverlay`'s seed paths). The
settings view already marks a value that comes from the CLI
(`SETTING_SOURCE_CLI` in `settingsLayerView.ts`); the row says "Started with
`--port 4800`. A change here applies after a restart, until the server is next
started with that flag." `restart()` re-resolves from the overlay that remains.
A certificate generated at startup by `--https` is a file on disk, not a flag,
and its paths are written to the overlay only while `--https` is in force.

#### 6f. Decisions

Settled by Nathan on 2026-12-12:

1. **Flag precedence (6e).** A dashboard edit releases a flag for the rest of
   that process, as `--theme` does. Flags are starting values.
2. **Address change on restart (6d).** The browser shows the new URL and QR
   code and the user follows it. It never navigates on its own.
3. **Loopback bind from a remote browser (6c).** Allowed after a confirmation.
4. **Regenerate token from a remote browser.** Allowed, with the warning.

#### 6g. Tests, docs and changelog

- Extension: `DashboardSettingsSync` writes the formerly gated settings and
  generates a certificate without entitlement; icon colors stay Pro.
  `CtrlYokeHostedServer` restart keeps hub clients, workflows and the token,
  sends `SERVER_RESTARTING` with the expected URL, and rolls back when the new
  listen fails. `ServerCommand`: the overlay holds only passed flags, and a
  dashboard edit releases one.
- UI: a remote browser sees every row but Start/Stop, `autoStart` is hidden on
  the CLI host, the pending-restart bar lists changed fields, each lockout
  warning appears only for a remote browser, and the moved-server notice
  renders the new URL.
- Docs: `docs/cli/server.md` (change settings and restart from the browser;
  flags as starting values), `docs/guide/remote-dashboard.md` (Free/Pro table,
  restart), and the `server.*` schema descriptions that say "restart the
  hosted server after changing it", which should mention the Restart button.
  Regenerate the reference docs with `npm run schema:update`.
- `CHANGELOG.md` **Changed**: server settings no longer need Pro to edit, the
  browser dashboard can edit them and restart the server, and `ctrlyoke server`
  flags are starting values.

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
4. **Gate mode and TLS in gate mode** (sections 3–5, done), shipped no earlier
   than 2.5, in 0.12.0.
5. **The Server tab for every client** (section 6): 6a can ship alone; 6b–6e
   go together, because remote editing without Restart and the warnings would
   strand changes or lock users out.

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
