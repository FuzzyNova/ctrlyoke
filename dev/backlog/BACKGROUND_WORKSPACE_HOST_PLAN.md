# Background Workspace Host: Workflows That Outlive the VS Code Window

**Created:** 2026-12-14
**Status:** Backlog (decided direction; nothing built)
**Effort:** Large. Phases 0–1 are Small/Medium and useful on their own.
**Related:** [`COMMAND_CENTER_PLAN.md`](COMMAND_CENTER_PLAN.md) (server registry, on-demand
`ctrlyoke server` hosts), `dev/implemented/STANDALONE_SERVER_PLAN.md`,
`dev/implemented/SYMMETRIC_CLIENT_VIEWS_REFACTOR.md`,
`dev/implemented/MULTI_INSTANCE_RUNNER_OWNERSHIP_HARDENING_PLAN.md`,
`dev/bugs/implemented/server-runner-lock-read-as-absent-by-other-hosts.md` (prerequisite, fixed).

## Problem

Closing the VS Code window that started a workflow stops it, with no warning. `deactivate()`
(`src/extension.ts:2107`) sends Ctrl+C to every AI CLI PTY and calls
`workflowOrchestrator.shutdown(RUN_CANCEL_CAUSES.HOST_SHUTDOWN)`; `PtyProcessManager.dispose`
then kills each PTY's process group. The run is recorded as resumable
(`RunEndReasonDerivation.ts:271`), but the user loses the turn in flight and has to come back and
resume it by hand.

A warning dialog is not possible: VS Code gives extensions no way to veto or delay a window close.
The only built-in close prompt is the dirty-editor one, and hot exit (`files.hotExit: onExit`, the
default) skips it on app quit. Faking a dirty custom editor to trigger it was considered and
rejected (fake tab, wrong wording, silently bypassed on Cmd+Q).

So the real fix is for the run not to live in the window's extension host at all.

## Decision

**The VS Code extension never executes workflows itself.** Every run executes in a detached,
per-workspace **background host**: a Node process built from the same composition `ctrlyoke
server` uses today. The extension becomes a client of that host, exactly like a hosted browser tab
is today. Closing the window disconnects the client; the host keeps running until its workflows
finish and no client has been connected for a while, then exits.

CLI users are unaffected: `ctrlyoke run` in a terminal still executes in-process, as now.

### Why a workspace host and not a detached `ctrlyoke run` per workflow

The obvious design, spawning `ctrlyoke run --headless` for each workflow, is the wrong one. What
makes a dashboard run interactive is held in the executing process's memory and reached through
direct object references, and a per-run CLI process exposes almost none of it:

| Needed by the dashboard during a run                                    | Detached `ctrlyoke run` today                                                                                                                                  | `ctrlyoke server` composition today                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Embedded terminals (PTY output, input, resize, claim control, replay)   | None. No TTY forces every step headless (`src/cli/CliExecutionMode.ts:20-27`) and interactive steps are clamped.                                               | Yes, `EMBEDDED_PTY` mode (`NodeHostServices.ts:128`) over the dashboard protocol. |
| Live streaming deltas                                                   | No. The external watch rebuilds the whole history per manifest change and sends only completed queue-step output (`ExternalRunWatchCoordinator.ts:1061-1159`). | Yes, the normal sink path.                                                        |
| Headless tool approvals, secret grants, external-root and trust prompts | No. `CliTrustGate` fails closed without a TTY (`CliTrustGate.ts:63-67`).                                                                                       | Yes, `DashboardUserInteractionPort` over WebSocket.                               |
| Pause, cancel-pause, resume, steer, interrupt                           | No cross-process protocol; only Stop works.                                                                                                                    | Yes, ordinary router messages.                                                    |
| Live queue edits (append, edit, reorder in the running instance)        | Only the file-locked static path picked up at boundaries.                                                                                                      | Yes, the live branch.                                                             |
| Idle harness TUIs reused across steps and runs                          | Impossible: the process exits with the run.                                                                                                                    | Yes, the host outlives the run.                                                   |
| Mid-turn token usage                                                    | `live-usage.json` only, which the dashboard never reads.                                                                                                       | Yes, `CONTEXT_WINDOW_UPDATE`.                                                     |

