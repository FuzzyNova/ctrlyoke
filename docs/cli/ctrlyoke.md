# `ctrlyoke`

The standalone CLI exposes these commands. Run `ctrlyoke <command> --help` for
the authoritative option list of any command.

```text
ctrlyoke run [file] [--run <ref|runId>] [--child <selector>] [options]
ctrlyoke status [--workflow <key-or-name>] [--run <ref>] [--cwd <path>] [--json]
ctrlyoke wait --workflow <key-or-name> [--run <ref|runId>] [--until settled|step-change|attention] [--timeout <seconds>] [--expect-start [seconds]] [--cwd <path>] [--json]
ctrlyoke rerun --workflow <key-or-name> [--from <ref|runId>] [options]
ctrlyoke append [file] --workflow <key-or-name> --run <ref|runId> [--child <selector>] [--prompt <text>] [--dry-run] [--json] [options]
ctrlyoke continue --workflow <key-or-name> --run <ref|runId> [--child <selector>] [--dry-run] [--json] [options]
ctrlyoke validate <file> [--harness <id> | --all-installed-harnesses] [--strict [policy]] [--json]
ctrlyoke commit [--model <model>] [--hint <text>] [--print-only] [--all] [--yes] [--cwd <path>]
ctrlyoke about [--json]
ctrlyoke uninstall [--json]
ctrlyoke trust-external-roots [--yes] [--cwd <path>]
ctrlyoke trust-workflow-external-roots <file> [--yes] [--cwd <path>]
ctrlyoke trust-secret-grants <file> [--yes] [--cwd <path>]
ctrlyoke trust-workspace-settings [--yes] [--all] [--cwd <path>]
ctrlyoke history prune [--yes]
ctrlyoke history relink <oldPath> <newPath> [--yes]
ctrlyoke history list [--cwd <path>] [--all] [--include-tests] [--state <state...>] [--since <when>] [--sort latest|name] [--limit <n>] [--json]
ctrlyoke history runs --workflow <key-or-name> [--cwd <path>] [--json]
ctrlyoke history steps --workflow <key-or-name> [--run <ref|runId>] [--child <selector>] [--json] [--full-prompts]
ctrlyoke history show --workflow <key-or-name> [--run <ref|runId>] [--child <selector>] [--step <selector>] [--attempt <n|latest|all>] [--follow] [--json] [--summary|--events]
ctrlyoke history search <query> [filters] [--json]
ctrlyoke history delete --workflow <key-or-name> [--run <ref|runId>] [--cwd <path>] [--json]
ctrlyoke history trash list|restore <id>|purge <id>|empty [--yes]
ctrlyoke export --workflow <key-or-name> [--run <ref|runId>] --out <dir> [--with-snapshots] [--with-stream-deltas] [--no-changes] [--no-bookmarks] [--force] [--cwd <path>] [--json]
ctrlyoke import <bundleDir> [--name <name>] [--again] [--continue] [--changes <worktree|checkout|skip>] [--cwd <path>] [--json]
ctrlyoke step edit [file] --workflow <key-or-name> --run <ref|runId> [--child <selector>] --index <index> [--prompt <text>]
ctrlyoke step remove --workflow <key-or-name> --run <ref|runId> [--child <selector>] --index <index>
ctrlyoke step reorder --workflow <key-or-name> --run <ref|runId> [--child <selector>] --order <indices>
ctrlyoke step accept-definition --workflow <key-or-name> --run <ref|runId>
ctrlyoke step restore-definition --workflow <key-or-name> --run <ref|runId>
ctrlyoke secret set <NAME> [--stdin] [--scope user|workspace] [--cwd <path>]
ctrlyoke secret list [--cwd <path>]
ctrlyoke secret rm <NAME> [--yes] [--scope user|workspace] [--cwd <path>]
ctrlyoke secret check <file> [--cwd <path>]
ctrlyoke license status [--json]
ctrlyoke license activate [--stdin]
ctrlyoke license deactivate [--yes]
ctrlyoke server [--cwd <path>] [--port <n>] [--strict-port] [--bind <addr>] [--https] [--cert <path>] [--key <path>] [--theme <mode>] [--open] [--regenerate-token] [--verbose]
```

