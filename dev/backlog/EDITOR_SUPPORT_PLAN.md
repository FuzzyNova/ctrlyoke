# Editor Support: Cursor, Zed, JetBrains and Others

**Created:** 2026-12-22
**Status:** Backlog (researched; nothing built)
**Effort:** Phases 1–2 are Small. A JetBrains plugin is Large and gated on demand.
**Related:** [`BACKGROUND_WORKSPACE_HOST_PLAN.md`](BACKGROUND_WORKSPACE_HOST_PLAN.md) (the
per-project host every editor should attach to),
[`VISUAL_STUDIO_EXTENSION_PLAN.md`](VISUAL_STUDIO_EXTENSION_PLAN.md) (the native-shell design),
[`GROK_BUILD_HARNESS_PLAN.md`](GROK_BUILD_HARNESS_PLAN.md) (the former Cursor CLI as a harness).

> **2026-12-24:** Cursor is now Grok Build
> ([announced 2026-11-30](https://grok.com/news/cursor-is-now-grok-build)). "Cursor" below means that
> app. It [still installs extensions from Open VSX](https://docs.grok.com/build/agents-window/help/customization/extensions).
> Checked in Grok Build 3.36.4 on macOS: it is based on VS Code 1.151, still reserves the secondary
> sidebar, and still calls itself "Cursor" in `product.json`.
>
> **Only its editor runs our extension.** The new main window, the Agents Window, is
> [no longer built on VS Code](https://grok.com/news/cursor-is-now-grok-build), and nothing in the docs
> says that extensions run there. The editor is still supported (**Open IDE** in the command palette),
> but the 14.9% usage below overstates who Phase 1 reaches.
>
> **Phase 1 ships first and on its own.** It does not wait for the Grok harness, because users of these
> editors can already run ctrlyoke with the six harnesses it supports. Phase 1 also measures demand for
> that harness.

## Question

A developer who uses Zed said they would try ctrlyoke if it were a Zed extension. Is that worth
building, does ctrlyoke already work in Cursor, and which other editors deserve a plugin?

## Decision

1. **Cursor and VSCodium: support them now.** Both run VS Code extensions. The work is an Open
   VSX listing and a panel location that Cursor accepts. The same listing reaches
   [other editors](#other-editors-that-use-open-vsx) as best effort.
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

Research was done 2026-12-22. Cursor (Grok Build) was tested on 2026-12-24. Zed and the JetBrains IDEs
have not been tested.

### Cursor

- **Not in its marketplace.** Cursor installs extensions from [Open VSX](https://open-vsx.org/),
  and the Open VSX API returned 404 for `fuzzynova/ctrlyoke`. Users can install the VSIX by hand.
- **The panel landed in the wrong place** until Phase 1 step 2 fixed it. `package.json` put the ctrlyoke view container in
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

### Other editors that use Open VSX

One Open VSX listing can reach every editor that installs from it. Being listed only makes ctrlyoke
installable. It does not prove that it works there.

| Editor              | Uses Open VSX?                                                                          |
| ------------------- | --------------------------------------------------------------------------------------- |
| Cursor (Grok Build) | Yes, through its own proxy, so a new release may appear later ([docs][grok-ext])        |
| VSCodium            | Yes, by default ([docs][codium-ext])                                                    |
| Windsurf            | Yes, per the [Eclipse Foundation][eclipse-ovsx]                                         |
| Google Antigravity  | Yes, per the [Eclipse Foundation][eclipse-ovsx]. This is the IDE, not our CLI harness   |
| Kiro (AWS)          | Yes, per the [Eclipse Foundation][eclipse-ovsx]                                         |
| code-server         | Yes ([FAQ][code-server-ext]). It runs in a browser                                      |
| Positron            | Yes, through a mirror by default ([docs][positron-ext])                                 |
| Eclipse Theia       | Yes, per code-server's FAQ. It reimplements the VS Code API, so it is the least certain |
| Trae                | Probably. Only indirect evidence was found                                              |

- **Engine version decides who can install it.** We need VS Code `^1.106.0`, and none of the pages read
  give the version each editor is based on. Check each one before naming it in the docs.
- **VS Code features may differ.** The secondary sidebar and the built-in `vscode.git` extension are the
  likely trouble spots.

[grok-ext]: https://docs.grok.com/build/agents-window/help/customization/extensions
[codium-ext]: https://github.com/VSCodium/vscodium/blob/master/docs/extensions.md
[eclipse-ovsx]: https://newsroom.eclipse.org/node/43804
[code-server-ext]: https://coder.com/docs/code-server/FAQ
[positron-ext]: https://positron.posit.co/extensions.html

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

1. **Done: smoke-test the current VSIX in Cursor.** Tested by Nathan in Grok Build 3.36.4 on macOS. The
   dashboard, files, diffs, commit-message generation, and the server all work. The only problem was the
   panel, which landed at the bottom of Explorer.
2. **Done: fix the panel location without moving it for VS Code users.** `package.json` declares the same
   container ID in `secondarySidebar` and then `activitybar`, and the first location the editor accepts
   wins. This needs no second view or host detection. Checked in VS Code 1.151, Grok Build 3.36.4, and
   the VS Code 1.106 source.
3. **Set up Open VSX.** The account, Publisher Agreement, access token, and `fuzzynova` namespace are done.
   Ownership is [claimed and waiting for approval](https://github.com/EclipseFdn/open-vsx.org/issues/17855).
   Do not publish before it is granted:
   [Open VSX requires ownership first](https://github.com/EclipseFdn/open-vsx.org/wiki/Managing-Namespaces)
   for an extension that is already on the VS Code Marketplace.
4. **Publish.** Publish the first version by hand with the access token, because
   [trusted publishing](https://github.com/eclipse-openvsx/openvsx/wiki/Trusted-Publishing) only works for
   an extension that is already listed. Then register `release.yml` as the trusted publisher, delete the
   token, and add an `ovsx publish --trusted-publishing` step that uploads the same VSIX. The job already
   has `id-token: write`. No Open VSX secret is stored in GitHub. A failure there must not block the npm
   step. Pin the `ovsx` version, because the job holds publish secrets.
5. **Try the other editors.** Install the VSIX in Windsurf, Antigravity, and Kiro, open the dashboard,
   and run one step in each. Name an editor as supported only if this passes.
6. **Update the docs and changelog.** Add Cursor, VSCodium, and any editor that passed to
   `docs/guide/installation.md`, and an **Added** entry to `CHANGELOG.md`. Say that the panel opens on
   the left in Cursor; `README.md`, `docs/guide/dashboard.md`, and the tech-support agent template
   mention only the secondary side bar.
7. **Ask about the Grok harness.** Say in the installation page and release notes that these editors work
   with the harnesses ctrlyoke supports today, and link a GitHub issue where people can ask for Grok
   Build.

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

1. Is Cursor officially supported and tested every release, or best effort?
