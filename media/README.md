# Media capture

Rerunnable capture scripts for the screenshots and videos in `images/screenshots/`, and the
pipeline that frames iPhone screen recordings (see "Phone recordings"). The design is in
`dev/implemented/MEDIA_CAPTURE_AUTOMATION_PLAN.md`. Open shots are in
`dev/backlog/SCREENSHOTS_AND_MEDIA_FOLLOWUPS.md`; per-shot prep notes are in
`dev/implemented/SCREENSHOTS_AND_MEDIA_PLAN.md`.

## Use

From the repo root:

```sh
npm run media -- setup                  # once: dependencies, Chromium, demo-app clone
npm run media -- list                   # shots and the files they write
npm run media -- properties-tabs        # retake one shot into images/screenshots/
npm run media -- --all                  # retake every shot
npm run media -- properties-tabs --only mcp-tab-800x1600.png
npm run media -- --all --out ../preview # write somewhere else to compare first
npm run media -- host properties-tabs   # start the capture host and leave it running
npm run media -- replay hero --speed 0  # host on a recorded run's start state, armed to replay it
npm run media -- hero                   # record, edit and encode the hero video
npm run media -- hero --edit-only       # re-render the last take after changing its composition
npm run media -- prompt-editor          # the prompt editor's references clip (#9)
npm run media -- visual-or-yaml         # "Build visually or edit as YAML", side by side (#14)
npm run media -- history                # workflow list, history search, a reopened run (#15)
npm run media -- harness-deck           # the six rate-limiter cards on the landing deck (#1)
npm run media -- workspace-viewer       # the workspace viewer's editor and Source Control (#10)
npm run media -- license                # Settings → License, ready to activate (docs/pro)
npm run media -- file-changes           # an edit with Undo, the Workflow changes dialog (#11)
npm run media -- onboarding             # the missing-harness panel and the Initialize prompt
npm run media -- walkthrough-open-panel # VS Code itself: the dashboard after a run, four themes (#13)
npm run media -- walkthrough-create-workflow  # VS Code itself: the template dialog, four themes
npm run media -- walkthrough-get-help   # VS Code itself: the Agent picker over a live tech-support answer
npm run media -- walkthrough-install-cli  # VS Code itself: ctrlyoke --version and --help in the terminal
npm run media -- walkthrough-run-workflow # VS Code itself: the walkthrough's GIF of a run (hero replay)
npm run media -- server-setup           # the Server tab setup: five stills and the clip, with demo addresses
npm run media -- cli-run                # a `ctrlyoke run` mirrored read-only in the dashboard
npm run media -- terminal               # a live interactive step's TUI and a shell, at 1×
npm run media -- snapshot-history       # refresh fixtures/history/ from your demo-app history
npm run media -- snapshot-usage         # refresh fixtures/usage/ from your quota readings
npm run media -- phone take-control rec1.MOV --sheet  # contact sheet to pick times from
npm run media -- phone take-control rec1.MOV --desktop desktop.mp4  # framed stills and video
```

Each capture compiles the extension, so it shows the current source. Stop any running dev host
first (`npm run dev:host:stop`): only one can run at a time. Your display scaling doesn't matter,
because stills render headless at 2×. A still that shows the WebGL terminal sets `scale: 1`: at
any other scale headless Chromium draws its canvas too large and stops repainting it. `quantize` shots (media that ships in the VSIX) need
`ffmpeg` on `PATH`.

## How a capture runs

1. `prepareDemoApp` resets the demo-app clone in `.work/demo-app` to the ref pinned in
   `demo-app.json`, serves its dashboard on loopback over HTTP, and copies the shot's
   `fixtures/workflows/` files in.