`ctrlyoke --version` prints the CLI version. `ctrlyoke about` also shows
where this copy is installed (see [`ctrlyoke about`](#ctrlyoke-about)).

The CLI treats its working directory (or `--cwd`) as the workspace root: it
reads `<cwd>/.ctrlyoke/settings.json` on top of `~/.ctrlyoke/settings.json` and
records run history for that directory. Run it from the directory that holds
your `.ctrlyoke/` folder, or pass `--cwd`. A supplied `--cwd` must already
exist and be a directory.

Commands with a scalar `--workflow` option accept either a lineage key or an
exact workflow name (case-insensitive). Exact keys take precedence. If a name
matches one lineage, the CLI prints its key to stderr; ambiguous names list the
matching keys and latest run dates. Use `ctrlyoke history list` to find a key
when a name does not match.

## `ctrlyoke server`

Start the hosted dashboard for the current workspace. The server binds to
`127.0.0.1` by default and prints a tokenized URL and terminal QR code. Keep
the process running while using the dashboard; Ctrl+C stops it cleanly.

See the [standalone server guide](/cli/server) for the phone and laptop
workflow, HTTPS certificate setup, themes, and browser storage behavior.

```bash
ctrlyoke server
ctrlyoke server --cwd ./my-workspace --port 5000 --open
ctrlyoke server --bind 0.0.0.0 --https
```

| Option                  | Meaning                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `-d, --cwd <path>`      | Workspace root (default: current directory)                                |
| `-p, --port <n>`        | Decimal integer port from 0 to 65535; defaults to `server.port` (4747)     |
| `--strict-port`         | Fail if the requested port is unavailable instead of trying fallback ports |
| `--bind <addr>`         | Bind address (default: `127.0.0.1`)                                        |
| `--https`, `--no-https` | Enable or disable HTTPS, overriding `server.tls.enabled`                   |
| `--cert <path>`         | TLS certificate path, overriding `server.tls.certPath`                     |
| `--key <path>`          | TLS private key path, overriding `server.tls.keyPath`                      |
| `--theme <mode>`        | Dashboard theme: `auto`, `light`, or `dark`                                |
| `--open`                | Open the tokenized dashboard URL in the default browser                    |
| `--regenerate-token`    | Rotate this workspace's persisted server token before starting             |
| `--verbose`             | Enable diagnostic file logging                                             |

Options override matching `server.*` settings in `.ctrlyoke/settings.json`.
For scripts, `npm run server` starts the dashboard from the current directory.
`CTRLYOKE_SERVER_TOKEN` can supply a token without exposing it in process
arguments. Non-loopback access is subject to the Pro remote-access gate. When
HTTPS is enabled without a certificate pair, ctrlyoke can generate a
certificate; phones may need to trust it before opening the dashboard.

## `ctrlyoke usage`

Show stored quota windows and this workspace’s observed daily, weekly and monthly tokens and estimated cost. No harness is refreshed. Use `--harness <id>` to select one harness, `-d, --cwd <path>` to select the workspace, or `--json` for the versioned JSON envelope. Stale quota windows are marked. When usage tracking is disabled, usage data is omitted.

JSON output has `schemaVersion` and `enabled`. When enabled it also has `harnesses[]`, each with `harness`, optional `quota` (stored quota windows and freshness), and `observed` daily, weekly and monthly usage (or `null` when absent).

## `ctrlyoke status`

A paused run shows its pause reason when one is recorded; JSON rows include the additive `pauseReason` field.

List workflows whose latest run is executing. The command checks the runner
lock's process and heartbeat so a persisted `running` state with a dead or
silent runner is marked `stale`.

```bash
ctrlyoke status
ctrlyoke status --workflow release
ctrlyoke status --workflow release --run run-2026-10-03T12-00-00-000Z --json
```

Text output shows the workflow, run, execution state, current and total steps
(or `Pass N` while the final step runs), harness, model, start time, the runner lock's PID and heartbeat age, and
liveness. Active child runs appear indented beneath a listed root, including nested descendants. Running or pausing children require a live root lock that lists them; paused children appear when the root is paused or its lock is live. A lock-listed child can appear before its run file becomes active. Below the table it prints the `ctrlyoke history steps` command that
shows each step of a listed workflow. It says `No workflows are executing.` when
nothing is, and prints the same notes and omitted-row count as the JSON. JSON returns the same workflow
fields as MCP `global_status` (including its optional recursive `children`), plus a `liveness` object for each row:

- `state`: `alive` or `stale`.
- `reason`: `active` (the lock is live and held for this run), `absent` (no
  usable `runner.json`), `stale-dead-pid` (the lock's process has exited),
  `stale-heartbeat` (the process is alive but stopped heartbeating), or
  `other-run` (a live lock is held for a different run, named in `lockRunRef`).
- `pid`, `lastHeartbeat`, `heartbeatAgeMs`: taken from `runner.json` whenever it
  exists, including stale locks; `null` when it has none.

Each executing step and each running lane (a child run) also shows what it is
doing, so a silent lane is easy to tell from a busy one. Text output prints
`harness/model`, elapsed time, tokens so far, and how long ago the last output
arrived, for example `claude-cli/opus-5  10m  150.0k tokens  last output 5s ago`.
A `—` means the value is not known yet. JSON adds these optional fields:

- `runningSteps[]` on a row: the run's own executing prompt and script steps
  (several in a parallel group), each with `step` (1-based, or `null` for a
  final-step pass), `finalStepPass`, `name`, `harness`, `model`,
  `elapsedSeconds`, `tokens`, `lastOutputAt` and `lastOutputAgoSeconds`.
  Sub-workflow steps appear as `children` instead.
- `progress` on a child row: the same fields for the lane, plus `attempts`. A
  lane's `harness` and `model` come from its running steps, and are `"mixed"`
  when they differ. `tokens` is the lane's settled total plus the running
  step's latest reading from `live-usage.json`.

`lastOutputAt` is the newer of the run's `events.jsonl` modification time and the
step's latest `live-usage.json` reading (epoch milliseconds). A lane has its own
timeline, so its value is specific to that lane; steps running side by side in
one run share a timeline, so their value is run-wide. The fields are left out,
not zeroed, when unknown. MCP `global_status` does not include them.

Use `--run` with `--workflow` to inspect a specific run.

## `ctrlyoke wait`

Block until a run that another process owns settles, changes step, or needs
attention. Use it when something else (the dashboard, a terminal, a CI job)
executes a run and you want to know when to act, without polling `status`.

```bash
ctrlyoke wait --workflow release
ctrlyoke wait --workflow release --run run-2026-10-03T12-00-00-000Z --until attention --timeout 600
ctrlyoke wait --workflow release --until step-change --json
```

`wait` only reads: it watches the run file, `runner.json`, and the timeline,
and never takes the runner lock or changes the run. Without `--run` it watches
the latest run.

`--until` chooses what ends the wait:

- `settled` (the default): the run completed, ended with an error or a stop,
  or paused. A run that has already settled returns at once. A run that still
  says it is running but whose runner has gone (a dead process or a heartbeat
  older than 30 seconds, or no lock for a few seconds) counts as settled and
  interrupted.
- `step-change`: a step, a member of a parallel group, a sub-workflow step, or
  a final-step pass started or ended. The state when `wait` starts is the
  baseline, so only later changes count. If the run settles first, `wait`
  returns as `settled`.
- `attention`: a step or final-step pass failed while the run is still going,
  a pause was requested, the usage guard paused the run, or a step started
  waiting for input (a permission prompt or a question). Like `step-change`,
  it reports only what is new: whatever already needed attention when `wait`
  started is the baseline and does not return, so a supervisor can call
  `wait --until attention` in a loop without it returning at once for a lane
  that failed earlier. A run that is already paused, or has already settled,
  still returns at once as `settled`, and so does one that settles first. A
  sub-workflow lane is seen through its step in the parent run.

`--timeout <seconds>` gives up after that long. There is no limit by default.

`--expect-start [seconds]` is for waiting on a restart you have just begun,
for example `ctrlyoke continue ... &` followed by `ctrlyoke wait`. The new
process takes a moment to claim the run, so `wait` can otherwise read the old
settled state and return. With this flag, a settled or idle run with no live
runner counts as not yet started for that many seconds (30 when you give no
value). `wait` carries on as soon as the run is running, using the state it
finds then as the baseline, and returns as `settled` if the time passes
without a runner appearing. Without the flag, a settled run returns at once.

If `wait` cannot read the run for a moment, because a file is being replaced
or is locked, it keeps the last state it saw and tries again. It exits with
`2` only after 30 seconds of failed reads in a row.

The exit code says what `wait` returned on:

| Code | Meaning                                                              |
| ---- | -------------------------------------------------------------------- |
| `0`  | The run settled as completed                                         |
| `7`  | The run settled any other way (error, stopped, paused, interrupted)  |
| `8`  | `--until step-change` saw a change                                   |
| `9`  | `--until attention` saw something needing attention, run still going |
| `10` | `--timeout` elapsed                                                  |
| `2`  | Usage error, including a workflow or run that does not exist         |

Text output is one line, for example `Run run-2026-10-03T12-00-00-000Z
completed.`. When the run settled without completing, a second line gives the
reason and the command that resumes it, as `run` and `continue` print.

With `--json`, `wait` prints one document with `schemaVersion: 1`,
`success`, `command` (always `"wait"`), `workflowKey`, `runRef`, `until`, `returnedOn` (`settled`,
`step-change`, `attention`, or `timeout`), `status` (the run's execution state
at the last read), `runnerAlive`, `currentStep` (zero-based), and
`waitedSeconds`. A `step-change` or `attention` return adds `event` (`kind`
and `step`; `events` lists every change seen in the same read), where `step` is
spelled as `history show --step` takes it (`3` or `final:2`). A settled run adds
the same `endReason`, `resumable`, `resumeAt`, and `nextCommand` fields that
`history runs --json` rows carry, plus `warnings` (empty unless the run
completed with warnings, as described under `run`). In text mode a run that
completed with warnings prints a yellow `Completed with warnings` line for each
one after the completion line.

Whether a step is waiting for input is recorded by the process that executes
the run, in the run's timeline, as an `awaiting-input` event that names the
step. `--until attention` can therefore see it, but only for a step whose
harness reports the wait to ctrlyoke (permission and question notifications,
or an approval ctrlyoke itself is holding for a headless step). A harness that
shows its prompt without telling ctrlyoke is not seen.

## Exit codes

| Code | Meaning                                                                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success                                                                                                                                                                                         |
| `1`  | The workflow failed (a step or end condition failed), or a validation check failed                                                                                                              |
| `2`  | Usage, parse, or unexpected error; also, with no terminal to ask in, unapproved external roots, secret grants or workspace settings that run programs, or run state written by a newer ctrlyoke |
| `3`  | A harness failed because its CLI could not be found (not installed, not on `PATH`)                                                                                                              |
| `4`  | A step failed with a timeout that is not a configured execution guardrail                                                                                                                       |
| `5`  | Interrupted with Ctrl+C, `SIGTERM` or a closed output pipe; the run is stopped and its runner lock released                                                                                     |
| `6`  | The run stopped after reaching a configured execution guardrail                                                                                                                                 |
| `7`  | `ctrlyoke wait` only: the run settled in any state other than completed (error, stopped, paused, or interrupted)                                                                                |
| `8`  | `ctrlyoke wait` only: `--until step-change` saw a step, lane, or final-step pass start or end                                                                                                   |
| `9`  | `ctrlyoke wait` only: `--until attention` saw something that needs a look while the run is still going                                                                                          |
| `10` | `ctrlyoke wait` only: `--timeout` elapsed first                                                                                                                                                 |

## `ctrlyoke run`

Run a prompt or workflow file:

```bash
ctrlyoke run my-workflow.ctrlyoke.yaml
ctrlyoke run --prompt "Fix the failing unit tests" --headless
```

Pass either a file or `--prompt`, not both. `--run` and `--child` are accepted only to refuse a direct child action; use `continue --child` or `append --child` for an existing child run.

### Options

| Option                       | Meaning                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-H, --harness <harness>`    | Harness override: `antigravity-cli`, `claude-cli`, `codex-cli`, `copilot-cli`, `opencode-cli`, or `qwen-cli`. Default: the workflow's `harness`, then the `defaults.harness` setting, then the first installed harness in alphabetical order. Workflow level; add `--force harness` to apply to every step |
| `-m, --model <model>`        | Model override at workflow level; step-level `model` values still take precedence. Add `--force model` to apply to every step                                                                                                                                                                              |
| `--force <flags>`            | Repeatable, comma-separated flag names (including `script-timeout`) or `all`; apply the named passed flags to every step                                                                                                                                                                                   |
| `-p, --prompt <text>`        | Run an inline prompt instead of a file                                                                                                                                                                                                                                                                     |
| `--var <key=value>`          | Set a workflow variable (repeatable). CLI values override the workflow's own `vars`, including those of every sub-workflow file it launches                                                                                                                                                                |
| `--session-id <id>`          | Resume this harness session by default (implies `--resume-session`); workflow level, add `--force session-id` to apply to every step                                                                                                                                                                       |
| `--resume-session`           | Resume the existing session by default; workflow level, add `--force resume-session` to apply to every step                                                                                                                                                                                                |
| `--no-resume-session`        | Start a new session by default, ignoring any existing session; workflow level, add `--force resume-session` to apply to every step                                                                                                                                                                         |
| `--dry-run`                  | Print the redacted execution preview and its diagnostics without starting a harness                                                                                                                                                                                                                        |
| `--wait-for-quota`           | If a step fails on a harness usage limit with a known reset time, pause the run until the reset and then run that step again, for this invocation only. See [Waiting for a quota reset](#waiting-for-a-quota-reset). Also on `rerun`, `append`, and `continue`                                             |
| `--headless`                 | Force headless mode at workflow level; add `--force headless` to apply to every step                                                                                                                                                                                                                       |
| `--interactive`              | Force interactive mode at workflow level; add `--force interactive` to apply to every step                                                                                                                                                                                                                 |
| `--sandbox` / `--no-sandbox` | Turn ctrlyoke's terminal sandbox on or off at workflow level; add `--force sandbox` to apply to every step. `--sandbox` fails on a harness that can't sandbox; `--no-sandbox` passes each harness's off switch. See [Sandboxing](/workflows/permissions#sandboxing)                                        |
| `--sandbox-none`             | Pass no sandbox flags at workflow level, so each harness's own settings decide (`sandbox: null`); add `--force sandbox-none` to apply to every step. Can't be combined with `--sandbox` or `--no-sandbox`                                                                                                  |
| `--sandbox-mode <mode>`      | How strict `--sandbox` is: `workspace-write` or `read-only`. Workflow level; add `--force sandbox-mode` to apply to every step                                                                                                                                                                             |
| `--reasoning-effort <level>` | Request a reasoning effort level at workflow scope; add `--force reasoning-effort` to apply to every prompt step. A level outside the harness's list warns or fails, depending on the harness. See [reasoningEffort](/workflows/yaml-format#reasoningeffort)                                               |
| `--reasoning-effort-none`    | Pass no effort setting so the harness decides; add `--force reasoning-effort-none` to apply to every prompt step                                                                                                                                                                                           |
| `--permission-mode <mode>`   | Set workflow tool permission mode: `dangerouslyAllowAll`, `allowAll`, `auto`, `custom`, or `none`; add `--force permission-mode` to apply to every step                                                                                                                                                    |
| `--allow-tool <pattern>`     | Set workflow allowed tool patterns (repeatable); add `--force allow-tool` to apply to every step                                                                                                                                                                                                           |
| `--deny-tool <pattern>`      | Set workflow denied tool patterns (repeatable); add `--force deny-tool` to apply to every step                                                                                                                                                                                                             |
| `-d, --cwd <path>`           | Workspace directory (default: current directory)                                                                                                                                                                                                                                                           |
| `-t, --timeout <seconds>`    | Override the `execution.maxPromptTimeoutSec` setting for this run with decimal integer seconds (`-1` = unlimited)                                                                                                                                                                                          |
| `--script-timeout <seconds>` | Override the `execution.scriptTimeoutSec` setting with a positive decimal integer number of seconds; add `--force script-timeout` to override step and condition `timeoutSec` values                                                                                                                       |
| `--json`                     | Print one JSON result object on stdout when the run ends                                                                                                                                                                                                                                                   |
| `-q, --quiet`                | Suppress all output except errors                                                                                                                                                                                                                                                                          |
| `--verbose`                  | Print debug information (execution mode, workspace root, harness, model, vars)                                                                                                                                                                                                                             |
| `--no-color`                 | Disable colored output                                                                                                                                                                                                                                                                                     |

### Headless and interactive mode

Without `--headless` or `--interactive`, the CLI runs interactively when both
stdin and stdout are a TTY and headless otherwise (pipes, CI). These flags set
the workflow default, so a step's own `executionMode` still takes precedence.
Without a TTY, interactive steps are clamped to headless. Use
`--headless --force headless` to make every step headless. Interactive mode
passes the harness's own terminal UI through with minimal ctrlyoke framing.
Headless mode streams formatted output: step headers, streamed text, tool
calls, diffs, script verdicts, and per-step statistics. Subagent output is
indented and labeled beneath its spawn, including when child work interleaves.
A sub-workflow child's progress is reported like the parent's (step headers
with harness and model, final step pass labels, parallel group headers and
retry totals), prefixed with the nearest child workflow's name, such as
`[Build] Step 1/2 — compile`. A child without a `name` is labelled with its
file name minus the `.ctrlyoke.*` extension. The run summary is printed once,
for the workflow you started.

### Tool permissions

The CLI resolves tool permissions for each step exactly as the extension does,
and headless versus interactive mode does not change the result. The first
match wins:

1. the step's own `toolPermissions`
2. the workflow's `toolPermissions`
3. `defaults.toolPermissions` from settings

`--permission-mode`, `--allow-tool`, and `--deny-tool` set the corresponding
workflow `toolPermissions` fields for this run. A step that sets its own
`toolPermissions` still wins. Use `--force permission-mode`, `--force
allow-tool`, or `--force deny-tool` to apply the supplied field to every step.
Allow and deny flags replace only their corresponding workflow lists and leave
the other permission fields alone.

An unattended run whose resolved mode can still prompt for approval may stall
on that prompt. For CI, set the mode you want in the workflow or pass
`--permission-mode`.

### JSON output

With `--json`, decorative output is suppressed and one line of JSON is written
to stdout when the run ends. It is a versioned envelope (`schemaVersion: 1`)
with the overall `success`, `status`, `workflowKey`, `runRef`, `harness`,
`model`, timing, a `summary` of step counts, a `steps` array (status, attempts,
session ID, pre/end-condition results, files changed, script output, error),
the `finalStep` result, `subWorkflowRuns` for child runs (a child's own children nest under it), and a top-level
`error`. Queue children use `stepId`; a final-step child uses its 1-based
`pass`. Each child names its `child` selector and `attempt` beneath the top-level
run, which `--child <child>#<attempt>` selects. This field is additive within
schema version 1.

The record also says why the run ended and what to do next:

- `endReason`: an object with `kind` (`completed`, `stepFailed`,
  `endConditionFailed`, `harnessQuotaExhausted`, `harnessError`,
  `harnessNotFound`, `worktreeSetup`, `worktreeCollision`, `interrupted`,
  `guardrail`, `hostShutdown`, `paused`, or `unknown`), the failing step as `--step` spells it
  (`step`, such as `3` or `final:2`), the harness's own `message` when there is
  one, `resumable`, `resumeAt`, and `nextCommand`.
- `resumable`: `true` when `ctrlyoke continue` picks the run up with nothing to
  fix first.
- `resumeAt`: when the harness's usage limit resets, as an ISO timestamp.
  Present only for a usage-limit stop or a usage-guard pause whose time is known.
- `nextCommand`: the exact `ctrlyoke continue --workflow … --run …` command, or
  a short note on what to fix first.

The last three repeat the fields of `endReason` at the top level. The reason is
worked out from what the run already stores, so exit codes are unchanged. In
text mode, a run that did not complete ends with one line giving the same
reason and next command (hidden by `--quiet`). Stopping a CLI run with Ctrl+C
reports `interrupted`; `hostShutdown` is reported (for example by `history
runs`) for a run that VS Code or the hosted dashboard server was executing when
it shut down.

The record also carries `warnings`, an array that is empty for most runs. Each
entry has a `kind`, a one-sentence `message`, and the `step` it is about. A
warning never changes `success` or the exit code. Today the only kind is
`finalStepQueueingRefused`: the final step's last pass asked ctrlyoke to add,
edit, remove, or reorder steps and was refused (for example because the run was
no longer executing), so the work it planned was never queued. In text mode the
run still prints "Workflow completed successfully", followed by a yellow
`Completed with warnings` line for each warning (hidden by `--quiet`). The
dashboard shows the same warning above the final step's status row.

The `workflowKey` and `runRef`
feed directly into `history show`, `rerun`, `append`, `continue`, and the
`step` commands. Diagnostics go to `.ctrlyoke/logs/ctrlyoke-cli-<timestamp>.log`,
never to stdout.

With `--dry-run --json`, the JSON is the execution preview instead, and the
command exits `1` when the preview reports an error diagnostic.

### Examples

```bash
ctrlyoke run review.ctrlyoke.yaml --harness claude-cli --model sonnet
ctrlyoke run release.ctrlyoke.yaml --var version=1.4.0 --headless
ctrlyoke run build.ctrlyoke.json --json --quiet
ctrlyoke run review.ctrlyoke.yaml --dry-run
```

### First run in a folder

Running a workflow is how you opt a folder in, so `run` creates `.ctrlyoke/`
and its `.gitignore` without asking, as `ctrlyoke server` does. Commands that
only read or review (`validate`, `status`, `history`, the `trust-*` commands)
never create it.

### Pre-run approvals

Before a workflow starts, `run` needs a decision on anything that has not been
reviewed:

- `permissions.trustedExternalRoots` requested by the workspace
  (`ctrlyoke trust-external-roots`)
- `trustedExternalRoots` requested by the workflow
  (`ctrlyoke trust-workflow-external-roots <file>`)
- secret grants the workflow declares that are not approved
  (`ctrlyoke trust-secret-grants <file>`)
- workspace settings that choose a program to run: a shell, hook, MCP server,
  harness flag, default script, tool permissions wider than yours, or
  [default agent folders](/workflows/permissions#trusted-external-roots) beyond
  yours (`ctrlyoke trust-workspace-settings`)

In a terminal, `run` lists them, asks, and continues. A declined root or
setting stays blocked and the run goes on without it; a declined secret grant
stops the run. With no terminal to ask in, such as in CI, `run` exits with code
`2` and prints the command that records the decision.

`rerun`, `continue`, and `append` ask about the same folders and workspace
settings before they change anything. They use the folder list recorded in the
run, not the current workflow file. If the file no longer lists a folder, run the
command in a terminal to be asked about it.

## `ctrlyoke rerun`

Seed a new run from an existing run's definition and execute it:

```bash
ctrlyoke rerun --workflow release
ctrlyoke rerun --workflow release --from 7 --harness claude-cli
```

`--from` accepts a numeric run ID or a stable run reference and defaults to the
lineage's newest run. `--harness` and `--model` override the seeded run at
workflow level, preserving step values; use `--force harness` or `--force
model` to apply either override to every step. It
refuses while another run in the same lineage is executing. `rerun` accepts the
same execution options as `run` apart from `--prompt`, `--var`, the session
flags, and `--dry-run`. Shared execution flags set workflow defaults for the
new run.

`rerun` has no `--child` option: a child run cannot be re-run on its own, so re-run
its top-level workflow. File-child follow-ups stay in that parent run only;
Re-run of the parent reads the workflow file again. Within a run, continuing or
rewinding a file child reuses its recorded copy of the file, including follow-ups. Use `continue --child` or `append --child`
for a file or inline child, or continue the parent run instead.

## `ctrlyoke append`

Append steps to an existing run and continue executing it:

```bash
ctrlyoke append followup.ctrlyoke.yaml --workflow release --run 7
ctrlyoke append --workflow release --run 7 --prompt "Also update the changelog"
```

The file must contain at least one workflow step; `--prompt` appends a single
prompt step. The run's effective `maxSteps` cap applies to this append: the
workflow's `maxSteps` when present, otherwise the global `queue.maxSteps`
setting. A workflow value of `-1` removes the cap even when the global setting
is numeric. `--headless`, `--interactive`, and the tool permission flags set
workflow defaults for pending work. They do not rewrite completed step
properties. `append --harness` continues to select the harness for appended
steps only.

For a file or inline child, add `--child <segment>[#<attempt>][/…]` beside
`--run`. The append updates the definition recorded in the parent run and always continues
the child, running the appended steps. The JSON result includes a pasteable
`child` selector.
File-child follow-ups stay in this run only; Re-run of the parent reads the file again.

### Preview an append

Add `--dry-run` to see what the append would run and what would stop it,
without changing anything. It reads the file or prompt, shows the new steps
after the steps the run would resume, and reports the same preflight problems
as `ctrlyoke continue --dry-run` (see below). The run file is not written.

## `ctrlyoke continue`

Continuing a usage-guard pause pushes through the affected harness window until it resets. With automatic resume enabled, a CLI run waits in process until reset; Ctrl+C leaves it paused.

Resume the unchanged pending work of a stopped, paused, or interrupted run:

```bash
ctrlyoke continue --workflow release --run 7
```

A run left `running` or `paused` by a process that no longer holds its runner
lock can be adopted this way. `continue` refuses while the lineage has an
unsaved draft or pending edit, while any run in the lineage is executing,
while the target run is pausing or cancelling, or when the target run has
completed — a completed run has no pending work, so use `append` to add steps
or `rerun` to start a new run. `--headless`, `--interactive`,
and the tool permission flags set workflow defaults for pending work; they do
not rewrite completed step properties. `continue` does not accept `--force`.

Add `--child <segment>[#<attempt>][/…]` to continue a stopped file or inline
child directly, or to run a queued follow-up on a completed child. Omit an attempt to select the latest one. The JSON result
includes the resolved `child` selector. The root must be stopped and the tree
lock available.

Session options are available on `run` only. For `run`, property overrides set
workflow values by default, and `--force <flag>` applies selected flags to
every step. For `append` and `continue`, shared execution overrides affect
pending work at workflow scope without `--force`.

### Waiting for a quota reset

Add `--wait-for-quota` to `run`, `rerun`, `append`, or `continue` to ride out a
harness usage limit without turning on the usage guard. When a step, a parallel
lane, or a final-step pass fails with its harness's own usage-limit error and
the reset time is known, the run **pauses** instead of ending `error`. The
failed attempt is recorded, and the step goes back to pending. The run holds
its runner lock while it waits, so `ctrlyoke status`, `ctrlyoke wait`, the MCP
server, and the dashboard show a paused run with a `resumeAt` time, and a second
`ctrlyoke continue` is refused as for any live run. At the reset time (plus the
one-minute margin the usage guard uses), the same process resumes the run and
the step runs again as a new attempt. If it hits the limit again, the run
pauses again for the new reset time.

The reset time is the harness's stored quota window when it reports the window
exhausted, and otherwise the time named in the error text ("try again at
7:17 PM"). The error is recognized by the step's own harness (Codex and Claude
Code today), so a Codex step under a Claude default is handled correctly.

- The pause happens before the step's `errorBehavior` applies: a usage limit
  does not use up retries, and `onError: continue` does not skip the step.
- In a parallel group, the run pauses only when every lane that failed hit a
  usage limit. If another lane failed for any other reason, the run ends
  `error` as it would without the flag. Lanes that were cancelled because the
  group stops at its first failure run again when the run resumes.
- A final-step pass that hit the limit runs again under its own pass number.
  Steps it queued before failing run first, as with `ctrlyoke continue`.
- A reset time is trusted only if it is at most eight days away (the longest
  known usage window, a week, plus a day). A run that already paused once does
  not pause again for the same harness when the new reset is about a day after
  the previous one, which is what a provider still refusing just after a reset
  like "7pm" produces. In both cases the run ends `error` as it would without
  the flag.
- The flag applies to this invocation only and never writes usage-guard
  settings. Without it, a usage-limit failure ends the run `error` as before,
  and the `endReason`, `resumeAt`, and `nextCommand` fields (see `--json`) say
  when and how to resume. With the flag but no known reset time, the run also
  ends `error`, and its closing line says the reset time is unknown.
- The "will resume at" line goes to stdout, or to stderr under `--json` and
  `--quiet`, so a script sees why the process is waiting.
- Ctrl+C while waiting stops the wait and exits. The run stays paused, and you
  can resume it later with `ctrlyoke continue`.
- It covers the run's own steps, lanes, and final-step passes. A usage limit
  inside a [sub-workflow](/workflows/sub-workflow-steps) step is not covered: the
  child run ends `error` and the parent step fails as it would without the flag.

### Preview what `continue` will do

`--dry-run` shows what `continue` would run, and why, without changing
anything: it takes no runner lock, writes no run file, creates no worktree, and
runs no Git command that writes.

```bash
ctrlyoke continue --workflow release --run 7 --dry-run
ctrlyoke continue --workflow release --run 7 --dry-run --json
```

The preview lists:

- **Steps to run**, with the reason for each: `pending` (not started),
  `cancelled` (stopped mid-step; a cancelled workflow step reattaches to its
  child run), `failed` (rewound to be retried), or `interrupted` (started by a
  process that has since exited). It uses the same rules `continue` applies, so
  a parallel group shows only the lanes that run again, and a stopped child run
  is listed with its own steps.
- **Managed worktrees**, for each run or child that uses one: `reused` (the
  checkout is still there, with whether it has uncommitted changes),
  `recreated` (the directory is gone and is rebuilt from its branch), or
  `created` (a new one).
- **Preflight problems** that would make the real command fail at once: a
  managed worktree conflict (a directory at the managed path that Git does not
  know, a branch checked out in the source checkout or at an unexpected path, a
  removed source checkout, or a worktree record written by a newer ctrlyoke
  version), a runner lock held by a live process, a workflow draft or pending
  edit, a run that cannot be continued (for example, one that has completed),
  and a stored usage window that is already exhausted for a harness a step or
  the final step will use (with the time it resets).

The exit code is `0` when nothing blocks the command and `2`, the code a refused
`continue` reports, when something does. `--json` prints one object with
`schemaVersion: 1`, `dryRun`, `command`, `workflowKey`, `runRef`, `run` (its
`steps`, `settledStepCount`, `finalStep`, `worktree`, and each reattached
child), `appended` (`append` only), `problems`, and `ok`. A problem has a
`kind`, a `message`, `blocking`, and, for an exhausted usage window, `harness`
and `resumeAt`.

### Continue after a stop and edit pending work

`run --json` returns the run's `workflowKey` and stable `runRef` when execution
ends. Keep those values: history and step-edit commands target that exact run.
For example, start a release workflow and stop it with Ctrl+C before the
workflow is complete:

```bash
ctrlyoke run release.ctrlyoke.yaml --json
# Press Ctrl+C while the workflow is running; it exits with code 5.
```

The final JSON line includes `workflowKey` and `runRef`; an interrupted run
also records its status. Use the returned values to inspect what completed and
what remains:

```bash
ctrlyoke history steps --workflow release --run <run-ref>
ctrlyoke history show --workflow release --run <run-ref> --step 0
```

When `history show --json` selects a child, each record and notice includes its `child` selector; `history steps --json` includes it in its result.

`history steps` shows the queue indexes. `history show` displays recorded
output for a selector; queue indexes are zero-based, and `final:N` selects
final-step pass N (for example, `--step final:2`). Each execution of the
`finalStep` is a **pass**; a **loop** is the whole queue, final step and
appended-steps cycle.

If index 2 is still pending and needs a correction, edit it, then resume the
same run. Replace `2` with the pending step's index shown by `history steps`:

```bash
ctrlyoke step edit --workflow release --run <run-ref> --index 2 \
  --prompt "Include the database migration check before deployment."
ctrlyoke continue --workflow release --run <run-ref>
```

Use the pending step's absolute zero-based index from `history steps`;
completed and in-flight steps cannot be edited. `continue` executes the
remaining work in that run. If the run has completed, use
[`ctrlyoke append`](#ctrlyoke-append) to add work or
[`ctrlyoke rerun`](#ctrlyoke-rerun) to start a new run instead.

CLI runs in the workspace also appear in the dashboard, where they are
read-only while the CLI owns them; see [run history in the
dashboard](/guide/history#external-runs). For workflows
that append or edit steps while running, see [Dynamic
workflows](/workflows/dynamic-workflows).

## `ctrlyoke validate`

Validate a workflow file without starting a harness or executing a workflow:

```bash
ctrlyoke validate my-workflow.ctrlyoke.yaml
```

This checks the file against the workflow schema and then runs the same
semantic pass the dashboard runs when it loads a workflow, so a file the
extension would refuse is not reported as valid here. Compatibility analysis is
opt-in:

```bash
ctrlyoke validate my-workflow.ctrlyoke.yaml --harness claude-cli
ctrlyoke validate my-workflow.ctrlyoke.yaml --all-installed-harnesses --json
```

`--harness <id>` analyzes every enabled AI consumer as the selected harness.
`--all-installed-harnesses` probes the supported harness CLIs and analyzes only
those currently available. The two target options are mutually exclusive;
neither starts a workflow or an AI session. `--json` emits one JSON line with a
versioned `schemaVersion: 1` envelope and the shared compatibility diagnostics.

Compatibility errors fail validation by default. Bare `--strict` also treats
unknown workflow fields as errors, which is useful in CI:

```bash
ctrlyoke validate my-workflow.ctrlyoke.yaml --strict
```

With `--harness` or `--all-installed-harnesses`, add `lossy`, `unverified`, or
`all` to also fail on the matching compatibility warnings. Lossy findings
include unsupported and partial translations; unverified findings mean the
installed version is outside the compatibility evidence.

Exit codes: `0` valid, `1` compatibility analysis failed, `2` the file is
missing, fails schema or semantic validation, or the options are invalid.

An enabled prompt or script step with no text, an empty `finalStep` prompt, an
inline sub-workflow with no steps and a step preset reference that can't be
resolved (an unknown preset or a missing required param) are unfinished: the
dashboard and editor load the file and show a warning, but the workflow can't
run, so `validate` reports each one as an error and exits `2`. With `--json`,
`success` is `false`, `errorCode` is `unfinished-steps`, and each finding is in
`warnings` (`empty-step`, `empty-inline-workflow` or `unresolved-step-preset`).
A disabled unfinished step is fine.

### Workflow warnings

Validation reports workflow findings that hold whatever harness runs the file.
Unknown fields are ignored by the current ctrlyoke version and reported as
warnings; the message suggests the nearest valid key and notes that the field
may come from a newer ctrlyoke. Other warnings describe settings that will not
take effect, or a queue that `run` will refuse to start. Findings print under the result and appear in `--json` as a
`warnings` array of `{ code, message, propertyPointer }`, where
`propertyPointer` is an RFC 6901 pointer to the authored value. Identify a
finding by its `code`, not by its message.

| Code                            | Meaning                                                                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown-property`              | A field is not recognized at this location and will be ignored by this ctrlyoke version.                                                                    |
| `script-comparison-incomplete`  | A script comparison names a `compareSource` or `operator` but no `expected`, so it is ignored and the check uses exit code `0`.                             |
| `parent-reference-in-root-file` | A parent output reference only resolves when this workflow runs as a child.                                                                                 |
| `step-limit-exceeded`           | The authored steps already exceed the effective `maxSteps` (the workflow's or the settings limit), so `run` stops before the first step with exit code `6`. |

Warnings do not change the exit code by default. Bare `--strict` fails on
`unknown-property` warnings; `--strict <policy>` also applies that rule while
failing on the selected compatibility warnings.

## `ctrlyoke commit`

Generate a commit message with the commit harness and commit:

```bash
ctrlyoke commit
ctrlyoke commit --hint "mention the migration" --yes
git commit -m "$(ctrlyoke commit --print-only)"
```

The message is generated from staged changes. If nothing is staged, the CLI
prints the generated message and exits with code `2` without committing, unless
`--all` is given to stage all changes first. The harness, model, and prompt come
from the `commit` settings;
`--model` overrides the model. Without `--yes`, the CLI asks for confirmation.
`--print-only` writes only the message to stdout and does not commit.

## `ctrlyoke about`

Show this CLI's version, how it was installed (the npm package, or the copy
bundled with the VS Code extension), its package folder, the Node.js version,
the ctrlyoke state folder, and any other ctrlyoke installations used on this
machine in the last 30 days:

```bash
ctrlyoke about
ctrlyoke about --json
```

Use it to tell which copy a shell is running when the extension and an npm
install are both present. `--json` prints one JSON object with a
`schemaVersion` field.

The dashboard shows the same version and install details, plus each harness's
version, in [**Settings → About**](/guide/settings#the-settings-drawer).

## `ctrlyoke uninstall`

Take ctrlyoke's status line out of your harness settings before you remove the
npm package. npm runs no cleanup of its own when it uninstalls a package, so run
this first:

```bash
ctrlyoke uninstall
npm uninstall -g ctrlyoke
```

Each harness gets back the status line command it had before ctrlyoke, or loses
the setting if it had none, and the scripts in `~/.ctrlyoke/bin/` are deleted.
A status line you changed yourself after ctrlyoke installed its own is left
alone.

If another ctrlyoke installation is still in use, such as the VS Code
extension, the command lists it and changes nothing: that installation still
needs the status line, and it removes it when it is uninstalled itself.

Your settings and run history are kept. The command exits `2` if a harness
settings file can't be updated (for example, it isn't valid JSON); fix that
file and run it again. In JSON mode, this failure also includes
`success: false` and `error.message` alongside the uninstall details. From
VS Code's integrated terminal, `ctrlyoke` is the copy bundled with the
extension, and this command refuses to run there; uninstall the extension
instead. In JSON mode that refusal uses the standard error envelope.
`--json` prints one JSON object with a `schemaVersion` field.
See [Uninstall](/guide/installation#uninstall).

## `ctrlyoke trust-workflow-external-roots`

Review and approve the external directories requested by a workflow's
`trustedExternalRoots` field. Folders that agents already get by default are
[not listed](/workflows/permissions#per-workflow-roots):

```bash
ctrlyoke trust-workflow-external-roots my-workflow.ctrlyoke.yaml
```

The command lists pending roots and asks for confirmation before recording an
allow or deny decision for that workflow on the local machine. Use
`--yes` to approve all pending roots in automation. Without a terminal, the
command lists the roots on stderr and exits with code `2` unless `--yes` is
passed. `ctrlyoke run`, `rerun`, `continue`, and `append` ask the same question
themselves in a terminal; without one they exit with code `2` and print this
command as the remediation.

## `ctrlyoke trust-external-roots`

Review and approve the external directories requested by this workspace's
`permissions.trustedExternalRoots` setting:

```bash
ctrlyoke trust-external-roots
ctrlyoke trust-external-roots --yes
```

This is the workspace-scope counterpart of `trust-workflow-external-roots`.
User-scope roots are trusted immediately when added to the user's settings.
This setting lists the folders you can open. Agents get them only when
[`defaults.trustedExternalRoots`](/workflows/permissions#trusted-external-roots)
is `"all"`, the default.
While a workspace root is pending, `ctrlyoke run` asks about it in a terminal
and exits with code `2` without one. This review command also lists pending
roots on stderr and exits with code `2` without a terminal unless `--yes` is
passed. `--yes` approves all pending roots without prompting.

## `ctrlyoke trust-secret-grants`

Review and approve the secret grants a workflow declares:

```bash
ctrlyoke trust-secret-grants deploy.ctrlyoke.yaml --yes
```

Declining records a deny decision; the grants stay blocked until approved.

## `ctrlyoke trust-workspace-settings`

Review the workspace settings that choose a program for ctrlyoke to run, or
give agents more outside folders than yours do. See
[Settings that run programs](/reference/settings#settings-that-run-programs)
for the list:

```bash
ctrlyoke trust-workspace-settings
ctrlyoke trust-workspace-settings --all
```

The command asks about each value that has no decision yet. Answering no
records a deny decision, and ctrlyoke uses your user value instead. `--all`
also lists values you already answered, so you can change an answer. `--yes`
allows every listed value without asking.

## `ctrlyoke secret`

The `secret` commands never accept a value as an argument. `secret set` reads
from a hidden TTY prompt by default, or from stdin with `--stdin`; `secret list`
prints names, scope, set state, and source (`managed`, `environment`, or
`unavailable`) only. There is intentionally no `secret get` command. `--scope`
defaults to `user`. `secret rm <NAME>` asks for confirmation unless you pass
`--yes`.

Removing a name that is not stored in the selected scope succeeds with
`removed: false` in JSON, or a message naming that scope in text mode. If the
name is stored in the other scope, the text message tells you which `--scope`
to pass.

Managed secrets use the host OS credential store. On this machine, the
dashboard, CLI, and hosted server share those secrets. The extension falls back
to VS Code profile storage when the OS credential store is unavailable; the CLI
and `ctrlyoke server` fall back to an unencrypted, owner-only secret file and
print a warning naming it (see
[Headless hosts and containers](/cli/server#headless-hosts-and-containers)). The CI-friendly path does not require a
credential backend: export the declared names in the environment and run the
workflow as usual. For example:

```bash
export DEPLOY_TOKEN="..."
ctrlyoke run deploy.ctrlyoke.yaml --headless
```

`secret check <file>` performs the same declared-secret preflight as `run`
without starting a harness. It exits `1` when a declared name cannot resolve
(and reports every name with its workflow or step scope), `2` for unapproved
secret grants or other configuration and usage errors, and `0` when all
declared names resolve. Unapproved grants are reported at workflow scope; if
any missing values are also present, both problems are shown and the command
exits `2`. Unlike `run`, which only warns about a missing secret unless
`execution.contextResolutionFailure` is `fail`, `secret check` always fails on
one.

The `secret` commands and `trust-secret-grants` support `--json`, which emits
one versioned result line. Success results include the command data; `secret
check` reports the checked file and missing secret names. Failures use the
standard JSON error envelope and preserve the command's exit code. When grants
are unapproved, the failure also includes `unapprovedGrants` with those secret
names; `missingNames` lists any accompanying missing values.

## `ctrlyoke license`

Manages this machine's [ctrlyoke Pro](/pro/) license from a terminal, which is
the easiest way to activate a headless server or a container (for example with
`docker exec`). It uses the same store as `ctrlyoke server` and the VS Code
extension, so an activation here is the one the server sees.

- `license status` prints the tier, license ID, source, expiry, and where the
  license is stored. It never prints the key. `--json` emits one versioned
  JSON line.
- `license activate` reads the key from a hidden TTY prompt, or from stdin with
  `--stdin`; like `secret set`, it never accepts the key as an argument, where
  it would show in the process list and shell history. Activation registers
  this machine with Keygen, exactly as the dashboard's License tab does.
- `license deactivate` releases this machine's activation and removes the
  stored license. It asks for confirmation unless you pass `--yes`.

```bash
ctrlyoke license activate --stdin < /run/secrets/ctrlyoke-license
ctrlyoke license status
```

Failures exit with code `2`.

## `ctrlyoke history prune`

List user-scoped project directories whose recorded `statePath` no longer
exists:

```bash
ctrlyoke history prune
```

This is a dry run unless you confirm the interactive prompt. In a
non-interactive shell, pass `--yes` to delete the listed orphaned project
history:

```bash
ctrlyoke history prune --yes
```

Inaccessible repository paths, including repositories on volumes that are not
mounted, are reported as unknown and are never deleted.
Projects with a live or indeterminate `runner.json` are also refused. The
command scans the user project registry under `<ctrlyokeStateHome>/projects/`
and does not need a workspace to be open.

## `ctrlyoke history relink`

Move history after a repository is renamed or moved:

```bash
ctrlyoke history relink /old/repository /new/repository --yes
```

Without `--yes`, the command only previews the relink (or asks for confirmation
when attached to an interactive terminal). It refuses live runners and
destinations containing history. A matching empty destination scaffold may be
replaced automatically. Relinking operates on the user project tree even when
`storage.runHistoryLocation` is currently `workspace`; changing that setting
does not migrate history.

Either path may be typed through a symlink. History is keyed by the project's
real path, with symlinks resolved, so the command prints a note when a path you
typed resolves somewhere else, and the relinked history is found however you
open the new location.

## `ctrlyoke history list`

List workflow lineages in the current workspace and discover the keys needed by
the other history and execution commands:

```bash
ctrlyoke history list
ctrlyoke history list --all
ctrlyoke history list --include-tests
ctrlyoke history list --json
ctrlyoke history list --state running paused --since 7d --limit 10
```

System-generated lineages are hidden by default. The text output shows each
lineage's key, name, run count, newest run time, and newest manifest state.
Text names are capped at 48 characters and end in `…` when shortened; JSON
names remain complete.
`--json` emits an array containing descriptor metadata and the newest run
summary. Sub-workflow child runs are stored inside their parent run, so they are not listed here.
Test runs of inline workflows are hidden by default. `--include-tests` lists them indented beneath the workflow they test, and adds `testRunOf` (the tested workflow key and the inline path) to their JSON rows. A test run is selected by its exact workflow key.
`--state` filters by the latest run's outcome, `--since` filters by its start
time (ISO-8601 or a relative value such as `7d`, `24h`, or `30m`), and `--limit`
caps the returned lineages. Rows are sorted before `--limit` applies:
`--sort latest` (the default) puts the newest latest run first and lineages that
have never run last; `--sort name` orders by workflow name. Invalid filter values
fail before any history is read.

## `ctrlyoke history runs`

List the runs in one workflow lineage, newest first:

```bash
ctrlyoke history runs --workflow release
ctrlyoke history runs --workflow release --json
```

The text output includes each run's numeric ID and stable reference, which can
be passed to commands that accept `--run` or `--from`. The JSON form is an
array of the stable `RunSummary` records used by the dashboard. Each record
also carries `endReason`, `resumable`, `resumeAt`, and `nextCommand`, as
described under [`run` JSON output](#json-output), and `warnings`. Only a run
that completed has its timeline read for warnings, so every other run shows an
empty array.

## `ctrlyoke history steps`

Show a compact overview sourced from the run's current workflow working file.
The default prompt column contains only the first line; `--full-prompts` prints
complete prompts. `--run` defaults to the lineage's latest run. With an explicit
`--run`, `--child <selector>` reads a child run. Each segment may include an
attempt, such as `step-id#1/nested#2`; an omitted attempt selects the latest.
Text output lists selectors for child attempts available under the selected run.

```bash
ctrlyoke history steps --workflow release
ctrlyoke history steps --workflow release --run 7 --json
```

Every `#` value in the text output is a valid `history show --step` selector:
queue steps use their zero-based index and the final step row is `final`.
Unnamed steps show `—`. `ATTEMPTS` counts the step's own AI, script or workflow attempts;
pre/end-condition scripts and worktree setup run alongside an attempt and are
not counted as attempts of their own.

JSON output is one object with `runRef`, `steps[]`, and `finalStep`. Each queue
step carries its `selector`, `index`, `name`, `state`, `harness`, `model`,
`elapsedSeconds`, `attempts`, and `prompt`; a sub-workflow step reports its latest child attempt instead of its own (empty) values: `harness` and `model` are the child's steps' recorded values, or `"mixed"` when they differ; `elapsedSeconds` is the step's start-to-finish time, or the time since it started while it runs; `attempts` is the child attempt number; and `totalTokens` is the child run's token total when recorded. The reasoning effort fields record the resolved level (`reasoningEffort`), the level ctrlyoke sent (`sentReasoningEffort`), and the level the harness reported (`effectiveReasoningEffort`, currently Codex headless). JSON omits each effort field when its level is unavailable. A step that is or was linked to a step preset also has `preset`; a queue step that will run next in a
non-terminal run also has `next: true`. Absent values are `null`.
`finalStep` uses `selector: "final"` and lists `passes[]`, one per final-step
pass, each with its own `selector` (`final:1`, `final:2`, …), `pass`, `state`,
`attempts`, `startedAt`, `completedAt`, and `elapsedSeconds`. Attempt and pass
facts come from streamed attempt lifecycle records, not output payloads.
A step whose last attempt recorded usage also carries `tokens` (counts only: `prompt`, `completion`, `cached`, `cacheCreated`, `reasoning`, `total` and `totalConfidence` when available), `cost`,
`contextWindow` (`usedTokens`, `size`, `percentUsed`) and `compactionCount`;
each final-step pass carries the same fields. A field is left out, not zeroed,
when the attempt did not record it. The text output has no usage column.
`finalStep.elapsedSeconds` is the sum of finished passes' elapsed time, or
`null` when none have finished. A pending next final-step pass is reported as
`finalStep.nextPass` (otherwise `null`); text output marks it as next too.
Each pass's elapsed time sums its finished step-attempt durations, excluding
time between attempts; `startedAt` and `completedAt` still bound the whole pass.

## `ctrlyoke history show`

Print the recorded output for one run. With an explicit `--run`, use `--child`
to select a child as described under `history steps`. `--run` accepts either the numeric run
ID or its stable reference. `--step` accepts zero-based queue indices and
inclusive ranges (`3,7,10-12`; spaces after commas are ignored), `final` for
every final-step pass, `final:N` for one 1-based final-step pass,
`final:latest`, `running`, or `latest`. `--attempt` accepts a 1-based attempt
number, `latest`, or `all` (the default); a number beyond a selected step's
recorded attempts fails with exit code `2` and names the valid range. An
attempt's pre/end-condition output is shown with it. Each rendered step header
ends with the selector that reproduces it, such as `Step 70/70 (--step 69)` or
`(--step final:3)`. Omitting `--run` selects the latest run:

```bash
ctrlyoke history show --workflow release --run 7
ctrlyoke history show --workflow release --run run-2026-09-20T12-00-00-000Z --step 2
ctrlyoke history show --workflow release --run 7 --step final --no-color
ctrlyoke history show --workflow release --step 3,7,10-12 --attempt latest
ctrlyoke history show --workflow release --step final:3
ctrlyoke history show --workflow release --step running
ctrlyoke history show --workflow release --step 2
```

`history show` also accepts `--kind <kind...>` and `--path <substring>` to
filter recorded content using the same event-kind vocabulary, script-source
classification, and path matching as `history search`. Text a filter excludes
is left out of every field, including JSON `prompt` and `responseText`. When a
filter leaves nothing from an attempt, the command prints
`No events in --step N matched …` and exits `0`.

Use `--limit <chars>` with an optional `--cursor <opaque>` to read a forward
character page, or `--tail <chars>` to read the end; `--tail` cannot be
combined with `--cursor` or `--limit`. Paging reads exactly one attempt: without
`--attempt` it reads the selected step's latest attempt, and a selection that
covers several steps or attempts fails with exit code `2` before anything is
printed. The page bounds everything the command emits:

- Without `--kind` or `--path`, the page is cut from the attempt's response
  text (a script attempt's combined stdout and stderr), read once.
- With `--kind` or `--path`, it is cut from the selected items joined by blank
  lines: the prompt, the response, then the text of each other matching event.
- Structured events, the prompt preview, the JSON `prompt`, and script
  `stdout`/`stderr` are not emitted beside a page. Use `--kind prompt` to page
  the prompt.

A forward page prints `… more output (use --cursor X)` in text, and JSON records
carry `nextCursor` in every projection, when more text remains.
`--max-events <n>` bounds structured events in text output and reports how many
remain with the `--max-events` value that would show them all.

```bash
ctrlyoke history show --workflow release --step 2 --kind prompt response
ctrlyoke history show --workflow release --step 2 --path src/core --limit 4000
ctrlyoke history show --workflow release --step 2 --tail 4000
ctrlyoke history show --workflow release --step 2 --max-events 20
```

### Watching a run as it executes

Add `--follow` to keep watching a run that another process is executing, such
as a `continue` in a background shell or a run started from VS Code. The command
first prints exactly what `history show` prints now, then keeps printing new
output as it arrives, across steps, parallel members (each line prefixed with
the member's `[N step name]`, as in live `ctrlyoke run` output), and final-step
passes. It exits `0` when the run settles (completed, failed, stopped, or
paused) after printing the last output, and also when the run's runner is gone
while the run still claims to be executing, in which case it prints
`Run interrupted: its runner is no longer alive`. Press Ctrl+C to stop watching;
that also exits `0`. On a run that has already settled it prints the recorded
output and exits at once. It only reads the run's files and never takes the
runner lock.

```bash
ctrlyoke history show --workflow release --follow
ctrlyoke history show --workflow release --run 7 --step 2 --follow
ctrlyoke history show --workflow release --follow --kind response
ctrlyoke history show --workflow release --follow --json --events
```

`--step`, `--kind`, `--path`, `--child` and `--no-color` apply to the followed
output as they do to the recorded output. With `--child`, the follow tracks that
child run: it ends when the child settles, whether or not its parent is still
running, and keeps going while the child runs even if its parent is stopped. A
child has no runner lock of its own, so whether its runner is alive comes from
the parent's lock. With `--json`, `--follow` requires
`--events` and writes one record per output event, the same shape as
`history show --json --events`, so the stream can be piped into a processor. A
selector that has no fixed target (`running`, `latest`, `final:latest`) and the
`--attempt`, `--limit`, `--cursor` and `--tail` paging flags cannot be combined
with `--follow` and fail with exit code `2`.

When a selected queue step has no attempt at all, the command reports its
state from the run's working file, one line per such step, such as
`--step 57 has not started (pending)` or `--step 57 was skipped`; with `--json`
each is an object with `runRef`, `selector`, `step`, `status`, and `message`.
`--step 3,57` prints step 3 and then the line for step 57. Likewise, when a run
has a final step that never ran, `--step final`, `final:latest` and `final:N`
report `--step final: the final step has not run (pending)`. If the run has no
readable working file and its final-step presence is unknown, they report
`--step final: the final step's state is unknown (no working file)` instead.
With `--json`, each object carries `runRef`, `selector`, `status`, and `message`
(no `step`); the unknown notice uses `status: "unknown"`. Both notices exit 0.
A pause is rendered as `Run paused`.

Pass `--json` to emit one raw attempt record per line as NDJSON. This is
deliberately different from commands such as `validate --json`, which emit one
versioned JSON document; NDJSON keeps large runs streamable and includes an
`unterminated` marker for attempts interrupted before their terminal event.
Agents should use `--json` when inspecting output: rendered text can contain
nested ctrlyoke boxes copied from recorded tool output.

Default records include the attempt's own `definition.step` and a
`definitionRevision` number without repeating the full workflow snapshot. The
prompt and response appear once, as top-level `prompt` and derived
`responseText`; `output` keeps the remaining output fields. Response text comes
from structured events or the script execution record. Thinking appears in
`responseText` only when it is part of the transcript projection, so `--events`
does not print the same thinking block a second time.
`--summary` emits only the target, run and attempt indices, `phase` (present
for a step's pre-condition, end condition and worktree setup, which share its
attempt indices), `kind`, `startReason` (`initial`, `retry` or `resumed`),
state, timings, tokens, prompt, and response text. `--events` emits one record per structured
output event, with the attempt target and indices on every line; with paging it
emits one text record carrying the page. These projections require `--json`
and are mutually exclusive.

History and status output can be piped into `head` or similar readers; when
the reader closes early the command stops quietly with exit code `0`.

```bash
ctrlyoke history show --workflow release --step 2 --json
ctrlyoke history show --workflow release --step 2 --json --summary --limit 4000
ctrlyoke history show --workflow release --step 2 --json --events
```

## `ctrlyoke history search`

Search indexed output across this workspace's run history:

```bash
ctrlyoke history search "EPERM" --kind bash --kind response --limit 3
ctrlyoke history search "timeout" --workflow release --deep --exact-count
ctrlyoke history search "permission" --since 7d --json
ctrlyoke history search "EP.*RM" --regex
```

| Option                | Meaning                                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--workflow <key...>` | Restrict to workflow lineage keys or exact workflow names                                                                                                              |
| `--this-workflow`     | Restrict to the workflow named by `CTRLYOKE_WORKING_FILE` (set for harness and workflow-script processes)                                                              |
| `--kind <kind...>`    | Restrict to event kinds, such as `prompt`, `response`, `thinking`, `steer`, `question`, `terminalOutput`, `bash`, `fileEdit`, `tool`, `script`                         |
| `--harness <id...>`   | Restrict to harnesses                                                                                                                                                  |
| `--state <state...>`  | Restrict to run outcomes (`completed`, `error`, `stopped`, `paused`)                                                                                                   |
| `--path <substring>`  | Restrict to events touching a file path                                                                                                                                |
| `--since` / `--until` | Runs started at or after / before an ISO-8601 time (`--until` date-only values include the whole day; offset-less date-times are UTC) or a relative `7d`, `24h`, `30m` |
| `--deep`              | Re-read matching runs past the 2,000-character indexed text cap                                                                                                        |
| `--regex`             | Treat the query as a case-insensitive regular expression                                                                                                               |
| `--limit <n>`         | Maximum results (default 20, maximum 100)                                                                                                                              |
| `--offset <n>`        | Absolute result offset                                                                                                                                                 |
| `--snippet <chars>`   | Context characters around each match                                                                                                                                   |
| `--exact-count`       | Scan the whole history for an exact total                                                                                                                              |
| `--no-rebuild`        | Search the existing index without rebuilding it                                                                                                                        |
| `--no-fallback`       | Fail rather than serve results from the unindexed disk scan                                                                                                            |

`ctrlyoke history search --help` lists every valid `--kind`, `--harness`, and
`--state` value.

Text results include a copy-pasteable `--workflow ... --run ... --step ...`
selector for `history show`. A result represents one
matching event or field, not one occurrence. Unless `--exact-count` is supplied,
the reported total is a lower bound and is marked with `+`.

Without `--deep`, matching uses indexed text capped at 2,000 characters per
event. A term that appears only later in a long output may therefore be missed;
use `--deep` or inspect a known run with `history show`. The text footer always
discloses the shallow/deep mode, substring/regex mode, and index/count state.

`--regex` searches may be slower than substring searches because the raw-line
prefilter can only use a literal extracted from the pattern; patterns without a
required literal may parse every candidate document.

`--json` emits one versioned JSON result blob bounded by `--limit` (up to 100
results). This is deliberately different from `history show --json`, which
emits NDJSON because a run can contain an unbounded stream of attempts.
Each search result includes optional `runIndex` and `attemptIndex` fields when
it belongs to an attempt. Both are zero-based. They are absent when the result
belongs to the step or the run rather than to one attempt.

## `ctrlyoke history delete`

Move one run, or a whole workflow, to Recently deleted without opening the
dashboard:

```bash
ctrlyoke history delete --workflow release --run 7
ctrlyoke history delete --workflow release
```

With `--run`, only that run moves. Without it, the whole workflow and every run
in it moves, so `--run` is never defaulted to the latest run here. Nothing is
erased: the command prints an entry id and the matching
`ctrlyoke history trash restore <id>` command, so it does not ask first.

It refuses a run that is executing, including one running in another process
or in the dashboard, and a run with a running or paused sub-workflow run. Stop
it first, then delete. A run that another workflow uses as prior context, or
that has a pending rewind, is refused too. Usage errors and refusals exit with
code `2`.

`--json` prints one document:

```json
{
  "schemaVersion": 1,
  "deleted": {
    "kind": "run",
    "workflowKey": "release-2026-09-30T00-02-13-403",
    "runRef": "run-2026-09-30T00-02-13-403Z",
    "trashEntryId": "2026-09-30T00-02-13-403Z-1a2b3c4d",
    "restoreCommand": "ctrlyoke history trash restore 2026-09-30T00-02-13-403Z-1a2b3c4d"
  }
}
```

`kind` is `run` or `lineage`; `runRef` is present only for a run.

## `ctrlyoke history trash`

Deleting a run or workflow from the dashboard, including Clear all history,
moves it to Recently deleted instead of erasing it. It stays there for
`storage.trashRetentionDays` (30 days by default) and can be restored until
then:

```bash
ctrlyoke history trash list
ctrlyoke history trash restore 2026-09-30T00-02-13-403Z-1a2b3c4d
ctrlyoke history trash purge 2026-09-30T00-02-13-403Z-1a2b3c4d --yes
ctrlyoke history trash empty --yes
```

`list` prints each entry's id, what it holds, its size, and how many days it
has left, and removes entries that have expired; `--json` emits them as one
versioned document. `restore` puts an entry back; a run whose slot has been
taken again stays in Recently deleted and is reported. `purge` and `empty`
delete permanently, so they ask first, and refuse without `--yes` when not run
interactively.

## `ctrlyoke export`

Write one settled run to a portable run bundle, a `<name>.ctrlyokerun`
directory you can attach to a bug report or keep outside your history:

```bash
ctrlyoke export --workflow release --out release-run
ctrlyoke export --workflow release --run 7 --out release-run --with-snapshots --force
ctrlyoke export --workflow release --run 7 --out replay-run --with-stream-deltas
ctrlyoke export --workflow release --run 7 --out release-run --no-changes
ctrlyoke export --workflow release --run 7 --out release-run --no-bookmarks
```

`--run` defaults to the lineage's latest run, and `.ctrlyokerun` is appended to
`--out` when missing. A run that is still executing or has a pending rewind is
refused, as is an existing bundle unless you pass `--force`.

The `workflow.ctrlyoke.json` file holds the run's workflow as authored, without
runtime state; the bundle also carries its step summary and recorded timeline.
Paths under the workspace and the run's
managed or named worktree are written as `${workspaceFolder}/…`; paths under
your home folder are written as `~/…`, so the bundle names neither your
checkout nor your user. Referenced attachments are copied into the bundle's
`assets/` directory and the workflow references are rewritten to those copies;
lone generated prompt bodies are inlined. Text assets receive the same secret
redaction as the workflow and timeline, while binary assets are copied as-is.
Missing attachments are reported as export warnings and remain referenced.
Values of the secrets the workflow declares, and values that look like
credentials, are replaced with `[REDACTED]`. Workspace
snapshots carry file contents, so they are left out unless you pass
`--with-snapshots`.

Streaming text deltas are collapsed into the sealed attempt output by default
to keep bundles smaller. Chunks from attempts that never received a final
aggregate are merged into one event so their partial output remains available.
Pass `--with-stream-deltas` to keep every chunk and its timing, for example
when creating a media replay fixture. The JSON result reports
`includesStreamDeltas`; human output says when deltas were kept.

Runs in `stopped`, `paused`, or `error` state with pending work also include
`run.ctrlyoke.json` and a redacted `changes.patch`, so they can be continued
after import. Completed runs stay history-only. `--no-changes` omits the patch
while retaining the runtime state. The export summary lists every patched file
for review; the `--json` result includes `continuable` and `continuation`.

The run's [output bookmarks](/guide/output#bookmarks), and those of its child
runs, are included with the same redaction. `--no-bookmarks` leaves them out.

The summary lists how many values were redacted and, when multiple bundle files
had removals, the per-file counts. It also lists every path outside the
workspace and home folder, which stays as written. Redaction is best effort:
review a bundle before you share it.

## `ctrlyoke import`

Import a run bundle into the current workspace's history. Imports remain
view-only unless the bundle can continue and you explicitly pass `--continue`:

```bash
ctrlyoke import ./release-run.ctrlyokerun
ctrlyoke import ./release-run.ctrlyokerun --name "Release investigation"
ctrlyoke import ./release-run.ctrlyokerun --again --cwd ./other-workspace
ctrlyoke import ./release-run.ctrlyokerun --continue
ctrlyoke import ./release-run.ctrlyokerun --continue --changes worktree
```

Before importing, ctrlyoke prints a read-only preview with bundle provenance,
whether the run can continue, the base-commit and checkout checks, pending
steps (including scripts, resolved harness/model, secret grants and prompt
redaction), and resumable-session availability. A missing base commit or
referenced asset is listed as a blocker. Import itself never starts workflow
steps unless `--continue` was passed. `--changes` chooses `worktree`,
`checkout`, or `skip`; it defaults to `worktree` for managed runs and `checkout`
otherwise. Checkout mode requires a clean checkout at the exported base commit.
Worktree mode creates a managed worktree at that commit. Skip mode compares the
current tree with the patch and warns if they differ. A missing base commit or
rejected patch leaves the import view-only. If the bundle omitted the patch
with `export --no-changes`, use `--changes skip` after syncing the code yourself.
History-only bundles ignore these options with a warning. A view-only import
records why it cannot continue, and `continue` reports that reason; after fixing
the issue, import the bundle again. The bundle is validated before it is written
to history; the new lineage and run get fresh identifiers. An already-imported bundle reports the existing
history entry; pass `--again` to create another import. Use the printed
`ctrlyoke history show` command to inspect the imported timeline.

`--json` emits one `schemaVersion: 1` result line with the import status,
workflow key, run reference, event count, source provenance, the `changes`
target and apply result, `continued`, warnings, and the same workspace-specific
preview under `preview`. Invalid bundle data emits the standard error envelope
and exits with code `2`.

When `--continue` fails after the import result is written, ctrlyoke keeps that
single JSON line on stdout and writes the redacted continuation error to stderr.

## `ctrlyoke step`

These commands edit a persisted run without starting or resuming a harness.
They address steps by their zero-based absolute index and require both the
workflow lineage key and a run reference or numeric run ID.

Add `--child <segment>[#<attempt>][/…]` to `step edit`, `step remove` or
`step reorder` to change pending work in a file or inline child. Omitted attempts
select the latest one. The JSON result includes the exact, root-relative `child`
selector. These commands save the change without continuing the child. For a
file child the change edits this run's recorded copy of the file and never the
file itself. Definition edits are allowed while another process holds the run tree, including
while a child is continued directly; they do not start or continue work. Started steps stay fixed,
and reordering cannot split a parallel group.

### `ctrlyoke step edit`

Edit a pending step with an inline prompt:

`--prompt` applies only to prompt steps; use a one-step file to change a script step or its type.

```bash
ctrlyoke step edit --workflow release --run 7 --index 3 --prompt "Correct the deployment target"
```

Instead of `--prompt`, pass a file containing exactly one workflow step. The
step's authored fields are merged into the addressed step, which allows a file
to change configuration as well as the prompt:

```bash
ctrlyoke step edit replacement.ctrlyoke.yaml --workflow release --run 7 --index 3
```

`--prompt` and the file argument are mutually exclusive. An edit is accepted
for any not-yet-executed step, including the failed step of a settled errored
run, and while another process executes the target run; the completed prefix
and in-flight step remain protected. Editing a step that is linked to a step
preset unlinks it: the step is stored in full with your change and no longer
follows later edits to the preset.

### `ctrlyoke step remove`

The terminal failed step of a settled errored run cannot be removed because
its recorded history stays at that queue index. Disable it to skip it when you
continue the run.

```bash
ctrlyoke step remove --workflow release --run 7 --index 3
```

### `ctrlyoke step reorder`

Pass every not-yet-started step's absolute zero-based index exactly once, in
the desired execution order. The terminal failed step of a settled errored
run has recorded history and must stay first among pending steps; edit or
disable it instead. Never include a running or completed step:

```bash
ctrlyoke step reorder --workflow release --run 7 --order 3,4,5
```

### `ctrlyoke step restore-definition`

When a run's definition was changed outside ctrlyoke, ctrlyoke will not run or
edit it until the change is reviewed (see
[Changes made outside ctrlyoke](/guide/history#changes-made-outside-ctrlyoke)).
`restore-definition` discards the change and puts back the definition ctrlyoke
last wrote:

```bash
ctrlyoke step restore-definition --workflow release --run 7
```

### `ctrlyoke step accept-definition`

Trust the changed definition as it is now:

```bash
ctrlyoke step accept-definition --workflow release --run 7
```

`accept-definition` is also how you trust a run ctrlyoke has no record of
writing. `restore-definition` fails for such a run, because there is no
earlier definition to put back.

Both commands succeed without changing anything when the run has no unreviewed
change; their JSON result reports `"changed": false` in that case.

All `ctrlyoke step` commands support `--cwd <path>` and `--json`. JSON output
is a versioned one-line result envelope; failures exit with code `2`.

### JSON errors

Commands that support `--json` write failures to stdout as a single
`schemaVersion: 1` object:

```json
{
  "schemaVersion": 1,
  "success": false,
  "error": { "message": "The operation failed" }
}
```

The `error` object may include a stable `code` when the command defines one.
Diagnostics and warnings remain on stderr. `run` retains its run-result error
object, `step` retains its string-valued `error`, and `validate` retains its
`error` and `errorCode` fields.

## Environment variables

| Variable                                            | Effect                                                                                                                                                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CTRLYOKE_HOME`                                     | Moves the user state home (`<ctrlyokeStateHome>`, default `~/.ctrlyoke`) that holds run history. Settings stay in `~/.ctrlyoke/settings.json`                                                                          |
| `CTRLYOKE_WORKING_FILE`                             | Set by ctrlyoke for harness and workflow-script processes; names the run a step belongs to. Inside a file or inline sub-workflow child run, it names that child's `run.json`. Used by `history search --this-workflow` |
| `CTRLYOKE_MAX_STEPS`                                | Set for the built-in MCP server process to the global `queue.maxSteps` value; a workflow's `maxSteps` can override it for that run                                                                                     |
| Declared secret names                               | Resolve a workflow's declared secrets without a credential store (env passthrough)                                                                                                                                     |
| `CTRLYOKE_LICENSE_KEY_FILE`, `CTRLYOKE_LICENSE_KEY` | Activate a Pro license when `ctrlyoke server` starts; see [Activate a license at startup](/cli/server#activate-a-license-at-startup)                                                                                   |
