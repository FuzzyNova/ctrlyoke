# Permissions

A harness asks before it runs a shell command, writes a file or calls a tool. In
an unattended workflow nobody is there to answer, so ctrlyoke decides up front
what each step may do and passes that to the harness as command-line flags.

Two settings control this:

- **Tool permissions** (`toolPermissions`): which tools the harness may use
  without asking.
- **Trusted external folders** (`trustedExternalRoots`): which folders outside
  the workspace you can open, and which agents get.

```yaml
toolPermissions:
  mode: custom
  allowedTools:
    - write
    - shell(npm test)
    - shell(git diff:*)
  deniedTools:
    - shell(git push:*)
steps:
  - prompt: Fix the failing test in @src/api/users.test.ts.
```

## Permission modes

| Mode                  | Dashboard label                    | What the harness may do                                                                                                                                |
| --------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dangerouslyAllowAll` | Dangerously Allow All (yolo)       | Everything, with no approvals and no deny list. Each harness's own "skip all permissions" flag.                                                        |
| `allowAll`            | Allow All                          | Everything except the **Denied Tools** list. This is the default.                                                                                      |
| `auto`                | Auto (harness judges each request) | The harness's safety judge approves or blocks each request. Denied tools stay blocked; allowed tools are pre-approved but do not limit other requests. |
| `custom`              | Custom                             | The **Allowed Tools** list, minus the **Denied Tools** list. Anything else is left to the harness to ask about.                                        |
| `none`                | None                               | ctrlyoke passes no permission flags at all. The harness uses its own configuration, such as `~/.claude/settings.json`.                                 |

`none` does not deny anything. It hands the decision back to the harness, so
use it when you already manage permissions in the harness itself. Setting
`toolPermissions: null` behaves the same as `mode: none`.

Modes in safety order: `dangerouslyAllowAll`, `allowAll`, `auto`, `custom`,
`none`. Codex Auto can be wider than Custom: its reviewer may approve an
escalation out of the sandbox, while headless Custom has no escalation path.

In the dashboard, set the mode on the **Permissions** tab of the
[workflow properties panel](/workflows/properties-panel#permissions), or from the
Permissions quick picker in the prompt editor's footer.

![Permissions tab in Custom mode with allowed and denied tool lists](/screenshots/permissions-tab-800x1600.png){.panel-shot}

### Headless runs

A [headless](/reference/settings#defaults-executionmode) step has no terminal, so an approval
prompt needs a connected dashboard to be answered. By default, `custom` mode denies a tool
that is not on the allow list, and an `auto` judge escalation is also denied.

#### Asking for headless tool approvals

Headless Claude Code, Qwen Code, Copilot CLI 1.0.112+, and OpenCode 2.3.0+ `custom` steps can
show an approval card in the dashboard instead. OpenCode requires its private standalone server;
OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests. Set
`toolPermissions.headlessApprovals` to `ask` on the workflow, step or
[`defaults.toolPermissions`](/reference/settings#defaults-toolpermissions):

```yaml
toolPermissions:
  headlessApprovals: ask
  headlessApprovalTimeoutSec: 60
