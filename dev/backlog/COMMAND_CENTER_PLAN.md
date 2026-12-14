# Command Center: One View of Every Workspace on a Machine

**Created:** 2026-12-14
**Status:** Backlog (idea; nothing built)
**Effort:** Large overall, but phased. Phase 1 is Small/Medium and useful on its own.
**Related:** [`NATIVE_MOBILE_APP.md`](NATIVE_MOBILE_APP.md),
[`CTRLYOKE_ACCOUNTS_PLAN.md`](CTRLYOKE_ACCOUNTS_PLAN.md) (Part 3, workspace directory)

## Problem

ctrlyoke works well for one workspace at a time. With several, each is its own island:

- **History search is per project.** `HistorySearchDrawer` searches the history of the
  workspace whose dashboard it's in. A multi-root VS Code workspace (for example ctrlyoke + the
  community plugin repo + the website repo) gets its own state root, so its conversations live in
  a different project directory from the plain ctrlyoke workspace. Finding "that conversation
  where I fixed X" means guessing which workspace it ran in and searching each one in turn.
- **No view of what's running.** Running workflows are only visible inside the dashboard of the
  workspace that owns them: one browser tab or one home-screen PWA per workspace.
- **No single entry point.** Each workspace's dashboard has its own URL, port, and token, saved
  separately. That's the same "one app per workspace" problem `NATIVE_MOBILE_APP.md` describes
  for phones, on the desktop too.

## What exists today that makes this cheap

Most of the data is already on disk in one place, readable without any running ctrlyoke host:

| Need                    | Already there                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List of every workspace | `<ctrlyokeStateHome>/projects/<slug>-<hash12>/project.json` (`ProjectStateRegistry`). Every window, CLI, and MCP server registers its project there on startup, **in both history modes**: workspace-mode projects still get a record whose `statePath` points at the repo. It carries `statePath`, `gitToplevel`, and `lastOpenedAt`. |
| Running workflows       | `.runs/<workflowKey>/runner.json` per lineage: `runRef`, `runner` kind, `pid`, `hostInstanceId`, `lastHeartbeat`. `inspectProjectRunner` (`ProjectStateInspection.ts`) already decides liveness from it, the same check `history prune` uses.                                                                                          |
| Run progress            | `run-*/events.jsonl` (the typed timeline, appended live) and `run-*/live-usage.json` (written by `LiveUsageRecorder` specifically so another process can read mid-turn usage).                                                                                                                                                         |
| History search          | `HistorySearchService.search(query, workspaceFolderPath, …)` takes the project's state path, not a live orchestrator. The CLI's `ctrlyoke history search` already searches a project with no VS Code open, refreshing its index as needed. The index lives per project in `.search-index/v<N>/`.                                       |
| Stopping a run          | The cross-process stop-request protocol (`WorkflowStopRequest.ts`, `stop-request-<ownerToken>.json`) lets any process ask the lock owner to stop a run or one child.                                                                                                                                                                   |
| Dashboard UI            | The React dashboard and the hosted server (`ctrlyoke server` / `CtrlYokeHostedServer`), including the history search drawer, virtualized paged list, and filters.                                                                                                                                                                      |

What's **missing**:

1. **A registry of live hosted servers.** Nothing records "workspace W is served at
   `https://host:4748/?token=…`". The only such file is the dev-only
   `.ctrlyoke/dev/server-url.txt`. Servers on one machine do find each other on a port collision
   (`probeExistingServer` + `/api/server-identity`), but only for the port they want.
2. **Search across projects.** Merging and paging results from N indexes.
3. **Grouping.** On this machine `projects/` holds 73 entries. 16 are `ctrlyoke-inline-harness-*`
   test projects, and many are separate worktree checkouts (`big-feature`, `bug-fix`, and
   per-task worktrees) of the same repo. A flat list of all of them is noise.
4. **Control beyond stop.** Answering an awaiting-input prompt, resuming, or starting a run needs
   the host that owns the workflow (or a new host for that workspace).

## Recommended shape: a machine-level hub mode of `ctrlyoke server`

Not a separate app, and not a native client. Add a **hub** to the existing hosted server:

```
ctrlyoke server --hub        # or: ctrlyoke hub
```

It serves the same React bundle, opening on a new top-level **Command Center** view instead of a
single workspace's dashboard. It reads the state home directly, so it works with **zero**
workspaces open, and it covers history from workspaces that aren't running, which is the case
the prompt calls out.

Why this shape:

- **Filesystem-first, not fan-out-over-HTTP.** Asking each running instance over its API would
  miss every workspace that isn't open, add an auth hop per instance, and make the hub only as
  available as the least responsive instance. The disk already has the full picture. Live
  instances matter only for opening a dashboard and for control actions, which go to the owner.
