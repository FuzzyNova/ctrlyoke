# Trials: `ctrlyoke server` self-update, real code

Run 2026-12-31 for phase 3 of
[the update plan](../implemented/ABOUT_TAB_AND_SERVER_UPDATE_PLAN.md), after the
[stand-in trials](SERVER_EXECVE_RESTART_TRIALS.md). **Observed** was measured; **Inferred** is a
conclusion drawn from it or from the code.

## Result

One-click update from a browser works on Linux under systemd, after one fix in the second round
(below). Stopping the service during the install no longer breaks ctrlyoke: 40 of 40 tries passed
since npm installs [to the side](../bugs/implemented/server-update-install-interrupted-by-service-stop.md).

The sections from **Environment** to **Fixed** are the first round, which started the update from a
signal and installed over the running package.

## Second round: one click from a browser

Also run 2026-12-31. Docker 29.10.1 on arm64, Debian 12 with systemd 252.39 (not privileged),
Node.js 22.24.0 with npm 10.9.9, and 24.24.0 with npm 11.21.3 through nvm. Chromium 160 (full,
not the headless shell), driven by Playwright on the Mac. ctrlyoke was built as 0.16.0 and updated
to 0.16.1 from a local registry. Clients reached the server as loopback; no license server was
reachable. The `Restart=no` and nvm runs used the build before the fix below; the rest used the
final code.

### Observed

| Trial                                           | Result                                                  |
| ----------------------------------------------- | ------------------------------------------------------- |
| Update and restart, `Restart=no`                | Pass                                                    |
| Update and restart, `Restart=on-failure`        | Pass                                                    |
| Update and restart, nvm, no Node.js on `PATH`   | Pass                                                    |
| Two pages; **Update when idle**                 | Pass: both followed and reloaded once                   |
| Download fails; new version crashes; then retry | Pass: 0.16.0 stayed, both pages showed it, retry worked |
| **Restart to finish updating**, checks off      | Pass: same PID, both pages reloaded, nothing sent       |
| Install owned by root                           | Refused, with the reason and a command                  |
| `npm install -g`, `uninstall -g` after updating | Pass: links and folders as usual                        |

- **Update and restart**, with a script step, a harness, and a shell running: same PID and port,
  `NRestarts=0`, reload 3.3 to 4.7 s after the click, exactly one document load, unsent prompt text
  kept. Descriptors went from 35 to 30 and `ptmx` from 2 to 0. No other process, zombie, or staging
  folder remained.
- The new page ran the new `assets/index.js` (each build carried a marker). A service worker
  controlled the page but served no request; it has no `fetch` handler.
- **Update when idle**: canceling from the other page left nothing downloaded. A run started 8 s
  into an install held open for 12 s made the server wait again with the new version staged, then
  restart when the run ended.
- The dialog refused a root install as "not writable by this user", or as "not in npm's global
  folder" when the user had an npm prefix. The command it offered has no `sudo`.

**Stopping during the install.** The swap came 1.0 to 1.3 s after the request. 20 kill moments from
20 to 1330 ms each for `systemctl stop` and `systemctl kill -s KILL`, every fourth with an empty
npm cache. After all 40, `ctrlyoke --version` worked and the service started: 38 still on 0.16.0,
2 (killed after the swap) on 0.16.1.

**Leftover staging folders.** After its 20 tries, `KILL` had left 18 (651 MB in `node_modules` with
the install) and `systemctl stop` 16. A server start and `npm install -g` kept them. The next update
removed those older than a day (ages set with `touch`) and left the recent ones, as planned.

### Fixed

Some open pages showed **Reload** instead of reloading. A page left untouched focuses the empty
workflow name field, and a page used for a terminal keeps the keyboard there; both counted as
unsaved typing. Now an empty field and a terminal don't. A unit test covers each, and both pages
were checked again in Chromium.

### Against the plan

- "A page built from a different version reloads itself once" has an exception by design: a page
  with the keyboard in a non-empty field or an editor, or with unsaved edits, shows **Reload**
  instead. The text was still there after clicking it.
- The printed command is no help for a root-owned install without `sudo`. `docs/cli/server.md`
  says so; the dialog doesn't.

### Not tried

- Real harnesses and their MCP servers, language servers, managed worktrees.
- x86-64, HTTPS, a phone, a remote (non-loopback) browser, an installed web app, an OS keyring, a
  license, and macOS.
