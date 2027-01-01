# About tab and in-app update for `ctrlyoke server`

**Status:** implemented 2026-12-31, not released. Before a release, do the steps in
[SERVER_UPDATE_PRIVACY_BEFORE_RELEASE.md](../backlog/SERVER_UPDATE_PRIVACY_BEFORE_RELEASE.md). Commits are under
[Progress](#progress).

## Problem

Someone running `ctrlyoke server` as a systemd service on a Linux machine updates it by opening a
terminal, running `npm install -g ctrlyoke`, and restarting the service. The dashboard shows
neither the running version nor that a newer one exists.

The reference setup is a systemd service running as a normal user, with ctrlyoke installed by that
same user without `sudo`. One-click update must work there.

## Goals

1. Show ctrlyoke's version, and each harness's installed, minimum, and tested-with versions.
2. Tell a `ctrlyoke server` user when a newer version is available.
3. Update and restart the server from the dashboard, with no terminal.

## Non-goals

- Updating the VS Code extension. The Marketplace does that.
- Updating the harness CLIs.
- Running `sudo`, or changing the ownership of npm's folders.
- Unattended updates. The user always starts one.
- One-click update on Windows (see [Where one-click update is offered](#where-one-click-update-is-offered)).

## Decisions

| Decision                | Choice                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------- |
| Where version info goes | A new **About** tab after License, last except for the dev-only Developer tab          |
| Update check            | Ask once, then check daily if the user agrees (Nathan, 2026-12-31)                     |
| Header button           | Shown only when there is something to do; it opens a dialog and never updates directly |
| How new code is loaded  | `process.execve`, which replaces the process and keeps its PID                         |

About is its own tab because it is read-only, while General and Advanced hold editable settings
that depend on the selected scope.

## Phase 1: About tab

Shown on every host, including the VS Code panel.

**ctrlyoke:** version, install type (npm package or VS Code extension), Node.js version, package
path, and a **Copy** button that copies all of it plus the harness versions for a bug report.
`buildCliAboutInfo` (`src/cli/CliAboutCommand.ts`) already gathers these facts for
`ctrlyoke about`. Move the host-neutral part to `src/utils/` and use it for both.

**Harnesses:** one row per harness, in `HARNESS_DISPLAY_ORDER`, with **Installed**, **Minimum**, and
**Tested with**.

- An installed harness already reports all three through `HarnessVersionAssessment`, in
  `HarnessStatusInfo.version`.
- `version` is absent when the CLI isn't found, so send the version policy separately. Read it from
  the adapters through `HarnessCapabilityRegistry.getDocumentationFacts()`, which runs no CLI; don't add
  a second table of versions.
- Warn only when the installed version is below the minimum, using `formatHarnessVersionGuidance`.
  A version newer than **Tested with** is normal and gets no warning.

**Code touched:** `GLOBAL_SETTINGS_TABS`, `ALL_TABS`, a landmark in `settingsCatalog.ts` so settings
search finds "version" and "about", `GlobalSettingsDrawer.tsx`, and a new `AboutSection.tsx`. The
drawer's "Loading settings…" fallback must skip this tab if it doesn't need `fullSettings`.

## Phase 2: Update check

Runs only on the `ctrlyoke server` host. Gate it on `HOST_KINDS.STANDALONE`, **not** on the
webview's `isStandalone`, which is also true for a browser dashboard served by the VS Code
extension.

Only an npm install gets it (`getCliDistribution`). The CLI inside the VS Code extension and a source checkout can also
run `ctrlyoke server`, but npm can't update them, so they show no update UI.

### The check

- Read the `latest` release's version and `engines.node` from `registry.npmjs.org`. Send nothing
  about the user, project, or machine beyond what any HTTPS request reveals.
- Send nothing automatically until the user agrees (see [Asking first](#asking-first)). A manual
  **Check for updates** works either way.
- Once agreed, check shortly after startup and then daily, without delaying startup. Read the setting again
  right before each automatic request, so turning it off in one server stops the others too. Store the last result and
  time in ctrlyoke's state home, so restarts and several servers on one machine don't repeat it.
  The file needs a `schemaVersion` and a `PERSISTED_STORES` entry.
- An automatic check that fails is logged and otherwise silent. A manual one shows the error.
- Compare with `compareVersions` in `CtrlyokeInstallations.ts`. Never offer an older version.
- If the running Node.js doesn't satisfy the new release's `engines.node`, say which version is
  needed and don't offer the update.
- Keep the installed version number out of the request, including its `User-Agent`.
- Setting: `updates.checkAutomatically`, unset by default. Unset means not asked yet, and counts as
  off. It should be user scope only, through
  `WORKSPACE_FORBIDDEN_SETTING_ROOTS`, so a repository can't change it.
- Skip the automatic check, and the question below, in dev builds. `package.json` on `main` holds an unreleased version.

### Asking first

The first time the `ctrlyoke server` dashboard opens with the setting unset, ask whether to check for
updates automatically.

- Give **Yes** and **No** equal prominence. Either answer is saved and the question doesn't return.
- Closing the question without answering leaves the check off. The page doesn't ask again until it is reloaded.
- An answer in one browser closes the question in the others.
- Turning the setting on in About shows the same question first, so the user always sees the approved wording.
  Turning it off takes effect at once.
- Save when the user agreed and which wording they saw. Turning checks off later keeps that record.
- Don't ask when the settings file can't be written because a newer ctrlyoke owns it.
- An answer given in another server on the machine shows here within about an hour, or when a browser reconnects.
- Use the approved wording below exactly. Don't change it without a new review.
- Store the answer's time and a wording version in the same state file as the last check result. Settings
  hold only the on/off value.

> **Check for updates automatically?**
>
> ctrlyoke can contact the npm registry about once a day to see whether a new version is available. npm, Inc. (United States) receives this machine's IP address and the request for the ctrlyoke package. Fuzzy Nova LLC, the maker of ctrlyoke, receives nothing. You can change this at any time in Settings → About. [Privacy Policy]
>
> **[Yes, check automatically]** **[No]**

`[Privacy Policy]` links to `https://ctrlyoke.dev/privacy/`.

### Installed but not running

Also compare the running `CTRLYOKE_VERSION` with the `package.json` on disk. They differ after a
manual `npm install -g`, or after another server on the machine updated the shared install. In that
case show **Restart to finish updating**. It needs no install, only phase 3's restart.

Only a newer version on disk counts, and it takes priority over a newer release on npm. This check is
local, so it runs even when update checks are off: at startup, when a browser connects, and about hourly.

If the host can't restart itself, the dialog says to stop `ctrlyoke server` and start it again, or to restart its
service. It must not point to **Restart server** in Settings, which keeps the old code loaded.

### UI

- The host pushes one status message to every browser. Other hosts never send it, and without it the dashboard
  shows none of this.
- **Header:** shown for an available update, an update that needs a newer Node.js, and an installed update that
  isn't running. The button is in the app navigation group, before Search. On mobile it goes in
  `HeaderOverflowMenu`, with an indicator on the `…` button.
- **Dialog:** current and new versions, a link to `CHANGELOG.md` on GitHub, and the command to copy:
  `npm install -g ctrlyoke@<version>`. Phase 3 adds the **Update and restart** button.
- **About tab:** the same status, the time of the last check, **Check for updates**, and the setting.

### Privacy documents

Done 2026-12-31: `PRIVACY.md` 1.10 and `docs/guide/privacy.md` describe the check. The feature must match
them:

- Automatic checks run only in `ctrlyoke server`, shortly after startup and then about once a day.
- Nothing is sent before the user agrees or after they turn it off in Settings → About.
- A manual check contacts npm once.
- The request contains nothing beyond the package name and what any HTTPS request reveals.

`docs/cli/index.md` and `docs/cli/server.md`, which also list what `ctrlyoke server` contacts, mention the check.

## Phase 3: Update and restart

**Needs another Privacy Policy version before release.** `npm install` sends npm more than the version
check that 1.10 describes. The sentence to add was reviewed with 1.10 and is in the same Drive folder. Adopt
it through `legal/README.md`, and add a row for the install to `docs/guide/privacy.md`.

### Why the existing restart isn't enough

**Restart server** (`NodeHostServices.restartServer`) replaces the `CtrlYokeHostedServer` object
inside the same Node.js process, so the old code stays loaded. Loading new code needs a new process
image.

### Restart with `process.execve`

After a clean shutdown and [the cleanup before it](#cleanup-before-replacing), call `process.execve` with the same Node.js binary and arguments. It
replaces the running program in place:

- The PID doesn't change, so systemd sees no exit. The unit needs no particular `Restart=` value.
- It also works in a plain terminal, which keeps its foreground process.

Tried on macOS with Node 26.14.0: same PID, a listening port left open by the old image could be
bound again, arguments and environment carried over, and SIGTERM was handled afterwards.

Tried 2026-12-31 on Debian 12 under systemd (in a container) with Node 22.24.0 and the published
ctrlyoke 0.15.1, installed by a normal user under its own npm prefix. A preloaded script called
`execve` after the server's own clean shutdown. With `Restart=no` and with `Restart=on-failure`, two
replacements in a row kept the PID, systemd counted no restarts, the server answered on the same port,
and `systemctl stop` still worked.

A second set of trials the same day covered running workflows, terminals, a missed shutdown deadline, nvm,
and a newer version installed in between: [SERVER_EXECVE_RESTART_TRIALS.md](../research/SERVER_EXECVE_RESTART_TRIALS.md).
A third ran the real code, under systemd and on macOS with terminals open:
[SERVER_SELF_UPDATE_TRIALS.md](../research/SERVER_SELF_UPDATE_TRIALS.md). The same report covers a fourth, which
updated from open browser pages under systemd. **Not tried:** real harnesses, and the rest of its "Not tried" list.

### Cleanup before replacing

A real exit hides these problems, because the kernel closes everything and systemd kills what is left. After
`execve` they stay with the new server:

- node-pty's terminal descriptors have no close-on-exec flag, so they leak into the new process.
- Programs the server started can survive, and later become zombies. `PtyProcessManager.dispose()` now kills
  terminal and harness programs that ignore HUP and TERM
  ([fixed bug](../bugs/implemented/pty-programs-ignoring-signals-outlive-shutdown.md)), but not when the shutdown
  deadline passes, because `dispose()` never runs then.
- `execve` runs no `exit` handlers. `CliProcessManager` uses one to kill detached script and harness processes.
- `withFileLock` lock files held at a missed deadline name this live PID, so the new server would wait on them.
- On macOS, `fs.watch` keeps a descriptor per watched file, and it survives `execve`.

So, before replacing the process:

1. Once the restart begins, refuse new terminals and runs.
2. Before `runtime.dispose()`, record all of the server's descendant processes with their start times
   (`src/utils/ProcessTable.ts`), not only those in terminals.
3. After it, send SIGKILL to those still alive, then wait, with a limit, until they are reaped.
4. Wait, with a limit, for `PtyProcessManager.waitForProcessExits()`. node-pty reports an exit after it has closed the
   descriptor.
5. Last, with nothing awaited before `execve`: delete the file locks still held, and close the files the server opened.

A process that detached into its own session before the restart can survive. That is accepted.

**If the shutdown deadline passes,** do the same cleanup, log that the shutdown didn't finish, and replace the
process. The trials confirmed that this works.

**Interrupted runs' locks** still name this PID, which is alive, so they look active for 30 seconds. The old process
passes its host instance ID to the new one in an environment variable, which the new one removes at startup before
it starts any process. The new server treats a lock with that ID and its own PID as stale. A matching PID
alone isn't enough: servers in two containers that share a state folder can both have PID 1.

**A failed `execve` can't be caught:** Node.js aborts. Right before shutting down, check that `process.execPath` is
executable and the entry script exists.

Node added `process.execve` in 22.15.0, and it isn't available on Windows. ctrlyoke supports Node
22.12, so check that the function exists.

**Alternatives rejected**

- _Exit and let systemd restart it._ A clean shutdown exits with `0`, which `Restart=on-failure`
  ignores, and in a plain terminal the server would just stop.
- _A permanent parent process that respawns the server._ It works on every platform, but adds a
  process, keeps old code running in the parent, and must avoid forwarding a signal systemd already
  sent to both, because `installTwoStageShutdown` treats a second signal as a force quit. Revisit it
  if Windows support is wanted.

### Sequence

1. **Preflight.** Confirm that one-click update is possible (next section).
2. **Confirm.** If workflows are running, say how many will stop. Unlike **Restart server**, this
   stops them. Offer **Update when idle**, which waits until `countRunningWorkflows()` is 0, shows
   that it is waiting, and can be canceled. Also mention open terminals, which close.
3. **Install to the side.** Run `npm install -g --prefix <staging> ctrlyoke@<exact version>` while the old server
   keeps serving. See [Installing to the side](#installing-to-the-side). Allow one update at a time. If it fails,
   show npm's output; the installed version hasn't changed.
4. **Smoke test.** Run the staged `out/cli.js --version` with the current Node.js binary
   and compare the output. If it fails, delete the staged copy and show the error. Then, once nothing can hold the
   restart back, **swap** the staged package into place.
5. **Announce.** Tell every browser through the existing `SERVER_RESTARTING` flow, with text saying
   the server is updating.
6. **Shut down.** Check the Node.js binary and entry script, then run `runtime.dispose()`, which stops harness
   sessions and saves workflow state, with a deadline as in `installServerShutdown`. Then do
   [the cleanup](#cleanup-before-replacing).
7. **Replace the process.**
8. **Reload browsers.** The page and the connection both carry the server version. A page built from a different
   version reloads itself once. The new-step draft is saved first. A page with text in the focused field, unsaved
   edits, or an unfinished attachment shows a **Reload** notice instead. The service worker has no `fetch` handler, so
   it can't serve an old bundle.

After the swap, worker scripts, dynamic imports, and dashboard assets that the old process loads come from the new
version, so the swap is the last thing before the shutdown. With **Update when idle**, wait first and install
second. If a run starts during the install, keep the staged copy, wait again, and swap after that wait.

**Restart to finish updating** has nothing to install or swap. It smoke-tests the version on disk and restarts.

### Installing to the side

Installing straight over the running package failed the trials: systemd signals npm together with the server, so
`systemctl stop` or a reboot during the install could leave no usable ctrlyoke, and npm's own repair then failed with
`ENOTEMPTY` ([bug](../bugs/implemented/server-update-install-interrupted-by-service-stop.md)). Instead:

- The staging folder is `.ctrlyoke-update-<random>` inside npm's global `node_modules`. It is on the same filesystem,
  so a rename is enough, and npm ignores names that start with a dot. npm puts ctrlyoke and its dependencies in
  `<staging>/lib/node_modules/ctrlyoke`.
- The swap is two synchronous renames: the installed package into the staging folder, then the staged one into its
  place. A signal can't interrupt it. If the second rename fails, undo the first.
- The links in npm's `bin` folder are relative and keep working. Add a link for any command that only the new version
  has.
- If the server is still running after the swap because the final check failed, swap back.
- When a server starts after replacing itself, it removes the folder its predecessor left, which an `owner` file in the
  folder identifies, and any older than a day. An install removes those older than a day first. Another server may be
  using a recent one, so leave those alone.
- `--prefix` also moves npm's global config file, which may name a registry or proxy. Pass the original one with
  `--globalconfig`.
- Run npm from the staging folder, not from the workspace.

Tried 2026-12-31 on macOS with npm 11 in a temporary prefix: the moved package ran, node-pty opened a terminal,
`npm ls -g` listed it, and an ordinary `npm install -g` over it worked.

### Rebuilding the command line

Don't reuse `process.argv` unchanged:

- Drop `--regenerate-token`. Repeating it would give every update a new token and cut off every
  browser.
- Drop `--open`.
- Drop any server flag whose setting was changed in the dashboard. Such a change releases the flag
  for the rest of the process (`seedCliOverlayValues`); passing it again could move the server to
  an old port or address.
- Keep `process.execArgv` and the working directory.
- `takeEnvironmentLicenseKey` deletes the inline license key from the environment. The activated
  license is stored, so the new process normally doesn't need it. Confirm this on a machine that
  uses the secret file, and don't put the key back in the environment while harnesses can inherit it.

### Where one-click update is offered

All of these must hold. Otherwise the dialog gives the reason and the command to copy, with a hint when that command
isn't the right one, such as after an install with `sudo`. **Restart to finish updating** needs only `process.execve`.

| Check                                                    | Rules out                                               |
| -------------------------------------------------------- | ------------------------------------------------------- |
| Host is `HOST_KINDS.STANDALONE` and not a dev build      | The extension's server, a source checkout               |
| `process.execve` exists                                  | Windows, Node older than 22.15                          |
| npm can be found                                         | Minimal containers                                      |
| `npm root -g` contains this running package (real paths) | `npx`, project installs, pnpm, a different Node version |
| The package folder and npm's global folders are writable | Installs made with `sudo`                               |

Compare real paths, because `process.argv[1]` may be the link in npm's `bin` folder.

Finding npm: systemd services get a minimal `PATH` that usually lacks nvm's folder. Look next to
`process.execPath` first, then on `PATH`, and put that Node.js folder first on the `PATH` npm runs
with. Windows is also excluded because a running server can lock `node-pty`'s native files.

### Security

- The browser's message is only "update". The host picks the version from its own check and builds
  the command as an argument array, with no shell. Never accept a version, package name, or registry
  from a client.
- Any browser with the server token can start an update. Those browsers can already use the
  terminal, so this grants no new power. Unlicensed remote devices see only the activation page and
  can't reach it.

### Rolling back

A version that fails its smoke test never replaces the installed one. After the restart there is no automatic
rollback. A newer version may already have upgraded saved state, which an
older one can only read. If the new version doesn't start, the service log has the error, and
`npm install -g ctrlyoke@<old version>` restores the old one. Print that command to the terminal
before replacing the process, so it is in the log.

If the saved server settings can't work, such as a bind address that no longer exists, the new server doesn't start.
**Restart server** falls back to the previous settings, but a new process doesn't know them. Any restart of the
service has the same problem, so this is accepted.

## Tests

- **About:** each harness state (supported, below minimum, unknown, not installed), and no warning
  when newer than tested-with.
- **Update check:** newer, equal, and older versions; registry failure; unsupported Node.js; setting
  off; nothing sent before the user agrees or after they decline; stored result reused; version on disk differs from the running one.
- **Visibility:** hidden in the VS Code panel and in a browser served by the extension.
- **Preflight:** each row of the table, with injected paths and npm output.
- **Command line:** each dropped flag, released flags, and flags that stay.
- **Sequence:** a failed install or smoke test never disposes the server or changes the installed package; two
  requests run one update; **Update when idle** waits and cancels.
- **By hand on Linux:** a systemd service with `Restart=no`, then `Restart=on-failure`, installed
  once through nvm and once through a user-owned npm prefix. Check that the PID is unchanged, no
  harness process is left behind, and the browser reconnects on the new version.

## Docs

- `docs/cli/server.md`: updating from the dashboard, when it isn't available, and an example systemd
  unit with `Restart=on-failure`, which also recovers from a failed `execve`. No page has one today.
- `docs/guide/installation.md`: the update check and its setting.
- `docs/guide/privacy.md` and `PRIVACY.md`: done for phase 2; phase 3 needs its own update.
- Settings schema description, then `npm run schema:update`.
- **Added** entries in `CHANGELOG.md`.

## Order of work

1. Phase 1 can ship alone.
2. Phase 2. It is useful without phase 3.
3. Phase 3. Build the cleanup and the replacement first, and try them on Linux before building the UI.

## Progress

Only the orchestrator edits this section, after reviewing each round.

### Done

**Round 1** (reviewed 2026-12-31): phase 1 complete (530c972e3, ab8cf32b7), the update check logic (7d2384269,
42ec36c48), and the `process.execve` trials (87133865f).

**Round 2** (reviewed 2026-12-31, `npm test` passing before the review fixes, targeted tests after): phase 2 complete.

- Setting, wiring and messages 341f1f2a1; question and About controls 90b50373d; header button and dialog
  9bcf1c688; docs 6e7f37aa1.
- Terminal and harness programs that ignore signals are killed at shutdown: fec693210.
- Review fixes d918d7f83: npm installs only, no question when the answer can't be saved, turning checks off keeps the
  consent record, and the phone header's dot is no longer clipped. 532d782c6 repairs `check:a11y-names`, which crashed.
- Checked in a browser with a production build: the question, the phone menu, the dialog, the wide header, and About.

**Round 3** (reviewed 2026-12-31): the host side of phase 3. No browser message reaches it yet.

- Preflight, install, and smoke test 9001eccd3; command line and stale-lock rule 2452ae767; shutdown, cleanup, and
  replacement a1bf9bfe9; the service that runs the sequence 96a9cd43f.
- Trials on Linux and macOS 6decab2f9, with four fixes: held file locks ef99f8591, a wrong message ebc576cb8, watched
  files d91f45dcb, and a crash during shutdown 6033a59ed.
- `npm test`: the extension and UI suites passed. Packaging failed only its repeated-string check, which the review
  fixed in d62b5d2ac.

**Round 4** (reviewed 2026-12-31, full `npm test` passing before the review fixes, targeted tests after): phase 3
complete.

- Installing to the side f564d9396; browser reload e7fcbcd9b; messages d0bd305ab; dialog 632d80912; docs f9459d332.
- Browser trial under systemd a24ab5d46, with one fix: untouched pages and terminal pages now reload (14633417c). 40 of
  40 stops during the install left a working ctrlyoke.
- Review fixes b51ba66a8: a focused checkbox doesn't block the reload, hints for `sudo` and other kinds of install, and
  `loginctl enable-linger` in the systemd example.

**Final pass** (2026-12-31): the spec was checked against the code. Everything is in place except the privacy steps
linked at the top.

### Decisions

- About sits before the Developer tab, which only dev builds show.
- The About facts are requested when the tab opens. They aren't part of the startup payload.
- **Update when idle** doesn't survive a server restart, and the dialog links to the changelog instead of showing release
  notes, which avoids another network request. Nathan can still overrule either.
- **Try again** returns to the offer, which says again what a restart would stop. No command is offered when a new
  version fails its check, because installing it by hand could break a working install.
- An update that needs a newer Node.js also shows the header button. Otherwise someone who never opens About
  wouldn't learn about it.
- No parent process: the trials showed that `execve` works once the cleanup is in place.
- Round 3 adds no browser message, so nobody can start an update until round 4. `main` stays releasable until then.
- npm installs to the side, and a swap follows. The alternative, `KillMode=mixed` in the unit plus a shutdown that waits
  for npm, needs every user to edit their unit and doesn't cover a reboot or a broken release.
- **Update when idle** protects runs that start during the install. A plain update stops them, as the user agreed.
- **Restart server** in Settings is refused while an update is installing, checking, or restarting, but not while it waits.
- [Closing the server's terminal](../bugs/backlog/closing-server-terminal-leaves-terminal-programs.md) leaving programs
  behind on macOS happens without an update, so it stays a separate bug.
- To see the update UI while developing, run a production bundle (`node esbuild.js --production`) from an npm-style
  package (`scripts/build-npm-package.mjs`). Dev builds never ask.

**Needs Nathan:** the steps in
[SERVER_UPDATE_PRIVACY_BEFORE_RELEASE.md](../backlog/SERVER_UPDATE_PRIVACY_BEFORE_RELEASE.md), before any release from
`main`.