- **Reuses everything.** Same server code, same certificate, token, and remote-access
  entitlement, same React components (`HistorySearchDrawer`, `VirtualizedPagedList`, filter
  controls), same service worker and PWA install.
- **One address per machine.** The hub becomes the one URL to save, the one certificate to
  trust, and the one PWA to install on a phone, for every workspace on that machine. That fixes
  most of `NATIVE_MOBILE_APP.md`'s "one home-screen app per workspace" complaint for the PWA
  without any accounts backend. With accounts, the hub is what registers in the workspace
  directory: one entry per machine instead of one per workspace.
- **Optional VS Code entry point.** The extension can offer "Open Command Center" that starts or
  reuses the hub on its own port. The hub shouldn't live inside one workspace's extension host,
  though: closing that window would take the hub down, and one serialized `routeQueue` already
  carries every message for that workspace (see "Slowness / stalls" in the project
  instructions).

A standalone desktop app (Electron/Tauri) adds a third distribution stack for no gain over a PWA
served by the hub. Revisit only if there's a need the browser can't meet, such as a tray icon or
OS-level notifications without web push.

## Features

### 1. Workspace list

- One row per workspace: name (basename of `statePath`, or the VS Code workspace name if we start
  recording it), icon colors (from that workspace's settings, already shipped as
  [Custom Icon Colors](../implemented/CUSTOM_ICON_COLORS_PLAN.md)), last opened, last run,
  running count, and whether a dashboard server is live.
- **Grouping:** group worktree projects under their repository by git common directory (needs
  `git rev-parse --git-common-dir`, or recording it in `project.json` next to `gitToplevel`).
  Hide projects with no runs by default. Hide test projects (`ctrlyoke-inline-harness-*` and
  other temp dirs) by default too, ideally because the tests mark them as ephemeral, not by
  matching names.
- Missing `statePath` (repo deleted or moved): show it greyed out with its history still
  searchable, and link to `ctrlyoke history relink` / `prune`.

### 2. Running workflows across all workspaces

- Poll or watch every project's `runner.json` files (cheap: one `readdir` per project plus small
  JSON reads; watch only the projects with live runs).
- For each live run show workspace, workflow name, current step, harness, elapsed time,
  awaiting-input state, and live token usage from `live-usage.json`.
- "Awaiting input" is the most useful thing to surface here. Check how it's persisted
  (`_runtime` in the run's working copy or a timeline event) and make sure another process can
  read it. If it only lives in host memory today, persist it.
- Actions in phase 2: **Stop** (stop-request protocol, works without the owner's server). Later:
  answer input, resume, and open the run, all by going to the owner (see "Opening a workspace").

### 3. Search all history

The aggregate version of `HistorySearchDrawer`:

- Same drawer, plus a **Workspace** column/badge on each result and a Workspace multi-select
  filter (default: all non-hidden workspaces). The existing filters (event kinds, harnesses,
  outcomes, path, date range, deep, regex) apply unchanged. "Only this workflow" doesn't apply.
- **Backend:** a `MachineHistorySearchService` that runs `HistorySearchService.search` per
  project with bounded concurrency, k-way merges the streams by `startedAt` (each project's scan
  is already recency-ordered with early termination), and keeps a merged listing session in
  memory keyed by `listingId`, like `WorkspaceSearchSession`, so offset paging stays O(page).
  The count is the sum of per-project counts and is a lower bound until every project reports
  exact. That matches the existing `HISTORY_SEARCH_COUNT_STATES` contract, so the "+" display
  and the over-sized virtual list keep working.
- **Partial results** stream in as each project answers (`SEARCH_HISTORY_PARTIAL_RESULTS`
  already exists).
- **Cost to watch:** a no-match query reads a project's whole index (~12 s on the largest
  workspace today, see the comment on `HISTORY_SEARCH_DEBOUNCE_MS`). Across many projects that
  multiplies, so the trigram postings sidecar (option E in
  `dev/implemented/HISTORY_SEARCH_RESPONSIVE_QUERY_PLAN.md`) matters more here than in the
  single-workspace drawer. Searching the biggest/most recent projects first keeps the first page
  fast.
- **Index freshness:** a project with no host running has an index only as fresh as the last
  time something refreshed it. The hub refreshes on search, as the CLI does. **Check before
  building** that two processes refreshing the same project's index at once (hub + a VS Code
  window) are safe. The CLI and the extension can already collide this way, so find out whether
  that's handled (atomic manifest swaps) or just rare. If it isn't handled, add a cross-process
  lock to `HistorySearchIndexService` first.