```

A workflow that leaves these out copies them from `defaults.toolPermissions` when a run starts,
like the permission mode, so changing the setting doesn't affect a run already in progress. A step
that leaves them out uses the workflow's values.

The card shows the tool and its input, and offers **Allow once** or **Deny** with an optional
message. An unanswered request is denied when the timeout expires; with no dashboard connected,
ctrlyoke denies it immediately. Claude and Qwen also apply this to human escalations from their
`auto` judges. OpenCode resolves an approval as a one-request `once` or `reject`, never `always`.
Copilot `auto` stays on `--assisted-approval` and does not use ACP. It does not add an allow-always
option. Copilot ACP cannot forward a custom denial message to the model, so that note remains in
the dashboard.

Other headless harnesses, OpenCode versions before 2.3.0, and Copilot versions before 1.0.112
continue to deny approval requests.
ctrlyoke warns once when a headless step starts with a mode other than `allowAll` or
`dangerouslyAllowAll`. That includes `auto`, because its judge can refuse a request. Turn the warning off with
[`ui.showHeadlessPermissionWarning`](/reference/settings#ui-showheadlesspermissionwarning).

For CI, see [Tool permissions on CI](/cli/ci#tool-permissions).

Claude Auto is available on Opus 4.6+, Sonnet 4.6+, Haiku 5.5 and Fable
models on the Anthropic API; eligibility is stricter on Bedrock, Google's Agent
Platform and Foundry. With any other model Claude refuses every request the
allow list doesn't cover, without reporting an error.

Copilot Auto is headless only. Interactive Copilot falls back to Custom because
its per-run assisted flag is unsupported there. A global
`defaultPermissionMode: "assisted"` setting also turns on the judge for
interactive Custom steps, where the allowed-tools list no longer limits what
the judge may approve. Use `/permissions assisted` for the current session
when you want Copilot Auto interactively, rather than setting that global
default. If you need Custom's manual approval for the current session, use
`/permissions default`; there is no per-run CLI flag that overrides the global
setting. Copilot's judge approves only what your own message asks for, so
ctrlyoke sends the step's prompt inline on stdin. If you turn that off with
`execution.inlineGeneratedPromptOnStdin: false`, the judge sees only a file
reference and often refuses commands the prompt asks for; put commands a
Copilot Auto step must run in its allow list in that case.

#### Using a harness's Auto mode on ctrlyoke 0.7.1 or earlier

Set `mode: none` and add the harness flag through `additionalArgs`:

| Harness     | `additionalArgs` recipe                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| Claude      | `--permission-mode auto`                                                                 |
| Copilot     | `--assisted-approval` (headless only)                                                    |
| Codex       | `-c approvals_reviewer=auto_review`; headless also needs `-c approval_policy=on-request` |
| Qwen        | `--approval-mode auto --allowed-tools ShellTool` (headless)                              |
| Antigravity | No flag needed on 1.5.7+; it starts in Auto by default                                   |

This bypasses ctrlyoke's deny list, including denied MCP tools, so use the
first-class `auto` mode after upgrading.

## Tool patterns

**Allowed Tools** and **Denied Tools** are lists of patterns. A pattern is a
tool name, optionally followed by arguments in parentheses:

| Pattern                     | Matches                                                 |
| --------------------------- | ------------------------------------------------------- |
| `write`                     | Creating and writing files                              |
| `shell(npm test)`           | Exactly the shell command `npm test`                    |
| `shell(git add:*)`          | Any shell command that starts with `git add`            |
| `shell`                     | Every shell command                                     |
| `mcp__github__create_issue` | One tool from an MCP server: `mcp__<server-id>__<tool>` |

- `shell` and `bash` are the same tool. Other common names are `write`,
  `edit`, `read`, `glob`, `grep` and `webfetch`.
- `:*` at the end of the arguments matches anything after that prefix. A `*`
  must be inside the parentheses: write `shell(*)`, not `shell*`.
- **Denied Tools always wins.** A command that matches both lists is denied.
- ctrlyoke translates each pattern into the harness's own syntax. For example,
  Claude Code receives `shell(git add:*)` as `Bash(git add:*)`.
- Copilot CLI always allows read-only tools (`read`, `grep` and similar), so
  they are dropped from Copilot's lists.

The list editor in the dashboard suggests tool names as you type and marks a
pattern it can't parse: an unclosed parenthesis or invalid syntax is an error,
and a wildcard outside parentheses is a warning.

### The default lists

The [`defaults.toolPermissions`](/reference/settings#defaults-toolpermissions)
setting starts in `allowAll` mode with a short deny list, plus a starter allow
list for when you switch to `custom` mode. `allowAll` ignores the allow list.

The starter allow list covers everyday development commands: `write`,
`git status`, `git diff`, `git show`, `git log`, `git add`, `git commit`,
`git mv`, `git rm`, `npm`, `yarn`, `pnpm`, `node` and `npx`. It's meant to get
an unattended `custom` run working, not to lock it down. `node`, `npx` and
package-manager scripts can run any code, so with this list `custom` is close
to `allowAll`. To restrict a workflow, replace the list with only the commands
it needs, such as `shell(npm test)` instead of `shell(npm:*)`.

The deny list covers commands that git can't undo or that reach beyond your
machine: `sudo`, `git push`, `git reset --hard`, `git checkout`,
`git restore`, `git clean`, `npm publish`, `yarn publish`, `pnpm publish` and
`kubectl delete`. It doesn't deny deleting files. Agents delete and rename
files as a normal part of development, and a denied `rm` only sends them to an
equivalent `node` or `python` command.

A deny list catches an agent's usual command. It is not a security boundary,
because an agent can reach the same result another way. If you need a hard
boundary, run the harness in a container or sandbox. Inside one,
`dangerouslyAllowAll` is a reasonable choice. Copilot CLI, Claude Code,
OpenCode, Qwen Code and Antigravity enforce supported deny entries. Codex
enforces only its MCP tool entries (see
[How each harness applies them](#how-each-harness-applies-them)). Because
nobody chose the default list, a harness that can't enforce it shows an
information note rather than a compatibility warning. Once you change the list,
it warns.

Edit the defaults in **Settings → Workflow Defaults → Permissions**.

## Sandboxing {#sandboxing}

Tool permissions control **approval**: which actions can run without asking.
Sandboxing controls **containment**: where terminal commands can write. They
are separate controls, and `sandbox` takes one of three values:

| Value   | Shown as | What ctrlyoke passes the harness                                                     |
| ------- | -------- | ------------------------------------------------------------------------------------ |
| `true`  | On       | Its sandbox flags, set by `sandboxMode`. Fails on a harness that can't sandbox       |
| `false` | Off      | Its off switch, which also turns off a sandbox enabled in the harness's own settings |
| `null`  | None     | No sandbox flags at all, so the harness's own settings and `config.toml` decide      |

When a step leaves `sandbox` out, it inherits the workflow's value, then the
`defaults.sandbox` setting. The shipped default is `false` (Off).

`sandboxMode` sets how strict On is:

- `workspace-write` (the default) lets terminal commands write the workspace,
  approved external roots, temp directories and the harness's own caches.
- `read-only` lets them write none of the workspace. Codex runs
  `-s read-only`, which covers its file edits too. Claude Code denies Bash
  writes to the workspace; its built-in Write and Edit tools still follow
  tool permissions.

`sandboxMode` inherits like `sandbox` (step, workflow, `defaults.sandboxMode`)
and has no effect unless `sandbox` resolves to `true`; diagnostics note a
`sandboxMode` set where that isn't the case.

Containment covers where terminal commands can write. **ctrlyoke does not
control network access**: it is set by each harness's own sandbox settings, as
the table shows. Harness file tools and MCP servers may have different
boundaries.

Codex declares exact support for this terminal-containment contract. Claude is
partial: its Bash commands are contained, but its built-in Write and Edit tools
can still change outside files when tool permissions allow them (verified on
macOS with Claude Code 2.1.317). Network policy is separate from these ratings.

On Windows, Claude Code has no Bash sandbox, so it is treated like a harness
that can't sandbox: a `true` written in the workflow or a step fails before
launch, and one inherited from `defaults.sandbox` only warns. Codex's Windows
sandbox contains writes but does not block network access.

| Harness                                   | On (`true`)                                                                                       | Off (`false`)                              | Network when On                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| [Codex](/harnesses/codex-cli)             | `-s workspace-write` or `-s read-only`, with the workspace's Git directories as writable roots    | `-s danger-full-access`                    | Off unless `sandbox_workspace_write` in `config.toml` enables it; always on under Windows |
| [Claude Code](/harnesses/claude-cli)      | `--settings` turns on the Bash sandbox, requires it to be available and limits where it can write | `--settings` with `sandbox.enabled: false` | Set by `sandbox.network` in Claude's settings files                                       |
| [Copilot CLI](/harnesses/copilot-cli)     | Not supported: its sandbox also blocks ctrlyoke's MCP server and hooks                            | `--no-sandbox`                             | —                                                                                         |
| [Qwen Code](/harnesses/qwen-cli)          | Not supported: its sandbox wraps the whole CLI and its helpers                                    | `--sandbox=false` and `QWEN_SANDBOX=false` | —                                                                                         |
| [Antigravity](/harnesses/antigravity-cli) | Not supported: its sandbox makes the workspace read-only                                          | Nothing to turn off                        | —                                                                                         |
| [OpenCode](/harnesses/opencode-cli)       | Not supported: no per-run terminal sandbox is available                                           | Nothing to turn off                        | —                                                                                         |

A `true` written in the workflow or a step fails the step before launch
whenever ctrlyoke can't honor it, on an unsupported harness or when the
sandbox is otherwise unavailable. A `true` inherited from `defaults.sandbox`
only warns on those harnesses and passes nothing, so you can turn the sandbox
on everywhere and still run steps on harnesses that can't sandbox.

Off and None can't override a policy your administrator manages: a managed
Claude Code settings file, a Copilot organization policy, or Qwen's
`tools.executionSandbox` setting still apply.

For example, turn containment on for every step and keep one read-only:

```yaml
sandbox: true
steps:
  - name: review
    prompt: Review the code and report problems without changing anything.
    sandboxMode: read-only
  - name: install
    prompt: Install the project dependencies.