- A reboot, and a signal between the two renames of the swap. **Inferred:** the renames are
  synchronous, so `SIGTERM` can't split them, but `SIGKILL` or power loss could.
- A release that renames dashboard chunks, and a failed `execve`.

### Repeating it

Use the earlier report's image, `docker run` flags, and `drive.js`, publishing one port. In a copy
of the repository outside the checkout, point `UPDATE_CHECK_REGISTRY_URL` at the local registry and
build as below; repack that tarball under higher version numbers. In the container:

- A registry on `127.0.0.1` serving `/ctrlyoke/latest`, the packument, and the tarballs, and
  redirecting everything else to npm. Set it in the user's `.npmrc`.
- A TCP forwarder from the published port to `127.0.0.1:3000`, outside the server's unit, so the
  browser counts as local.
- The unit from the first round without a patch: the dashboard starts the update. For the kill
  trial, send `startServerUpdate` over the WebSocket and kill after a set delay.

## Environment

First round.

| Item    | Version                                                                                  |
| ------- | ---------------------------------------------------------------------------------------- |
| Linux   | Docker 29.10.1, arm64, kernel 7.0.14-linuxkit, Debian 12, systemd 252.39, not privileged |
| Node.js | 22.24.0 with npm 10.9.9; 24.24.0 with npm 11.21.3 through nvm 0.40.3                     |
| macOS   | Darwin 27.3.0, arm64, Node.js 26.14.0                                                    |
| Package | Patched 0.14.90 to 0.14.98; the update installs the real 0.15.1 from npm                 |
| Harness | The fake `claude` from the earlier report                                                |

## Observed

The full updates, missed deadline, eight restarts, and "when idle" trials ran on the final code; the
other Linux trials ran on builds without fix 3 or 4.

"Load" is a script step, a second script step whose shell and `setsid` child ignore signals, the fake
harness ignoring signals, and three terminals (two with programs ignoring HUP and TERM, one with
`nohup` and `setsid` jobs). Descriptor count is 29 at idle on Linux, 39 under load.

| Trial                                | PID, `NRestarts`, port | Descriptors after | Left running          | Result                                    |
| ------------------------------------ | ---------------------- | ----------------- | --------------------- | ----------------------------------------- |
| Full update, `Restart=no`            | same, 0, 200           | 29                | detached `setsid` job | Pass; `systemctl stop` 34 to 42 ms        |
| Full update, `Restart=on-failure`    | same, 0, 200           | 29                | detached `setsid` job | Pass; stop 21 to 69 ms                    |
| Missed deadline (restart only)       | same, 0, 200           | 29                | detached `setsid` job | Pass after fixes 1 and 4; 6 to 7 s        |
| Eight restarts in a row, under load  | same, 0, 200           | 29 every time     | nothing               | Pass                                      |
| nvm, unit with no `PATH`             | same, 0, 200           | 29                | detached `setsid` job | Pass; npm found beside `node`             |
| npm registry unreachable             | unchanged              | n/a               | run and terminal kept | Pass: `failed` at `install`, ECONNREFUSED |
| New version crashes on `--version`   | unchanged              | n/a               | run and terminal kept | Pass: `failed` at `check`                 |
| Package owned by root                | unchanged              | n/a               | n/a                   | Refused: folders not writable             |
| Same, user's npm prefix set          | unchanged              | n/a               | n/a                   | Refused: not in npm's global folder       |
| Node options and server flags        | same, 0, same port     | not measured      | not measured          | Pass                                      |
| License key file                     | same                   | not measured      | not measured          | Pass                                      |
| "When idle", update and restart      | same, 0, 200           | 29                | nothing               | Pass: waited for the run to complete      |
| `SIGTERM` or stop during replacement | service ended          | n/a               | nothing               | Pass                                      |
| `systemctl stop` during the install  | service ended          | n/a               | nothing               | **Fail** then: 2 of 5 broke the install   |

- A full update took 2.7 to 4.2 s from the signal to the new server. 0.15.1 recorded itself in
  `installations.json`, and opened a terminal after the nvm update.
- The `setsid` job from a terminal had detached before the restart, which the plan accepts.
- Interrupted runs read `stopped` / `cancelled` afterwards, with `cancelCause=hostShutdown`, or none
  when the deadline passed. No runner lock stayed, `ctrlyoke status` listed nothing, and new runs
  started at once.
