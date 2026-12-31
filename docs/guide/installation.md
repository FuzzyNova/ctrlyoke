# Installation

There are two ways to run ctrlyoke. Both give you the same dashboard, and you can use both on the
same project.

| Use it in                                  | How to start                                                                                    | Choose it when                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [VS Code](#install-the-extension)          | Install the [extension](https://marketplace.visualstudio.com/items?itemName=fuzzynova.ctrlyoke) | You work in VS Code, or [an editor built on it](#other-editors), and want the dashboard beside your code |
| [Your browser](#install-standalone-server) | Run `npx ctrlyoke server --open` in your project folder                                         | You use another editor, or work on a machine without VS Code                                             |

## Requirements

- Node.js 22.12.0 or later on `PATH`, for both. The extension starts its MCP server with `node`,
  and the standalone server and CLI are Node.js programs
- At least one [supported harness](#install-a-harness) installed and signed in
- VS Code 1.106 or later, or [an editor built on it](#other-editors), for the extension only

## Install the VS Code extension {#install-the-extension}

Install [**ctrlyoke** from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=fuzzynova.ctrlyoke),
or search for `ctrlyoke` in the Extensions view.

After install, open the panel:

```text
Command Palette → ctrlyoke: Open ctrlyoke Panel
```

The panel opens in the secondary side bar (far right) by default. If you prefer a wider, horizontal layout, drag the ctrlyoke tab down to the bottom panel.

### Other editors built on VS Code {#other-editors}

The same extension is on [Open VSX](https://open-vsx.org/extension/fuzzynova/ctrlyoke), the extension
registry most other VS Code-based editors use. Search for `ctrlyoke` in the editor's Extensions view.
It has been tested on macOS in:

- **Grok Build** (formerly Cursor), in its editor. If the Agents Window is open, run **Open IDE** from the
  command palette first.
- **Devin** (formerly Windsurf)
- **Google Antigravity IDE**
- **Kiro**
- **VSCodium**

Other editors based on VS Code 1.106 or later may work too.

In Grok Build, the panel opens in the left side bar, because the right one is reserved for its own chat.
In the others, it opens on the right, as in VS Code.

Some editors copy Open VSX into their own store, so a new version can take a few days to appear. To
install it sooner, download the `.vsix` file from the
[latest release](https://github.com/FuzzyNova/ctrlyoke/releases/latest) and run **Extensions: Install
from VSIX...** from the command palette.

### Getting Started walkthrough {#walkthrough}

The first time the extension starts after install, VS Code opens the **Getting Started with
ctrlyoke** walkthrough. It has six steps, each ticked off as you do it:

1. **Open the ctrlyoke panel**
2. **Install and verify a harness CLI**
3. **Create a workflow from a template**
4. **Run it and read the output**
5. **Optional: use the CLI outside VS Code**: install the `ctrlyoke` command from npm for other
   shells and CI (see [The command-line tool](#the-command-line-tool))
6. **Get help when you're stuck**

The **ctrlyoke: Show Getting Started** command reopens the walkthrough at any time.

<!-- SHOT D9 (walkthrough half): The Getting Started with ctrlyoke walkthrough page open in the editor area, landscape, at 1.5x or better. -->

## Run in a browser without VS Code {#install-standalone-server}

`ctrlyoke server` opens the dashboard in your browser. It also has a
[workspace viewer](/guide/workspace-viewer) for editing files, reviewing diffs, and committing.

Use this with Zed, Neovim, JetBrains IDEs, Visual Studio, or any other editor that can't run VS Code
extensions. Keep the browser beside your editor. File links open in the dashboard's workspace viewer,
not in your editor.

To try it without installing anything, run this in your project folder:

```bash
npx ctrlyoke server --open
```

To keep the `ctrlyoke` command, install it from npm:

```bash
npm install -g ctrlyoke
cd my-project
ctrlyoke server --open
```

`--open` opens the dashboard in your default browser. Without it, open the link the server prints
in the terminal. The link includes an access token, so treat it like a password.

Keep the terminal open while you use the dashboard, and press `Ctrl+C` to stop the server. Each
server serves one project: the folder you start it in, or the one you pass with `--cwd <path>`.

The dashboard is free on the computer running the server, and only that computer can connect by
default. Using it from a phone or another computer needs [Pro](/pro/) or the 14-day remote-access
trial.

See [Standalone server](/cli/server) for ports, HTTPS, containers, and every option. If you already
use the extension, it can [serve the dashboard to a browser](/guide/remote-dashboard) itself.

## Install a harness

ctrlyoke does not bundle AI assistants. It orchestrates harnesses that you already have installed.

| Harness           | What you need                                   |
| ----------------- | ----------------------------------------------- |
| `copilot-cli`     | GitHub Copilot CLI installed and signed in      |
| `claude-cli`      | Claude Code CLI installed and signed in         |
| `codex-cli`       | Codex CLI installed and signed in               |
| `opencode-cli`    | OpenCode CLI configured with a provider         |
| `qwen-cli`        | Qwen Code CLI installed and configured          |
| `antigravity-cli` | Antigravity CLI (`agy`) installed and signed in |

Any one of them is enough to get started — use the harness you already have. See
[Harness overview](/harnesses/) for how they differ.

### When no harness is found {#missing-harness}

When the dashboard starts, it checks every supported CLI on your `PATH`. If none of them is
available, it shows **No CLI coding agent is available** just below the header, listing each harness
with the command that installs it on your operating system (PowerShell on Windows, a shell
command on macOS and Linux). A long command is cut off to fit; hover it to read it in full, or
use the copy button at the end of its row. The panel is guidance only and doesn't block the
dashboard. It disappears once a harness is detected.

![The No CLI coding agent is available panel below the dashboard header, listing all six harnesses with their Windows install commands, a copy button on each row, and a Check again button](/screenshots/harness-preflight-missing-800x1600.png){.panel-shot}

Install a harness, sign in with its own CLI, then click **Check again** in the panel (or
**Refresh** at the bottom of the open harness picker). Either one checks every supported CLI again, not only the selected
harness, and a message names the harnesses it found. You don't need to restart VS Code or the
standalone server. If an
installer added a new folder to your shell profile or Windows user `Path`, the check reads `PATH`
the way a new terminal would and picks it up. If it still finds nothing, run the CLI's `--version`
in a new terminal to confirm it is installed and on your `PATH`.

The harness picker marks each harness with a status dot:

| Dot     | Meaning                                                 |
| ------- | ------------------------------------------------------- |
| Green   | Available                                               |
| Amber   | Available, but older than the minimum supported version |
| Red     | Not available. The row is dimmed and can't be selected  |
| Pulsing | Still checking                                          |

Hover a harness to see why it is amber or red: its update command (amber) or its install command
(red). ctrlyoke still runs an amber harness, and never marks one amber just because a newer
release exists. To pick up a harness you installed after ctrlyoke started, even while another one is
already available, open the picker and click **Refresh** at the bottom of its list. When the
selected harness is unavailable, a **Retry** button next to the picker does the same.

## Initialize a workspace

ctrlyoke keeps workspace-level files such as settings, templates, scripts, prompts, attachments, and logs in a `.ctrlyoke` folder.

**With `ctrlyoke server`**, there is nothing to do: starting the server in a folder creates `.ctrlyoke/` there without asking.

**In VS Code**, the first time you open the panel in a workspace that has no `.ctrlyoke/` folder, the dashboard asks **Initialize ctrlyoke here?** Click **Initialize ctrlyoke** to continue. The dashboard stays covered by this prompt until you do. A browser dashboard served by the extension shows the same prompt.

![The Initialize ctrlyoke here? prompt covering the dashboard, explaining the .ctrlyoke folder, with an Initialize ctrlyoke button](/screenshots/initialize-prompt-800x1600.png){.panel-shot}

Right after you initialize a workspace from this prompt, the dashboard shows **One quick tip**:
the panel lives in the secondary side bar, and you can drag its tab to the bottom panel for a
wider layout. Click **Got it** to continue.

You can also run the command directly in VS Code at any time:

```text
Command Palette → ctrlyoke: Initialize Workspace
```

Initializing creates `.ctrlyoke/` and a self-ignoring `.gitignore` inside it — nothing else, so initializing does not leave your Git worktree dirty. Subdirectories such as `prompts/`, `scripts/`, `templates/`, `agents/`, and `skills/` are created on demand the first time you add something to them.

### A VS Code window with no folder open {#a-window-with-no-folder-open}

ctrlyoke needs a folder to work in. In a VS Code window with no folder open, the dashboard shows
**Open a folder to use ctrlyoke** with **Open Folder…** and **Open Recent…** buttons, and nothing
runs or is written until you choose one. Once a folder opens, VS Code restarts its extensions, and
the dashboard continues with the initialize prompt above if that folder has no `.ctrlyoke/` yet.
The extension's browser dashboard server needs a folder too, so it does not start in such a window.

## The command-line tool

The `ctrlyoke` command that starts the standalone server also runs and validates workflows from a
terminal or CI. The extension includes it: in VS Code's integrated terminals it is
already on `PATH`, so `ctrlyoke run`, `ctrlyoke validate`, `ctrlyoke server`, and the other
commands work there with no setup. Nothing is added to your system `PATH`.

To use the CLI anywhere else (another terminal, CI, a server or a container), install it from
npm:

```bash
npm install -g ctrlyoke
```

If you also use the extension, install the extension's exact version, so both copies read and
write shared state the same way:

```bash
npm install -g ctrlyoke@<extension version>
```

When you run `ctrlyoke server`, you can agree to check the npm registry for
updates shortly after startup and about once a day. The **Check for updates
automatically** setting is in Settings → About; **Check for updates** there
runs a one-time check. When the dashboard reports an update, install the
version it shows with `npm install -g ctrlyoke@<version>`, then stop and start
the server again, or restart its service, to run it. **Restart server** in
Settings only restarts the current version.

**ctrlyoke: Install CLI for Use Outside VS Code** opens a terminal with that command typed in for
you to review and run. For a one-off run, `npx ctrlyoke@<version> …` works without installing.

See [CLI overview](/cli/) for how the two copies coexist, and [CLI in CI](/cli/ci) for pipelines.

## Uninstall {#uninstall}

Almost everything ctrlyoke writes outside your workspaces is removed when the run that wrote it
ends. The exception is the [status line](/guide/usage-and-stats#status-line): ctrlyoke points the
global settings of Claude Code, Copilot, Qwen Code and Antigravity at scripts it keeps in
`~/.ctrlyoke/bin/`, and that stays in place between runs (see
[Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#status-line)).

Uninstalling ctrlyoke takes this back out. Each harness gets back the status line command it had
before ctrlyoke, or loses the setting if it had none, and `~/.ctrlyoke/bin/` is deleted. A status
line you changed yourself after ctrlyoke installed its own is left alone.

The VS Code extension and the npm CLI share the status line, so it is removed only when the last
ctrlyoke installation goes. If you uninstall the extension but keep the npm CLI, or the other way
round, the status line stays for the copy you kept. It is removed when that copy is uninstalled
too, whichever order you do it in.

### The VS Code extension

If several editors have ctrlyoke, each one counts as an installation, so the status line stays until you
uninstall it from the last one. Uninstall ctrlyoke from an editor before you delete the editor itself.
Otherwise its leftover extension folder still counts.

Uninstall ctrlyoke from the Extensions view, then restart VS Code. VS Code finishes removing an
extension the next time it starts, and that is when ctrlyoke's cleanup runs.

### The npm CLI

npm runs no cleanup when it removes a package, so run
[`ctrlyoke uninstall`](/cli/ctrlyoke#ctrlyoke-uninstall) first:

```bash
ctrlyoke uninstall
npm uninstall -g ctrlyoke
```

If you only used `npx`, run `npx ctrlyoke uninstall`. There is no global package to remove.

### What is kept

Uninstalling leaves your data, so reinstalling picks up where you left off:

- `~/.ctrlyoke/`, with your user settings, run history and trust decisions (or the folder
  `CTRLYOKE_HOME` points to)
- each workspace's `.ctrlyoke/` folder
- [managed secrets](/workflows/secrets), which live in your operating system's credential store
  (or, on a machine without one, in `secrets.json` in that same folder). Remove them with
  `ctrlyoke secret rm <NAME>` before uninstalling.

Delete those folders yourself to remove everything.