- **Opening a result:** with a live dashboard for that workspace, deep-link to it with the run
  address and find query (the drawer's `navigateToResult` already builds both). Otherwise,
  phase 1 opens a read-only run view served by the hub itself (the run view only needs the
  timeline). Phase 3 can start a server for that workspace on demand.
- **CLI first:** `ctrlyoke history search --all-projects` (with `--json`) on the same service is
  the cheapest way to ship and test the merge before any UI. Additive, so no compatibility
  concerns.

### 4. Opening a workspace

- **Server registry:** each hosted server writes
  `<ctrlyokeStateHome>/servers/<projectKey>.json` (mode 0600, like the other private files)
  with its URL, port, pid, `hostInstanceId`, and heartbeat, and deletes it on dispose. It's
  persisted state, so it needs a `schemaVersion` and a `PERSISTED_STORES` entry from day one.
  The token is a secret: either keep it in this private file (same trust as the dev
  `server-url.txt` and the state home generally), or have the hub ask each server for a
  short-lived token over `/api/server-identity`-style local proof. The second is cleaner and
  is the same "hand the client a short-lived token" idea as the accounts plan.
- **Phase 1:** "Open dashboard" links to that server's URL in a new tab.
- **Phase 3: reverse proxy under one origin.** The hub proxies `/w/<projectKey>/…` (HTTP and the
  dashboard WebSocket) to the workspace's local server and adds the token server-side. Then the
  phone and the browser only ever talk to the hub: one origin, one certificate, one PWA, one
  web-push subscription. This needs the dashboard to work under a path prefix. Check
  `resolveWebviewDist`, the service worker scope, and absolute URLs in the standalone shim.
- **Phase 3b: start on demand.** For a workspace with no live server, the hub can spawn
  `ctrlyoke server` for it (a CLI host, not VS Code) and proxy it. Runner locks already keep two
  hosts from executing the same lineage, so a CLI host next to a later VS Code window is safe,
  but the UX of "this workspace is being served by a hub-started CLI host" needs thought.

## Phasing

1. **Machine catalog + CLI** (Small/Medium): a Node-only `MachineCatalog` in `src/utils/` or
   `src/core/orchestration/` that lists projects, groups worktrees, and reports live runs.
   `ctrlyoke projects list`, `ctrlyoke status --all-projects`, and
   `ctrlyoke history search --all-projects`, all with `--json`. Valuable on its own and is the
   backend for everything after.
2. **Hub server + Command Center view** (Medium/Large): `ctrlyoke server --hub`, the workspace
   list, the running list with Stop, aggregate search with read-only run views, and the server
   registry with "Open dashboard" links.
3. **Single origin** (Large): reverse proxy, on-demand servers, and native/web push from the hub
   for "awaiting input" anywhere on the machine.
4. **Off-machine:** the hub is what the accounts directory lists, and what the native app's
   workspace list opens. Several machines (desktop + laptop) can then be aggregated in the native
   app or the `ctrlyoke.dev/workspaces` page, by machine. Cross-machine history search would go
   through each hub's API, never through our backend.

## Gating and security

- The hub can read every workspace's history and stop any run on the machine, so its token is
  stronger than a per-workspace token. Bind to localhost by default. Exposing it on the LAN or
  Tailscale follows the existing remote-access entitlement and settings.
- Free vs. Pro: local aggregate search and the running list on localhost could reasonably be
  free (they're the CLI features with a UI). Remote access to the hub follows remote access.
- Secret redaction (`SecretRedactionMiddleware`) must apply to aggregate results the same as to
  per-workspace ones.
- Workspace trust: viewing history doesn't execute anything, but on-demand servers (phase 3b)
  must respect the same workspace-settings trust gates as `ctrlyoke server`.

## Open questions

- Hub as a flag on `ctrlyoke server` or as its own `ctrlyoke hub` command? A flag keeps one
  server; a command reads more clearly and could auto-start at login (launchd/systemd/Task
  Scheduler) without a workspace argument.
- Should the extension auto-start the hub, or only offer it? Auto-starting a process that
  outlives the window is surprising.
- Workspace display names: `statePath` basename is wrong for multi-root workspaces (the state
  root is one folder, the `.code-workspace` name is what the user knows). Record the workspace
  name in `project.json` on startup? That's an additive field on a persisted store.
- How should the hub find projects whose history lives on a synced OneDrive/Dropbox state home
  written by another machine? Show them as history only, since their PIDs are meaningless here.
- Do we want "start a workflow in workspace X" from the hub, or is that always the workspace
  dashboard's job?