Building each of those rows as a bespoke file protocol would re-implement the dashboard protocol
badly. The server composition already _is_ "a VS Code-free process that executes workflows and
serves the full dashboard protocol", and `SYMMETRIC_CLIENT_VIEWS_REFACTOR.md` already made the VS
Code panel and browser tabs symmetric clients of one router. Moving the panel onto the same
transport as the browser is the smallest step that keeps every feature.

### Does this lower the extension host's memory footprint?

Yes, but for a different reason than you might expect. The documented extension-host peaks did
not come from executing steps. They came from **serving the dashboard**: a 42.7 MB `runViewLoaded`
message cost +300–650 MB of heap
(`dev/bugs/implemented/extension-host-crash-during-long-bug-backlog-run.md`). A per-run CLI design
would leave that in the extension host and barely help. The workspace-host design moves the router,
`RunViewPublisher`, `OutputHistoryManager`, PTY replay buffers (up to 100 M characters,
`PtyProcessManager.ts:302`), `OutputCaptureBuffer` and child stdout accumulation all out of it. What
stays is a relay and VS Code-native services. One caveat: the relay still carries each message
through the extension host as a string (see "Transport").

The benefit also cuts the other way: an OOM in the host no longer takes down the extension host,
and with it every other extension in the window.

### Answers to the earlier "no daemon" decision

`dev/implemented/HISTORY_SEARCH_PERFORMANCE_PLAN.md:363-375` rejected a separate OS-process daemon. Its reasons,
and why they don't block this plan:

- **A second bundled executable.** There isn't one: the host is `out/cli.js` already in the VSIX
  (`.vscodeignore:37-43`), run with a hidden subcommand.
- **An IPC protocol to version.** The dashboard WebSocket protocol already exists and already has
  remote clients. What's new is a version handshake (Phase 2).
- **Crash, restart and orphan handling.** Runner locks already recover dead owners (PID and
  heartbeat staleness, `LockSafetyPrimitives.ts`). The host adds one more lock of the same shape
  plus an idle exit.
- **Multi-window singleton coordination.** The host lock is the singleton (Phase 2).
- **Version skew against the auto-updating extension.** This one is real; Phase 2's drain policy
  handles it.

That rejection was about history search, where a daemon bought only speed. Here it buys run
survival, which nothing else can deliver.

## How it works today (what moves)

The core engine never imports `vscode`; every VS Code dependency comes in through ports built in
`extension.ts:340-720`. The host-sensitive pieces:

- **Execution path:** `DashboardMessageRouter` (serialized `routeQueue`, `:738-770`) →
  `WorkflowStepHandlers` → `WorkflowOrchestrator` → `RunLifecycleService` → `WorkflowInstance` →
  `WorkflowStartupPipeline` → `WorkflowExecutor` → `CliIntegration` → `CliTransportCoordinator` →
  `PtyProcessManager.spawnPty` / `CliProcessManager.spawn`. All of it is host-agnostic and moves
  as-is.
- **In-process assumptions:** `WorkflowInstanceRegistry` (instances, viewer and view-address
  registries), `getInstanceForClient`/`getExecutionInstanceAtRun`, `replayWorkflowStateTo`, and
  the process-global `PtyProcessManager` singleton with its `ptyPostMessage` global. These all move
  _with_ the orchestrator into the host, so none needs to become cross-process.
