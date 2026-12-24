# Editor Support: Cursor, Zed, JetBrains and Others

**Created:** 2026-12-22
**Status:** Backlog (researched; nothing built)
**Effort:** Phases 1–2 are Small. A JetBrains plugin is Large and gated on demand.
**Related:** [`BACKGROUND_WORKSPACE_HOST_PLAN.md`](BACKGROUND_WORKSPACE_HOST_PLAN.md) (the
per-project host every editor should attach to),
[`VISUAL_STUDIO_EXTENSION_PLAN.md`](VISUAL_STUDIO_EXTENSION_PLAN.md) (the native-shell design),
[`GROK_BUILD_HARNESS_PLAN.md`](GROK_BUILD_HARNESS_PLAN.md) (the former Cursor CLI as a harness).

> **2026-12-24:** Cursor is now Grok Build
> ([announced 2026-11-30](https://grok.com/news/cursor-is-now-grok-build)). The Cursor findings below
> have not been re-checked against the renamed app. Before starting Phase 1, confirm that it still
> installs from Open VSX, still reserves the secondary sidebar, and what name it reports to
> extensions. The public release of Phase 1 should ship with the Grok harness.

## Question

A developer who uses Zed said they would try ctrlyoke if it were a Zed extension. Is that worth
building, does ctrlyoke already work in Cursor, and which other editors deserve a plugin?

## Decision

1. **Cursor and VSCodium: support them now.** Both run VS Code extensions. The work is an Open
   VSX listing and a panel location that Cursor accepts.
2. **Zed: no extension.** Zed extensions cannot show custom UI. Document `ctrlyoke server` in a
   browser instead.
3. **JetBrains: the best next plugin, if users ask for it.** Build it after the background host.
4. **Visual Studio: stays in the backlog** behind JetBrains.
5. **Neovim and everything else:** the same documented browser workflow as Zed.

## Priorities

Usage is from the [2026 Stack Overflow survey](https://survey.stackoverflow.co/2026/technology/data)
(n = 13,193). Respondents could pick several editors, so the numbers overlap and cannot be added
up.

| Editor        | Usage                                                            | Can it show the dashboard? | Decision                       |
| ------------- | ---------------------------------------------------------------- | -------------------------- | ------------------------------ |
| VS Code       | 70.9%                                                            | Yes                        | Shipped                        |
| Visual Studio | 27.6%                                                            | Yes, WebView2              | Backlog; Windows-only, C#      |
| JetBrains     | IntelliJ 24.3%, PyCharm 13.5%, Rider 7.0%, WebStorm 6.7%, others | Yes, JCEF                  | Next plugin, if there's demand |
| Cursor        | 14.9%                                                            | Yes, runs our extension    | Phase 1                        |
| Neovim        | 14.7%                                                            | No (terminal UI)           | Browser workflow               |
| Zed           | 11.4%                                                            | No                         | Browser workflow               |
| VSCodium      | 7.7%                                                             | Yes, runs our extension    | Phase 1, through Open VSX      |
| Windsurf      | 3.2%                                                             | Probably (VS Code fork)    | Phase 1, if Open VSX covers it |

JetBrains ranks above Visual Studio, despite similar usage, because one plugin could cover most
of its IDEs on all three operating systems.

## Findings

Research was done 2026-12-22. Nothing here has been tested in Cursor, Zed or a JetBrains IDE.

### Cursor

- **Not in its marketplace.** Cursor installs extensions from [Open VSX](https://open-vsx.org/),
  and the Open VSX API returned 404 for `fuzzynova/ctrlyoke`. Users can install the VSIX by hand.
- **The panel would land in the wrong place.** `package.json` puts the ctrlyoke view container in
  `viewsContainers.secondarySidebar`. Cursor staff say that sidebar is reserved for Cursor's agent
  UI and extensions
  ["can't add their own view containers there"](https://forum.cursor.com/t/cursor-3-27-22-rejects-the-codex-ide-extension-secondary-sidebar-container-and-the-codex-ui-does-not-start/176467).
  Rejected views fall back to Explorer. Staff described
  [Claude Code's panel](https://forum.cursor.com/t/claude-code-extension-cant-run-agent-panel/175213)
  as still working there, at the bottom of Explorer. Cursor's own error message says to use
  `activitybar` or `panel` instead.
- **A VS Code version check does not detect this.** Codex chooses the secondary sidebar for any
  host reporting VS Code 1.106 or later. Cursor passes that check and still rejects it.
- **Our engine floor looks fine.** We need `^1.106.0`. A third-party project
  [saw 1.128.0](https://github.com/cluesmith/codev/issues/1608) in Cursor 3.19.7 and 3.22.12.
  Older Cursor builds reported 1.105 and would not qualify.

### Zed

Zed is an independent editor written in Rust, not a VS Code fork.

- **Extensions can add** [languages, debuggers, themes, icon themes, snippets and MCP
  servers](https://zed.dev/docs/extensions/developing-extensions). The docs describe no custom
  panel or webview.
- **No change is close.** The [webview request](https://github.com/zed-industries/zed/issues/21208)
  has been open since November 2024. In May 2026 a maintainer said of extension UI that it is
  ["not something we're likely to get to in the near future, but it's very much on our
  radar"](https://github.com/zed-industries/zed/discussions/53403).
- **ctrlyoke as an ACP agent: rejected.** Zed runs
  [custom agents](https://zed.dev/docs/ai/external-agents) over the Agent Client Protocol, and
  JetBrains supports it too. A chat thread cannot show the queue, embedded terminals or run
  history, which are the product. This is separate from the generic ACP _harness_ idea in
  `dev/research/HARNESS_SDK_AND_ACP_MODES.md`, where ctrlyoke drives other agents.
- **`ctrlyoke-mcp` in Zed: not useful today.** The server is pinned to one run. Without
  `CTRLYOKE_WORKING_FILE` its workflow tools refuse to run, so it cannot start workflows.

### JetBrains

- A plugin can put an [embedded Chromium browser (JCEF)](https://plugins.jetbrains.com/docs/intellij/embedded-browser-jcef.html)
  in a tool window, which fits the native-shell design below.
- **JCEF is not guaranteed.** `JBCefApp.isSupported()` can return false, so the plugin needs an
  "open in browser" fallback. The `com.intellij.modules.jcef` dependency needs 2025.3.1 or later.
- **Android Studio** support was
  [experimental](https://platform.jetbrains.com/t/experimental-jcef-web-browser-api-support-for-android-studio/4117)
  as of April 2026.
- **Remote development is the main risk.** One developer reports that
  [plugin code runs on the host but the browser runs on the client](https://platform.jetbrains.com/t/separating-what-runs-on-client-and-what-runs-on-host-when-running-in-remote-development-setup/2901).
  If so, a `127.0.0.1` URL points at the wrong machine unless the port is forwarded.

## Architecture for any new editor plugin

Every non-VS Code plugin is a **thin native shell around the web dashboard**, and every shell
attaches to the **one background host per project** from `BACKGROUND_WORKSPACE_HOST_PLAN.md`. No
plugin runs its own server or contains workflow logic. A shell has four jobs:

1. Find or start the project's host.
2. Show the host's dashboard URL in the IDE's embedded browser.
3. Apply the IDE's colors to its own view.
4. Handle editor actions, such as opening a file at a line, through the host's reverse RPC.

Two editors open on the same project then show the same runs, and closing either one stops
nothing. `VISUAL_STUDIO_EXTENSION_PLAN.md` holds the detailed design. Its "Requirements on the
background host" section lists what the host must offer, and a JetBrains plugin needs the same
things.

**So the background host comes first.** A plugin built before it would need its own server
lifecycle, which would then be thrown away.

## Phases

### Phase 1: Cursor and VSCodium (Small)

1. **Smoke-test the current VSIX in Cursor.** Record where the panel appears, and check
   activation, an interactive terminal step, opening files and diffs, and commit-message
   generation, which relies on the built-in `vscode.git` extension.
2. **Fix the panel location without moving it for VS Code users.** One approach to try: declare a
   second container in `activitybar` or `panel`, with its own view, and use `when` clauses so only
   one shows. Detect the host by what it supports, or by name if there is no better signal. Do not
   use the VS Code version.
   - `ctrlyoke.dashboard.focus` is hard-coded in `extension.ts`, `CtrlYokeWebviewProvider.ts` and
     `VsCodeDashboardHostActions.ts`. A second view ID means single-sourcing that command first.
   - Text that says "secondary side bar" needs to cover both cases: `StartupOverlay.tsx`,
     `README.md`, `docs/guide/dashboard.md`, `docs/guide/installation.md` and the tech-support
     agent template.
3. **Publish to Open VSX.** Claim the `fuzzynova` namespace, add an `OVSX_PAT` secret, and add an
   `ovsx publish` step to `release.yml` that uploads the same VSIX. A failure there must not block
   the npm step. Pin the `ovsx` version, because the job holds publish secrets.
4. **Update the docs and changelog.** Add Cursor and VSCodium to `docs/guide/installation.md`, and
   an **Added** entry to `CHANGELOG.md`.

### Phase 2: Document the browser workflow (Small)

Add a `docs/guide/` page, "Use ctrlyoke with other editors", covering Zed, Neovim, JetBrains and
Visual Studio:

- Run `npx ctrlyoke server --open` in the project and keep the browser beside the editor. Node
  22.12 or later and a supported harness CLI are required.
- For Zed, include a [task](https://zed.dev/docs/tasks) that can be bound to a key. Test it before
  publishing:

  ```json
  [{ "label": "ctrlyoke", "command": "npx ctrlyoke server --open" }]
  ```

- State the limits: file links open in the dashboard's own editor, and the theme does not follow
  the IDE.

### Phase 3: JetBrains plugin (Large, gated)

Start only when the demand gate below is met and the background host has shipped. Write a separate
plan first, beginning with a spike on JCEF keyboard and focus behavior in the embedded terminal,
remote development, and which IDEs one build covers.

## Demand gate

Interest from one person is not enough to take on another toolchain. Start JetBrains or Visual
Studio when several users ask for the same IDE, or when people who use the browser workflow say
the missing integration is what stops them.

**First data point:** send the Zed user the Phase 2 instructions and see whether they keep using
ctrlyoke.

## Revisit when

- Zed ships custom panels or webviews for extensions (watch issue #21208).
- Cursor opens its secondary sidebar to extensions, which would make the Phase 1 workaround
  unnecessary.

## Open questions

1. Does anything besides the panel location break in Cursor? Only the smoke test can say.
2. Should the Cursor panel go in the activity bar or the bottom panel? The activity bar is easier
   to find; the bottom panel gives the dashboard more width.
3. Is Cursor officially supported and tested every release, or best effort?