- Node options, `--port=3111`, and the stored token survived three replacements, including the update
  to 0.15.1. `--regenerate-token` and `--open` were dropped, and the browser opener ran only once.
- The key file activated once, not again across two restarts, and once more after the key changed.
  Activation was stubbed; nothing was sent to the license server.
- `SIGTERM` was tried during the check, the shutdown, right after it, and during a hung shutdown. A
  hung one exits 1, leaving the unit `failed`.
- npm 11.21.3 warned that node-pty's install scripts are "not yet covered by allowScripts".
  Terminals still worked after that update.

### macOS

Restart only, from an interactive Bash on a pseudo-terminal, four replacements, the last with a
missed deadline. PID and start time were unchanged, the port answered 200, no recorded process or
`.lock` file remained, and `ptmx` descriptors went from 4 to 0. Two Ctrl+C then ended the server
with status 0, nothing left, and the terminal modes restored. Replacement took 1.4 to 2.6 s, and 6 s
with the hang.

Descriptors other than regular files were 21 at every idle point. Regular files (mostly watches on
project files, which grew during the trial) were 83 for 62 files after the fourth replacement,
against 97 for 71 in a freshly started server. Before fix 3 it was 179 for 64.

## Fixed

Each has a unit test that fails without it.

1. **File locks survived a missed deadline.** Six `.lock` files stayed, held by the server's own live
   PID. The new server timed out on them, did not finalize the interrupted runs' history, and refused
   runs ("still starting up") for more than 15 s. The held locks are now deleted before `execve`.
2. **Wrong message.** After a signal called a restart off, a missed deadline still printed
   "Restarting anyway" and then exited.
3. **macOS leaked a descriptor per watched file.** A small script confirmed that `fs.watch`
   descriptors survive `execve`. Files the server opened are now closed before it.
4. **Shutdown could crash instead of restarting.** The file index rejected upkeep nobody awaited
   ("Workspace file index disposed"), and Node exited 1: once in a full update under `Restart=no`,
   which stayed down, and once in a restart. This can also happen on an ordinary stop.

## Open, not caused by replacement

- [Closing the server's terminal](../bugs/backlog/closing-server-terminal-leaves-terminal-programs.md)
  left signal-ignoring programs on macOS.
- A script's `setsid` child that ignores TERM makes `systemctl stop` wait for it (57 s for a 62 s
  sleep), also on a server that was never replaced.
- The plan's stale-lock rule covers runner locks and leases, not `withFileLock` files.
- After a failed check by **Restart to finish updating**, the broken version stays on disk, and a
  service restart would start it. This matches the plan's "no automatic rollback".

## Repeating the first round

Use the earlier report's image (add `git` and `curl`), `docker run` flags, unit, `drive.js`, fake
CLI, and workflows. Differences:

- **Package.** In a copy of the repository outside the checkout, set an older version in
  `package.json`, run `node esbuild.js --production`, build the webview with
  `npx vite build --config src/ui/webview-react/vite.config.ts --mode production`, then
  `node scripts/build-npm-package.mjs` and `npm pack`. Make further versions by rewriting the
  version string in the unpacked tarball and packing again.
- **Patch, never committed.** In `serverCommand`, handle `SIGUSR2`: read the mode from `~/cy-mode`
  (`update`, `restart`, `idle-update`, `idle-restart`), call the update check's `checkNow()` for an
  update, then `runtime.serverUpdate`'s operation, and log its states. With `~/cy-hang` present, make
  `fs.promises.rename` never resolve once the state is `restarting`. Make `LicenseService` reject
  every request and have `activateWithKey` only store the key.
- **Unit.** No `--require` preload. Install the package as `app` into `~/.npm-global`.
- **Registry failures.** For the install, `npm config set registry http://127.0.0.1:1`. For the
  check, serve a packument whose 0.15.1 tarball has a `cli.js` that throws, and redirect other
  packages to npm.
- **Re-running a workflow.** Loading a file creates a new draft; send `executeDraft` and watch for
  `workflowActionFailed`.
- **macOS.** `npm install --prefix <temp>` the tarball (never `-g`), use a temporary `HOME` and
  `CTRLYOKE_HOME`, a `PATH` holding only `node` and the fake CLI, a random
  `CTRLYOKE_SERVER_TOKEN`, and `--bind 127.0.0.1 --no-https`, from `bash -i` under `pty.fork()`.
  Count descriptors with `lsof -nP -p <pid>`.
