# Settings

ctrlyoke keeps its settings in its own JSON files, not in VS Code's settings. The dashboard's
Settings drawer edits those files for you, and the CLI reads the same ones, so a value set in
one place applies everywhere.

This page covers where settings live and how they combine. For every setting, its default and
what it does, see the [settings reference](/reference/settings).

## Settings files

| Scope     | File                                  | Use it for                                                  |
| --------- | ------------------------------------- | ----------------------------------------------------------- |
| User      | `~/.ctrlyoke/settings.json`           | Your own preferences, on every project on this machine      |
| Workspace | `<workspace>/.ctrlyoke/settings.json` | Project choices you want to share with the team through Git |

Both files are optional. A setting that neither file names uses its built-in default.

If you open your home directory as the workspace, both rows name the same file,
`~/.ctrlyoke/settings.json`. ctrlyoke then treats it as your user settings only. The Settings
drawer shows **User (home directory)** instead of the scope switch, and MCP Manager and Agents &
Skills Manager list your files once, as user. Steps still write the harness config they find by
its place in the workspace, such as Antigravity's `.agents/mcp_config.json` or Copilot's
`.github/hooks/` files. In the home directory those files sit in your user folders, where other
sessions of that harness can see them until the step ends. A warning in the step output and in
dry run lists them. Open a project folder to keep those edits inside the project.

A few other things change in the home directory. `@` file search skips private and bulky folders
such as `.ssh`, `.aws`, `AppData`, `Library`, OneDrive and package caches. If your home directory
is a Git repository (a dotfiles setup), the `.ctrlyoke/.gitignore` written when you initialize
ctrlyoke there keeps only your settings, workflows, templates, scripts, agents, skills and MCP
registry visible to Git. Managed worktrees of that repository need `worktrees.root` set to a
folder outside your home directory.

The files accept comments and trailing commas. Saving a setting from the Settings drawer rewrites
the file as plain JSON, so comments in it don't survive an edit from the dashboard. VS Code
validates both files against ctrlyoke's settings schema as you type. Changes made by hand, the CLI,
or another VS Code window are picked up by running commands and refresh the open Settings drawer.
Settings used to start the hosted server take effect the next time it starts; `server.autoStart`
is read when the extension activates, so changing it requires reloading the window. Server
settings remain available at workspace scope. Values committed in a workspace settings file that
enable auto-start, bind beyond loopback, or name TLS certificate/key files need approval before
they take effect. Values you save from **Settings → Server**, including generated certificate
paths, are trusted automatically.

If a file isn't valid JSON, ctrlyoke ignores it (as if it were empty) and refuses to save changes
to it, so it never overwrites the only copy of your settings. Fix the file by hand.

## How the scopes combine

ctrlyoke starts from the defaults, applies the user file on top, then the workspace file:

```text
built-in defaults  →  user settings.json  →  workspace settings.json  →  CLI flags
```

- **Objects merge key by key.** A workspace file that sets only `execution.scriptTimeoutSec`
  changes that one value and keeps every other `execution` setting from your user file.
  `modelPricing` follows the same rule: user and workspace rates combine per harness and model,
  and a workspace rate wins when both files define the same model. The Model Pricing editor
  shows and saves only the selected scope's rates.
- **Arrays replace.** A list set in the workspace file replaces the user file's list as a whole;
  the two are not combined. There are two exceptions. `spelling.words` combines the words from
  both files. `permissions.trustedExternalRoots` (the folders you can open) combines the
  roots from both files, and the workspace's roots still need your approval before ctrlyoke
  reads from them.
- **CLI flags apply last.** Options such as `--timeout` and `--script-timeout` override both
  files for that one command and are never written back. See [CLI](/cli/ctrlyoke).

### User-only settings

Some settings describe your machine rather than the project, so a workspace file can't set them:

- `storage` (where run history is kept)
- `worktrees` (where managed worktrees are created)
- `statusLine`
- `usageTracking.enabled`
- `languageServers.idleShutdownMinutes`, `languageServers.maxRunning` and
  `languageServers.startOnLaunch`

If a workspace file sets one of these, ctrlyoke ignores that value and uses your user setting
instead. The Settings drawer won't save them at workspace scope. Where a tab shows one, such as
the worktree root, its control is disabled at workspace scope, with a note to switch to **User**.