- **Ports, with the VS Code implementation and what the host uses:**

  | Port                                         | VS Code host                                                                  | Background host                                                                                                                                                            |
  | -------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `PlatformAdapter`                            | `VsCodeAdapter` (multi-root, `ctrlyoke.workspaceDirectory`)                   | `NodePlatformAdapter`, **extended** to take the named roots and workspace root from the extension at spawn                                                                 |
  | `SecretStore`                                | OS store → VS Code `SecretStorage` fallback                                   | OS store → `FileSecretStore`. See "Secrets".                                                                                                                               |
  | `KeyValueStore`                              | `workspaceState`/`globalState`                                                | `FileKeyValueStore`. `loadedWorkflows` and PTY dimensions move to it (migrate once on first host start).                                                                   |
  | `UserFeedbackSink`                           | `VsCodeUserFeedbackSink` + hosted WebSocket sink                              | WebSocket sink only; the extension shows the toasts it receives                                                                                                            |
  | `DashboardHostActions`                       | `VsCodeDashboardHostActions` (open editor, git diff, pickers, reveal, reload) | **New:** a forwarding implementation that sends the request to the VS Code client that asked (reverse RPC), falling back to `NodeDashboardHostActions` for browser clients |
  | `StatusBarSink`, `NotificationManager`       | Extension                                                                     | Stay in the extension as hub clients, fed by summaries over the relay                                                                                                      |
  | Symbols, editor context (prompt completions) | `VsCodeSymbolIndex`, `VsCodeEditorContextSource`                              | Reverse RPC to the requesting VS Code client; `RegexSymbolIndex` + managed LSP for browser clients (as `ctrlyoke server` does now)                                         |
  | `isWorkspaceTrusted`                         | `vscode.workspace.isTrusted`                                                  | Passed by the extension on connect and on change; see "Trust"                                                                                                              |
  | Telemetry                                    | `@vscode/extension-telemetry`                                                 | **New:** host-side sink honoring the level the extension passes (`vscode.env.isTelemetryEnabled`)                                                                          |
  | `MemoryWatchdog`                             | Extension only                                                                | Also started in the host                                                                                                                                                   |
  | `capabilities.json`                          | `DashboardSettingsSync.writeCapabilities`                                     | Written by the host                                                                                                                                                        |

- **Hosted server:** `CtrlYokeHostedServer` needs an in-process orchestrator
  (`CtrlYokeHostedServer.ts:314-339`), so it moves into the host too. `ctrlyoke.enableServer`
  becomes "the background host also listens on the LAN/Tailscale address", and licensing stays
  where it is checked today (`HostedServerOptionsFactory`).

## Design

### Process and lifecycle

- **One host per project state root**, keyed like `ProjectStateRegistry` projects. Two windows on
  the same workspace attach to the same host. A multi-root workspace and its first folder opened
  alone have different state roots today, so they get different hosts. That matches how history
  already splits.
- **Host lock:** `<ctrlyokeStateHome>/hosts/<projectKey>.json` (mode 0600) with `schemaVersion`,
  `pid`, `hostInstanceId`, ctrlyoke version, protocol version, loopback port, a client token, and a
  heartbeat. Acquired with the same exclusive `wx` create and stale rules as `runner.json`. It is
  persisted state, so it gets a `PERSISTED_STORES` entry and `PersistedSchemaGuard` treatment from
  day one. This is the same record `COMMAND_CENTER_PLAN.md`'s server registry wants; build one
  file, not two.
- **Spawn:** the extension activates, reads the host lock, and if there is no live host, spawns
  `<runtime> <extensionPath>/out/cli.js host --state-root … --cwd … --roots …` with `detached:
true`, `stdio: "ignore"` (or a log file), and `unref()`. It must not use piped stdio:
  `stopWorkflowOnClosedPipe` (`CliClosedPipe.ts:42-57`) stops the workflow on EPIPE, which would
  tie the host back to the window. `detached` also gives it its own session on POSIX, so SIGHUP
  from the extension host's exit doesn't reach it. `host` is a hidden, internal subcommand, not a
  documented CLI contract.