2. `startHost` starts the `media` mode of `scripts/dev-host.mjs` on that clone. The host gets a
   fresh VS Code profile and a fresh user home (`USERPROFILE`/`HOME` = `.work/home`, seeded from
   `fixtures/home/`), so your own `~/.ctrlyoke` settings, MCP servers and skills never show up.
   Its secrets and license go to a file in that home instead of the OS credential store
   (`CTRLYOKE_DEV_ISOLATED_SECRETS`), so your own license never shows up either. The home has
   a demo git identity (`fixtures/home/.gitconfig`), so a commit made in a live take isn't
   yours. On macOS its `Library/Keychains` links to yours: the keychain is found through
   `$HOME`, and without it VS Code asks for a "Code" keychain and Claude Code reads as signed
   out. That also lets harnesses reach your accounts, so the home's user settings turn off
   provider quota refreshes: your real quotas would otherwise fill the usage readouts and raise
   quota-warning toasts mid-take. Before launching, dev-host approves the clone's workspace
   settings that need approval (`server.autoStart`) in that home, since the home is new every
   time. On Windows `APPDATA` points into the home too: ctrlyoke reads VS Code's user agents
   (`Code/User/prompts`) and `mcp.json` through it, so your own agents never fill a picker.
   `host.noHarnesses` hides every harness CLI from the host's `PATH` (dev-host's
   `--no-harnesses`). `host.uninitialized` opens a fresh empty Git repository
   (`.work/empty-workspace`, through dev-host's `--workspace=<folder>`) instead of the clone, for
   the "Initialize ctrlyoke here?" prompt; the server settings then go in the User scope.
3. Each still opens a fresh page at the shot's viewport, drives the dashboard to its state,
   and screenshots it. A theme switch rewrites the host's VS Code settings and waits until the
   dashboard serves the new theme.
4. Composites join part stills side by side, and the PNG size is checked against the file name's
   `-<w>x<h>` suffix.

## VS Code itself (workbench stills)

A `WorkbenchStill` (`workbench: true` in `lib/shot.ts`) captures the capture host's VS Code
window instead of the hosted page: the walkthrough's images, which show the activity bar, the
side bar and VS Code's own dialogs. A stage with one starts its host with
`CTRLYOKE_DEV_HOST_RENDERER_PORT` (`HostOptions.workbench`, set by `stageHost`), so
`scripts/dev-host.mjs` opens a Chromium debugging port on the renderer, and `lib/workbench.ts`
attaches Playwright to the workbench page over CDP. `npm run media -- host <shot>` opens the
port too, for exploring by hand. A still's `setup` gets a `Workbench`:

- `resize` lays the window out at the still's `viewport` and captures at `scale`
  (`Emulation.setDeviceMetricsOverride`), so 1200×750 CSS px come out as exactly 2400×1500
  whatever the real window or display scaling. The native window controls aren't part of the
  page and never show.
- `runCommand("View: Close All Editors")` runs a command through the Command Palette by its full
  label, and `pick(label, filter)` chooses a row in any open quick pick. Both check the row they
  choose: Enter alone takes the first fuzzy match.
- `moveView`, `setPartVisible` and `resizeSideBar` arrange the layout; `dashboard()` returns the
  ctrlyoke dashboard's frame inside its webview, which takes the same locators as a hosted page
  (helpers typed `DashboardPage` take either). Look it up again after moving the view: the
  webview is recreated.
- Every workbench still of a stage shares the one window. `once(key, arrange)` runs the
  arrangement for the first still only, so the four theme stills differ in nothing but the theme.
  The theme switch is the same settings write as for hosted stills; `waitForTheme` waits for
  both the workbench and the dashboard to repaint.
- Before the screenshot, the capture clears notifications (`dismissNotifications`, which also
  closes `--disable-extensions`' "Reload and Enable Extensions" notice without choosing its
  button), parks the pointer on an empty spot of the status bar, and waits for the status bar
  and activity-bar badges to hold still (`waitForStableChrome`): Git keeps rescanning after a
  run, and every theme must show the same counts. `waitForStatusBarItem` waits for one item's
  text, such as ctrlyoke's "Ready" after a run's "Complete".
- A clip (`WorkbenchClip`, a stage's `clips`) records the window from the screencast at 1× after
  the stage's stills: `setup` gets it to the opening frame, `record` performs it and `mark`s
  moments, and its `segments` play the stretches between marks at their own rate (and, for a
  fast-forward, fewer distinct frames) into a GIF with the recipe in "Videos". The raw take and
  its marks stay in `.work/clips/<name>/`. The screencast shows no system cursor, so
  `glideTo` moves the pointer and draws one. `walkthrough-run-workflow` is the example.
- A stage's `host.vscodeSettings` go into the host's VS Code user settings (the integrated
  terminal's font size for `walkthrough-install-cli`). The capture host's terminal uses the DOM
  renderer (`terminal.integrated.gpuAcceleration: off`), so its text can be waited on, and it
  draws correctly at an emulated 2×.
- The palette can close or drop its text while a webview loads; `runCommand` and `moveView`
  start the palette over (nothing runs before the last Enter). ctrlyoke opens its walkthrough
  in the editor area on first activation, so close editors after the dashboard has loaded.

In VS Code, the dashboard's **Load from File...** is a quick pick of the workspace's workflow
files, not the hosted page's path dialog. VS Code capitalizes side bar titles, so the ctrlyoke
view moved to the primary side bar reads "Ctrlyoke".

## Videos

A video shot (`VideoShot` in `lib/video.ts`) is one or more takes of the dashboard, cut by a
Remotion composition and encoded. A shot that shows a run replays a recorded one (`run`); the
others drive the dashboard directly. `npm run media -- <video>` runs all three stages:

1. **Takes.** The host starts once, on the run's start tag with replay armed if the shot has a
   `run`, with the shot's `workflows` fixtures and `env`. Replay arms one run per host, so a
   take with its own `run` (the hero's conversation, then its workflow) restarts the host. Each take then gets a fresh page: its
   own `workflows` are installed (so two takes can start one file from different states), its
   `prepare` gets the dashboard to the opening frame unrecorded, and `record` performs it through
   a `Timeline` (`lib/timeline.ts`): `click`, `clickAt` (a point, with shift or the right
   button), `drag` (a pointer drag, which dnd-kit needs), `hover`, `focus` and `mark` each record
   a named beat with its time and box. `lib/typing.ts` types into an editor and picks completions,
   marking around the wait for each list so the edit can cut it. `lib/recorder.ts` records at 2×
   from Chromium's screencast. Each take lands in `.work/video/<id>/` as `<take>.raw.mp4` and
   `<take>.timeline.json`.
2. **Edit.** `compositions/<Name>.tsx` lists cuts over the take by beat name: which stretch plays
   at what rate, which beat's box the camera frames, and holds. `compositions/edit.ts` turns
   that into frames, an eased camera and a drawn pointer (headless Chromium draws none). An
   edit's `frame` crops the take to a smaller window, and `SideBySide.tsx` plays panes in turn,
   dimming the one that waits.
   Change the edit, then `--edit-only` re-renders the last take without recording again.
   `npx remotion studio compositions/index.ts --public-dir .work/video/<id>` previews it live
   (paste `{ "takes": { "<take>": <its timeline.json> } }` as the props).
3. **Encode.** `lib/encode.ts` writes the AV1 file, the H.264 fallback, the WebP poster and,
   if the shot asks for one, a GIF of the opening (the README's). Every video stage is converted
   to limited-range BT.709 and tagged as such, because that is what browsers assume. Then
   `lib/colorCheck.ts` decodes one frame in Chromium and in ffmpeg and fails the shot if the
   colours differ.

Videos need `ffmpeg` with `libsvtav1` on `PATH`, and for posters either an ffmpeg with `libwebp`
or libwebp's `cwebp` (Homebrew's ffmpeg 9 has no WebP encoder; `brew install webp`). The hero
replays a conversation and then the whole workflow run, so it takes about six minutes before
rendering starts. The browser context always uses Dark 2026's colour
scheme: the hosted dashboard picks its theme from `prefers-color-scheme` when it loads, so a
browser left on light (the Playwright MCP's default) shows light whatever VS Code uses.

## Recorded runs

A shot that shows a run replays a recorded one instead of calling a harness, so every take shows
the same output and costs nothing. `fixtures/runs/` holds run bundles from `ctrlyoke export`, and
`fixtures/runs/fixtures.json` names each one with the demo-app tag its run started from.

`replay <run>` checks demo-app out at that tag, then starts the host with `HostOptions.replay`,
which arms the dev build's replay (`src/dev/replay/`) through `CTRLYOKE_DEV_REPLAY*` environment
variables. The host writes the run's workflow to `.ctrlyoke/workflows/`; loading and running it
plays the recording through the real engine, file changes included. `--speed 0` jumps each step to
its end state, and `--pause-at <seq>` holds playback before that event in `events.jsonl`.
A still stage replays the same way through `host.replay` (`shots/file-changes.capture.ts` runs
the hero at speed 0, then shoots its undo views).
`--max-gap <ms>` plays any idle stretch longer than that as that (before `--speed`), so long
thinking pauses shrink while the uneven rhythm of the rest survives. Replay
makes no git commits.

To add a run, export it from the workspace that recorded it and add it to `fixtures.json`:

```sh
ctrlyoke export --cwd <demo-app checkout> --workflow <key> --run <ref> --with-snapshots --with-stream-deltas \
  --out media/fixtures/runs/<name>
```

Snapshots carry the file contents replay applies, so keep `--with-snapshots`. Check the export
summary for paths outside the workspace and the redaction count, then grep the bundle for your user
name before committing it.

A run can also be recorded live in the capture host itself (the hero's `conversation` was): start
the host on the start tag without replay, drive the take by hand or with Playwright, and export
before the next capture resets the home. That run's history is in the capture home, so export with
`HOME=media/.work/home` (`USERPROFILE` on Windows) and `--cwd media/.work/demo-app`.

## Run history

A stage with `host.history` starts with a run history instead of none: `fixtures/history/` is a
copy of demo-app's user-scoped history (`~/.ctrlyoke/projects/demo-app-<hash>/.runs`), and
`lib/history.ts` installs it in the capture home under the project key of `.work/demo-app`.
`exclude` leaves workflows out by name (the history shot drops the `docs-*` ones made for docs
captures). Some workflows in it exist only for these shots: the favorited script-only ones were
run many times, at no token cost, so their rows carry run counts.

`snapshot-history` replaces the fixture from your own machine. It turns demo-app's path and your
home directory into tokens in every path form a run file holds (raw, JSON-escaped, escaped
twice, forward slashes) and replaces your user name wherever else it appears. It is still every
transcript in full, so read the diff for anything personal before committing it.

Relative times in a history ("3 days ago") would drift with every retake, so such a stage sets
`now`, which fixes the browser's `Date.now()` for its stills.

## Usage and quotas

A stage with `host.usage` starts with recorded usage for the Stats & Usage page:
`fixtures/usage/` holds the last Copilot CLI and Claude Code quota readings
(`~/.ctrlyoke/usage/provider-snapshots.json`) and demo-app's observed and lifetime token totals
(its project's `.usage/` folder). `lib/usage.ts` installs them with every timestamp moved up to
the capture: each reading was taken a fixed time before it (Copilot 20 seconds, Claude Code 15
minutes) with its reset times moved along, and demo-app's days move forward so the latest is
today, with the daily, weekly and monthly totals rebuilt from them. The capture home already
turns off refreshing quotas from the providers, which would replace the readings with an error.

`snapshot-usage` replaces the fixture from your own machine: your current quota percentages
and demo-app's token counts, with no paths or account details.

A stage with `startTag` and `changesFrom` shows a project mid-review: demo-app on `main` at the
start tag, with every file the later tag changed as an uncommitted edit, no upstream, and its
tags moved out of `refs/tags/`, so Source Control shows neither a detached HEAD nor the capture's
tags. The capture's own settings edits are hidden from Git in every stage.

## Phone recordings

Phone media can't be scripted: it needs a real iPhone and your own VS Code (your license, and the
server certificate the phone trusts), not the capture host. `phone/SHOOTING_SCRIPT.md` is the
beat-by-beat script for a session. Everything after the raw recording is `npm run media -- phone
<shot> <recording>` (`lib/phone.ts`):

- `phone/<shot>.json` lists what to cut from one recording: the `clip` the overview and video
  play, the `stills`, and their times in seconds into the recording, which stay `null` until
  someone picks them. `--sheet` writes a contact sheet of the recording to read the times from.
- `lib/phoneFrame.ts` measures the mockup PNG (`.work/phone/frame.png`, not committed;
  `--frame` overrides it): the screen opening is the see-through region in the middle of the
  device. The recording is scaled to cover it, the mockup is drawn over it, and the output keeps
  the mockup's alpha, so the corners and the area around the phone stay transparent.
- Stills are PNGs and the overview is an animated WebP with alpha (GIF's 1-bit alpha would leave
  the rounded corners jagged). A `-<w>x<h>` suffix sets the width.
- `video` puts the phone on a solid background, beside a desktop recording (`--desktop`) when
  it has a `sync`: the same moment's time in each recording. It is encoded and colour-checked
  like the other videos.

## Adding a shot

Add `shots/<name>.capture.ts` exporting a `Shot` (see `lib/shot.ts`) and register it in
`shots/index.ts`. Put the workflow it shows in `fixtures/workflows/` with every value the shot
depends on spelled out. Helpers for the dashboard live in `lib/dashboard.ts`. Select elements by
role and accessible name; if an element has none, give it one in the component rather than
reaching for a CSS class.

A page that shows this machine's network (the Server tab's addresses, token and QR code) goes
through `lib/serverDemo.ts`, which rewrites what the dashboard receives; see the `server-setup` shot.

A shot that shows VS Code itself (the activity bar, a quick pick, the integrated terminal) uses
`WorkbenchStill`s, which drive the host's window over CDP; see "VS Code itself" above and
`shots/walkthrough.capture.ts`.
