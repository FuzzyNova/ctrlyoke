# Marketing & Docs Media Plan — Screenshots and GIFs

## Status (2026-12-29)

Implemented. What is still open moved to
[`SCREENSHOTS_AND_MEDIA_FOLLOWUPS.md`](../backlog/SCREENSHOTS_AND_MEDIA_FOLLOWUPS.md); the "Remaining" list below is the
2026-12-16 record.

Partial as of 2026-12-16. Everything release-blocking shipped with 0.2.0 (README/Marketplace media, the VS Code
walkthrough, the mobile-setup docs); what is left is post-launch polish. Scripted retakes live in
`media/` ([`MEDIA_CAPTURE_AUTOMATION_PLAN.md`](MEDIA_CAPTURE_AUTOMATION_PLAN.md) is the "how";
this doc stays the shot list). All assets are in `images/screenshots/`. Every shipped asset outside
the phone set is now scripted (see "Scripting the hand-taken shots"); the December retake pass
is done.

**Shipped:**

- **README:** `readme-demo-900x600.gif` (opening 10 s of the hero, written by
  `npm run media -- hero`), `output-pane-find-diff-1600x1000.png`,
  `workspace-viewer-source-control-1600x1000.png`, linked as absolute
  `https://ctrlyoke.dev/docs/screenshots/` URLs; `scripts/sync-docs-screenshots.mjs` scans
  `README.md`.
- **Landing (`landing/src/pages/index.astro`):** hero video #6 (`hero-av1-2700x1800.mp4`, H.264
  fallback, WebP poster); #1 as the `HarnessDeck.astro` card deck (`rate-limiter-*-2400x1600.png`);
  #7's take-control video (`ctrlyoke-take-control-1080p.mp4`, also covers #3 in motion); #9
  (`prompt-editor-*`), #14 (`visual-or-yaml-*`), #15 (`history-*-2560x1600.png`) and #10's desktop
  stills (`workspace-viewer-{references,commit}-2560x1600.png`) as their own sections.
- **Docs:** #4/#5 in `docs/guide/usage-and-stats.md`; #7's iOS/Android stills, overview WebPs and
  desktop server setup in `docs/pro/mobile-setup.md`; #10's 1× stills in
  `docs/guide/workspace-viewer.md`/`source-control.md`; #11 in `docs/guide/file-changes.md`; #12's
  ten tab shots in `docs/workflows/properties-panel.md`, `permissions.md`, `mcp-servers.md`; the
  License still in `docs/pro/index.md` (`npm run media -- license`).
- **Walkthrough #13:** all six steps use four-theme `image` media in `package.json`, completion
  events (`onContext:ctrlyoke.harnessDetected`, `HARNESS_DETECTED` in `DashboardConstants.ts`;
  `onLink`), `featuredFor`, and the `.vscodeignore` allowlist. All 21 files (20 stills at 1.5×,
  `1800x1125`/`1800x1035`, and the GIF) are scripted in `media/shots/walkthrough.capture.ts`
  (2026-12-16): `npm run media -- walkthrough-<step>`.
- **Deleted, never slotted:** #8 (`template-yaml-snippet-1792x1594.png`) was deleted 2026-12-16
  because nothing used it.

**Remaining:**

1. #2 theme composite (not captured).
2. #7: annotate the iOS stills (box/arrow on the item to tap); the phone prompt-editor GIF.
3. #10: the iPhone stills and the phone edit-and-commit clip (blocked on nothing but a phone
   session). **2026-10-29:** one session now covers #7's editor clip, #10, D14 and a retake of
   the landing take-control clip (`ctrlyoke-take-control-1080p.mp4`, from 2026-09-11, before
   the October UI changes, and the only landing video without a poster or AV1 version). Follow
   `media/phone/SHOOTING_SCRIPT.md`, then `npm run media -- phone` frames the recordings in
   the iPhone 13 mockup. **2026-11-05:** the narrow (< 640 px) header was reworked (`7de77627f`;
   row 1: New, Save/Undo/Redo, run controls, Search/Workspace/Settings; row 2: the workflow
   status between the Steps and Workflow Properties pulls), so any phone-width dashboard capture
   taken before then shows the old header; retake those in the same session.
4. #3 still composite, only if a page needs a still rather than the video.
5. #12: add #13a (`walkthrough-open-panel-*`) to the top of `docs/workflows/properties-panel.md`.
6. #13: D9's walkthrough-page capture (`<!-- SHOT D9 -->` marker in
   `docs/guide/installation.md#walkthrough`). The missing-harness still is settled: retaken
   2026-12-16 from the current `HarnessPreflightPanel.tsx` (High Contrast Light fix included) as
   `harness-preflight-missing-800x1600.png` (`npm run media -- onboarding`).
7. Slotting still open: #4/#5 on landing; #9 in `docs/workflows/context-files.md`; #14 in
   `docs/workflows/yaml-format.md`. (#8 was deleted 2026-12-16; #15's 2× search still replaced
   the 1× one in `docs/guide/history.md` the same day.)
8. **Docs shots handed over from
   [`DOCUMENTATION_GAPS_PLAN.md`](DOCUMENTATION_GAPS_PLAN.md) (2026-10-28).**
   That plan is closed; its §5.2 table has each shot's prep notes. Pages with a `<!-- SHOT -->`
   marker get the image in place of the marker; the others need a new image line.
   - D9's walkthrough half: see item 6.
   - D10: paste GIF, `docs/guide/prompt-editor.md` marker (the `@pasted-image-<hash>` reference
     appearing, plus one footer quick picker open).
   - D14: mobile terminal control bar and its layout editor, `docs/guide/terminal.md` marker.
     Real phone, so do it in the phone session with #7 and #10.
   - D17: the SCM title-bar Generate Commit Message button mid-generation,
     `docs/guide/commit-messages.md` marker.
   - D19: footer usage chip plus the pre-run near-limit warning, `docs/guide/usage-and-stats.md`.
     Its blocker is fixed; the demo project's `docs-quota-warmup` then `docs-quota` workflows
     reproduce the warning.
   - D20: the editor context menu with **Run with ctrlyoke** / **Add … to ctrlyoke**, under the
     context-menu paragraph in `docs/guide/concepts.md#context-references`.
   - D28: the License tab's Activated machines list and trial end date in `docs/pro/index.md`
     (only `license-activate` is there). Needs a key-activated license (`dev/test_keys.md`); blur
     the key.

## Retake pass for the December UI (started 2026-12-15) — handoff