- **Env scrubbing:** strip `ELECTRON_RUN_AS_NODE` (unless that is the runtime choice) and
  `VSCODE_*` from the host's env, as `ScriptProcessRunner.ts:49-55` already does for script steps.
  `buildProcessEnv` does not, so harnesses would otherwise inherit them. Keep running
  `refreshProcessSearchPath` before harness detection.
- **Exit:** the host exits when no run is active, no PTY is busy, and no client has connected for
  an idle window (say 10 minutes; a setting is probably unnecessary). Idle harness TUIs kept for
  reuse don't keep it alive by themselves. A command, **ctrlyoke: Stop Background Host**, stops
  every run and exits, for users who want the old behavior on demand.
- **Window close:** `deactivate()` no longer cancels anything. It disconnects the relay and
  disposes extension-side services only.

### Runtime: which Node runs the host

Two options, to be settled by the Phase 0 spike:

1. **VS Code's own Electron as Node:** `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. It is
   always present and the same binary the extension host runs, so node-pty's single N-API copy in
   `<extensionPath>/node_modules/node-pty` loads (it is N-API, not Electron-rebuilt). Open risks:
   - **Windows update lock.** A host still running from `Code.exe` after the window closes may
     block or break VS Code's updater replacing that file. This could disqualify the option on
     Windows.
   - Whether the oldest supported VS Code (`engines.vscode ^1.106.0`) ships Node ≥ 22.12.
   - The macOS Dock and app-lifecycle behavior of an Electron binary that outlives its app.
2. **System Node ≥ 22.12:** what the `bin/ctrlyoke` shims already need, and what the MCP config
   already hard-codes (`CliMcpConfigGenerator.ts:396`). It isn't guaranteed to be installed, so
   this needs a "background runs need Node 22.12+" fallback story.

Likely answer: system Node when a suitable one is found, Electron-as-Node otherwise, except on
Windows if the update-lock risk is real. Decide from the spike, not up front.

### Transport between the extension and the host

- **Phase 3 (relay):** the extension opens a loopback WebSocket to the host with the client token
  and relays webview `postMessage` both ways. The webview code doesn't change: it already speaks
  the dashboard protocol. Relay messages as opaque strings (parse only the small envelope), so the
  extension host doesn't re-materialize 40 MB payloads.
- **Later optimization:** the webview connects to the host directly, as a browser tab does, using
  `asExternalUri` for remote setups. That takes the extension host off the data path entirely, but
  needs CSP and port-forwarding work. Only do it if the relay shows up in memory profiles.
- **Reverse RPC:** a small request/response message family (`HOST_ACTION_REQUEST` /
  `HOST_ACTION_RESPONSE`) for the forwarded ports above: open editor, git diff, pickers, symbol and
  editor-context queries, toasts, and `saveIfDirty` before a run. A request bound to a client that
  disconnected fails fast with a clear "not available while VS Code is closed" result. This matters
  for prompts raised after the window closed (see below).

### Version skew and the protocol handshake

The webview bundle comes from the extension; the router comes from the host. After an extension
update they can differ.

- The host lock records `protocolVersion`. The extension connects only when it matches.
- **Mismatch with no active runs:** the extension asks the host to exit and spawns a new one.
- **Mismatch while runs are active:** the panel shows the run as owned by a background host on
  another version, with only Stop (via the stop-request file, which is version-stable), plus "the
  dashboard will reconnect when this run finishes". The old host refuses new runs, drains, and
  exits; the next activation or reconnect attempt spawns the new version. This is today's
  external-run view, so most of it exists.
- **Persisted formats are unaffected:** run files, locks and timeline keep their own
  `schemaVersion` rules.

### Runner identity and ownership