```

### External roots and the sandbox {#external-roots-and-the-sandbox}

The [external folders agents get](#trusted-external-roots) are handed
to the harness as extra directories, and to its sandbox as extra writable
places. A root never overrides the sandbox, and the sandbox never blocks an
approved root, except in read-only mode:

| Sandbox               | Codex                                                      | Claude Code                                                                       |
| --------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| On, `workspace-write` | Terminal commands can write each root (`--add-dir`)        | Bash can write each root (`sandbox.filesystem.allowWrite`)                        |
| On, `read-only`       | Roots are not passed; terminal commands can write nothing  | Bash writes to each root are denied; Write and Edit still follow tool permissions |
| Off                   | Roots are passed, but terminal commands can write anywhere | Roots widen the file tools' reach; Bash can write anywhere                        |
| None                  | Roots are passed and `config.toml` decides the mode        | Claude's own settings decide                                                      |

So a workflow's `trustedExternalRoots` limits where **terminal commands** can
write only while `sandbox` resolves to On. With the sandbox Off or None, the
list still limits which outside directories ctrlyoke and the harness's file
tools are given, but a shell command can write anywhere your account can.

Under None, interactive Codex refuses to start when your `config.toml` sets
`sandbox_mode = "read-only"` and the workflow has any approved external root
(`codex exec` ignores the roots instead). Use `sandbox: true` with
`sandboxMode: read-only` for that combination.

A workspace `defaults.sandbox` that is less contained than your own value
(`false` or `null` while yours is `true`, or `false` while yours is `null`)
waits for your approval before it applies. So does a workspace
`defaults.sandboxMode: workspace-write` while yours is `read-only`. A more
contained workspace value applies without asking.

## Which level wins

`toolPermissions` can be set in three places. The first one that is set wins:

1. the step's own `toolPermissions`
2. the workflow's `toolPermissions`
3. the `defaults.toolPermissions` setting

The winning object is used **as a whole**; its fields are not merged with the
levels below. A step that sets only `mode: custom` gets empty allow and deny
lists, not the workflow's lists. A `toolPermissions` object without a `mode` is
treated as `allowAll`.

```yaml
toolPermissions:
  mode: allowAll
  deniedTools: [shell(git push:*)]
