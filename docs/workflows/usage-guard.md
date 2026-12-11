# Usage guard

A long workflow can use up a harness's quota window partway through, for
example Claude Code's 5-hour window. The usage guard pauses the run before
that happens: before each AI step starts, ctrlyoke checks the quota of the
harness the step will use, and pauses between steps when a window is at or
above your threshold.

```yaml
usageGuard:
  pauseAtPercentUsed: 90

harness: claude-cli
steps:
  - prompt: Implement the next task in the plan.
  - prompt: Review the change and fix what you find.
```

The Large Spec Loop and Bug Hunt Loop [templates](/workflows/templates) write a `usageGuard` with `pauseAtPercentUsed: 95` into their workflows, so they are guarded by default.

`usageGuard` is a workflow-level property. A
[sub-workflow](/workflows/sub-workflow-steps) uses only its own `usageGuard`
(or the settings default below); it doesn't inherit its parent's.

| Field                | What it does                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `pauseAtPercentUsed` | Required. Pause when a quota window of the step's harness is at or above this percentage used (1–100).         |
| `resumeAtReset`      | Defaults to `true`. Resumes the run about a minute after the window resets. Works in VS Code and the CLI.      |
| `fallbackHarnesses`  | Harnesses to move a step to instead of pausing, tried in order. See [Fallback harnesses](#fallback-harnesses). |

## Turning it on in the dashboard

In the workflow properties panel, open the **Validation** tab and check
**Quota Guard**. It starts at 90%. When it's on you can:

- set the percentage that pauses the run
- turn off **Resume automatically after the window resets**
- check the harnesses to fall back to, and drag them into the order they're
  tried in (see [Fallback harnesses](#fallback-harnesses)). The workflow's own
  harness has an outline around its row.

**Set as Default** saves the guard as your settings default.

## A default for every workflow

The [`defaults.usageGuard`](/reference/settings#defaults-usageguard) setting
is the guard a new workflow starts with, and the one a workflow file gets when
it sets no `usageGuard` of its own. It's off unless you set it. Like the other
workflow defaults, it's copied into a workflow when the workflow is created or
loaded, so changing it doesn't change workflows already open in the dashboard. Set it in **Settings > Workflow Defaults > Validation**, with **Set as Default**
in the properties panel, or in `.ctrlyoke/settings.json`:

```json
{
  "defaults": {
    "usageGuard": {
      "pauseAtPercentUsed": 90,
      "fallbackHarnesses": ["copilot-cli"]
    }
  }
}
```

A workflow's own `usageGuard` replaces the default as a whole. To turn the
default off for one workflow, set `usageGuard: null` in it; unchecking
**Quota Guard** in the properties panel does that for you.

## When it pauses

The guard checks at step boundaries, before a step starts:

- before each prompt step in the queue
- before each pass of a prompt [final step](/workflows/dynamic-workflows)
- before a [parallel group](/workflows/parallel-steps) starts: if any prompt
  member's harness is over the threshold, the whole group waits, and no member
  starts

Each step is checked against the harness it will actually run on, after the
step's own `harness`, the workflow's and your settings default are applied.
Script steps and sub-workflow steps use no quota, so they're never checked.
Retries inside a step aren't checked either; the guard only acts between
steps.

A pause works like a [Pause](/workflows/error-handling#pause) you press
yourself: the step that would have started stays pending, and **Resume** (or
`ctrlyoke continue`) starts it. The dashboard shows the reason for the pause. The run records why it paused, naming the
harness, the window, how full it is and when it resets. MCP `workflow_status`
and the CLI's end-of-run summary and `ctrlyoke status` show that reason.

## Resuming

With `resumeAtReset` (the default) and a window that reports its reset time,
VS Code resumes the run about a minute after the reset. Before it resumes, it
asks the harness for a fresh quota reading. If the reading can't be fetched,
the run resumes anyway, and the guard checks again as the step starts. It also
keeps working across a VS Code restart: a paused run that is loaded again
re-arms its resume, and one whose reset has already passed resumes straight
away. The CLI waits in the same process until the reset, then resumes; Ctrl+C leaves the run paused. A window with no reset time never resumes by itself, and the CLI exits paused with code 1.

If you haven't turned the guard on, `--wait-for-quota` gives the same wait for
one command. When a step fails on a usage limit with a known reset time, the
run pauses until the reset and then runs that step again. See
[Waiting for a quota reset](/cli/ctrlyoke#waiting-for-a-quota-reset).

Pressing **Resume** or running `ctrlyoke continue` yourself pushes through: the guard then lets that harness
run until its window resets, even though it is still over the threshold. Other
harnesses are still checked, and the override isn't saved, so it ends when the
window resets or the workflow is closed. The automatic resume sets no override,
so a window that is still over the threshold pauses the run again.

## Missing or stale data never pauses

The guard uses the quota ctrlyoke already has, the same numbers shown in the
harness picker and on the [Stats & Usage tab](/guide/usage-and-stats). It
never asks a harness for fresh numbers itself. If that data is missing, too
old, or past its window's reset time, the step runs and a warning goes to the
log. A harness that reports no quota, such as OpenCode or Qwen Code, is never
paused for. See
[what each harness reports](/guide/usage-and-stats#what-each-harness-reports).

With [usage tracking](/reference/settings#usagetracking) turned off
(`usageTracking.enabled: false`), ctrlyoke collects no quota, so the guard does
nothing and logs that once per run.

## Fallback harnesses

With `fallbackHarnesses`, a step whose harness is full moves to another
harness instead of pausing the run. Copilot CLI offers Claude models too, so a
workflow on Claude Code can keep going on Copilot when Claude Code's 5-hour
window fills up:

```yaml
usageGuard:
  pauseAtPercentUsed: 90
  fallbackHarnesses: [copilot-cli]

harness: claude-cli
model: opus
steps:
  - prompt: Implement the next task in the plan.
  - prompt: Review the change and fix what you find.
```

When Claude Code is at 90% or more, the next step runs on Copilot CLI with
`claude-opus-5.5`, Copilot's newest Opus model. ctrlyoke tries each fallback in
the order listed and uses the first one that:

- isn't the step's own harness
- is installed and ready
- has room: no quota window at or above `pauseAtPercentUsed`. Missing or stale
  quota counts as room, as it does for the step's own harness.
- offers a model of the same family as the step's model. ctrlyoke uses the
  first model of that family in the fallback harness's model list. Claude
  models match by family whatever the version (`opus`, `claude-opus-5.5`),
  and GPT and Gemini models match by their full name.

A step never switches model family, so a step with no model set, or with a
model ctrlyoke doesn't recognize, doesn't fall back. Neither does a step that
would resume a session, because a session can't move to another harness.
When no fallback qualifies, the run pauses as described above.

The move applies to that one step, including its retries; the workflow file
isn't changed, and the next step is checked again on its own. The step's run
record shows the harness and model it actually ran on, and
the log names the move. In a [parallel group](/workflows/parallel-steps), each
full member falls back on its own, and if any full member can't, the whole
group pauses before any member starts.

## Related

- [Usage and stats](/guide/usage-and-stats)
- [Error handling: pausing, stopping and steering](/workflows/error-handling#pausing-stopping-and-steering)
- [Workflow schema: `usageGuard`](/reference/workflow-schema#workflow-file-usageguard)