### Workspace settings that run programs

A workspace file comes from the repository, so anyone who can commit to it could choose what runs
on your machine. Settings that launch a program therefore take effect from a workspace file only
after you approve them:

- `terminal.shellExecutable`
- `defaults.additionalArgs`
- `defaults.hooks`
- `defaults.mcpServers` entries that start a local command
- `defaults.endCondition` and `defaults.preCondition`
- `defaults.toolPermissions`, when it grants more than your user setting; a value that only
  narrows your permissions applies without asking
- `defaults.sandbox` and `defaults.sandboxMode`, when they're less contained than your user
  setting; a stricter value applies without asking
- `defaults.worktree`, when it names a `setup` command different from your user setting's
- `defaults.trustedExternalRoots`, when it gives agents more
  [outside folders](/workflows/permissions#trusted-external-roots) than your user setting
- `server.autoStart`, when enabled
- `server.bindAddress`, when it is not a loopback address
- `server.tls.certPath` and `server.tls.keyPath`, when non-empty

The first time ctrlyoke finds one, it asks which values to trust and shows each complete value,
including the full command, arguments and environment variables. Unchecked values stay blocked,
and your own user setting applies instead. Approval is recorded per workspace and per value, so a
later commit that changes the value asks again. A value identical to your own user setting never
needs approval, and a value you save at workspace scope from the Settings drawer counts as
approved. To change an earlier answer, run **ctrlyoke: Review Workspace Settings That Run
Programs**.

## The Settings drawer

Open it from the gear button (**Settings**) in the dashboard header.

![Settings on the General tab with the scope switch on Workspace: Step identity colors, set to Harness, shows a workspace badge](/screenshots/settings-scopes-1800x1312.png)

- **Scope switch.** **User** and **Workspace** in the title bar choose which layer's scalar
  values you see and edit. The drawer opens on **User**. In MCP Manager and Agents & Skills,
  the switch chooses where new items go; existing items are edited where they live.
- **Inherited values.** If the selected layer doesn't set a value, the control shows the
  inherited value dimmed or as a placeholder, with an **inherited from user** or **default**
  label. Its tooltip names the source and value. When the other layer sets the value too, an
  **also set in user** or **also set in workspace** hint switches to it. The first change writes a value to the selected
  layer; the font size stepper starts from the inherited value.
- A committed workspace value hidden because it is pending approval or denied is labeled
  **Workspace value pending approval** or **Workspace value denied**. Editing it asks before
  replacing the value in `.ctrlyoke/settings.json`; canceling leaves the committed value intact.
- **Reset.** Hover a setting set at the selected scope to show its Reset button. Reset removes
  that layer's value, even if the other layer also sets it, so it inherits again. Clearing a text
  field removes its value unless that would reveal a non-empty inherited value, in which case it
  saves an empty value. Clearing a number field removes its value.
- **Search.** The search button, or **Ctrl+F**, finds settings across every tab. Each tab shows
  how many matches it holds.
- **Open settings file.** Opens the `settings.json` for the selected scope in the editor.

The drawer has 18 tabs:

| Group        | Tabs                                                          |
| ------------ | ------------------------------------------------------------- |
| Core         | General, Workflow Defaults, Templates                         |
| Execution    | Execution, Worktrees                                          |
| Output       | Terminal, Status Line, Commit Message                         |
| Security     | Secrets                                                       |
| Integrations | Server, Agent & Skills Manager, MCP Manager, Language Servers |
| Insights     | Notifications, Stats & Usage                                  |
| Advanced     | Advanced                                                      |
| Account      | License, About                                                |

**Execution** holds the timeouts, how unresolved context references are handled, and the queue
limits. **Advanced** holds settings most people never change: run retention and history storage,
prompt temp files, ctrlyoke's MCP mode, coordination limits and diagnostic logging.

**About** shows ctrlyoke's version, how it was installed, the Node.js version, and the package
folder. For each harness it shows the installed version, the oldest supported version
(**Minimum**), and the version ctrlyoke was checked against (**Tested with**). A harness older
than the minimum gets a warning. The copy button copies all of this for a bug report. In
`ctrlyoke server`, About also shows the update status and last check time, **Check for updates**,
and **Check for updates automatically**. The automatic check is a user setting and only runs
after you agree.

In **Language Servers**, the Command field accepts quoted arguments. Wrap an argument that
contains spaces in single or double quotes, for example:
`"C:\Program Files\nodejs\node.exe" server.js --stdio`.

**Workflow Defaults** uses the same Harness, Definitions, Validation, MCP, Hooks and Permissions pages
as the [workflow properties panel](/workflows/properties-panel). Values there are the `defaults.*`
settings, which every workflow inherits unless the workflow or step sets its own. Its Permissions
tab also holds **Folders you can open** and **Folders agents get by default**. See
[Trusted external folders](/workflows/permissions#trusted-external-roots).

**Templates** lets you choose the default template for New Workflow and save variable values for
each template. The drawer's User/Workspace scope switch applies here too. Saved values fill in
when you create a workflow from that template; variable defaults authored by the template
remain available when you clear a saved value. See
[Templates](/workflows/templates#saved-variable-values). Its **Community templates** column, beside
**Defaults** on a wide screen and below it on a narrow one, installs templates from the community
library into the selected scope; see
[Community templates](/workflows/templates#community-templates).

**Settings → Workflow → Definitions** holds the condition, worktree and step preset
libraries used by workflows. **Manage presets…** in the [Add step menu](/guide/dashboard#add-step-menu) opens the Step Presets card there. It lists the
built-in presets, which are read-only but can be duplicated, then the labelled User and Workspace
library presets. A library preset written in `settings.json` under a built-in's name replaces that
built-in everywhere: the card shows it as an editable library row in the built-in's place, and
deleting it brings the built-in back. You can edit, rename and delete any library preset in the scope that holds it;
Add and Duplicate create presets in the selected scope. If both scopes have the same name, the
row edits or deletes the selected scope's copy first. A row shows the preset's type, description, whether it is hidden
from agents, and the first line of its step. Expand a row to edit its description, its params
(type, description, default; a param with no default is required) and whether agents can queue it
with `append_step`. **Edit step** opens the preset's step in the step editor, under an "Editing
preset" banner, with every harness, model, condition and script control a queue step has; **Save**
writes the step back to the preset (keeping its description, params and agent setting) and
**Cancel** discards the edit. Each change writes one `stepPresets` entry in that scope's
`settings.json`. Workspace presets from a workspace you have not trusted are not shown.

If a settings file was written by a newer version of ctrlyoke, the drawer shows **These settings
use a newer format. Update ctrlyoke to edit them.** and stays read-only until you update.

## Run history and `CTRLYOKE_HOME`

By default, run history is kept under your home folder (`~/.ctrlyoke/projects/`), not in the
workspace. `storage.runHistoryLocation` set to `workspace` keeps it in `<workspace>/.ctrlyoke/`
instead. It is a user-only setting and takes effect after a window reload; existing history is
not moved.

The `CTRLYOKE_HOME` environment variable moves ctrlyoke's per-machine state folder, including
user-scope run history, somewhere other than `~/.ctrlyoke`. It does **not** move your user
settings: those are always read from `~/.ctrlyoke/settings.json`.

## Multi-root workspaces

The workspace file lives in the `.ctrlyoke` folder of the workspace root, which ctrlyoke picks in
this order:

1. The `ctrlyoke.workspaceDirectory` VS Code setting, if set.
2. The folder containing the `.code-workspace` file, when one is open.
3. The first workspace folder.

`ctrlyoke.workspaceDirectory` is the only ctrlyoke setting kept in VS Code's own settings, because
ctrlyoke needs it to find `.ctrlyoke/settings.json` in the first place. It accepts an absolute
path or a path relative to the `.code-workspace` file, and supports `${workspaceFolder}` and
`${workspaceFolder:Name}`. If it resolves outside the open workspace folders and the
`.code-workspace` file's directory, ctrlyoke keeps using it for state but asks for a one-time
external-root approval before it can grant file access under that location. An untrusted VS Code
workspace cannot set this value.

The **Workflow Defaults > Definitions** page includes a **Worktree presets** card for the library and new-workflow defaults. See [Worktree preset library and defaults](/workflows/worktrees#preset-library-and-defaults).