- Host-owned locks use a new `RUNNER_IDS.BACKGROUND_HOST` (or reuse `SERVER`; see open questions).
  Since the prerequisite fix, `WorkflowLockInspector` accepts every `RUNNER_IDS` value, so a new
  id is visible to other processes as soon as it is added. Give it labels in
  `src/ui/webview-react/utils/externalRunner.ts`, and note that the execution-root lease still
  types `runner` as `"vscode" | "cli"` (a persisted field).
- A VS Code window attached to the host is **not** an external observer of the host's runs. It is
  a full client of the owner, so none of the read-only gating
  (`externalOwner`, `useWorkflowExecutionControls.ts:309-339`, etc.) applies. The external-run path
  remains for runs owned by a CLI or an incompatible host.
- The hardening plan's rules still hold: the UI never sees PIDs or tokens, and ownership comes only
  from the exact lock acquisition.

### Prompts raised while no client is connected

With the window closed, an approval, secret grant or trust prompt has nobody to answer it. Today
these await a `UserInteractionPort` batch request. In the host they keep waiting, and:

- The run's awaiting-input state is already written to the timeline (`AWAITING_INPUT_CHANGED`), so
  `ctrlyoke wait --until attention`, `ctrlyoke status` and web push (if the hosted server is on)
  report it.
- When a client reconnects, `replayWorkflowStateTo` already replays pending approvals.
- Reverse-RPC-only actions (open editor, pickers) fail with the "VS Code is closed" result and the
  step decides what to do, as it would for a browser client.

### Secrets

The host reads the OS credential store under service `ctrlyoke`, the same as the extension. The gap
is a secret that exists only in VS Code `SecretStorage` because the OS store was unavailable when it
was saved (`extension.ts:370-377`, mainly Linux with no keyring). Options:

1. On connect, the extension migrates those secrets into the host's `FileSecretStore` (0600), the
   CLI's existing fallback. Simple, and makes them usable after the window closes.
2. The host asks the extension through reverse RPC. This breaks once the window closes, which
   defeats the point.

Prefer 1, with a one-time notice. Also check the macOS `errSecInteractionNotAllowed` case for a
process with no GUI session (`OsCredentialStore.ts:58-63`) in the spike.

### Trust

The VS Code window's trust decision is the authority today. The host receives
`isWorkspaceTrusted` from the extension on connect and on change, and persists the last value in
the existing `workspace-settings-trust.json`. An untrusted workspace never gets a host spawned, so
nothing executes. `CliTrustGate` (TTY prompts) is not used by the host.

## Remote, WSL and dev hosts

- **Remote SSH, WSL and Codespaces:** the extension host runs on the remote, so the background host
  does too. That is the best case: runs survive a dropped connection as well as a closed window.
  But VS Code Server may kill its process tree when it shuts down after its disconnect timeout. The
  spike must test whether a detached child survives that. Codespaces stop the whole machine when
  idle, and nothing can help there.
- **Development:** the dev host (`scripts/dev-host.mjs`, `npm run dev:host:*`) must start and stop
  the background host from the checkout's `out/`, and a rebuild must restart it. Add the host to
  `dev:host:stop` so a headless agent never leaves one running. Isolated modes set `CTRLYOKE_HOME`,
  so their host lock lands under the isolated state home automatically.
- **Tests:** extension-host tests keep building the orchestrator in-process; the host composition
  is the same code. Add one integration test that spawns a real host, attaches, runs a script-only
  workflow, disconnects, and reattaches to see it finish.

## Phases

0. **Spike (Small):** a throwaway script, not product code. On macOS, Windows, Linux and Remote
   SSH/WSL, find out whether a `detached` child of the extension host survives a window close and
   an app quit. On Windows, check job objects (libuv's kill-on-close job and any job VS Code places
   on the extension host). Check that node-pty loads and spawns from the detached child under both
   runtime options, and whether an Electron-as-Node child blocks the Windows updater. Write the
   results into this doc and pick the runtime.
