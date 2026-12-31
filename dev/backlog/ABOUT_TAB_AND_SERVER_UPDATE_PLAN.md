# About tab and in-app update for `ctrlyoke server`

**Status:** started. Proposed 2026-12-28. Privacy Policy 1.10, which phase 2 needs, was
adopted 2026-12-31. In progress: see [Progress](#progress).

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

### The check

- Read the `latest` release's version and `engines.node` from `registry.npmjs.org`. Send nothing
  about the user, project, or machine beyond what any HTTPS request reveals.
- Send nothing automatically until the user agrees (see [Asking first](#asking-first)). A manual
  **Check for updates** works either way.
- Once agreed, check shortly after startup and then daily, without delaying startup. Store the last result and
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
- Skip the automatic check in dev builds. `package.json` on `main` holds an unreleased version.

### Asking first

The first time the `ctrlyoke server` dashboard opens with the setting unset, ask whether to check for
updates automatically.

- Give **Yes** and **No** equal prominence. Either answer is saved and the question doesn't return.
- Closing the question without answering leaves the check off.
- Save when the user agreed and which wording they saw.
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

### UI

- **Header:** a button in the app navigation group, before Search. On mobile it goes in
  `HeaderOverflowMenu`, with an indicator on the `…` button.
- **Dialog:** current and new versions, a link to the changelog, and the command to copy:
  `npm install -g ctrlyoke@<version>`. Phase 3 adds the **Update and restart** button.
- **About tab:** the same status, the time of the last check, **Check for updates**, and the setting.

### Privacy documents

Done 2026-12-31: `PRIVACY.md` 1.10 and `docs/guide/privacy.md` describe the check. The feature must match
them:

- Automatic checks run only in `ctrlyoke server`, shortly after startup and then about once a day.
- Nothing is sent before the user agrees or after they turn it off in Settings → About.
- A manual check contacts npm once.
- The request contains nothing beyond the package name and what any HTTPS request reveals.

Still to do with the feature: mention the check in `docs/cli/index.md` and `docs/cli/server.md`, which also
list what `ctrlyoke server` contacts, and work through the after-approval checklist in the business Drive
folder for Privacy Policy 1.10.

## Phase 3: Update and restart

**Needs another Privacy Policy version before release.** `npm install` sends npm more than the version
check that 1.10 describes. The sentence to add was reviewed with 1.10 and is in the same Drive folder. Adopt
it through `legal/README.md`, and add a row for the install to `docs/guide/privacy.md`.

### Why the existing restart isn't enough

**Restart server** (`NodeHostServices.restartServer`) replaces the `CtrlYokeHostedServer` object
inside the same Node.js process, so the old code stays loaded. Loading new code needs a new process
image.

### Restart with `process.execve`

After a clean shutdown, call `process.execve` with the same Node.js binary and arguments. It
replaces the running program in place:

- The PID doesn't change, so systemd sees no exit. The unit needs no particular `Restart=` value.
- It also works in a plain terminal, which keeps its foreground process.

Tried on macOS with Node 26.14.0: same PID, a listening port left open by the old image could be
bound again, arguments and environment carried over, and SIGTERM was handled afterwards.

Tried 2026-12-31 on Debian 12 under systemd (in a container) with Node 22.24.0 and the published
ctrlyoke 0.15.1, installed by a normal user under its own npm prefix. A preloaded script called
`execve` after the server's own clean shutdown. With `Restart=no` and with `Restart=on-failure`, two
replacements in a row kept the PID, systemd counted no restarts, the server answered on the same port,
open file descriptors didn't accumulate, and `systemctl stop` still worked. **Not yet tried:** with a
workflow or terminal running, with an nvm install, or with a newer version installed in between.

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
3. **Install.** Run `npm install -g ctrlyoke@<exact version>` while the old server keeps serving.
   Allow one update at a time. If it fails, show npm's output, keep the server running, and check
   the version on disk again, since a failed install may have changed files.
4. **Smoke test.** Run the newly installed `out/cli.js --version` with the current Node.js binary
   and compare the output. If it fails, don't restart; show the error and the command that
   reinstalls the old version.
5. **Announce.** Tell every browser through the existing `SERVER_RESTARTING` flow, with text saying
   the server is updating.
6. **Shut down.** Run `runtime.dispose()`, which stops harness sessions and saves workflow state.
   Keep a deadline, as `installServerShutdown` does. Decide what happens if it passes: child
   processes that survive `execve` would still belong to the new server.
7. **Replace the process.**
8. **Reload browsers.** Add the server version to what a client receives on connect. A page built
   from a different version reloads itself once. Check that the service worker doesn't serve the old
   bundle, and that unsent prompt text survives the reload.

Steps 3 and 4 leave a short window in which the old process runs with new files on disk. Worker
scripts, dynamic imports, and dashboard assets loaded in that window come from the new version, so
restart immediately after the smoke test. With **Update when idle**, wait first and install second.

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

All of these must hold. Otherwise the dialog gives the reason and the command to copy.

| Check                                                    | Rules out                                               |
| -------------------------------------------------------- | ------------------------------------------------------- |
| Host is `HOST_KINDS.STANDALONE` and not a dev build      | The extension's server, a source checkout               |
| `process.execve` exists                                  | Windows, Node older than 22.15                          |
| npm can be found                                         | Minimal containers                                      |
| `npm root -g` contains this running package (real paths) | `npx`, project installs, pnpm, a different Node version |
| The package folder and npm's global folders are writable | Installs made with `sudo`                               |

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

There is no automatic rollback. A newer version may already have upgraded saved state, which an
older one can only read. If the new version doesn't start, the service log has the error, and
`npm install -g ctrlyoke@<old version>` restores the old one. Print that command to the terminal
before replacing the process, so it is in the log.

## Tests

- **About:** each harness state (supported, below minimum, unknown, not installed), and no warning
  when newer than tested-with.
- **Update check:** newer, equal, and older versions; registry failure; unsupported Node.js; setting
  off; nothing sent before the user agrees or after they decline; stored result reused; version on disk differs from the running one.
- **Visibility:** hidden in the VS Code panel and in a browser served by the extension.
- **Preflight:** each row of the table, with injected paths and npm output.
- **Command line:** each dropped flag, released flags, and flags that stay.
- **Sequence:** a failed install or smoke test never disposes the server; two requests run one
  update; **Update when idle** waits and cancels.
- **By hand on Linux:** a systemd service with `Restart=no`, then `Restart=on-failure`, installed
  once through nvm and once through a user-owned npm prefix. Check that the PID is unchanged, no
  harness process is left behind, and the browser reconnects on the new version.

## Docs

- `docs/cli/server.md`: updating from the dashboard, when it isn't available, and an example systemd
  unit. No page has one today.
- `docs/guide/installation.md`: the update check and its setting.
- `docs/guide/privacy.md` and `PRIVACY.md`: done for phase 2; phase 3 needs its own update.
- Settings schema description, then `npm run schema:update`.
- **Added** entries in `CHANGELOG.md`.

## Order of work

1. Phase 1 can ship alone.
2. Phase 2. It is useful without phase 3.
3. Phase 3. First try `process.execve` in the cases not yet covered. If they fail, reconsider the parent
   process before building the UI.

## Open questions

- Should **Update when idle** survive a server restart? Suggested: no, it is forgotten.
- Should the dialog show release notes instead of linking to them? Suggested: link only, which
  avoids another network request.

## Progress

Only the orchestrator edits this section, after reviewing each round.

### Done

Nothing yet. The first pass (2026-12-31) read the code and staged round 1.

### Next

1. **Round 1: About tab and groundwork.** Phase 1 in full. The update check's logic (state file, npm
   request, daily schedule, comparison) with injected dependencies and not connected to anything. The
   `process.execve` cases not yet tried, run on Linux in Docker, with a written report.
2. **Round 2: update check, visible.** The `updates.checkAutomatically` setting, wiring in
   `NodeHostServices` only, dashboard messages, the first-open question, the header button and mobile
   menu entry, the dialog, the About tab controls, "installed but not running", docs, and changelog.
3. **Round 3: phase 3 host side.** Settle the shutdown-deadline question from the round 1 report, then
   preflight, finding npm, install, smoke test, rebuilding the command line, and replacing the process.
4. **Round 4: phase 3 dashboard side.** **Update and restart**, **Update when idle**, progress and errors,
   browser reload on a version change, docs, and the by-hand Linux checks.
5. **Final pass.** The whole spec against the code.

### Decisions

- About sits before the Developer tab, which only dev builds show.
- The `updates.checkAutomatically` setting waits for round 2. A setting with no control yet would be
  visible in the schema and do nothing.
- The About facts are requested when the tab opens. They aren't part of the startup payload.
- **Update when idle** doesn't survive a server restart, and the dialog links to the changelog. These are the
  suggested answers to both open questions; Nathan can overrule them before round 4.

**Needs Nathan**

- Phase 3 can't be released until the next Privacy Policy version is adopted. The reviewed sentence is in
  the business Drive, and agents don't write legal text into this repository. Rounds 1 and 2 don't
  depend on it.
- The after-approval checklist for Privacy Policy 1.10 is also in Drive, so it isn't tracked here.