steps:
  - name: plan
    prompt: Read the codebase and write a plan to plan.md.
    toolPermissions:
      mode: custom
      allowedTools: [write]
      deniedTools: [shell]
  - name: implement
    prompt: Implement the plan in plan.md.
```

The `ctrlyoke` CLI can override the workflow level for one run with
`--permission-mode`, `--allow-tool` and `--deny-tool`. See
[Tool permissions](/cli/ctrlyoke#tool-permissions).

## How each harness applies them

Each mode reads only some of the lists, whatever harness runs the step:

| Mode                  | Allowed Tools                | Denied Tools |
| --------------------- | ---------------------------- | ------------ |
| `dangerouslyAllowAll` | ignored                      | ignored      |
| `allowAll`            | ignored                      | applied      |
| `auto`                | pre-approval; does not limit | applied      |
| `custom`              | applied                      | applied      |
| `none`                | ignored                      | ignored      |

A list the mode ignores is not passed to the harness and never produces a
compatibility warning. Not every harness can enforce every individual pattern.
Antigravity translates supported patterns for `custom` and `allowAll`; in
`allowAll`, it auto-approves tools while enforcing the deny list. Its web-search
deny cannot be enforced because agy's `search_web` tool is ungated. It has no
separate list/search tools, so denies for `glob`, `grep`, `ls`, `list`,
`list_directory` and `lsp` cannot be enforced either. An allowed `write` also
allows reads because agy's `write_file` permission implies `read_file`. No mode
adds agy's `--sandbox`. A workflow `additionalArgs` value that
contains `--settings` takes precedence over ctrlyoke's settings and disables
the permission translation. Codex ignores the allow list. From the deny list
it enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow
attaches, which it receives as that server's `disabled_tools`. It can't enforce
an entry for a server configured only in Codex's own `config.toml`, a wildcard
tool name, or a shell pattern.

| Harness                                   | `dangerouslyAllowAll`                   | `allowAll`                                           | `auto`                                                                                  | `custom`                                                                 |
| ----------------------------------------- | --------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [Copilot CLI](/harnesses/copilot-cli)     | `--yolo`                                | `--allow-all-tools` plus deny rules                  | Headless: `--assisted-approval` plus allow/deny rules; interactive falls back to Custom | allow/deny rules                                                         |
| [Claude Code](/harnesses/claude-cli)      | `--dangerously-skip-permissions`        | `bypassPermissions` plus deny rules                  | `--permission-mode auto` plus allow/deny rules; eligible models only                    | Headless `dontAsk`; interactive `default`; allow/deny rules              |
| [Codex](/harnesses/codex-cli)             | `-a never`                              | `-a on-request` plus MCP deny rules; manual reviewer | auto reviewer plus `on-request`; may approve sandbox escalation                         | `-a on-request` plus MCP deny rules; manual reviewer; allow list ignored |
| [OpenCode](/harnesses/opencode-cli)       | no permission block (OpenCode defaults) | allow everything plus deny rules                     | Unsupported; falls back to Custom                                                       | ask, allow list, deny list                                               |
| [Qwen Code](/harnesses/qwen-cli)          | `-y`                                    | `auto-edit` plus deny rules                          | `--approval-mode auto` plus allow/deny rules                                            | `default` plus allow/deny rules                                          |
| [Antigravity](/harnesses/antigravity-cli) | `--dangerously-skip-permissions`        | `always-proceed` plus deny rules                     | settings `agentMode: auto` plus allow/deny rules                                        | settings allow/deny rules                                                |

Antigravity command allow rules match the entire raw command line. A command
chain containing an allowed command plus anything else is not allowed piecemeal.
In `custom`, an unlisted command is left for agy to review, so headless runs
soft-deny it. Its `--settings` file also includes the user's global allow/deny
rules; project and shared rules remain in force. See
[Antigravity CLI permissions](/harnesses/antigravity-cli#permissions).

For example, `allowAll` with [the default lists](#the-default-lists) starts
Claude Code with:

```text
--permission-mode bypassPermissions --tools default
--disallowedTools "Bash(sudo:*)" "Bash(git push:*)" "Bash(git reset --hard:*)" ...
```

The deny list is translated to Claude's syntax and the allow list is left out.

OpenCode receives its permissions through `OPENCODE_CONFIG_CONTENT` rather than
flags; see [Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#opencode-cli).
In `none` and `dangerouslyAllowAll`, OpenCode's own setting decides whether it
may use folders outside the workspace: OpenCode 1 asks and OpenCode 2 allows.
See [Folders outside the workspace](/harnesses/opencode-cli#outside-the-workspace).
Codex's `-a` approval flag is passed only in interactive runs; `codex exec`
never asks. Its `-s` sandbox flag comes from [`sandbox`](#sandboxing) alone, in
every permission mode, so a denied `write` or `shell` is reported as not
enforced rather than turning the sandbox read-only. Use `sandboxMode: read-only`
for that.

Claude Code's `custom` mode uses `dontAsk` in headless runs, which denies tools
that are not pre-approved, and the `default` mode in interactive runs, which
asks before using them. ctrlyoke passes that mode explicitly, so a
`permissions.defaultMode` such as `bypassPermissions` in your Claude settings
does not turn off the prompts. Claude's own settings allow rules still count as
pre-approved, so an allow rule configured there can expand the effective allow
list.

The [compatibility matrix](/harnesses/compatibility) records which harness
enforces each list.

### Workflows that mix harnesses

When a workflow's steps run on different harnesses, the Permissions tab shows a
note under each list naming the harnesses that won't enforce it. The Sandbox row
shows an error when the selected harness can't sandbox. A `sandbox: true`
written in the workflow or step is an error on an unsupported harness in
compatibility diagnostics and Dry Run, and launch fails closed; one inherited
from `defaults.sandbox` is a warning. A step with a permission mismatch records a
compatibility warning when it starts. A
list the mode ignores never warns: `dangerouslyAllowAll` skips both lists, and
`allowAll` skips the allow list.

## Trusted external folders {#trusted-external-roots}

Files in your workspace are always allowed. For folders outside it, ctrlyoke
asks two separate questions:

| Question                                 | Setting                            |
| ---------------------------------------- | ---------------------------------- |
| Which outside folders can **you** open?  | `permissions.trustedExternalRoots` |
| Which outside folders do **agents** get? | `defaults.trustedExternalRoots`    |

The two answers often differ. You may want to read files in `~/.claude` or
`~/.copilot`, but an agent that can edit them can change the hooks and settings
of later sessions. So you can open many folders and give agents only one:

```json
{
  "permissions": {
    "trustedExternalRoots": ["/Users/me/.claude", "/Users/me/.copilot"]
  },
  "defaults": {
    "trustedExternalRoots": ["/Users/me/Shared Documents"]
  }
}
```

`defaults.trustedExternalRoots` is what agents get when a workflow sets no list
of its own:

| Value                 | In Settings             | Agents get                            |
| --------------------- | ----------------------- | ------------------------------------- |
| `"all"` (the default) | **All folders I trust** | Every folder you trust                |
| A list of folders     | **Custom**              | Exactly those folders, not the others |
| `null`                | **None**                | No outside folders                    |

You can also open every folder that agents get by default, so you never need to
enter a folder twice. A change applies from the next step, also in existing
workflows and runs that use the default.

This is **not containment** while the sandbox is off, which is the default.
These settings control what ctrlyoke opens and what it hands to the harness.
They don't stop an agent's terminal commands from reaching other folders. See
[External roots and the sandbox](#external-roots-and-the-sandbox).

If you share settings across machines, note that an older ctrlyoke ignores
`defaults.trustedExternalRoots` and gives agents every trusted folder.

### What each list controls

- **Folders you can open:** file links, and browsing, editing, and saving in the
  [workspace viewer](/guide/workspace-viewer#files-outside-the-workspace) in the
  browser dashboard.
- **Folders agents get:** [context references](/workflows/context-files) such as
  `@C:/shared/specs/api.md`, their token counts, and the harness itself. Copilot
  CLI, Claude Code, Codex, and Antigravity receive each folder as `--add-dir`,
  and OpenCode as an `external_directory` allow rule, so the agent can read and
  edit files there. Qwen Code has no such option and doesn't receive them.

A prompt file that a step names, such as a `.prompt.md` file outside the
workspace, must be in a folder agents get by default. A workflow's own list
doesn't count for it.

ctrlyoke follows symbolic links and Windows junctions before deciding where a
path points. So `@link/file.md`, `#selection`, and `#sym` are blocked when
`link` leads to a folder that isn't allowed. Links that lead back into the
workspace keep working.

