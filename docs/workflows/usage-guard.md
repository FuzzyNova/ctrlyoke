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

`usageGuard` is a workflow-level property. A
[sub-workflow](/workflows/sub-workflow-steps) uses only its own `usageGuard`;
it doesn't inherit its parent's.

| Field                | What it does                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `pauseAtPercentUsed` | Required. Pause when a quota window of the step's harness is at or above this percentage used (1–100).                             |
| `resumeAtReset`      | Defaults to `true`. Resumes the run about a minute after the window resets. Works in VS Code today; the CLI is coming (see below). |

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
`ctrlyoke continue`) starts it. The run records why it paused, naming the
harness, the window, how full it is and when it resets. MCP `workflow_status`
and the CLI's end-of-run summary show that reason.

## Resuming

With `resumeAtReset` (the default) and a window that reports its reset time,
VS Code resumes the run about a minute after the reset. Before it resumes, it
asks the harness for a fresh quota reading. If the reading can't be fetched,
the run resumes anyway, and the guard checks again as the step starts. It also
keeps working across a VS Code restart: a paused run that is loaded again
re-arms its resume, and one whose reset has already passed resumes straight
away. A window with no reset time never resumes by itself.

Pressing **Resume** yourself pushes through: the guard then lets that harness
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

## Coming next

These are planned and not yet available:

- **Automatic resume from the CLI.** `ctrlyoke run` doesn't resume by itself
  yet, and a manual `ctrlyoke continue` doesn't yet push through a full
  window. Resume in VS Code works as described above.
- **Fallback harnesses**, to move a step to another harness that has room
  instead of pausing.

## Related

- [Usage and stats](/guide/usage-and-stats)
- [Error handling: pausing, stopping and steering](/workflows/error-handling#pausing-stopping-and-steering)
- [Workflow schema: `usageGuard`](/reference/workflow-schema#workflow-file-usageguard)