1. **Prerequisites (Small/Medium), each useful alone:**
   - ~~Fix `server-runner-lock-read-as-absent-by-other-hosts.md`.~~ Done (2026-12-14): server
     locks are watched by other hosts and stopped through the stop-request file.
   - Extract a `WorkspaceHost` composition from `createNodeHostServices`/`createNodeHostedServer`
     that runs the orchestrator, `DashboardApplication` and PTY manager **without** necessarily
     listening publicly or requiring the remote-access license, and make `NodePlatformAdapter` take
     explicit roots.
   - Make the dashboard read `live-usage.json` for external runs (small, and it narrows the
     external-run gap in the meantime).
2. **Host lifecycle (Medium):** the host lock and registry, the hidden `host` subcommand, spawn,
   discover and attach, idle exit, the protocol handshake and drain, the Stop Background Host
   command, and a host-side `MemoryWatchdog`, log file (`.ctrlyoke/logs/ctrlyoke-host-<ts>.log`) and
   telemetry sink.
3. **Panel as a host client (Large):** the relay, the forwarding `DashboardHostActions` and the other
   reverse-RPC ports, the `KeyValueStore` migration, notifications and status bar fed over the relay,
   and the secret migration. Behind an internal env flag (not a user setting) so in-process execution
   stays available while this lands.
4. **Cut over (Medium):** the extension stops constructing `WorkflowOrchestrator`; `deactivate()`
   only disconnects; the hosted server lives in the host. Delete the in-process composition from
   `extension.ts` and the internal flag.
5. **Polish:** on reconnect, a toast for runs that finished or started waiting for input while the
   window was closed; a status bar note while runs continue after their window closed ("running in
   background"); the direct webview connection if profiles justify it; and the hub/Command Center
   reuse of the host registry.

## Ship checklist (when it lands)

- **Changed** entry in `CHANGELOG.md`: closing VS Code no longer stops running workflows. This is
  behavior users of a released feature will notice. Check the latest tag first, as `CLAUDE.md` says.
- Docs: explain the background host, how to stop it, and where its log is. Update the debugging
  section of `.github/copilot-instructions.md`, which says "When the window dies, ctrlyoke
  deactivates cleanly and cancels every running workflow", and the crash-investigation notes, since
  an OOM moves to the host process.
- New persisted file (`hosts/<projectKey>.json`): `schemaVersion`, `PERSISTED_STORES`, and a newer-
  version read-only rule.
- `RUNNER_IDS` addition: additive, but check every exhaustive switch and the webview labels.

## Open questions

1. **New runner id or reuse `server`?** Reusing `SERVER` means one host type with two launch modes
   (user-started `ctrlyoke server` vs. extension-spawned). A new id lets the UI say "running in the
   background" instead of "running via ctrlyoke server". Leaning toward one composition with a
   distinct id.
2. **Should `ctrlyoke server` and the background host be the same process?** If a user runs
   `ctrlyoke server` in a workspace, the extension could attach to it instead of spawning a host.
   That is attractive (one owner per workspace) but couples the server's lifetime to the user's
   terminal. Probably: attach if one is live and compatible, otherwise spawn.
3. **Opt-out:** should there be a setting to stop runs when the window closes, for users who rely
   on that as a kill switch? The Stop Background Host command may be enough. Decide after dogfooding.
4. **Idle timeout and terminal reuse:** how long should an idle host with reusable harness TUIs
   linger with no client? Reuse saves a harness startup; lingering holds memory and a process the
   user didn't start knowingly.
5. **Surprise factor:** `COMMAND_CENTER_PLAN.md` asks whether auto-starting a process that outlives
   the window is surprising. Here the process exists only while it has work or a recent client, and
   it is named in the status bar while it outlives its window. Is that enough, or does the first
   background run need a one-time explanation?
6. **Multiple windows on different state roots for the same repo** (multi-root vs. single folder):
   two hosts can both run the repo's workflows, as two windows can today. Leave as is?