The UI changed enough since October that nearly every scripted shot needs retaking. Shoot the whole
pass on **Windows**: Mac renders fonts differently (don't mix OSes in one set), and on Mac the
output's CLI command row prints `/Users/<name>/…/media/.work/demo-app`, while on Windows it is
`c:/dev/…`. The Mac fixes below stay in the code and are no-ops on Windows.

**Hero (#6), retaken on Windows and written to `images/screenshots/` (2026-12-15).** It is now
one 49 s clip in two halves, as [`MARKETING_IMPROVEMENTS.md`](../backlog/MARKETING_IMPROVEMENTS.md) item 1
asked:

1. A conversation with Claude Code (Sonnet, headless) on demo-app. The take selects `notes.ts`
   lines 88–90 in the workspace viewer, adds them as a selection chip, pastes a rendered terminal
   screenshot (`media/fixtures/paste/notes-sort-ignored.html`) and references `@notes.test.ts`, then
   sends. The answer plays at real speed from the first event for about 6 s, to show the output's
   fade-in and scroll, then speeds up. A follow-up turn, "Looks good, commit it.", ends that half.
   It replays `media/fixtures/runs/conversation.ctrlyokerun`, recorded live once in the capture
   host on 2026-12-15 (the export command is in `media/README.md`, "Recorded runs"). The commit
   author was rewritten to the demo identity and `run.json`'s `sourceRoot` to `/Users/demo/demo-app`.
2. A 1.6 s card, "…or hand it a whole workflow".
3. The existing six-harness `hero` replay, sped up, ending on one minimap jump (`implement`).

Each take names its own `run` (`Take.run` in `media/lib/video.ts`), so the host restarts between
them. Replay arms one run per host. Composition: `media/compositions/Hero.tsx`; capture:
`media/shots/hero.capture.ts`; beats: `media/shots/hero.beats.ts`. The Large Spec Loop was
rejected for the hero because replay can't reproduce `append_step` (MARKETING_IMPROVEMENTS.md
item 1 has the reasons).

The Workflow Properties drawer stays open in both halves: it balances the wide frame. The
README GIF is the opening 16 s at 6 fps (about 1 MB), so it reaches the send and the answer
starting to stream; 10 s ended mid-prompt. The poster stays at 14 s (a Claude Code diff).

**On Windows, next:**

1. Ignore VS Code's **"Reload and Enable Extensions"** notice in the capture window. It comes
   from `--disable-extensions` (which keeps installed extensions out of frame); ctrlyoke loads
   anyway as the development extension, and clicking it reloads the window mid-take.
   Possible fix: `--extensions-dir=<empty folder>` instead of `--disable-extensions` in
   `scripts/dev-host.mjs`'s `media` mode.
2. Retake the rest. Done 2026-12-15: every still shot (`properties-tabs`,
   `walkthrough-verify-harness`, `history`, `workspace-viewer`, `license`, `file-changes`) and
   the `prompt-editor` and `visual-or-yaml` videos (no script changes needed). Left: the phone
   shots (`media/phone/SHOOTING_SCRIPT.md`; they need screen recordings from a phone). Expect selector
   breakages like the ones below; fix each shot's script as it fails, preview with `--out`, then
   write the real assets.

### Scripting the hand-taken shots (started 2026-12-15)

Every shipped asset outside the phone set gets a `media/shots/` capture, so a UI change is one
command away from fresh docs. The phone set (`ios-pwa-setup-*`, `android-pwa-setup-*`,
`ctrlyoke-take-control-1080p.mp4`) stays manual. Groups, in working order; each becomes one shot
(or extends one) and is retaken at 2× unless the name must stay.

**Done (2026-12-16): every group, 1-14, is scripted and committed.** The steps each group
followed, for a new shot:

1. Read the old asset in `images/screenshots/` and the doc line that shows it, including the
   alt text.
2. Write or extend the shot and register it in `media/shots/index.ts`. Name a new still without
   a size first: `checkSize` skips such names, so the first capture tells you the real size.
3. Capture with `npm run media -- <shot> --out media/.work/preview`, look at every still, and
   fix it until it matches the old one's content.
4. Rename the stills to `<name>-<W>x<H>.png`, copy them into `images/screenshots/`, and
   `git rm` the old files.
5. Update the doc references and any alt text the new UI made wrong. Run `npm run check:docs`
   and `node scripts/sync-docs-screenshots.mjs`, plus `npx tsc --noEmit -p .` and `npm test` in
   `media/`.

To explore a stage by hand, `npm run media -- host <shot>` starts the first stage's host and
prints its URL; stop it with `node scripts/dev-host.mjs stop media`. demo-app already has a
`docs-*` workflow for most groups (`docs-dynamic`, `docs-external-roots`, `docs-script`,
`docs-cli-run`, `docs-tour` and others), and the old stills were made from them.

What cost time in groups 1-3, so check these first when a crop comes out wrong:

- **Nothing may scroll.** A page taller than the viewport scrolls the document while you
  measure, and the crop lands off target. A viewport shorter than the dashboard's minimum
  height overflows an inner container and slides headers under the app header. Size the
  viewport so the page fits (`STATS` and `TALL` in `settings-docs.capture.ts`), and reset a
  settings page's own scroller as `openSettings` does.
- **Wait for the layout to settle before measuring.** Sections load late and push the rest
  down (Stats & Usage's workspace statistics, for one). `waitForStableBox` on what you crop.
- **Live runs leave state.** `prepareDemoApp` now removes earlier captures' worktrees and
  `ctrlyoke/*` branches. A live step that needs a real PTY can use OpenCode's free model
  (`docs-steer`), so no sign-in is needed.
- **Settings the capture home fixes** (`media/fixtures/home/.ctrlyoke/settings.json` turns off
  provider quota refresh) come back to their default with a `null` in the stage's
  `userSettings`.

Groups, in working order:

1. **`dashboard-docs`** (`docs/guide/dashboard.md`). Done 2026-12-15, all five retaken at 2×:
   the tour (the hero replay paused mid-step 4, `pauseAt`, with the callouts drawn into the page
   on each area's title row), the step menu and Continuing banner (hero replay at speed 0), the
   Workflows menu (recorded history), and `run-menu-steer`, a live run of demo-app's
   `docs-steer` (OpenCode's free model, so no sign-in is needed).
2. **`settings-docs`**. Done 2026-12-15: `settings-scopes`, `notifications-tab`,
   `status-line-tab`, `secrets-tab` (DEMO_API_KEY set through the tab's own form),
   `worktrees-tab` (a live run of demo-app's script-only `docs-worktree`), and the three
   `stats-usage-*`, from recorded quota readings and token totals moved up to the capture
   (`host.usage`, `snapshot-usage`). Stages now take `workspaceSettings`, and hosts
   `userSettings`.
3. **`prompt-editor-docs`**. Done 2026-12-15: `prompt-editor-completions` and
   `secret-name-completion`, typed into a new prompt in demo-app's `prompt-editor-demo` and
   `docs-secrets` workflows, with Claude Code and Haiku as the workspace defaults.
   `selectCompletion` and `pickCompletion` in `media/lib/typing.ts` drive a completion without
   a video timeline.
4. **`workflow-docs`**. 4a done 2026-12-16: `script-step-editor`, `end-condition-retry` (a live
   run of `docs-script` on OpenCode's free model, cropped to a fixed height ending on the
   retry line), `dynamic-workflow-append` (a live run of `docs-dynamic`; the shot's own
   fixture runs it on OpenCode instead of Claude Code, so no sign-in) and
   `external-roots-approval`. 4b done 2026-12-16: both `template-modal-*` (the built-in Full
   Feature Pipeline and demo-app's committed Bug Fix template, in a 1280×1400 viewport so the
   dialog doesn't scroll inside) and both `dry-run-*` (the hero workflow's Dry Run after a
   replayed run, from its name's context menu). **Group 4 is done (2026-12-16).**
5. **`onboarding`**. Done 2026-12-16: `harness-preflight-missing-800x1600.png` (a
   `noHarnesses` host on demo-app; Windows install commands) and `initialize-prompt-800x1600.png`
   (`host.uninitialized`: a fresh Git repository in `media/.work/empty-workspace`, opened through
   dev-host's new `--workspace=<folder>`), both the whole 400×800 dashboard at 2×. They replace
   the 660×1270 stills in `docs/guide/installation.md`.
6. **`workspace-viewer`**. Done 2026-12-16: the five docs stills, at 2× from a 1600×1000 viewport
   (`-explorer-references-3200x2000`, `-editor-menu-3200x2000`, `-search-3200x1040`,
   `-commit-diff-3200x2000`). `workspace-viewer-source-control-1600x1000.png` keeps its name and
   size (README.md links it): `Still.downscaleTo` scales the 2× capture down. The commit diff
   comes from a second stage on `hero-end` with `changesFrom: "hero-end"`, so main sits on the
   commit with a clean tree and no tags. The Search pane header shows
   `c:\dev\ctrlyoke\media\.work\demo-app`, the same kind of path the old still had.
7. **`output-pane-find-diff`** (`docs/guide/output.md`). Done 2026-12-16, in the `file-changes`
   shot (hero replay at speed 0, `downscaleTo` 1600×1000): steps and properties collapsed, the
   find bar on "pagination" stepped to the README.md edit's match, with its diff and Undo.
8. **`history`**. Done 2026-12-16: `docs/guide/history.md` uses the 2× `history-search-2560x1600.png`
   with new alt text, and `history-search-1180x813.png` is deleted (no capture needed).
9. **`cli-run-read-only-banner`**. Done 2026-12-16, as the `cli-run` shot (`media/shots/cli-run.capture.ts`):
   the dashboard has `docs-cli-run` open, `lib/cliRun.ts` starts the repo's built `out/cli.js` with
   the capture home's `USERPROFILE`/`HOME` in demo-app, and the shot picks the run from the
   Workflows menu's Running list. Now `cli-run-read-only-banner-3200x1500.png` (2×), replacing the
   1600×750 still in `docs/guide/history.md` and `docs/troubleshooting/common-errors.md`.
10. **`terminal-ai-and-shell-tabs`**. Done 2026-12-16, as the `terminal` shot
    (`media/shots/terminal.capture.ts`): a live interactive run of the shot's own
    `docs-terminal` fixture on OpenCode's free model (no `CTRLYOKE_MEDIA_CLAUDE_TOKEN` was set,
    so not Claude Code), a pwsh shell opened with **New Terminal**, and the step's terminal
    shown again, steps and properties collapsed. The WebGL terminal needs
    `deviceScaleFactor: 1`, so the still sets the new `Still.scale: 1` and uses
    `terminal.fontSize` 16 to stay legible: `terminal-ai-and-shell-tabs-1112x614.png` (the
    output panel of a 1180×840 viewport) replaces the 1118×774 Claude Code still, and the alt
    text in `docs/guide/terminal.md` now names OpenCode. `claude: true` remains for a Claude
    Code retake.
11. **`harness-deck`**. Done 2026-12-16: the six `rate-limiter-<harness>-2400x1600.png` (a 1200×800
    viewport at 2×, so the deck's 1200×800 CSS size is unchanged), one stage per harness because
    replay arms one run per host (`media/shots/harness-deck.capture.ts`). Each runs its
    `rate-limiter-*` replay at speed 0 and shows the finished run at the implement step's first
    source-file edit (README.md edits are skipped), with the harness in the picker. Antigravity's
    first source edit is in its review step, since its implement step only edits README.md.
12. **`server-setup`**. Done 2026-12-16, as one id for both the stills
    (`media/shots/server-setup.capture.ts`) and the video (same file, `ServerSetup.tsx`, beats in
    `server-setup.beats.ts`; `npm run media -- server-setup` runs both, and the CLI now lets a
    still shot and a video share an id). Both are the _hosted_ dashboard's Server tab in the Workspace
    scope, a 650 px wide page: the stills are 2× crops (`desktop-server-setup-01…05-*-1300x<h>.png`),
    and the video is a 650×500 page at 2×, so it is exactly 1300×1000 at the doc's 650 px width. It is
    now 18 s (the old one was 31 s) and ships as AV1 + H.264 + poster like the other videos, embedded
    with `<source>` elements in `docs/pro/mobile-setup.md`. **Privacy:** `media/lib/serverDemo.ts`
    proxies the dashboard's WebSocket (`page.routeWebSocket`) and rewrites what the page receives, so
    this machine's real LAN addresses, hostname and token never reach it. Connect via, the server
    link, the QR code and the certificate's address list show demo values (192.168.1.42, 10.0.0.15, a
    made-up token), every `sans` list and the Windows user folder in any frame is replaced, and
    `licenseAccess` is rewritten to Pro, since HTTPS and LAN access are Pro features and the capture
    home is always Free. A real restart on all interfaces over HTTPS would cut the capture off from
    its own host, so "Restart server" is answered with the `serverStarted` message a restart would
    send; nothing else is faked. The page is checked with an in-page text scan for this machine's
    hostname, user name and addresses. The hosted page has no **Start server** or **Stop server**
    (only **Restart server**; the VS Code panel has all three), so the doc's step 4 now says Restart
    first. Stills share one host, so each repeats the earlier steps it needs.
13. **VS Code itself**: `walkthrough-{open-panel,create-workflow,get-help,install-cli}` in four
    themes and `walkthrough-run-workflow-dark-1200x750.gif`. Needs the workbench driven over CDP
    (`CTRLYOKE_DEV_HOST_RENDERER_PORT`), not the hosted page. 13a done 2026-12-16: the driver is
    `media/lib/workbench.ts` (`WorkbenchStill`s, "VS Code itself" in `media/README.md`), and
    `walkthrough-open-panel` and `walkthrough-create-workflow` are scripted in
    `walkthrough.capture.ts` (renamed to 1.5× sizes after 13b, see Budget). 13b done 2026-12-16: `walkthrough-get-help`
    (a live OpenCode answer from `ctrlyoke-tech-support`, then the Agent picker reopened over
    it), `walkthrough-install-cli` (the integrated terminal) and `walkthrough-run-workflow`, the
    GIF, recorded from the workbench's screencast as a `WorkbenchClip` over a hero replay and
    cut to 7 s with fast-forwarded stretches. **Budget:** 3.26 MB after 13a at 2× even with the
    palette at 128 colors, and 4.2 MB with 13b, so every still now ships at 1.5×
    (`1800x1125`, verify-harness `1800x1035`), renamed with `package.json` in one commit, and
    palette PNGs are written without a row filter (`-pred none`, 11% smaller). All 21 files
    total 3.05 MB (2.91 MiB): stills 2.37 MB, the GIF 0.68 MB.
14. `template-yaml-snippet-1792x1594.png`: referenced nowhere. Done 2026-12-16: deleted (an asset
    nothing references is deleted, not retaken). #8's landing slot is dropped with it.

**Staging (2026-12-16, all done).** Groups 4-14 ran as one workflow, one session per row, in this
order: 4a (`script-step-editor`, `end-condition-retry`, `dynamic-workflow-append`,
`external-roots-approval`), 4b (both `template-modal-*`, both `dry-run-*`, extending the same
`workflow-docs` shot), 5, 6+7, 8+9+14, 10, 11, 12, 13a (the CDP workbench driver plus
`walkthrough-open-panel` and `walkthrough-create-workflow`), 13b (`walkthrough-get-help`,
`walkthrough-install-cli` and the `walkthrough-run-workflow` GIF). They run one at a time:
every capture shares the one `media` dev host and the `media/.work/demo-app` clone. Before
retaking an asset, check something still references it (`git grep -F <file> -- . ':!dev/'`);
if nothing does, delete it instead.

**Names in `README.md` can't change:** a published VSIX's README links
`https://ctrlyoke.dev/docs/screenshots/<file>` forever, so `output-pane-find-diff-1600x1000.png`
and `workspace-viewer-source-control-1600x1000.png` keep their names and sizes when retaken.

**What broke, and what fixed it (2026-12-15):**

- (2026-12-16) `walkthrough-get-help`/`-install-cli`/`-run-workflow` (13b): the capture host
  read the real user's `%APPDATA%\Code\User\prompts` (the Agent picker listed four personal
  `.chatmode`/`.agent.md` files), because the media home only moved `USERPROFILE`/`HOME`;
  dev-host's `media` mode now points `APPDATA` into the home on Windows, which also hides VS
  Code's user `mcp.json`. A live OpenCode step's CLI command row starts with the executable's
  real path (`C:\Users\<name>\AppData\Roaming\npm\…`, global npm isn't moved) and wraps a
  dozen lines of temp paths between the question and the answer, so the shot hides CLI Command
  rows with the output's own filter and fails if the user name is anywhere in the dashboard's
  text. The status row reads "1 step" again once a run ends, never "1/1 done". Wheeling the
  output past its top scrolls the dashboard document; `resetPageScroll` after. A locator's
  `hasText` reads `textContent`, which runs xterm's rows together, so terminal waits match
  `innerText`; the capture host's terminal uses the DOM renderer so its text exists at all.
  `ctrlyoke --help` grew past one screen at 14 px, so that shot sets the terminal to 12 px
  (`host.vscodeSettings`). The workbench enforces Trusted Types, so the drawn pointer is built
  without `innerHTML`; the screencast shows no system cursor at all. With the hero's six steps
  the walkthrough was 4.2 MB at 2×, so every still now ships at 1.5× (renamed, `package.json`
  updated).

- (2026-12-16) `walkthrough-open-panel`/`-create-workflow` (the CDP workbench driver):
  Playwright's `page.screenshot` over `connectOverCDP` ignores the emulated device scale and
  came out 1200×750, so `Workbench.screenshot` calls `Page.captureScreenshot` itself. The
  dashboard's inner frame is named `pending-frame` until VS Code renames it `active-frame`, and
  Playwright keeps the old name, so `dashboard()` matches the parent frame's URL
  (`extensionId=fuzzynova.ctrlyoke&purpose=webviewView`) instead. On a fresh window the palette
  can open after the first `fill` and drop it, or close under a loading webview, and Enter
  takes the first fuzzy row (it once ran "Move Panel Views To Secondary Side Bar"): `pick` checks
  the filter and the focused row, and `runCommand` starts over. The editor area can't go below
  220 px, and hiding it forces the panel open and maximized, so the frame keeps an empty editor
  at the right. The side bar title reads "Ctrlyoke" (VS Code capitalizes it). The first "Clear
  All Notifications" after startup can miss, so it retries. ctrlyoke opens its walkthrough in
  the editor area on first activation, after an early Close All Editors, so editors close once
  the dashboard has loaded. Git's spinner badge and ctrlyoke's "Complete" status item changed
  between theme stills: `waitForStableChrome` and `waitForStatusBarItem`. The panel has its own
  workflow tabs (a run started from the hosted page doesn't show), and a replay serves one run
  per host, so the hero runs inside the panel's frame, once.

- (2026-12-16) `server-setup`: `page.routeWebSocket` only affects sockets opened after it is
  installed, and a still's `setup` runs after the first `goto`, so `openServerTab` goes to
  `about:blank`, installs the proxy, and loads the URL again (a plain `reload()` crashed the
  page). In a 500 px tall page the Bind address select starts below the fold, and
  `timeline.click` clicks the box's centre without scrolling, so the click did nothing: scroll
  each target into view first (`glideTo`). The host sends the certificate's real addresses again
  inside `globalSettingsLoaded`, not only in `serverCertGenerated`, so the proxy replaces every
  `sans` key. The settings page ends early with HTTPS off, so the Bind address crop can't scroll to
  the top; it starts at the Server port label instead.

- (2026-12-16) `harness-deck`: the Qwen bundle's `workflow.ctrlyoke.json` carried an `agent`
  (`senior-developer`) and a managed worktree that the other five and the run's own
  `initialDefinition` lack, so the loaded workflow had no plain Run button; both are stripped from the
  fixture. A 3-step run's minimap has no "Step 2" group, so the shot wheels the output to the first
  source edit (the output follows a run's end and ignores `scrollTop`). The Model field warns "not
  available" until the harness's model list arrives, which Antigravity's never does without its CLI,
  so `hideModelWarning` removes just that row. The replayed workflow's name carries the harness
  ("rate limiter middleware - claude"), so the card titles differ by that suffix.

- (2026-12-16) `terminal`: every still rendered at 2×, which the WebGL terminal can't. `Still.scale`
  (default 2) lets a terminal still render at 1×. OpenCode's TUI hides nothing personal at this
  width: its header shows the temp prompt file's name and its footer `c:\dev\ctrlyoke\media\.work\demo-app`.
  A terminal rail entry's `title` is its full label ("1. Describe the project") whether the rail is
  wide or narrow, so select it with `getByTitle`.

- (2026-12-16) `cli-run`: the dashboard doesn't follow a `ctrlyoke run` by itself. Open the workflow,
  start the CLI, wait a few seconds, and pick the run from the Workflows menu's Running list (the
  menu trigger is "Open workflow menu" until a workflow is loaded). The CLI must use the host's
  `USERPROFILE`/`HOME` and no `CTRLYOKE_HOME`. The banner text also appears in the editor's status
  line, so match with `.first()`. A step's `console.log` line doesn't show in the output until the
  step ends, so wait on "1/2 done", not the streamed line. Windows needs `taskkill /T` to stop the
  run's script children (`Still.teardown`).
- (2026-12-16) Playwright's `isVisible()` is true for an element scrolled out of its pane, so
  stepping the output find bar to a match checks `boundingBox()` against the pane's span.
  Search results load in two passes ("6+ results" and skeleton rows first): wait for the
  "Still searching" label to go. Source Control's History reads "detached" until it loads.
  A stage with `startTag` and no `changesFrom` leaves a detached HEAD, the capture's tags and
  `.ctrlyoke/settings.json` staged; use `changesFrom` equal to `startTag` for a clean branch
  (`prepareDemoApp` now accepts an empty change list).
- (2026-12-16) `media` mode always opened the demo-app clone, which has a `.ctrlyoke/`, so the
  Initialize prompt never showed. `node scripts/dev-host.mjs start media --workspace=<folder>`
  opens another folder, and `startHost` reads the server URL from that folder. The empty folder
  needs its own `git init`: inside `media/.work/` it would otherwise resolve to ctrlyoke's own
  repository. It has no workspace settings to start the server, so `host.uninitialized` puts
  demo-app's `server` values in the User scope. The dev build's `server-url.txt` then creates
  `.ctrlyoke/dev/` in that folder, which would read as initialized on a later activation; the
  prompt still shows because the decision is made once at activation, before the server starts,
  and the folder is recreated every start.

- (2026-12-16) `host.usage` without `host.history` left a project state folder with no
  `project.json`, and activation failed ("Project state directory is non-empty but has no
  project metadata"): the host then timed out waiting for its URL. A stage that only wants usage
  passes `history: { exclude: /./ }`, and `seedHistory` now creates the empty `.runs` folder.
- (2026-12-16) A Dry Run of the hero workflow at `hero-start` or `hero-end` lists "could not be
  attached" diagnostics, because the plan file exists only after step 2 runs (it is untracked,
  and `prepareDemoApp` cleans it). Replay the run first (`openHeroRun`), then open the Dry Run.
- (2026-12-16) The Dry Run prints the Claude executable's real path (`C:\Users\<name>\.local\bin`),
  which the capture home can't change. `maskHomeFolder` in `workflow-docs.capture.ts` shows the
  folder as "demo" in the page's text before the shot. Run it again after switching tabs.
- (2026-12-16) Dropdown options (`CustomSelect`) are buttons, not `option`s. A template's
  harness and model now share one boxed row.

- (2026-12-16) demo-app's clone has no `node_modules`, so a live `npm test` step failed on
  `supertest`: `ensureDemoAppDependencies()` in `media/lib/demoApp.ts` runs `npm ci` once.
- A live OpenCode reply changes length every take, so a crop measured from it changes size
  and `checkSize` fails: crop to a fixed height from the line below it (`end-condition-retry`).
  The free model also sometimes never appends the step; rerun `dynamic-workflow-append`.
- The output pane follows a run's end and ignores `scrollTop` and `scrollIntoView`; wheel it
  (`dynamic-workflow-append`). `scrollIntoView` also pushes the pane's header out of view.

- The steps counter moved out of the **Collapse steps** button into a row labelled
  `Step status`: "6 steps" when idle or done, "2/6 done" while running. `stepCount()` and
  `stepsDone()` in `hero.capture.ts` (also used by `file-changes`) read it.
- `getByRole("region", { name: "Output" })` also matches the new **Workflow output** region, so
  use `exact: true`.
- Diffs start collapsed, and **Expand all diffs** only appears with the first output, reading
  "Collapse all diffs" until a collapsed diff exists. `expandAllDiffs()` in
  `media/lib/dashboard.ts` handles it.
- `server.autoStart` in workspace settings now needs approval (`dbfc49ecf`), and the media home is
  new every start, so `dev-host.mjs` runs `ctrlyoke trust-workspace-settings --yes` for `media`
  mode before launching. Without it the hosted server never starts.
- The capture home's user settings (`media/fixtures/home/.ctrlyoke/settings.json`) turn off
  provider quota refreshes. Harnesses can reach your real accounts, so a real quota-warning toast
  appeared mid-take. The home also has a demo git identity (`fixtures/home/.gitconfig`) for live
  recordings that commit.
- Windows only: `dev-host.mjs` ran the settings approval through `spawnShimSync`, whose shell
  split `C:\Program Files\nodejs\node.exe` at the space. It now uses plain `spawnSync`.
- With the drawer open, the editor zoom cut through both side panels. `edgeToEdge` in
  `media/compositions/edit.ts` sizes a focus box so its framing, margin included, ends exactly
  on a pane's borders. The selection's right-click now lands in line 89's indentation: over a
  word it raised a hover tooltip, and at the line's end the menu ran off the zoom.
- `properties-tabs`: the dashboard header shrank and a bottom toolbar appears at 400 px wide, so
  `stripFrom` now crops to the drawer's own height and the viewport is 888 tall for an 800 px
  panel. Session and Prior Context push Worktree below the fold, so both worktree stills scroll
  to the end. The new `definitions-tab-800x1600.png` replaced the stale `context-tab` still in
  `docs/workflows/properties-panel.md`.
- `walkthrough-verify-harness`: theme switches never reached the hosted page, which takes its
  colors from the ctrlyoke panel's webview, and VS Code only starts that webview once the panel
  is opened (a fresh host shows Getting Started instead). `media` mode now sets
  `CTRLYOKE_DEV_REVEAL_DASHBOARD`, and the extension opens the panel at activation
  (`src/dev/RevealDashboard.ts`).
- Windows: a closing host can hold its `exthost.log` for a moment, so the next shot's reset hit
  `EBUSY`; `resetHostState` in `media/lib/devHost.ts` now retries its `rmSync`.
- `history`: the search filters are an always-visible row, not a toggle; the event-kind list is
  `#history-event-kind-filter-listbox`. The reopened run waits out a transient "Model … is not
  available" warning shown until the harness's model list arrives.
- `workspace-viewer`: editor context-menu entries are `menuitem`s, not buttons; the shot blurs
  the editor afterwards so the right-click's cursor doesn't show.
- Mac only: `Library/Keychains` in the fake home links to the real one (`linkMacKeychains` in
  `media/lib/devHost.ts`), and posters fall back to `cwebp` when ffmpeg has no `libwebp`
  (Homebrew's ffmpeg 9). `lib/phone.ts`'s animated WebP (`libwebp_anim`) has no such fallback,
  which is another reason to shoot on Windows.

## Goal

Build a real asset library of screenshots and GIFs of the ctrlyoke dashboard, and use it to revamp
`landing/` (originally all text/icon/code-snippet; it now has the hero GIF, the harness deck and the
take-control video) and `docs/` (now only `properties-panel.md` and `pro/mobile-setup.md` have
screenshots) with actual pictures of the product. Capture what's stable now, ahead of release, so
this doesn't become a last-minute scramble once [`RELEASE_CHECKLIST.md`](../active/RELEASE_CHECKLIST.md)
reaches Phase 8 ("Screenshots + demo GIF... promoted to a release blocker").

## Why

When this plan was written, the landing page (`landing/src/pages/index.astro`) sold the product
entirely on prose, emoji-icons, and one hand-authored YAML code block. The hero GIF, harness deck
and take-control video have since been added; the feature cards are still icon-only. Nobody sees the dashboard until they install it. Meanwhile
`docs/` walks through settings and panels in text only. The main interface is not expected to change
materially before release — see `RELEASE_CHECKLIST.md` Phase 8's own framing: capture screenshots
"after Phase 6 UI (license status surface, upsell prompts) is final," which is the _only_ part of the
UI still in flux. Everything else is capture-ready today.

## Non-goals (this pass)

- **Licensing/Pro UI** (license status surface, activation dialogs, upsell prompts) — when this was
  written, `LicenseService` (Phase 6 of the release checklist) wasn't built yet. It is done now, and
  the D28 License-tab shot (item 8 of "Remaining") covers it. Skip these here. The Pro marketing section on the landing page keeps its current text-only treatment for
  now.
- **Actually rewriting `landing/src/pages/index.astro` or `docs/**` content\*\* — this doc is the shot
  list and slotting plan only. Executing the swap is separate follow-up work once assets exist.
- ~~**Video/animated hero** — GIFs only, no produced video.~~ Superseded: the hero, #9 and #14
  ship as produced AV1/H.264 video from the `media/` pipeline; GIF is kept for the README only.
- **Writing the Android + iOS PWA install instructions themselves** — a separate content task, now
  done (`docs/pro/mobile-setup.md`, ticked in `RELEASE_CHECKLIST.md` Phase 6). This doc only
  covers the supporting visual asset (#7's QR-scan/install/take-control recording, #10's mobile
  screenshots) — not the written step-by-step text.

## Capture setup (do once, applies to every shot below)

- **VS Code theme for the "primary" set — decided: `dark 2026 (Default Dark)`**, VS Code's own built-in
  dark theme. Use it for every non-theme-comparison shot, so the library reads as one consistent
  product rather than a grab-bag. Later re-captures (e.g. after a UI tweak) should match this theme.
- **Window size — there is no single correct width; it depends on where the feature actually lives.**
  ctrlyoke has four real usage contexts, and each shot below should be captured in whichever one(s)
  actually host that feature, not forced into one narrow default:
  - **VS Code side panel** (~420–480px portrait webview width) — the default install surface, and
    correct for anything that only exists there: settings pages (#4, #5, #12) and dialogs (#11).
  - **VS Code bottom panel** (short-and-wide, next to the terminal) — ctrlyoke was originally designed
    to live here and still reads well in this layout. It's a first-class placement, not an edge case,
    so it's worth at least one shot showing the dashboard next to a running terminal this way.
  - **Hosted/browser dashboard, wide desktop view** — localhost hosting is available even in the free
    tier specifically so users can run different workflows across browser tabs, so this is core usage,
    not a Pro-only extra. It's also the _only_ place some features render at all: `WorkspaceViewerModal`
    and its panes (including `WorkspaceDiffPane`) are a browser-only "little baby IDE" — VS Code itself
    is the workspace viewer in the panel case, so there's no VS-Code-sidebar version of #10. Wide desktop
    capture is also correct for the hero GIF (#6, already noted below) and the desktop half of the
    desktop/mobile composite (#3).
  - **Mobile browser / installed PWA** (real iPhone, ~375–430px portrait) — its own first-class context,
    not just a squeezed-down wide-browser view. `WorkspaceViewerModal` (#10) _does_ have a narrow
    capture — it's just a mobile-browser-width one, not a VS Code one. Also the context for #7 and the
    PWA-install walkthrough (see #7 below).

  Compose multi-theme shots (#2) as canvas compositions from same-context single captures, not as one
  giant native screenshot spanning contexts.

- **Demo data required before capturing:** several targets below are empty by default in a fresh
  workspace and need seeded/representative content first (noted per item). Don't screenshot the
  empty state unless the empty state itself is the point (e.g. onboarding docs).
- **Redact real paths/usernames:** use a demo project with a clean folder name (e.g. `demo-app`), not
  `C:\dev\ctrlyoke` or a personal username, in any shot destined for public docs/marketing.
- **File format:** PNG for stills, GIF (or MP4 transcoded to GIF) for motion, target <2MB per GIF for
  page load — trim/loop tightly rather than capturing a whole multi-minute run.
- **Asset location:** `images/screenshots/` (repo root) is the single canonical copy — see the
  "Screenshot assets" entry in `.github/copilot-instructions.md` for how `landing/` imports from it
  directly and why `docs/` needs a generated copy instead. The VS Code walkthrough (#13) also
  references `images/screenshots/` directly, since it ships inside the extension package.

### Target dimensions

Grounded in the actual containers these assets land in: `landing/src/pages/index.astro` has zero
images today (plain `<img>` tags, no `astro:assets` pipeline) and its sections sit in Tailwind
`max-w-2xl` (672px), `max-w-4xl` (896px — hero, YAML snippet, harness grid, Pro callout), and
`max-w-6xl` (1152px — features grid, ~360px per card in the 3-col layout). `docs/` is stock
VitePress (`docs/.vitepress/config.mts`, no custom theme) with a default ~688px prose column, and
VitePress's own `.vp-doc img { max-width:100%; height:auto }` already scales oversized images down
for free. The dashboard's own native capture width is the ~420–480px webview from "Capture setup"
above.

**Bigger is safe, smaller isn't — for stills.** Once landing images exist they should be built with
`max-width:100%; height:auto` in their container (same free behavior docs already gets), so a still
captured _larger_ than its slot just scales down cleanly — capturing at 2x DPI and shipping that PNG
is correct, not wasteful. The failure mode is the opposite: a still captured smaller than its slot
has to scale up and goes soft. Treat the px floors below as floors, not ceilings, for PNG categories
(A, B, C, F, G, H) — shoot at 2x whenever it's free to do so.

**GIFs are the exception.** Motion pays a real byte cost per pixel against the plan's <2MB budget, so
there's no free lunch in over-capturing — for GIF categories (D, E), capture close to actual display
size (~1–1.5x, not 2x+) and spend the byte budget on trimming/frame rate instead of resolution.

**Ratio matters more than absolute px for the designed compositions** (B, C, D) — these are
flattened canvases built to fill a landscape slot, so an off-ratio composite either letterboxes or
gets an ugly crop once dropped in. Raw single-panel stills (A), raw wide/browser stills (G), raw
mobile/PWA stills (H), and the code-snippet image (F) don't need a forced ratio — their shape is
dictated by the sidebar's natural portrait shape, the hosted dashboard's natural desktop layout, an
iPhone's natural portrait shape, or the snippet's line count, and the surrounding container just sizes
to whatever they are.

| Category                       | Applies to        | Ratio target                                      | Px floor                               | Notes                                                                                                                                                   |
| ------------------------------ | ----------------- | ------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Raw panel screenshot        | #4, #5, #11, #12  | none — natural portrait, crop to content          | 880–960px wide                         | 2x of the real 420–480 webview width                                                                                                                    |
| B. Flattened composite         | #1, #2            | ~3:2 to 16:10 landscape                           | 1152px wide (2304px+ at 2x)            | targets the `max-w-6xl` features-grid slot                                                                                                              |
| C. Desktop/mobile side-by-side | #3, pairs with #7 | ~3:2 landscape                                    | 896px wide (1800px+ at 2x)             | targets `max-w-4xl` Pro callout                                                                                                                         |
| D. Hero GIF                    | #6                | ~4:3 to 16:10 landscape                           | 896–1152px wide, captured near 1x–1.5x | record from the hosted/browser dashboard, not the narrow sidebar — a stretched 480px capture won't fill the hero                                        |
| G. Raw wide/browser screenshot | #10               | none — natural desktop landscape, crop to content | 1200px+ wide (2400px+ at 2x)           | `WorkspaceViewerModal` is hosted-dashboard-only — VS Code itself is the workspace viewer in the panel case. Narrow version is category H, not this one. |
| E. In-body docs GIF            | #9                | none forced                                       | ~688–900px wide, captured near 1x      | keep under the existing 2MB budget                                                                                                                      |
| F. Styled code snippet         | #8                | none — content-driven height                      | 896px wide                             | matches the existing hero `<pre>` block treatment                                                                                                       |
| H. Raw mobile/PWA screenshot   | #7, #10           | none — natural mobile portrait, crop to content   | 750–860px wide                         | 2x of a real iPhone's ~375–430px CSS width; capture on an actual device, not an emulator, for anything touching the PWA-install/cert flow               |
| I. Walkthrough step media      | #13               | ~16:10 to 4:3 landscape                           | 1200px wide, stills 2x / GIF near 1x   | fills the right-hand media pane of VS Code's walkthrough page, which scales it to the pane width; ships inside the VSIX, so bytes count double          |

**Sharpness is pixel density: captured pixels ÷ the CSS pixels the image is shown at.** Windows
display scaling is just how you raise it for a native app. A capture taken at 150% has 1.5
physical pixels per UI pixel. A 1x capture is sharp on a 1x screen but soft on any HiDPI screen,
because the browser has to upscale it. That is why the 2026-10 captures, taken at 100% on a
2560×1440 monitor, look fine there but soft on a 200% laptop. Targets:

- **New stills: at least 1.5x, ideally 2x.** On the 2560×1440 desktop, use **150% scaling with
  VS Code at default zoom**. 200% plus zooming VS Code out cancels itself (zoom level −2 at 200%
  is about 139%), and it leaves only 1280×720 logical px of room. 2x needs a 4K screen at 200%,
  or Playwright with `deviceScaleFactor: 2` for the hosted dashboard.
- **Show a dense capture at its logical size,** not its pixel size: `{.panel-shot}` (400 px) for
  side-panel crops, or the full prose column (~688 px) for anything at least ~1030 px wide.
- **Existing 1x captures stay.** Replace them gradually, starting with the most-viewed pages.
  Only README and walkthrough media are frozen per release.
- **Walkthrough media (category I) at 2400×1500 needs the 4K laptop:** 1500 physical px don't
  fit on a 1440-tall screen. On the desktop, 2048×1280 (16:10, 150%) is the fallback.

## Shot checklist

Each item: what to capture, what prep it needs, where it's used.

### 1. Composite: one dashboard, six harnesses

- **What:** A single graphic (Photoshop/Figma-style layered composite, not a live screenshot) stacking
  ~4–6 dashboard screenshots at a slight offset/rotation, each showing the same workflow running under
  a different harness (`HarnessDropdown` set to each of the 6 in `HARNESS_IDS`). Conveys "one dashboard
  drives all six."
- **Prep:** capture 6 individual full-dashboard screenshots first (same workflow, same window size,
  harness switched each time via `WorkflowPropertiesPanel`'s Harness tab), then composite.
- **Use:** landing hero or the "One interface, six harnesses" feature card
  (`landing/src/pages/index.astro` `features` array, `⚡` entry) — replace/augment the icon-only card.
- **Dimensions:** category B — see "Target dimensions" above.
- **Status — done in a different form:** `rate-limiter-{claude,codex,copilot,opencode,qwen,agy}-2400x1600.png`,
  retaken 2026-12-16 by `npm run media -- harness-deck` (first taken in `ab676ee45` at 1200×800), shown on
  landing as the `HarnessDeck.astro` card deck, not a flattened composite.

### 2. Composite: one dashboard, multiple VS Code themes

- **What:** Same compositing technique as #1, but each layer is the _same_ dashboard state under a
  different VS Code theme (e.g. dark 2026, Light+, Dracula, One Dark Pro, Solarized). Demonstrates
  `createThemeExtension` / CSS variable theming actually tracks the host theme.
- **Prep:** capture the same dashboard view (same workflow, same panel) under ~4–5 themes.
- **Use:** landing "Harness grid" section or a new "Looks like your editor, not a plugin" section; also
  useful in `docs/guide/index.md` or `docs/guide/installation.md` to reassure users it isn't a
  separately-styled webview.
- **Dimensions:** category B — see "Target dimensions" above.

### 3. Side-by-side: desktop vs. mobile

- **What:** Desktop VS Code webview panel next to the hosted dashboard open in a phone browser
  (`WorkspaceViewerModal` / main dashboard responsive layout), same workflow on both.
- **Prep:** requires the hosted dev server running (`.ctrlyoke/dev/server-url.txt` per
  `.github/copilot-instructions.md` debugging section) and a real or simulated mobile viewport.
- **Use:** landing "Pro callout" section (`Code from anywhere`) — currently text/checklist only, no
  imagery at all; also `docs/pro/index.md`.
- **Dimensions:** category C — see "Target dimensions" above.
- **Status:** the motion version exists — `images/screenshots/ctrlyoke-take-control-1080p.mp4` (see
  #7), already on the landing page. A still composite is only needed for docs or other places a video
  doesn't fit; a frame from that clip may do.

### 4. `StatsUsageSection.tsx` — usage/stats page

- **What:** full render of `src/ui/webview-react/components/settings/stats/StatsUsageSection.tsx`:
  usage-collection toggles, quota tiles (`StatTileGrid`), harness-share bar (`HarnessShareBar`), and
  the per-harness `UsageCard` list.
- **Prep:** needs seeded usage history across several/all 6 harnesses so the harness-share bar, tiles,
  and per-harness cards aren't blank — either run real workflows across harnesses in the demo project
  beforehand, or seed `WorkspaceStatsSnapshot`/`snapshotsByHarness` test-fixture-style data into a demo
  workspace's persisted usage history.
- **Use:** new landing feature card/section (stats aren't mentioned on the landing page at all today);
  `docs/reference/settings.md` or a new docs page on usage tracking.
- **Status — done 2026-10-11** from the demo project's real usage history (no seeding needed):
  `stats-usage-collection-850x603`, `stats-usage-workspace-850x785` (tiles plus harness share)
  and `stats-usage-harness-cards-850x659` (Copilot and Claude cards), slotted into
  `docs/guide/usage-and-stats.md`. The Codex card was left out because it showed a
  `codex-app-server-probe-failed` "Last safe error". Landing use is still open.

### 5. `StatusLineSection.tsx` — statusline tracking page

- **What:** full render of `src/ui/webview-react/components/settings/StatusLineSection.tsx`: the
  shared/per-harness format toggle, `StatusLineFormatEditor`, and the per-harness
  `StatusLineTrackingControls` rows for Claude, Antigravity, Copilot, and Qwen.
- **Prep:** set a non-default, interesting status line format in the editor before capturing so the
  preview isn't the bland default string.
- **Use:** same landing section as #4, or its own callout; `docs/reference/settings.md`.
- **Status — done 2026-10-11** as `status-line-tab-850x1216.png` (the shared format editor with
  seven fields and colors, plus the Claude Code section with its live preview), in
  `docs/guide/usage-and-stats.md#status-line`.

### 6. GIF: multi-step, multi-harness workflow run with output minimap

- **What:** A workflow with several steps, at least two different harnesses across steps, running live
  — output pane streaming, minimap visible and being used to jump around output.
- **Prep:** author a demo workflow (`.ctrlyoke.yaml`) with ~4–6 steps mixing harnesses, long enough
  output per step that the minimap is visually meaningful. This is the plan's single most
  production-heavy asset — script the exact steps/prompts in advance so the capture is a clean single
  take.
- **Use:** landing hero (replace/accompany the static YAML snippet) or a new "watch it work" section;
  `docs/workflows/index.md` and `docs/guide/your-first-workflow.md`.
- **Dimensions:** category D — see "Target dimensions" above.
- **Status — done:** captured as `hero-gif-1350x900.gif` (`6cb508eca`…`0a3be9795`); re-encoded
  2026-10-11 to `hero-av1-1350x900.mp4` (720 KB) plus an H.264 fallback
  `hero-h264-1350x900.mp4` (1.7 MB), and the GIF removed. Used as the landing hero and on
  `docs/guide/index.md`; not yet in `README.md` (the Marketplace needs a GIF or image there).
  **Retaken 2026-10-18 by script** (`npm run media -- hero`, MEDIA_CAPTURE_AUTOMATION_PLAN.md
  phase 3): the 2026-09-08 run replayed into the current UI, cut to 31 s, ending on two output
  minimap jumps. Now `hero-av1-2700x1800.mp4` (2×), `hero-h264-1350x900.mp4` (1× fallback) and
  `hero-poster-2700x1800.webp`, plus `readme-demo-900x600.gif` (the opening 10 s, same recipe
  as below). Retaken again 2026-10-19 with every diff expanded, Codex's encrypted reasoning rows
  shown as concise summaries and Antigravity's "stream was interrupted" rows removed (edits to
  the fixture, see its `fixtures.json` entry), the readable name "Notes Tagging and Search API",
  and colours fixed for browsers (limited-range BT.709).
  **Reworked 2026-12-15** into a conversation, a card and then the workflow (49 s), retaken on
  Windows and written to `images/screenshots/`; see "Retake pass for the December UI" above.

### 7. Built-in mobile editor section, plus the QR-scan/PWA-install walkthrough (iOS & Android)

- **What:** three related pieces, all captured on a real device, never an emulator (see Prep):
  - **The editor GIF:** the _prompt_ editor (`CodeMirrorEditor.tsx`), not the workspace viewer's file
    editor — that one is #10's edit-and-commit clip, captured in the same phone session. Editing a
    prompt on a phone-width viewport — on-screen keyboard, touch-friendly
    completions, the visual-viewport-aware tooltip repositioning (`CodeMirrorEditor.tsx`'s
    `keyboardTooltipSpace`/`repositionTooltips` handling exists specifically for this). iPhone is fine
    for this one; it's not platform-specific.
  - **The iOS install walkthrough — annotated stills plus two short clips, not one long recording.**
    The flow is: scan the QR code from `ServerSection.tsx` with the phone camera → the ctrlyoke URL
    opens in mobile Safari → install and trust the certificate → "Add to Home Screen" install the PWA
    → open the installed app and see/take control of the workflow that's actually running on the PC.
    Most of that is clicking through Apple's certificate and trust menus, which works better as numbered
    steps with one still per screen than as a video the reader has to pause and scrub:
    - **Stills** for each certificate/trust/install screen. iOS splits trust across two places —
      Settings → General → VPN & Device Management (install the profile), then Settings → General →
      About → Certificate Trust Settings (enable full trust). The second is the step people miss, so it
      gets its own still. Mark up every still with a box or arrow on the exact item to tap, and write
      the menu path as text in the step too (searchable, screen-reader friendly, survives iOS moving
      things).
    - **Short clips (a few seconds each)** only where motion is the point: the QR scan → camera →
      Safari hand-off, and the take-control payoff (also the landing-page candidate).
    - Check every still and clip for personal details before publishing: device name, phone
      identifiers on Settings → General → About (serial, IMEI, EID, ICCID, Wi-Fi/Bluetooth addresses),
      account rows, and notifications. The private LAN IP is fine, and a URL/QR token is fine once the
      token has been regenerated after recording.
    - **Status — certificate/trust/install stills: done.** Edited in Resolve with a transparent iPhone
      frame overlay (screen recording masked to rounded corners in Fusion), exported as a PNG sequence
      with alpha, then:
      - `images/screenshots/ios-pwa-setup-01-…-17-*-750x1532.png` — 17 numbered stills from "Download
        certificate" in ctrlyoke through the home-screen icon. Transparent outside the phone, so they
        sit on light and dark docs themes. Shown at ~375 CSS px wide (set `width="375"` when slotting;
        VitePress doesn't resize). Annotation (box/arrow on the item to tap) is still to do.
      - `images/screenshots/ios-pwa-setup-390x796.webp` — the whole 59s walkthrough as an animated WebP
        with alpha (15 fps, 3.2 MB; over the 2 MB budget, acceptable as an optional overview beside the
        stills, or split per phase if it needs to shrink).
      - The full-resolution PNG sequence stays outside the repo as the source master.
    - **Status — QR scan + take-control clip: done**, as
      `images/screenshots/ctrlyoke-take-control-1080p.mp4` (1920x1016, 36s, already used on the
      landing page): desktop VS Code and the phone side by side, scanning the QR code with the camera,
      then driving the running workflow from the phone. As a desktop-plus-phone composite it also
      covers much of #3 in motion form.
  - **The Android install recording:** the same flow's Chrome equivalent — scan the QR code → the URL
    opens in Chrome → proceed past the certificate warning → Settings → Download certificate (saved
    to Downloads as `ctrlyoke.crt`) → install it from Android Settings → Security & privacy → More
    security settings → (Samsung) Credential storage → Install from device storage → CA certificate,
    or (Pixel/stock) Encryption & credentials → Install a certificate → CA certificate → Install
    anyway → pick the file (since Android 11, tapping the downloaded file does not install a CA
    cert) → optionally show it under User certificates → **fully quit Chrome** (swipe every window
    away in Recent apps; on a real Samsung tablet, reopening a tab wasn't enough and the warning
    persisted) → reopen Chrome, warning gone → ⋮ → "Install and create shortcut" → **Install**
    (not "Create shortcut", which only opens a Chrome tab and was the only option that worked
    before the cert was trusted; older Chrome says "Install app" / "Add to home screen") → open the
    installed app from the home screen/app drawer and see/take control of the same running
    workflow. Unlike iOS, this one may stay mostly video: the settings path and install menu vary
    by device and Chrome version, so a short clip plus "it may look like X or Y" text can beat
    stills of a single variant.
    - **Status — done, as stills plus an overview animation like iOS** (recorded on a Samsung
      tablet; the page text covers the Pixel/stock path):
      `images/screenshots/android-pwa-setup-01-…-15-*-750x1202.png` (15 stills, transparent outside
      the device frame) and `android-pwa-setup-390x626.webp` (57s, 15 fps, 1.6 MB). The recording
      starts in ctrlyoke's Server settings, so the QR scan and certificate-warning steps are text
      only.
  - **The desktop setup recording — done, scripted (2026-12-16):** the shared first part of the
    guide, Server settings → bind to `0.0.0.0` → Enable HTTPS → generate the self-signed
    certificate → Restart server → QR code. It is now the `server-setup` capture (see "Scripting
    the hand-taken shots", group 12): `desktop-server-setup-av1-1300x1000.mp4` (18 s, plus H.264 and
    poster) and five 2× crops (`desktop-server-setup-01-…-05-*-1300x*.png`), all with demo
    addresses. The order matters: a certificate generated before switching to All interfaces covers
    only localhost, and the cert summary line shows it.

  The iOS and Android install walkthroughs together are the release-blocking PWA-setup tutorial's
  centerpiece asset — the hard requirement is documented Android + iOS install instructions in
  `docs/pro/`, and these recordings are the visual walkthrough that instructions alone don't convey
  well. **Status — instructions: done** as `docs/pro/mobile-setup.md` (`b32f403fd`; ticked in
  `RELEASE_CHECKLIST.md` Phase 6): shared desktop and
  open-the-link steps, then separate iPhone/iPad and Android sections with each step's stills in a
  row (`.device-shots`, `docs/.vitepress/theme/custom.css`; click opens full size) and the overview
  animation in a collapsed `<details>`. Stills are unannotated; the text names the item to tap.

- **Prep:** real devices, not emulators — install-prompt UI, camera-to-browser hand-off, and app-drawer/
  home-screen placement after install are all real-device/real-browser-version behavior that doesn't
  emulate meaningfully.
  - **iPhone:** the QR scan, camera hand-off into Safari, "Add to Home Screen" dialog, and (if HTTPS is
    on) the cert-trust prompt.
  - **Android phone with Chrome:** whichever install-prompt variant that device/Chrome version actually
    shows — don't stage a different one than what a real user would see.
  - Use the same demo workflow/server session for the iOS and Android recordings so the two cut
    together cleanly as one "works everywhere" clip if that's useful later.
  - Capture the editor GIF with the on-screen keyboard actually open, since that's the scenario the
    code specifically handles.
- **Use:** the editor GIF pairs with #3 (the desktop/mobile composite) as a new landing "mobile"
  section. The iOS and Android install recordings are primarily documentation —
  `docs/pro/mobile-setup.md`'s iOS and Android sections respectively — and a trimmed clip of either is
  a strong Pro-callout candidate on landing too.
- **Editing pipeline (as used for the iOS set):** iPhone recordings are HEVC and variable frame rate;
  free Resolve on Windows can't decode HEVC (audio-only on the timeline), so first convert to H.264
  constant 30 fps with ffmpeg. Edit in DaVinci Resolve (free) with a custom timeline resolution fitted
  to the phone frame. MP4 can't carry transparency and Resolve has no GIF/WebP export, so render a PNG
  sequence with Export Alpha, then use ffmpeg for animated WebP (alpha, all current browsers) and for
  the stills. Avoid GIF for anything with rounded transparent corners (1-bit alpha, jagged edges).

### 8. YAML snippets for template marketing

- **What:** One or two more code-block screenshots (styled like the existing hero snippet in
  `index.astro`) specifically showing `_templateMeta` — variable declarations with `type`, `default`,
  `description`, `select`/`file` types — pulled from real examples in `docs/workflows/templates.md`
  (the Full Feature example at lines 24–45, or the `select`/`directory` example at lines 61–71).
- **Prep:** none beyond picking/trimming the example; this is a styled code block, not a screenshot of
  the running app (template variable _editing_ isn't a polished dashboard experience yet — see #9).
- **Use:** new landing "Templates" section; `docs/workflows/templates.md` itself currently has no
  visual treatment of its own code blocks beyond plain markdown.
- **Dimensions:** category F — see "Target dimensions" above.
- **Status — dropped.** Captured 2026-10-14 as `template-yaml-snippet-1792x1594.png`, never
  slotted, and deleted 2026-12-16 because nothing used it.

### 9. GIF: prompt editor context-expansion, all trigger types

- **What:** One GIF (or a short series) typing each `CodeMirrorEditorMode`/`CompletionTrigger` in turn
  inside `CodeMirrorEditor.tsx` — `@` file/symbol refs, `#` symbol refs, `~` git-change refs, `$`
  prior-step/condition-output refs, `!` secret refs, and `/` slash commands — showing the completion
  dropdown, then the resulting atomic reference chip if `atomicContextReferences` is on.
- **Prep:** enable `atomicContextReferences` in settings so chips render (more visually distinctive
  than plain text refs); prepare a demo project with real files/symbols/git changes/secrets so every
  trigger has real completions to show, not an empty dropdown.
- **Use:** landing "Point at the context you mean" feature card (`📎`, currently icon-only); a new
  `docs/workflows/context-files.md` visual walkthrough.
- **Capture script:** `demo-app/.ctrlyoke/workflows/prompt-editor-demo.ctrlyoke.yaml`. Desktop take:
  open on an "Add Selection to ctrlyoke" beat in the hosted dashboard's workspace viewer (its editor
  context menu has the same action as VS Code's, and unlike VS Code it can be scripted), then zoom
  in on the prompt editor and type the rest. Automated as phase 4 of
  `MEDIA_CAPTURE_AUTOMATION_PLAN.md`; the file's header still says VS Code and `/sk`. It covers `#selection`, `#sym`, `@` file and directory, `$previous`, a `~` commit, `!` secret
  and `/skill:`. The prep and the exact text are in the file's header comment.
- **Status — captured 2026-10-19** by `npm run media -- prompt-editor`:
  `prompt-editor-av1-1920x1280.mp4`, `prompt-editor-h264-960x640.mp4` and
  `prompt-editor-poster-1920x1280.webp` (31 s, under 1 MB). Video rather than GIF, like the hero.
  Slotted on landing 2026-10-19 as its own "Point at the context you mean" section (below #14,
  retitled "A prompt language for your whole project" on 2026-10-20),
  with a six-chip reference legend linking to `docs/workflows/context-files.md`; it replaced the
  `📎` and `✎` feature cards. Docs use is still open.

### 10. Built-in code editor (`WorkspaceViewerModal`)

- **What:** the three panes — `WorkspaceExplorerPane`, `WorkspaceSourceControlPane`,
  `WorkspaceSearchPane` — via `WorkspaceViewerModal.tsx`'s tab switcher. Within Source Control, include
  a shot with a changed file actually selected so `WorkspaceDiffPane` is showing a real diff, not just
  the unselected file list.
- **Prep:** demo project with uncommitted changes staged/unstaged, with one file selected to populate
  the diff pane; a search query with real results (for the Search pane).
- **Use:** landing needs a section entirely — the built-in editor isn't mentioned on the landing page
  at all today; `docs/guide/concepts.md` or a new page. The iPhone set doubles as evidence in the
  PWA-setup docs (`docs/pro/`, see #7) that the mobile experience is a real IDE, not just a viewer.
- **Dimensions:** two sets, both needed — category G (wide desktop browser) for the landing/general-docs
  use, and category H (real iPhone, mobile Safari or the installed PWA) for the PWA-setup docs and the
  mobile section. Neither is a VS Code sidebar capture — see "Window size" in Capture setup.
- **Status:** wide desktop stills done and slotted (2026-10-11) into `docs/guide/workspace-viewer.md`
  and `docs/guide/source-control.md`: `workspace-viewer-explorer-references`, `-editor-menu`,
  `-search`, `-source-control` and `-commit-diff`, all retaken as scripted 2× stills on
  2026-12-16 (retake pass, group 6). Still to capture: the iPhone set.
- **Scripted 2026-10-19** as `npm run media -- workspace-viewer`, for landing:
  `workspace-viewer-references-2560x1600.png` (notesStore.ts with the language server's
  References panel for `normalizeTag`) and `workspace-viewer-commit-2560x1600.png` (the hero
  run's five changed files staged, notes.ts's diff, hero-end's commit message). demo-app sits at
  `hero-start` with `hero-end`'s files as uncommitted edits, on `main` with no upstream and its
  tags parked (see `media/README.md`). The Search pane was left out: its header shows the
  capture clone's absolute path and the results are sparse. The 1× docs stills above can be
  retaken from the same stage when they need replacing.
- **Plus a phone clip: edit a file and commit it** (~10–15s, category H motion, animated WebP with
  alpha like #7's). The motion version of the iPhone set, and a stronger "real IDE on your phone"
  demo than any still: Explorer → open a file and change a line (`WorkspaceFileEditor`) → save →
  Source Control → tap the file (on mobile the diff opens full-screen with a Back button) → Back →
  **+** to stage → type a commit message → commit → the new commit appears in the history graph.
  - Commit in the `demo-app` project, never the ctrlyoke repo — the commit is real. Keep the message
    clean; it's on screen.
  - Make the edit small and legible at phone size (a typo in a string, a changed constant).
  - Skip pushing: it would expose the remote, and the commit already makes the point.
  - Optional touch: if the file contains an `@file` reference, tapping it jumps to that file.
  - Record it in the same phone session as #7's prompt-editor GIF and cut both clips from that one
    recording.

### 11. Undo changes dialog

- **What:** `src/ui/webview-react/components/output/UndoChangesDialog.tsx` (surfaced via
  `useOutputUndoActions.ts` / `OutputUndoDialogs.tsx`), mid-confirmation on a real multi-file diff.
- **Prep:** a completed step that actually touched multiple files, so the dialog shows a non-trivial
  file list rather than one line.
- **Use:** landing "One reversible view of every result" feature card (`⬛`, icon-only today);
  `docs/workflows/index.md` or wherever undo/history is documented.
- **Status:** done 2026-10-11 as `file-changes-workflow-1600x1000.png` and
  `file-changes-output-undo-1000x510.png` on `docs/guide/file-changes.md` (the older
  `undo-changes-dialog` capture showed a since-renamed title and was removed).
- **Scripted 2026-10-29** as `npm run media -- file-changes`, for landing ("Every result, with
  undo"): `file-changes-output-undo-2560x1600.png` (Antigravity's review edit to notesStore.ts,
  diff open, with its Undo) and `file-changes-workflow-2560x1600.png` (the dialog with notes.ts
  and notesStore.ts ticked and notes.ts's diff open). It replays the hero run at speed 0 with
  its snapshots, so every edit has its original content; the 1× docs stills came from a live
  run that didn't and read "Cannot undo… original content unavailable". The dialog still shows
  absolute directories (`c:/dev/ctrlyoke/media/.work/demo-app/src/…`), because harnesses
  record absolute paths and the dialog prints whatever the event holds. The same shot retook
  the docs stills: `file-changes-output-pane-1596x1148.png` (the output pane alone, which the
  prose column can show legibly) and the landing dialog still; the 1× originals are deleted.

### 12. `WorkflowPropertiesPanel` — all six drawer tabs, plus key settings pages

- **What:** one screenshot per `DRAWER_TABS` entry in `WorkflowPropertiesPanel.tsx`: **Harness**,
  **Context**, **Validation**, **MCP**, **Hooks**, **Permissions** (`drawerPages.ts`). Plus the
  settings-modal pages already covered by #4/#5 count toward "key settings pages," so this item is the
  remaining ones worth a docs shot — General/harness defaults, and whichever others read well once
  populated with non-default values.
- **Prep:** populate each tab with realistic non-empty values before capturing (e.g. Permissions with
  actual allow/deny tool lists, MCP with a real server entry, Hooks with a configured hook) — an empty
  tab teaches nothing.
- **Use:** primarily `docs/` — one screenshot per relevant doc page (workflow properties, permissions,
  MCP servers, hooks) rather than landing, though the Harness tab (harness/model picker) is a
  reasonable landing candidate paired with #1.
- **Crop — decided: panel only.** No surrounding dashboard; at docs width a half-dashboard crop
  shrinks the form text to unreadable. Where the panel lives is shown once by #13a, which leads the
  docs page.
- **Status:** scripted 2026-10-18: `npm run media -- properties-tabs` retakes all ten
  `images/screenshots/*-tab-*-800x1600.png` (a 400 CSS px wide panel at 2×) from the workflows in
  `media/fixtures/workflows/`. They are slotted into `docs/workflows/properties-panel.md`,
  `permissions.md` and `mcp-servers.md` with `{.panel-shot}` so they display at 400 px. 800 px is
  still a little under category A's 880 px floor, but it is the panel's real 2× width. Open
  follow-up: add #13a to the top of the page once captured.

### 13. VS Code "Getting Started with ctrlyoke" walkthrough — one media asset per step

**Status (2026-10-16):** captured, compressed and wired. All six steps use `image` media in
`package.json`, `walkthroughs/getting-started/` is deleted, and `.vscodeignore` allowlists
`images/screenshots/walkthrough-*`. The packaged VSIX was checked: it lists the 21 walkthrough files
(20 stills and the GIF, 2.75 MB in total) and no `walkthroughs/` folder. Deviations from the plan
below: `verifyHarness` ships as `walkthrough-verify-harness-<theme>-2400x1380.png` (two panel-only
crops side by side, so the window chrome isn't duplicated down the middle); stills were compressed
with ffmpeg's `palettegen`/`paletteuse` (`dither=none`, 256 colours), because no pngquant package
exists for winget, scoop or choco, and the result matched the original at 100%; `runWorkflow` shows
step-to-step progress, not an end condition, because Simple Feature has none. Still open: D9's
walkthrough-page capture (see "Wiring" step 7). The missing-harness docs still is scripted
(`npm run media -- onboarding`, `harness-preflight-missing-800x1600.png`, 2026-12-16).
**2026-10-18:**
`verifyHarness` is scripted (`npm run media -- walkthrough-verify-harness`, all four themes,
palette-compressed). It now shows a fresh install's defaults, so the picker has Antigravity CLI
auto-detected rather than Claude Code. The other walkthrough stills frame VS Code itself, so the
rest of this section stays as the manual capture runbook for them.
**2026-12-16:** `openPanel` and `createWorkflow` are scripted too (`npm run media --
walkthrough-open-panel walkthrough-create-workflow`), driving the VS Code window over CDP
(`media/lib/workbench.ts`). `openPanel` replays the hero run (six steps, six harnesses) in the
ctrlyoke view moved to its own activity-bar entry and widened to the wide layout; `createWorkflow`
fills Simple Feature for a PATCH route on demo-app. **2026-12-16 (later):** the rest is scripted:
`npm run media -- walkthrough-get-help walkthrough-install-cli walkthrough-run-workflow`. The GIF
now replays the hero, so it shows step 2's end condition passing. Every still ships at 1.5×
(`1800x1125`, `1800x1035`) to fit the budget below; the walkthrough is fully scripted, and the
rest of this section is history.

The walkthrough (`package.json` → `contributes.walkthroughs`, id `ctrlyoke.gettingStarted`) has six
steps: `openPanel`, `verifyHarness`, `createWorkflow`, `runWorkflow`, `installCli`, `getHelp`, each
with `image` media. The rest of this section is kept as the runbook for retaking the stills that
frame VS Code itself; "Wiring" steps 1-6 are done.

#### Decisions

- **Image media, four themes.** Each step switches to `image` media with its own `dark`, `light`,
  `hc` and `hcLight` file plus `altText`. VS Code picks the variant from the active theme, so a
  high-contrast user sees a high-contrast screenshot; the dashboard's high-contrast support is
  deliberate work worth showing. **An object-form `image` must list all four keys anyway:** omit
  `hc` and VS Code throws `Cannot read properties of undefined (reading 'startsWith')` while
  registering the walkthrough and silently drops the whole walkthrough (seen 2026-10-15).
  Markdown media can embed an image but has no per-theme variant, so it's out.
- **The step text moves into `description`.** With image media the description is the only text
  VS Code shows, beside the step title. A link alone on its own line renders as a button. The
  final text is in "Step descriptions" below. Step 1 no longer describes where things sit ("steps on
  the left…"): the side bar layout is narrow and the docs explain both layouts
  (`docs/guide/dashboard.md#layout`).
- **Themes: all four, for every still.** `Dark 2026`, `Light 2026`, `Dark High Contrast` and
  `Light High Contrast` (all built into VS Code). Same window, same state, four captures: set up a
  shot once, then switch the theme and recapture without touching anything else. The GIF (13d)
  ships dark-only, with all four keys pointing at it.
- **Size: 2400×1500 (16:10) at 200% scaling on the 4K laptop**, i.e. 1200×750 of VS Code UI. The
  2560×1440 desktop can't do it: 1500 physical px don't fit on a 1440-tall screen. The GIF is the
  exception, at ~1x (see 13d).
- **Compression: pngquant** (a lossy palette quantizer, CLI). UI screenshots usually lose 60–70% with
  no visible change. It runs on the dev machine after capture, not on the laptop (see "Wiring").
- **Budget:** the walkthrough downloads with every install. Keep all walkthrough media together
  (20 stills plus the GIF) under ~3 MB after pngquant. High-contrast captures are mostly flat
  colour and compress far better than the others. If the total is over, first lower pngquant's
  quality floor, then scale every still to 1.5x (1800×1125, from the 2x captures). Don't drop a
  theme without asking Nathan. **Done 2026-12-16:** the stills ship at 1.5×, 3.05 MB in all.
- **Naming:** `walkthrough-<step>-<theme>-<w>x<h>.<ext>` in `images/screenshots/`, with `<theme>`
  one of `dark`, `light`, `hc`, `hclight`, e.g. `walkthrough-open-panel-hc-2400x1500.png`.

**Where the logo shows.** The walkthrough `icon` (`images/ctrlyoke-icon-color.png`) only renders on
the Welcome page's walkthrough list card. The walkthrough detail page has no icon slot (VS Code
behavior; no manifest property changes it). The way to get branding onto the detail page is 13a:
include the ctrlyoke activity-bar icon in the frame.

#### Laptop setup (once)

1. Pull the repo, `npm ci`, `npm run compile`.
2. Install and sign in to at least two harness CLIs (Claude Code plus one more), so 13b's right half
   has detected harnesses and 13d/13e can run real steps. Prefer a fast, cheap model for the runs.
3. Windows display scaling **200%**, set **before** launching the dev host. Some Electron windows
   don't fully re-render after a mid-session DPI change.
4. In ShareX: PNG output, cursor capture off, and Task settings → Capture → Region capture →
   **fixed region size 2400×1500** (switch it to 1200×1500 for 13b's halves).
5. Dev host modes (`scripts/dev-host.mjs`; each start runs `npm run compile` first):
   - `npm run dev:host:start:onboarding`: a fresh, empty workspace in `.vscode-dev-tempdir/workspace`,
     wiped on every start. Use it for everything below unless a step says otherwise.
   - `npm run dev:host:start:no-harnesses`: the same, with every harness CLI hidden from `PATH`.
     Only for 13b's left half.
   - `npm run dev:host:stop` between modes.
6. In the dev host, set the theme with Ctrl+K Ctrl+T: `Dark 2026`, `Light 2026`,
   `Dark High Contrast`, `Light High Contrast`. Capture all four themes for a shot before moving to
   the next shot, so the state is identical across them. Keep the mouse out of the frame: in the
   high-contrast themes a hover draws a dashed outline. Clear the frame of anything that isn't the
   point of the shot: close other editor tabs, notifications and unrelated side bars.

#### Capture order

The onboarding workspace starts empty, so capture in an order where each shot sets up the next:
13c creates the workflow, 13d runs it, 13a shows it after a step, 13e asks the support agent about
it. 13b and `installCli` are independent.

#### Shots

| Step (`id`)          | File(s)                                                                                       | In the frame                                                                                                                                                                                                                                                                                                 | How                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13c `createWorkflow` | `walkthrough-create-workflow-{dark,light,hc,hclight}-2400x1500.png`                           | The New Workflow from Template dialog over the dashboard with a template selected and its variables filled in with realistic values. One frame; no inset.                                                                                                                                                    | Onboarding host, initialize the workspace, run **New Workflow from Template**. Pick a short built-in template so 13d's run is quick. Fill the variables, capture, then create it.                                                                                                                                                                                                                                                             |
| 13d `runWorkflow`    | `walkthrough-run-workflow-dark-1200x750.gif` (dark only)                                      | A loop of at most ~8 s: Run clicked → output streams → the step completes, its end condition passes, and the next step starts.                                                                                                                                                                               | Record the same 2400×1500 region as an MP4 with ShareX (Screen recording), with a fast model. Trim and convert on the dev machine: use the GIF recipe under "GIF encoding" below with `-ss <start> -t 8` and `scale=1200:-1`. Target under 1 MB; scale down before cutting colours. Hand over the MP4; the agent can do the conversion.                                                                                                       |
| 13a `openPanel`      | `walkthrough-open-panel-{dark,light,hc,hclight}-2400x1500.png`                                | The dashboard in the **wide** layout (drag the ctrlyoke tab to the bottom panel, or the secondary side bar made wide) with the 13c workflow loaded after 13d: step list, real output, prompt editor. Include the ctrlyoke icon in the activity bar at the frame's left edge so the logo appears on the page. | Straight after 13d, with output on screen.                                                                                                                                                                                                                                                                                                                                                                                                    |
| 13e `getHelp`        | `walkthrough-get-help-{dark,light,hc,hclight}-2400x1500.png`                                  | The Agent picker open with `ctrlyoke-tech-support` highlighted, and the first few lines of its answer to a real question (e.g. "why did my end condition fail?") in the output.                                                                                                                              | Ask the question once so the answer is real, then reopen the picker over the answer and capture.                                                                                                                                                                                                                                                                                                                                              |
| 13b `verifyHarness`  | `walkthrough-verify-harness-{dark,light,hc,hclight}-2400x1500.png`, from two 1200×1500 halves | Left half: the **No CLI coding agent is available** panel listing all six install commands with their copy buttons. Right half: the footer harness picker (or the Harness tab's dropdown) open, with detected harnesses marked available.                                                                    | Left: `npm run dev:host:start:no-harnesses`, initialize, capture the side panel at the 1200×1500 fixed region. Right: `npm run dev:host:start:onboarding`, initialize, open the picker, capture at 1200×1500. Do both halves in each of the four themes; each theme gets its own combined image. Combine with ShareX → Tools → Image combiner (horizontal), or leave both halves for the agent (`magick left.png right.png +append out.png`). |
| `installCli`         | `walkthrough-install-cli-{dark,light,hc,hclight}-2400x1500.png`                               | VS Code's integrated terminal running `ctrlyoke --version` and `ctrlyoke --help`, showing the CLI works there with no setup.                                                                                                                                                                                 | Any dev host. Make the terminal panel tall enough that the frame is mostly terminal.                                                                                                                                                                                                                                                                                                                                                          |

Before capturing, check each frame for anything personal: usernames in paths (use the onboarding
workspace, whose path is inside the repo), account names in status-bar items, and notifications.

**Hand-off:** put the raw captures in `images/screenshots/` with their final names (the MP4 for 13d
can go anywhere outside the repo; mention its path), commit and push from the laptop, or copy them
across. Don't compress them on the laptop.

#### GIF encoding

The recipe behind `readme-demo-900x600.gif` (2026-10-15), for any UI GIF made from a screen
recording:

```sh
ffmpeg -t 10 -i in.mp4 -vf "fps=6,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" raw.gif
npx -y gifsicle@7.0.1 -O3 --lossy=20 -o out.gif raw.gif
```

- **128 colours, not 64.** At 64 the palette has no room for accent colours (code highlights,
  harness icons, status badges) and they all go grey, which reads as "washed out".
- **No dithering** for flat UI: dithering adds noise to text and costs bytes.
- **gifsicle `--lossy=20` roughly halves the file** with no visible change; it is what makes 128
  colours affordable. Frame rate barely affects size, because only changed regions are stored.
- **Scale down as little as the budget allows.** Shrinking thin light text blurs it into a dark
  background and makes it look grey.

#### Wiring (dev machine, after capture)

1. **Compress** every walkthrough PNG with pngquant (install it with `scoop install pngquant`,
   `choco install pngquant`, or the Windows binary from pngquant.org):
   `pngquant --quality=65-90 --speed 1 --strip --skip-if-larger --force --ext .png images/screenshots/walkthrough-*.png`.
   Look at each result at 100% for banding in gradients or dithering in text before keeping it,
   and report the total size.
2. **Manifest:** in `package.json`, give each step `image` media (`dark`, `light`, `hc` = the `-hc-`
   file, `hcLight` = the `-hclight-` file, plus `altText`) and the description below. For 13d,
   point all four at the dark GIF. VS Code's own `package.json` schema flags a missing variant, so check the
   Problems panel for the file is clean before launching.
3. **`.vscodeignore`:** add `!images/screenshots/walkthrough-*`. It is an allowlist, so without
   this the dev host works but the published VSIX shows broken images. Remove
   `!walkthroughs/**` once the markdown files are gone.
4. **Delete `walkthroughs/getting-started/*.md`** once nothing references them.
   `scripts/check-docs-content.mjs` scans that folder; an empty or missing folder is fine.
5. **Completion events.** `verifyHarness` never ticks itself today. Add a context key
   (single-sourced as a constant in `src/types/DashboardConstants.ts`, e.g.
   `ctrlyoke.harnessDetected`) that the extension sets with `setContext` whenever harness detection
   finds at least one available harness. Set it wherever the extension already publishes harness
   status to the dashboard, so the two can't disagree. Then add `onContext:ctrlyoke.harnessDetected`
   to the step. `getHelp` gets `onLink:https://ctrlyoke.dev/docs`. Also consider `featuredFor:
["**/*.ctrlyoke.{yaml,yml,json}", "**/*.prompt.md"]` on the walkthrough so the Welcome page
   promotes it in workspaces that already use ctrlyoke.
6. **Check the package**, not just the dev host: `npm run package`, then confirm the VSIX lists the
   walkthrough images and open the walkthrough from the installed VSIX.
7. **Then capture D9's walkthrough-page half** (D9 in `../implemented/DOCUMENTATION_GAPS_PLAN.md`;
   marker in `docs/guide/installation.md#walkthrough`). It shows the walkthrough with the new media.

#### Step descriptions

These replace the step descriptions and the markdown files. `\n` before a link puts it on its own
line, where it renders as a button. Descriptions support `code`, **bold** and links only.

| Step             | `description`                                                                                                                                                                                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openPanel`      | `ctrlyoke runs AI coding CLIs through multi-step workflows. Everything happens in one dashboard: your steps, live output, the prompt editor and workflow settings.\n[Open ctrlyoke Panel](command:ctrlyoke.openPanel)`                                                                                                            |
| `verifyHarness`  | `ctrlyoke doesn't bundle an AI CLI. It drives one you install and sign in to: Copilot CLI, Claude Code, Codex, OpenCode, Qwen Code or Antigravity. If none is found, the dashboard lists the install command for each, with a copy button.\n[Installation guide](https://ctrlyoke.dev/docs/guide/installation#install-a-harness)` |
| `createWorkflow` | `A template builds a multi-step workflow from a few variables you fill in.\n[New Workflow from Template](command:ctrlyoke.newWorkflow)`                                                                                                                                                                                           |
| `runWorkflow`    | `**Run** sends each step to your harness, checks its end condition, then moves on to the next step. Output, tool calls and diffs stream in live.\n[Run](command:ctrlyoke.run)`                                                                                                                                                    |
| `installCli`     | ``The `ctrlyoke` command already works in VS Code's terminals. For other shells and CI, install the matching version from npm (needs Node.js 22.12 or later).\n[Install CLI](command:ctrlyoke.installCli)``                                                                                                                       |
| `getHelp`        | `Pick the **ctrlyoke-tech-support** agent in the Agent picker and ask it anything about the dashboard, workflow files or harnesses.\n[Open the docs](https://ctrlyoke.dev/docs)`                                                                                                                                                  |

### 14. "Build visually or edit as YAML" — the same workflow in the dashboard and as a file

- **What:** replaces the hand-highlighted YAML block in `landing/src/pages/index.astro` ("Build
  visually. This is the file underneath.") with a side-by-side clip, and the heading with "Build
  visually or edit as YAML". The pitch is "edit workflows visually or in a text editor", not "here
  is what's underneath". Two captures of `demo-app/.ctrlyoke/workflows/bug-sweep.ctrlyoke.yaml`,
  shown side by side (same workflow, not live-synced): on the left the dashboard step list being
  built by dragging, including a step dragged into the parallel group, plus harness and model set
  in the properties panel; on the right the same file edited in the dashboard's workspace viewer
  (`WorkspaceFileEditor`) with ctrlyoke's YAML completions (harness values, `@` paths, `$step:`).
  The workflow is a parallel group of three bug hunts on three harnesses, then triage, then a fix
  for each bug. The workspace viewer replaces VS Code so the whole clip can be scripted.
- **Use:** that landing section, with the heading change landing in the same commit as the clip;
  `docs/workflows/yaml-format.md`.
- **Dimensions:** category D (motion). Automated as phase 5 of `MEDIA_CAPTURE_AUTOMATION_PLAN.md`.
- **Status — captured 2026-10-19** by `npm run media -- visual-or-yaml`:
  `visual-or-yaml-av1-2560x1600.mp4`, `visual-or-yaml-h264-1280x800.mp4` and
  `visual-or-yaml-poster-2560x1600.webp` (27 s, 1.4 MB). The panes play in turn. Slotted on
  landing 2026-10-19 under the heading "Build visually, or edit as YAML", replacing the YAML
  block and the `🧩` feature card. `docs/workflows/yaml-format.md` use is still open.

### 15. Run history: the workflow list, history search, and a reopened run

- **What:** the point that ctrlyoke keeps every session on every harness and lets you search,
  reopen, continue and rerun it. Three stills: the workflow list (`WorkflowSwitcher.tsx`'s
  dropdown) open over the hero run, with favorites and run counts; history search
  (`HistorySearchDrawer.tsx`) for "per IP" narrowed to responses, which lists how Claude Code,
  Qwen Code, OpenCode, Codex and Antigravity answered the same rate-limiting task; and the
  OpenCode run reopened from a result, with each match highlighted.
- **Prep:** demo-app's real run history, committed tokenized as `media/fixtures/history/`
  (`npm run media -- snapshot-history`; see `media/README.md`). The favorited script-only
  workflows in it were run repeatedly for their run counts. The `docs-*` workflows are left out
  of these shots by name, and the browser clock is fixed at 2026-10-15 so relative times hold.
- **Use:** landing "Every session, searchable" (tabbed), and `docs/guide/history.md` (the 2×
  search still since 2026-12-16).
- **Status — captured and slotted 2026-10-19** by `npm run media -- history`:
  `history-workflows-2560x1600.png`, `history-search-2560x1600.png`,
  `history-reopened-run-2560x1600.png`.

## Slotting summary

| Landing section (existing or new)                                  | Asset(s)                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------- |
| Hero                                                               | #6 (workflow-run GIF) replacing/joining the static YAML block |
| "Harness grid" / new "looks like your editor" section              | #2                                                            |
| Features grid — `⚡` One interface, six harnesses                  | #1                                                            |
| "A prompt language for your whole project" section (was `📎` card) | #9 (done)                                                     |
| "Build visually, or edit as YAML" (was the YAML block)             | #14 (done)                                                    |
| "Every result, with undo" (was the `⬛` card)                      | #11 (done)                                                    |
| New: Statistics/telemetry section                                  | #4, #5                                                        |
| "Your project, in any browser" (was the `🗂` card)                  | #10 (done)                                                    |
| "Every session, searchable" (was the `🔍` card)                    | #15 (done)                                                    |
| New: Templates section                                             | #8 (dropped 2026-12-16)                                       |
| New: Mobile section                                                | #3, #7                                                        |
| Pro callout (`Code from anywhere`)                                 | #3, #7 (non-Pro-UI parts only — see Non-goals)                |

| Docs page (existing or new)                                       | Asset(s)                |
| ----------------------------------------------------------------- | ----------------------- |
| `docs/workflows/context-files.md`                                 | #9                      |
| `docs/workflows/templates.md`                                     | #8 (dropped 2026-12-16) |
| `docs/workflows/index.md` / `your-first-workflow.md`              | #6, #11                 |
| `docs/reference/settings.md`                                      | #4, #5                  |
| `docs/pro/index.md`                                               | #3, #7                  |
| `docs/pro/mobile-setup.md` (new — Android + iOS PWA install)      | #7, #10                 |
| `docs/guide/concepts.md` or new editor page                       | #10                     |
| New/expanded workflow-properties + permissions + MCP + hooks docs | #12                     |

| VS Code surface                                  | Asset(s)                                |
| ------------------------------------------------ | --------------------------------------- |
| `ctrlyoke.gettingStarted` walkthrough, steps 1–6 | #13a–#13e (+ `installCli`, no shot yet) |

## Execution order (remaining work)

See "Remaining" in the status at the top. Suggested order: the docs slotting of existing assets
first (cheap, no capture), then #13a/D9, then #2 (scriptable: `media/lib/themes.ts` already
switches the capture host between the four built-in themes; Marketplace themes such as
Dracula would need installing into the capture profile), and the phone set (#7 GIF, #10 iPhone stills
and clip) last, in one phone session.
