# Antigravity CLI

See the [generated compatibility matrix](/harnesses/compatibility) for
capability details and version-scoped evidence.

`antigravity-cli` integrates Google's Antigravity CLI (`agy`) into ctrlyoke.

![The dashboard after a three-step demo workflow ran on Antigravity with the gemini-3.6-flash-low model](/screenshots/rate-limiter-agy-2400x1600.png)

## Good fit

- You want Google's current CLI path for coding workflows
- You need Antigravity model choices such as Gemini Flash, Claude, or GPT-OSS
- You want ctrlyoke workflow execution, MCP, agents, skills, and history around `agy`

## Prerequisites

- **Command:** `agy`, on your `PATH`.
- **Install:** see [Install](#install).
- **Sign in:** run `agy` once in a terminal and sign in with your Google account.
- **Version:** at least the minimum listed under
  [Supported versions](/harnesses/compatibility#supported-versions). Update with `agy update`.

If the CLI is missing, the harness picker shows a red dot next to Antigravity CLI, and its tooltip
gives the install command. If it is installed but older than the minimum, it still runs: the
picker shows an amber dot and the update command, a workflow that uses it warns when it starts, and a failed step repeats that command. After
installing or updating, open the harness picker and click **Refresh** at the bottom of its list; it
checks every harness CLI again, so a newly installed one appears without restarting. If no harness CLI
is available at all, the dashboard shows a **No CLI coding agent is available** panel with the
install command for every harness and a **Check again** button.

## Install

Install `agy` with Google's installer. It is not published to npm.

macOS and Linux:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

Windows (PowerShell):

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

From Windows CMD, run `curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd` instead.

See [the Antigravity CLI docs](https://antigravity.google/docs/cli-overview) for other install methods.

## Example

```yaml
harness: antigravity-cli
model: gemini-4-hydrogen-low
steps:
  - prompt: Update the implementation and run the focused tests.
```

## Headless prompts

In headless steps, ctrlyoke sends the prompt to Antigravity's stdin as a stream-json user message
and requests stream-json output. Generated sections such as agent instructions, skills and
prior-step context are included in that first message. **Send Steer Message** queues a new
Antigravity turn after the current turn; each queued turn has its own terminal result, and ctrlyoke
keeps the step open until the queued turn finishes. Turn off
[`execution.inlineGeneratedPromptOnStdin`](/reference/settings#execution-inlinegeneratedpromptonstdin)
to use categorized temporary files and references instead.

## Model selection {#model-selection}

The **Model** picker lists one entry per model family from the list `agy models` reports, such as
`gemini-4-hydrogen`. The **Reasoning Effort** picker chooses the tier. ctrlyoke reads that list when it starts,
so reload the window after agy adds a model. If the command fails, ctrlyoke uses its built-in list
instead.

Workflow files and settings use the family ID, such as `gemini-4-hydrogen`, not the label. A suffixed
ID that `agy models` prints, such as `gemini-4-hydrogen-low`, still works. See
[Reasoning effort](#reasoning-effort).
Set `model` on the workflow or on a step. Without one, ctrlyoke uses
[`defaults.models["antigravity-cli"]`](/reference/settings#defaults-models), which is `none` out
of the box: no `--model` flag is passed, so agy uses its own default model. agy's default can be a
model with a small quota, such as Claude Sonnet, which one long workflow can use up for about a
day. To avoid that, set `defaults.models["antigravity-cli"]` to a model with more headroom, such
as `gemini-4-hydrogen-medium`. ctrlyoke passes any value to agy as is. agy rejects a model it doesn't know with an error rather than falling back to
its default, so the step fails.

`model: none` passes no `--model` flag, so agy uses its own default model. See
[How step properties inherit](/workflows/yaml-format#property-inheritance).

## Reasoning effort {#reasoning-effort}

ctrlyoke passes the level as agy's `--effort` flag. The levels depend on the
model: the **Reasoning Effort** picker offers the tiers in the model's ID, which are
`low`, `medium`, `high`, and `xhigh`. A model whose ID has no tier, such as
`gemini-pro-orchestrator`, takes no level at all.

A level the model doesn't offer fails the step before agy starts. With
**None (harness default)**, the model runs at agy's own default.

A stored suffixed ID, such as `gemini-4-neon-high`, still works. When you set a
level, it replaces the suffix: ctrlyoke launches the base ID, `gemini-4-neon`,
with `--effort`, and shows an info note when the two levels differ. With
**None (harness default)**, the suffixed ID goes to agy unchanged.

## Notes

- Antigravity 1.4.10 is the minimum supported version because it added `--settings`, which ctrlyoke uses to pass per-run permission rules.
- Before resuming, ctrlyoke checks Antigravity's local transcript by conversation
  ID. If it is missing, ctrlyoke starts a new conversation and shows a warning
  in the step output.
- `custom` passes a per-run `--settings` file containing translated allow and deny rules. `auto` sets `agentMode: "auto"` and passes translated allow and deny rules. `allowAll` passes `always-proceed` and the deny rules, so tools are auto-approved except for denied actions. `dangerouslyAllowAll` still passes `--dangerously-skip-permissions` and ignores both workflow lists. The injected file unions the translated rules with your global `permissions.allow` and `permissions.deny`; project and shared rules remain in force.
- Shell allow rules match the entire raw command line. A chain containing an allowed command and anything else is not allowed piecemeal. ctrlyoke does not support its `sandbox` property on Antigravity: explicit `sandbox: true` fails the step at launch, and one inherited from `defaults.sandbox` only warns. On Windows, `auto` turns on agy's terminal sandbox, which can refuse an approved shell command's write to the workspace with `EPERM`. Neither a `write` allow rule nor `enableTerminalSandbox: false` lifts it, and agy has no flag that turns the sandbox off while keeping `auto`. For steps whose shell commands must create or edit workspace files, use `custom` or `allowAll`, or another harness (see [Known issues](/troubleshooting/known-issues#antigravity-auto-sandbox)). Do not pass `--sandbox` through `additionalArgs`; use `sandbox: true` on a supported harness. A workflow `additionalArgs` value containing `--settings` or `-settings` disables ctrlyoke's permission translation because agy uses only the last settings argument.
- `web_search` is ungated by agy's rules, so a web-search deny cannot be enforced. Antigravity has no separate list/search tools, so denies for `glob`, `grep`, `ls`, `list`, `list_directory` and `lsp` cannot be enforced. An allowed `write` also allows reads because agy's `write_file` permission implies `read_file`.
- MCP server ids containing characters outside `[A-Za-z0-9_-]` are rewritten by replacing each such character with `_`. Permission rules use that rewritten id.
- Only the `preToolUse`, `postToolUse`, `sessionStart`, and `stop` hook events fire; `userPromptSubmit`, `permissionRequest`, `notification`, and `error` do not.
- agy has no `error` hook, but when an interactive turn fails with an API error its Stop hook reports the failure, and ctrlyoke fails the step with agy's error text instead of treating the turn as complete. A headless step that hits an API error fails with the same text, read from agy's final `stream-json` result.
- A `preToolUse` hook can block the tool call. If it prints JSON, include `"decision": "allow"` to let the call go ahead; agy blocks the call on JSON without a `decision`, even `{}`. A hook that prints nothing does not block it.
- MCP servers are written to the workspace `.agents/mcp_config.json`, which `agy` discovers on its own. There is no per-prompt server scoping, so parallel workflows in one workspace share that file's servers.
- agy 1.5's `edit_file` reports no diff in its transcript, so ctrlyoke reads each edit's diff, read-only, from agy's conversation database in `~/.gemini/antigravity-cli/conversations/`. That gives edits and `write_file` appends real line numbers and a per-edit **Undo**. The standalone CLI needs Node 22.13 or later for this; on older Node, or if the database can't be read, an edit shows only the replaced and replacement text, and only the whole-prompt Undo is available.
- ctrlyoke's hooks go in `~/.gemini/config/hooks.json` and are removed when the run ends. Its status line command goes in `~/.gemini/antigravity-cli/settings.json` and stays there between runs. See [Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#antigravity-cli).
- For manual test runs, prefer a Gemini Flash tier to avoid exhausting the much smaller Claude quota.
- Antigravity stores some user-level config under `~/.gemini/`; those paths are expected and are not Gemini CLI support.

## Permissions {#permissions}

See [Tool permissions](/workflows/permissions#how-each-harness-applies-them) for the
cross-harness mode table and pattern details. Antigravity's command rules inspect
the whole unsplit command line: allow rules refuse a chain that includes an
unlisted command, while deny rules can match commands within a chain or across
lines. Rules for web search and list/search tools cannot be enforced.

## Usage and rate limits

Antigravity reports a separate quota for each model tier in your plan, as a percentage with a
reset time. It reports them only to its status line, so ctrlyoke installs a status line command in
`~/.gemini/antigravity-cli/settings.json` to read them. If you already have a status line, ctrlyoke
keeps running yours underneath; see
[Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#status-line).

Because of that, the quota updates only while an `agy` session that ctrlyoke started is running,
and only while the Antigravity status line is turned on in [**Settings → Status Line**](/guide/usage-and-stats#status-line). `agy` has no
way to ask for the quota on demand, so **ctrlyoke: Refresh Harness Usage** can't update it. Between
runs, ctrlyoke keeps showing the last value along with the time it was read.

Quota percentages appear next to the harness in the harness picker, with the reset time in its
tooltip, and on the [**Stats & Usage**](/guide/usage-and-stats) settings tab. If a queued step's harness is above
[`usageTracking.warningPercentUsed`](/reference/settings#usagetracking-warningpercentused) (80% by
default), ctrlyoke warns when the run starts but doesn't stop it. Turn collection off with
[`usageTracking.enabled`](/reference/settings#usagetracking-enabled).

## Status line {#status-line}

ctrlyoke changes your global Antigravity settings: the first time it runs `agy`, it points the
`statusLine` key in `~/.gemini/antigravity-cli/settings.json` at its own status line command. That
is how it reads the quota, and agy's terminal UI shows the model, context and quota as well. The
change stays in place between runs, in every project. If you already had a status line command,
ctrlyoke keeps running it underneath. agy reads the setting when it starts, so a change affects
only `agy` processes started afterwards.

To undo it, turn Antigravity off in [**Settings → Status Line**](/guide/usage-and-stats#status-line).
ctrlyoke then puts your original command back, and stops tracking Antigravity's quota. See
[Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#status-line).

## Sign-in problems {#sign-in}

If your Google sign-in expires during a run, the next step that starts `agy` fails, and the
workflow stops unless `errorBehavior` retries it. A headless step shows agy's error in its output;
for an interactive step, look at the **Terminal** tab. Retries fail the same way until you sign in
again.

To recover, run `agy` in a terminal and sign in with your Google account, then click **Resume** in
the dashboard to retry the failed step.

From the `ctrlyoke` CLI, a sign-in failure exits with code `1`, not `3`. ctrlyoke can't tell an
expired sign-in from any other error agy reports, so it counts as a failed step. Code `3` means
only that the `agy` executable wasn't found. See [Exit codes](/cli/ci#exit-codes), and
[Harness sign-in](/cli/ci#harness-sign-in) for CI runners.

A used-up model quota is a different error: agy reports it as an individual quota limit with a
reset time. Switch to another model, such as a Gemini Flash tier, or wait for the reset.