In a terminal that stays open between steps, ctrlyoke starts a new harness
process when the folders agents get have changed.

### Who approves what

| Where                                                            | Who approves it                                                   |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| `permissions.trustedExternalRoots` in your **user** settings     | Nobody. You wrote it on your own machine.                         |
| `permissions.trustedExternalRoots` in the **workspace** settings | You, once per workspace on each machine.                          |
| `defaults.trustedExternalRoots` in your **user** settings        | Nobody.                                                           |
| `defaults.trustedExternalRoots` in the **workspace** settings    | You, only when it gives agents more than your own settings do.    |
| `trustedExternalRoots` in a **workflow** file                    | You, once per workflow file, unless the default already gives it. |

User and workspace entries in `permissions.trustedExternalRoots` are combined,
unlike other list settings, which replace each other (see
[Settings](/guide/settings)). Edit both settings in **Settings → Workflow
Defaults → Permissions**: **Folders you can open** and **Folders agents get by
default**.

A workspace value of `defaults.trustedExternalRoots` needs no approval when it
is `null` or an empty list, or when your own settings already give agents every
folder in it. `"all"` needs none only when your own value is `"all"`. Otherwise
ctrlyoke uses your value until you approve the workspace's, in VS Code or with
`ctrlyoke trust-workspace-settings`. See
[Settings that run programs](/reference/settings#settings-that-run-programs).

### Approving a workspace's or workflow's roots

A workspace or workflow file can be shared or committed, so a folder it lists is
only a **request**. Before it takes effect, ctrlyoke shows a single list of
every new folder: **This workspace requests N external file root(s)** or
**This workflow requests N external file root(s)**. Each folder is ticked;
untick one to keep it blocked, then click **Confirm**. **Ask me later**, or
closing the prompt, records nothing and asks again next time.

![The approval prompt titled "This workflow requests 2 external file root(s)", listing C:/dev/shared-specs ticked and C:/dev/design-assets unticked, with Ask me later and Confirm buttons](/screenshots/external-roots-approval-896x592.png)

VS Code asks about a workspace's folders only after you have trusted the
workspace in VS Code itself. A workflow's folders are asked about when the
workflow loads.

Your decisions are stored on your machine only, in
`~/.ctrlyoke/external-roots-trust.json`, and never in the workspace or workflow
file. `ctrlyoke run`, `rerun`, `continue`, and `append` do not start a workflow while
it or its workspace has an undecided folder. The dashboard waits only for the
workflow's own folders: with an undecided workspace folder, agents run without it.

A folder listed by a sub-workflow file is not asked about when its step starts. The
sub-workflow runs without the folder, and the step's output shows a warning that
names the folder. Approve it for the sub-workflow's file before the next run. An
approval for the file in your main checkout also counts when the sub-workflow runs
from a worktree.

From a terminal, review folders with:

```bash
ctrlyoke trust-external-roots                                   # the workspace's roots
ctrlyoke trust-workflow-external-roots my-workflow.ctrlyoke.yaml # one workflow's roots
```

Add `--yes` to approve every pending folder without prompting, for example on a
CI runner. See [`ctrlyoke trust-external-roots`](/cli/ctrlyoke#ctrlyoke-trust-external-roots).

### Per-workflow roots

```yaml
trustedExternalRoots:
  - C:/Users/me/.codex/sessions
```

The workflow field has three states. In Workflow Properties it is **Trusted
External Roots**:

- **Omit it** to use the folders agents get by default. This is **Inherit**,
  shown with the count, such as **Inherit (1 folder)** or **Inherit (None)**.
- **Set a list** to use exactly those folders for this workflow. The list
  **replaces** the default rather than adding to it. Use it to give one workflow
  a folder no other workflow needs, or to narrow a risky workflow. In the
  dashboard, a new list starts from the default folders.
- **Set it to `null`** (**None**) to give this workflow no outside folders.

A listed folder skips approval only when the default already gives it to agents:

| Default                 | Listed folders that need no approval |
| ----------------------- | ------------------------------------ |
| **All folders I trust** | Any folder you trust                 |
| **Custom**              | Folders in that list                 |
| **None**                | None                                 |

Every other folder needs a one-time approval, even one you can open.

**Set as default** in Workflow Properties saves the workflow's choice as
`defaults.trustedExternalRoots`. From a list, it saves only the folders the
workflow's agents get now, and names any folder it leaves out.

### Opening an untrusted file {#trust-parent-folder}

When a file link points outside every folder you can open, ctrlyoke doesn't
open it right away. It shows **Open external file**:

- **Open once** opens the file and trusts nothing. In the browser dashboard this
  is **Open once (read-only)**. A link to a folder doesn't have this choice.
- **Trust folder for me** adds a folder to your user settings.
- **Trust folder for this workspace** adds a folder to the workspace settings
  and approves it.

If you choose to trust, you then pick which folder: the file's folder or one of
the folders above it. The dialog says whether agents get that folder too. They
do only when the default is **All folders I trust**.

### Adding an outside file to a prompt {#add-to-prompt}

In VS Code, **Add File to ctrlyoke** (and the Directory, Selection, and Symbol
versions) needs a folder that agents get, not just one you can open. For any
other file, ctrlyoke offers to give agents the folder. The choices depend on the
workflow open in the dashboard:

| The open workflow        | Default folders         | Choices                                                                     |
| ------------------------ | ----------------------- | --------------------------------------------------------------------------- |
| None, or it inherits     | **All folders I trust** | **Trust folder for me** or **Trust folder for this workspace**              |
| None, or it inherits     | **Custom** or **None**  | **Give agents this folder by default** or **Give this workflow the folder** |
| Has its own list or None | Any                     | **Give this workflow the folder**                                           |

- **Give agents this folder by default** adds it to your user list. If the
  workspace sets its own value, it goes into the workspace's list, and the
  choice says **(in this workspace)**.
- **Give this workflow the folder** adds it to the workflow's list and approves
  it. This choice is missing when no workflow is open, or when ctrlyoke can't
  edit its list, such as in an inline sub-workflow.

Turn off both this offer and the one for file links with
[`ui.offerTrustForUntrustedFileLinks`](/reference/settings#ui-offertrustforuntrustedfilelinks).
Those files are then simply blocked.

## Related

- [Secrets](/workflows/secrets): credentials a step may receive.
- [MCP servers](/workflows/mcp-servers): deny individual MCP tools with a
  server's `deniedTools`.
- [Settings reference: permissions](/reference/settings#permissions)
- [`toolPermissions` schema](/reference/workflow-schema#execution-properties-toolpermissions)
