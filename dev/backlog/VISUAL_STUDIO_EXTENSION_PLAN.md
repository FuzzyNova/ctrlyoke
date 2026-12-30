# Visual Studio Extension Plan

**Status (2026-12-22):** Proposed and researched. Not started. The Phase 1 spike can run now
against a manually started `ctrlyoke server`. Everything after it waits for Phases 0–2 of
[`BACKGROUND_WORKSPACE_HOST_PLAN.md`](BACKGROUND_WORKSPACE_HOST_PLAN.md) and that plan's reverse
RPC.

> **2026-12-22 redesign:** Visual Studio no longer starts its own server. It attaches to the
> **one background host per project** that VS Code and other editors share, so runs outlive the
> IDE and several editors can show the same runs. This replaces the per-instance sidecar, its
> stdio JSON-RPC channel, the ready line and the `--parent-pid` watchdog. Priority against other
> editors is in [`EDITOR_SUPPORT_PLAN.md`](../implemented/EDITOR_SUPPORT_PLAN.md).

> **2026-10-10 audit:** Updated "What ctrlyoke Already Has", Phase 0 and Phase 4 to match
> the current code:
>
> - **Landed:** `ctrlyoke server` with `--port 0` and a static `--theme auto|light|dark`
>   (`server.theme` is now read; defaults in `src/server/HostedThemeDefaults.ts` and
>   `src/server/themes/*.css`). The `interactiveTerminal` capability replaced
>   `isVsCodeContext()`, and `PlatformAdapter.isVsCode()` is deleted. A server-wide host
>   capability list exists (`DASHBOARD_HOST_CAPABILITIES`, `hostCapabilities` in the
>   settings payload, d0e62a32e).
> - **Still missing for an embedding host:** per-client themes, per-client capabilities, and
>   removal of `isStandalone` (still about 84 references across 27 dashboard files).
> - **Fixed since ([`standalone-server-interactive-steps-never-start.md`](../bugs/implemented/standalone-server-interactive-steps-never-start.md), e0ced15ce):**
>   `createNodeHostedServer` now calls `initPtyProcessManager` (`src/platform/NodeHostServices.ts`),
>   so interactive steps in `ctrlyoke server` launch in a dashboard terminal.
>
> Last full review against code: 2026-10-26 (`isStandalone` then had about 88 references across
> 27 dashboard files).

**Related plans:**

- [`BACKGROUND_WORKSPACE_HOST_PLAN.md`](BACKGROUND_WORKSPACE_HOST_PLAN.md): the shared
  per-project host this extension attaches to. It owns the host lock, lifecycle, version
  handshake and reverse RPC.
- [`EDITOR_SUPPORT_PLAN.md`](../implemented/EDITOR_SUPPORT_PLAN.md): which editors to support, and in what
  order.
- [`STANDALONE_SERVER_PLAN.md`](../implemented/STANDALONE_SERVER_PLAN.md): the server composition
  the background host is built from.
- [`VSCODE_DEPENDENCY_DECOUPLING_PLAN.md`](../implemented/VSCODE_DEPENDENCY_DECOUPLING_PLAN.md): the
  canonical stage order and the `DashboardHostActions` port this plan implements for a
  third host.
- [`CLI_DISTRIBUTION_PLAN.md`](../implemented/CLI_DISTRIBUTION_PLAN.md): the one-artifact, one-version
  rule. The VSIX follows it too.

## Question

What would it take for ctrlyoke to run as an extension for Visual Studio, the Windows IDE (not
VS Code)?

The fallback needs no Visual Studio work and is available today: Visual Studio users run `ctrlyoke server` and use the dashboard in a browser next to the IDE.

## Short Answer

**A Visual Studio extension is feasible and much cheaper than it sounds, but only after the
background host exists.** The work is not "port ctrlyoke to Visual Studio." It is "put a thin
native shell around the project's background host":

1. **A small C# VSIX.** It uses the VSSDK, or VisualStudio.Extensibility in its in-process
   "hybrid" mode. It opens a tool window that hosts a **WebView2** control.
2. **The shared background host.** The extension finds the project's running host, or starts one,
   and WebView2 navigates to its tokenized loopback URL. The React dashboard, the orchestrator,
   node-pty terminals and harness execution all run in that host. No C# port of any core logic is
   needed. Closing Visual Studio only disconnects; the host keeps running its workflows.
3. **Two thin bridges** make it feel native rather than like a browser tab:
   - A **theme bridge:** Visual Studio colours become `--vscode-*` CSS variables.
   - A **host-actions channel:** open a file at a line in the VS editor, native folder
     picker, solution root, notifications.

Windsurf (Codeium) for Visual Studio already ships the same WebView2-plus-local-server shape. Its
`ChatToolWindow : ToolWindowPane` hosts a WebView2 that loads `http://127.0.0.1:{port}`. It
also maps VS theme colours to CSS variables literally named `--vscode-*`
([source](https://github.com/Exafunction/WindsurfVisualStudio/blob/main/CodeiumVS/Windows/ChatToolWindow.cs)).

Most of the cost is in the prerequisite background host, which is valuable on its own because it
keeps runs alive when an editor closes. Beyond that, the Visual Studio-specific cost is:

- a new toolchain: C#, MSBuild, VSIX signing, and a Windows-only CI job;
- about four small host features;
- one React change: a host-capability model instead of the current `isStandalone` boolean.

### Is it worth it over "just use a browser"?

The user's framing is correct: functionally, the browser fallback is about 90% of the
extension. The extension adds these things:

| Benefit                                                    | Browser fallback                  | VS extension |
| ---------------------------------------------------------- | --------------------------------- | ------------ |
| Dashboard docked in the IDE, themed to match               | No, separate window, static theme | Yes          |
| Click a context reference or file link → VS editor at line | No, opens `WorkspaceFileEditor`   | Yes          |
| Workspace root follows the open solution                   | No, manual `--cwd`                | Yes          |
| No terminal command to start the server                    | No                                | Yes          |
| Marketplace discoverability for Visual Studio users        | No                                | Yes          |
| Native folder picker                                       | No, `FileBrowserModal`            | Yes          |

The background host adds one more: a run started in Visual Studio survives closing it, and shows
up in VS Code or a browser attached to the same project.

**Recommendation:** document the browser workflow for Visual Studio users now
(`EDITOR_SUPPORT_PLAN.md` Phase 2). Start this plan only if there is demand, or if Marketplace
discovery matters commercially, and only after the background host ships. Phase 1 below is a cheap
spike that needs only today's `ctrlyoke server`, so it can run at any time.

## Research Findings

Research was done 2026-09-28. Confidence is noted where a claim could not be confirmed from
primary sources.

### Extension models

- **VisualStudio.Extensibility** is the new, out-of-process .NET SDK. Its
  [overview](https://learn.microsoft.com/en-us/visualstudio/extensibility/visualstudio.extensibility/visualstudio-extensibility?view=visualstudio)
  (updated 2026-04) still labels it **preview**, and its own comparison chart marks scenario
  breadth as incomplete compared with the VSSDK. It requires VS 2022 17.9 or later.
- **Its out-of-process UI ("Remote UI") cannot host WebView2.** Remote UI is XAML
  data-binding only, with no custom controls and no code-behind
  ([docs](https://learn.microsoft.com/en-us/visualstudio/extensibility/visualstudio.extensibility/inside-the-sdk/remote-ui)).
  A Microsoft maintainer's WebView2 prototype "stays invisible", and they recommended
  in-process hosting instead ([VSExtensibility#297](https://github.com/microsoft/VSExtensibility/issues/297)).
  No roadmap item for web tool windows was found.
- **Hybrid in-process mode** is Microsoft's documented answer to "the new SDK doesn't
  support what I need"
  ([guide](https://learn.microsoft.com/en-us/visualstudio/extensibility/visualstudio.extensibility/get-started/in-proc-extensions?view=visualstudio)).
  The extension is written against VisualStudio.Extensibility but runs in `devenv.exe` on
  .NET Framework 4.7.2, with full VSSDK access. This is the recommended model here: new-SDK
  commands and settings, plus a classic `ToolWindowPane` for WebView2.
- **VS 2026 (v18) is GA** (Nov 2025; 18.10.x in Sept 2026). Compatibility is now tied to the
  API version: a VSIX with install target `[17.0,)` loads in both VS 2022 and VS 2026
  without being rebuilt
  ([compatibility model](https://learn.microsoft.com/en-us/visualstudio/extensibility/migration/extension-compatibility?view=visualstudio)).
  One VSIX covers both.

### WebView2

- **The runtime is guaranteed:** VS 2026 setup requires the WebView2 runtime
  ([system requirements](https://learn.microsoft.com/en-us/visualstudio/releases/2026/vs-system-requirements)),
  and Windows 11 includes it.
- **Known issues to design around:**
  - **User data folder.** Set it explicitly, one per `devenv` process. The default location
    under Program Files can fail. Two VS instances sharing a folder produced a blank view in
    [vs-agentic#18](https://github.com/adospace/vs-agentic/issues/18).
  - **Keyboard and focus.** WebView2 does not forward accelerators to the WPF host by
    default. `AllowHostInputProcessing` helps but then Tab and Escape must be handled by
    hand. Windsurf has a crash bug tied to VS moving focus into the panel
    ([#65](https://github.com/Exafunction/WindsurfVisualStudio/issues/65)).
  - **White flash.** Set `DefaultBackgroundColor` from the VS theme before the first
    navigation.
- **Two ways to load the UI:**
  - navigate to a loopback HTTP server, which is supported; or
  - `SetVirtualHostNameToFolderMapping` plus `chrome.webview.postMessage`
    ([local content guide](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/working-with-local-content)).

### Theming

- There is no VS equivalent of VS Code's injected `--vscode-*` variables. The host must build
  them from `VSColorTheme.GetThemedColor(...)` / `EnvironmentColors` and re-send them on
  `VSColorTheme.ThemeChanged`
  ([colors guide](https://learn.microsoft.com/en-us/visualstudio/extensibility/ux-guidelines/colors-and-styling-for-visual-studio)).
- CSS `prefers-color-scheme` follows the Windows setting, not the VS theme, so it cannot
  replace this bridge.
- Microsoft says the set of themes is not stable across versions
  ([VSExtensibility#324](https://github.com/microsoft/VSExtensibility/issues/324)). Map from
  resource keys, never from theme names.

### Node, terminals and IPC

- **VS's own `node.exe`** (under `MSBuild\Microsoft\VisualStudio\NodeJs`) is private and
  undocumented, and it has gone stale before (Node 12 in VS 2019,
  [TypeScript#54686](https://github.com/microsoft/TypeScript/issues/54686)). **Do not depend
  on it.**
- **node-pty uses N-API** (`node-addon-api`), so one prebuilt binary works across Node
  versions. Bundling a separate Node runtime does not create an ABI-matching problem.
- **Precedent:** GitHub Copilot for VS spawns a Node sidecar (`copilot-language-server`) over
  stdio JSON-RPC
  ([.NET blog](https://devblogs.microsoft.com/dotnet/building-github-copilot-into-visual-studio/)).
  Its lesson: **proxy configuration must be set twice**, once for .NET and once for Node.
  `StreamJsonRpc` is Microsoft's stdio JSON-RPC library, and VS LSP clients use it.
- **No public terminal API** exists for Visual Studio's integrated terminal in either SDK. It
  shares components with Windows Terminal, not xterm.js
  ([announcement](https://devblogs.microsoft.com/visualstudio/say-hello-to-the-new-visual-studio-terminal/)).
  This does not matter: ctrlyoke already renders harness PTYs in its own React xterm.

### Distribution

- **VS Marketplace VSIX size limit: undocumented** (open question in
  [vsmarketplace#1541](https://github.com/microsoft/vsmarketplace/issues/1541)). This is a
  real risk (see Phase 1).
- Signing needs a CA-issued certificate; self-signed certificates are rejected.
- ARM64 is a first-class target for VS 2026.
- Current (2026) paid-extension mechanics on the Marketplace could not be verified. It does
  not matter much, because ctrlyoke already licenses through its own `LicenseService`, not
  marketplace billing.

### Competitor landscape (Visual Studio, not VS Code)

- **Windsurf/Codeium:** WebView2 plus a local server (confirmed from source).
- **Cline:** only an unofficial community port (WebView2 plus a Node sidecar).
- **Continue, Supermaven, Augment:** no Visual Studio version.
- **Copilot Chat for VS and Tabnine:** UI technology not verified.

Visual Studio is under-served by agentic workflow tools, which is the case for doing this at
all.

## What ctrlyoke Already Has

Audited against `src/` on 2026-09-28.

- **The React client needs no transport changes.** It only depends on the
  `{postMessage, getState, setState}` contract on `window.vscodeApi`
  (`src/ui/webview-react/hooks/useVsCodeApi.ts`).
  - `src/server/standalone-shim.js` already provides that contract over a tokenized
    WebSocket, including READY buffering, reconnects, per-tab state, and live
    `themeVarsUpdated` application to `:root` plus the `vscode-dark` / `vscode-light` /
    `vscode-high-contrast` body class.
  - A WebView2 that navigates to the server URL gets all of this for free.
- **Token auth:**
  - `?token=` or the `x-ctrlyoke-token` header (`CtrlYokeHostedServer.requestHasValidToken`);
  - WebSocket close code 4401 on an invalid token.
- **Theme transport is already a message:** `THEME_VARS_UPDATED` plus an initial
  `<style>` block (`CtrlYokeHostedServer.buildThemeStyleBlock` / `updateThemeVars`). Sources:
  in VS Code, the webview's `CAPTURE_THEME_VARS` round trip; in `ctrlyoke server`, a
  **static** theme chosen by `--theme` / `server.theme` (`HostedThemeDefaults.ts`,
  `src/server/themes/vscode-default-{dark,light}.css`). **`updateThemeVars` sends one theme to
  every client**, which does not work once two IDEs share a host. See Decision 3.
- **Secrets:** `OsCredentialStore` already uses Windows Credential Manager, and it is the
  `NodePlatformAdapter` default. `ctrlyoke server` builds `LicenseService` over `OsCredentialStore`
  with no `trialState`. The remote-access trial is deliberately extension-only, so no
  file-backed trial store is needed unless the Visual Studio host should offer the trial.
- **Harness hooks and MCP configs call a bare `node` from `PATH`**
  (`CliNotificationMonitor.buildNodeCommand`, `CliMcpConfigGenerator`). Hook scripts resolve
  from `platform.getExtensionPath()`. The npm-installed harness CLIs need Node too. **A system
  Node ≥ 22.12 on `PATH` is already a hard requirement for any ctrlyoke host.**

**Standalone-server prerequisites (status as of 2026-10-10):**

- **Done: `ctrlyoke server` exists.** `src/cli/ServerCommand.ts` composes
  `createNodeHostedServer` (`src/platform/NodeHostServices.ts`). It supports `--cwd`,
  `--port` (0 allowed), `--strict-port`, `--bind`, `--theme` and `--open`.
- **Done: the PTY choice is an explicit capability.** `isVsCodeContext()` is gone.
  `PlatformAdapter.interactiveTerminal` (`embedded-pty` | `inherit-stdio`) drives
  `CliExecutionRunner`, and the Node host declares `embedded-pty`. **Done (e0ced15ce):**
  `createNodeHostedServer` initializes the PTY manager, so interactive runs work under
  `ctrlyoke server`.
- **Done: `PlatformAdapter.isVsCode()` deleted** (decoupling staging Stage 2).

## Target Architecture

```text
devenv.exe (Visual Studio 2022 17.9+ / 2026)
└─ CtrlYoke.VisualStudio.vsix  (C#, hybrid in-proc, .NET Framework 4.7.2)
   ├─ AsyncPackage / extension entry: commands, settings, solution events
   ├─ HostConnector ── runs ──► node <ext>/out/cli.js host --ensure --json ...
   │     (finds or starts the project's host, prints its connection details, exits)
   ├─ HostClient ══ WebSocket ══► host      (reverse RPC: open file, picker, notify, focus)
   ├─ ThemeBridge   VSColorTheme → --vscode-* map → injected into this WebView2 only
   └─ DashboardToolWindow : ToolWindowPane
        └─ WebView2 ══ HTTP + WebSocket ══► host  http://127.0.0.1:<port>/?token=…
                                            (standalone-shim.js + React dashboard)

background host: one detached Node process per project state root
   ├─ orchestrator, PTYs, dashboard router, run history
   └─ clients: Visual Studio, VS Code, browser tabs, other IDE shells
```

The host belongs to no IDE. It is not a child of `devenv.exe`, has no stdio connection to it, and
exits by the background plan's idle rule.

### Decisions

1. **Load the UI from the host's loopback server, not virtual-host plus `postMessage`.**
   - The shim, token auth, reconnect and READY replay already exist and are tested.
   - A `chrome.webview` transport would duplicate the shim's buffering and state logic, and
     would add C# relaying of every dashboard message.
   - The page and the router come from the same process, so they always match, even when the VSIX
     is a different version from the host.
   - Revisit only if the spike finds a real problem with loopback in WebView2, such as
     enterprise proxy or loopback policy.
2. **Editor actions use the background plan's reverse RPC over WebSocket, not stdio.** A detached
   host has no stdio link to any IDE, and several IDEs can be attached at once. The C# shell opens
   its own authenticated WebSocket and answers `HOST_ACTION_REQUEST` messages.
   - **Two connections, one window.** The WebView2 page and the C# shell connect separately. Both
     carry the same random window ID, so the host sends a request from that page to that shell,
     never to another IDE.
   - Requests from an ordinary browser tab use `NodeDashboardHostActions`, as in the background
     plan.
   - If the shell has disconnected, the request fails fast with a clear message.
   - **There is no generic command passthrough**, in line with the decoupling plan's Open
     Question 2.
3. **The theme belongs to the client, not the host.** C# injects the `--vscode-*` variables into
   its own WebView2: a document-created script for first paint, then a script call on each theme
   change. The host is not involved, so Visual Studio and VS Code can show different themes on the
   same project. The shim needs a way to mark a client as host-themed, so it ignores the server's
   initial theme and `THEME_VARS_UPDATED`.
4. **Hybrid in-process model**, not pure out-of-process. Pure out-of-process cannot host
   WebView2 today. Revisit if Microsoft ships web tool windows for Remote UI.
5. **One host per project, shared by every client.** The key is the project state root, as in the
   background plan. Two Visual Studio instances on the same project attach to the same host. When
   the solution or folder changes, the extension disconnects and attaches to the new project's
   host. It never stops the old one, which may still be running workflows.
6. **C# does not read or write the host lock.** Project keys, stale-lock rules, spawning and
   version checks stay in Node, behind one CLI call. Reimplementing them in C# (and later in
   Kotlin for JetBrains) would create copies that drift.

### Requirements on the background host

These go beyond what `BACKGROUND_WORKSPACE_HOST_PLAN.md` describes, because it assumes VS Code is
the only IDE client. Any other IDE shell needs them too.

- **An "ensure" mode for the hidden `host` subcommand**, for example `host --ensure --json`. It
  attaches to a live host or spawns one detached, prints the URL, token, protocol version and host
  instance ID as JSON on stdout, then exits. The token never goes on a command line.
- **Reverse-RPC routing by window ID**, as in Decision 2.
- **Capabilities per client.** The shell declares what it supports when it connects, and only its
  own page sees those capabilities.
- **Client-owned themes**, as in Decision 3.
- **An embedded client counts as connected** for the idle-exit rule.
- **Version rules for separately updated clients.** The VSIX, the VS Code extension and the npm CLI
  update on their own schedules. Under the background plan's "exit and respawn on mismatch" rule,
  two IDEs on different versions could keep replacing each other's idle host. Proposed rule: a
  client may replace an idle _older_ host, but never a newer one. An older client asks the user to
  update it. Since the page always matches the host, it can still show the dashboard with editor
  actions turned off.

## Implementation Plan

### Phase 0: Prerequisites (not Visual Studio work)

- ~~Decoupling-plan stages 0–11: `ctrlyoke server` boots from Node host services and the
  shared router.~~ Done.
- ~~PTY-backed interactive runs in the standalone server.~~ Done (e0ced15ce).
- ~~A file-backed license trial state store.~~ Not needed: the trial is extension-only by
  design (`LicenseService` `trialState` is optional).
- **Background host Phases 0–2:** the survival spike, the `WorkspaceHost` composition, and the
  host lock, `host` subcommand, idle exit and handshake.
- **Reverse RPC** from background host Phase 3. Moving the VS Code panel onto the host is not
  required first, but until VS Code has cut over (Phase 4) its runs live in its own extension host,
  and Visual Studio sees them only as external runs.
- **The additions** listed under "Requirements on the background host".

No longer needed: a ready line on `ctrlyoke server`, because `host --ensure` returns the
connection details, and a `--parent-pid` watchdog, because the host is meant to outlive the IDE.

### Phase 1: Feasibility spike (1–3 days, throwaway)

Build a minimal VSIX whose tool window is a WebView2 pointed at a manually started
`ctrlyoke server`. Record results in this doc. **Exit questions:**

1. Does an interactive harness terminal work inside the VS-hosted WebView2? Check typing,
   Ctrl+C, arrow keys, paste, and IME. VS accelerators must not steal keys while xterm has
   focus. Check Escape and Tab behaviour, and whether it is safe to dock, undock, float or
   switch to another tab of the tool window while a PTY streams.
2. Measure the VSIX size with the full `out/` payload: the React dist is about 48 MB
   including dictionaries and codicons, `cli.js` is 8 MB, plus runtime deps and node-pty
   prebuilds for x64 and arm64. Upload a private or unlisted test extension to confirm the
   Marketplace accepts it. **If the limit is the blocker,** the fallback is a small VSIX that
   uses the npm-installed `ctrlyoke` (see Phase 6).
3. Check that the per-process user data folder avoids the two-instance blank-view bug.
4. First-paint theme: confirm `DefaultBackgroundColor` plus variables injected by a
   document-created script avoid a white flash.
5. Does a detached process started from `devenv.exe` survive closing Visual Studio? Check for job
   objects that kill child processes. The background plan's own spike only covers VS Code.

### Phase 2: Attach to the host (C#)

- **Resolve Node.** Use the `ctrlyoke.nodePath` setting, then `PATH`, and require ≥ 22.12,
  matching `engines.node`. If Node is missing, show an info bar with install guidance and a
  link to the browser fallback docs. Bundling `node.exe` (about 86 MB) is **not** v1: the
  hooks, the MCP configs and most harness CLIs need Node on `PATH` regardless, so bundling it
  would not remove the requirement.
- **Connect.** Run `host --ensure --json` with the solution or folder root, read the result, open
  the shell's WebSocket, then navigate WebView2.
- **Reconnect.** If the connection drops, retry with backoff. If the host is gone, run
  `host --ensure` again. While there is no host, the tool window shows a native WPF state with a
  retry button, since the web UI is gone too.
- **Disconnect.** On VS exit or a solution change, close the connections and leave the host
  running. Offer the background plan's **Stop Background Host** command for users who want to stop
  everything.
- **Trust.** The background plan never spawns a host for an untrusted workspace and takes the trust
  decision from VS Code. Visual Studio needs its own source for that decision (Open Question 5).
- **Environment and proxy.** The host keeps the environment of whichever client started it, so
  Visual Studio's proxy settings apply only when Visual Studio spawns the host. Pass them then, and
  document proxy settings that work for every client. Adding the extension's `bin/` to the harness
  `PATH` belongs in the Node host services, so every host does it.
- **Logs.** The host writes its own log file (`.ctrlyoke/logs/ctrlyoke-host-<ts>.log`). The VS
  Output pane shows connection events and that file's path.

### Phase 3: Theme bridge

- **One source of truth for the mapping:** a JSON table in the repo from `--vscode-*` variable
  name to VS resource key (`EnvironmentColors.*`, `CommonControlsColors.*`,
  `TreeViewColors.*`, …).
  - It covers exactly the variable set the React app consumes. The `@theme` block in `styles/globals.css` has about
    125 references, and xterm reads `--vscode-terminal-*` through `readVsCodeTheme()`.
  - A Node test fails when the React app starts using a `--vscode-*` variable that has
    neither a mapping nor a fallback in the Phase 4 static theme of `STANDALONE_SERVER_PLAN.md`.
- Also send the synthetic `--cy-color-theme-kind` and the body class (dark, light, or high
  contrast), derived from the background luminance and `SystemParameters.HighContrast`.
- Inject the variables into this extension's WebView2 only (Decision 3), and again on
  `VSColorTheme.ThemeChanged`. Use Windsurf's `ChatToolWindow.cs` as the reference
  implementation.

### Phase 4: Host capabilities in the React client

- **Partly done:** a server-wide capability list already exists.
  `DASHBOARD_HOST_CAPABILITIES` in `DashboardConstants.ts` is derived from which optional
  `DashboardHostActions` methods a host implements (`getDashboardHostCapabilities`). It is
  sent as `hostCapabilities` in the settings payload (`DashboardSettingsSync.ts`) and stored in
  `uiStore` (d0e62a32e).
- **Remaining:** replace the boolean `isStandalone` (`useVsCodeApi.ts`; about 88
  references across 27 dashboard files as of 2026-10-26) with those capabilities, and add any missing ones
  (for example native open-file and native notifications). For reference, the original
  proposal was `nativeOpenFile`, `nativeFolderPicker`, `nativeNotifications`,
  `serverSettingsSection` and `vsCodeCommands`.
  - Components branch on capabilities, not on host identity. VS Code, the hosted or
    standalone browser, and Visual Studio are then configurations, not a three-way `if`.
  - Constants go in `DashboardConstants.ts`.
- This is worth doing even without Visual Studio: the VS Code-hosted browser and the
  standalone browser already differ in ways the boolean hides.
- **The capability set is per client, not per server.** The Visual Studio shell declares native
  open and picker when it connects, and the host sends them only to the page with the same window
  ID. Browser tabs and other IDEs on the same host keep their own capabilities.

### Phase 5: Host actions (C# side of the reverse RPC)

The host's forwarding `DashboardHostActions` sends these requests to the shell:

| Action                                    | Visual Studio implementation                                          | Notes                                                        |
| ----------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
| `openWorkspaceTarget` (file, line, range) | `VsShellUtilities.OpenDocument` + caret/selection                     | Main reason the extension beats the browser                  |
| `selectWorkspacePath`                     | Native folder or file dialog                                          | OS-picker carve-out from the decoupling plan's modal policy  |
| `openContentPreview`                      | Temporary read-only document, or decline and let the web UI render it | Decide per call site                                         |
| Diff for git refs or worktrees            | `IVsDifferenceService`                                                | Optional; `WorkspaceFileEditor`'s git-ref diff already works |
| Completion notification (VS unfocused)    | Info bar or Windows toast                                             | Mirrors `NotificationManager`'s focus rule                   |
| `focusDashboard`                          | Show the tool window                                                  |                                                              |

**Confirmations, approvals and secret entry stay in the built-in React modals**, per the
decoupling plan's native-versus-built-in-modal policy. No native VS dialogs for them.

### Phase 6: Packaging, CI and release

- **Repository layout.** Put the C# project in the repo so it shares one version with the
  extension and CLI (`CLI_DISTRIBUTION_PLAN.md`), under a new top-level `hosts/visualstudio/`
  folder. It stays out of `src/`, so it does not affect the TypeScript toolchains.
- **Build.** Use a Windows CI job with the VS SDK build tools. The VSIX embeds the same `out/`
  payload that the VS Code extension ships: `cli.js`, `server/`, `scripts/`, `ui/`,
  `runtime-deps`, and node-pty prebuilds for x64 and arm64.
- **Install target** `[17.9,)`, which covers VS 2022 17.9+ and VS 2026. Architectures: amd64
  and arm64.
- **Updates on Windows.** A host started from the VSIX folder may still be running when Visual
  Studio updates or removes the extension, and loaded files such as node-pty's native binary could
  block that. Test it. If it is a problem, run the host from a versioned copy outside the extension
  folder.
- **Signing:** needs a CA-issued certificate, which is new release-checklist work.
- **If the size limit bites** (Phase 1), ship a thin VSIX that runs the npm-installed
  `ctrlyoke` (`npm i -g ctrlyoke`). The info bar offers the install command, and the protocol
  handshake refuses an incompatible CLI.
- **Licensing and telemetry:**
  - `LicenseService` works unchanged in the host. The docked panel uses loopback, which needs no
    Pro license.
  - The background plan adds a host-side telemetry sink. Runs from Visual Studio need a client tag
    (`visualstudio`) and the same opt-out. With several clients attached, telemetry stays off if
    any of them has opted out.
  - `PRIVACY.md` §3.1 says the CLI and `ctrlyoke server` send no telemetry. Host telemetry may
    need a privacy-policy update, or v1 ships without it.
- **Docs:** add a `docs/` page for Visual Studio setup, including the Node requirement and
  the browser fallback.

### Phase 7 (later, optional): Editor integration

These are the VS Code features that sit outside the dashboard. None of them is needed for v1.

- **Solution Explorer context menu:** "Add to ctrlyoke prompt" and "Run workflow". This is the
  equivalent of `ContextMenuReferenceCommands`. Reuse `ContextReferenceBuilder`, which has no
  `vscode` dependency, through a request to the host.
- **Prompt-file IntelliSense** for `.ctrlyoke.yaml` / `.prompt.md`:
  - VS supports LSP clients (`ILanguageClient`), so this should come from a ctrlyoke
    prompt-file language server. None exists yet. `src/server/lsp/`
    (`WORKSPACE_EDITOR_LANGUAGE_INTELLIGENCE_PLAN.md`, implemented) proxies third-party
    language servers for workspace files. It does not serve `src/completions/` over LSP.
  - A C# reimplementation of `src/completions/` is **not** an option (DRY).
  - The JSON schema alone gives some YAML and JSON validation through VS's built-in schema
    support.
- **Commit-message generation** for VS's Git Changes window. There is no public extension
  point for the message box; investigate before promising it.
- **Status-bar queue indicator:** a VS status bar text item fed by the host.

## Non-Goals

- Porting any orchestration, harness or UI logic to C#. C# is a shell only.
- The pure out-of-process VisualStudio.Extensibility model (cannot host WebView2 today).
- Visual Studio for Mac (retired). JetBrains IDEs, including Rider, would get their own shell on
  the same host; see `EDITOR_SUPPORT_PLAN.md`.
- A server owned by Visual Studio, or one per VS instance. See Decision 5.
- Multi-root: one solution or folder per VS instance is one root.
- Driving Visual Studio's integrated terminal (there is no public API, and it is not needed).
- A second transport inside the React client (`chrome.webview` bridge). See Decision 1.

## Risks

| Risk                                                        | Likelihood     | Mitigation                                                             |
| ----------------------------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| Marketplace rejects a VSIX of about 100 MB                  | Unknown        | Phase 1 upload test; thin VSIX plus npm CLI fallback                   |
| xterm keyboard or focus problems inside a VS tool window    | Medium         | Phase 1 spike; `AllowHostInputProcessing` and explicit key handling    |
| Users without Node                                          | Medium         | Info bar guidance; the requirement already applies to the harness CLIs |
| C# and MSBuild toolchain and signing cost for one developer | High (certain) | Keep the C# surface tiny; everything testable lives in Node            |
| VisualStudio.Extensibility API churn (still preview)        | Low–Medium     | Use hybrid mode; lean on the stable VSSDK surface for the tool window  |
| Theme mapping drifts as the React app adds variables        | Medium         | Phase 3 mapping-coverage test                                          |
| The background host is delayed or changes shape             | Medium         | Only the Phase 1 spike runs before it lands                            |
| IDEs on different versions fight over one host              | Medium         | Never replace a newer host; see the version rules above                |
| Visual Studio kills the detached host when it closes        | Unknown        | Phase 1 spike question 5                                               |

## Testing

- **Node (Mocha):**
  - reverse-RPC contract tests against a fake shell, including two shells on one host: each
    request reaches only the shell with the matching window ID;
  - `host --ensure` attaches to a live host, spawns when there is none, and never replaces a newer
    one;
  - theme-mapping coverage test.
- **React (Vitest):** capability-set branching, meaning the Visual Studio client opens files
  natively and browser tabs on the same host do not. A host-themed client ignores
  `THEME_VARS_UPDATED`.
- **C#:** a minimal unit test project for Node resolution and parsing the `host --ensure` output.
  Everything else is covered by a manual smoke checklist on VS 2022 and VS 2026, x64 and arm64:
  - dock and undock during a run;
  - theme switch, with VS Code attached to the same project in a different theme;
  - solution switch during a run: the first project's run keeps going;
  - close or crash VS during a run: the run finishes, the host exits after its idle time, and
    reopening VS before then reattaches;
  - two VS instances on the same project, and on different projects.

## Open Questions

1. **Demand gate.** Is there enough Visual Studio demand to take on a second IDE toolchain,
   or does the documented browser workflow suffice until users ask? This decides whether the
   plan moves past the Phase 1 spike.
2. ~~**Solution change:** restart the sidecar, or rebind its root?~~ Resolved: disconnect and attach
   to the other project's host (Decision 5).
3. **Open Folder mode versus `.sln`:** is the root the solution directory or the git top level
   (`git rev-parse --show-toplevel`)? This now decides which host Visual Studio joins. If it picks
   a different root from VS Code for the same repo, the two get separate hosts and separate
   history. Leaning toward the git top level, since that is the folder VS Code users usually open.
4. **Bundled Node in v2?** Revisit only if the Node-missing info bar turns out to be a
   meaningful drop-off. Bundling does not remove the need for Node on `PATH` for hooks
   unless hook commands also switch to an absolute node path, which would affect every host.
5. **Trust source.** What stands in for VS Code's workspace trust: a Visual Studio trust setting,
   if extensions can read one, or ctrlyoke's own prompt before the first host starts?
