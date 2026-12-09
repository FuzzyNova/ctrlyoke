# Stopping a paused managed worktree run still merges its work

- **Found:** 2026-12-09 by bug-hunt final step (pass 2)
- **Area:** `src/core/WorkflowInstance.ts`
- **Resolution:** fixed in this commit

## Symptom

A run with `worktree: { mode: managed, merge: true }` that is paused and then
stopped commits its half-finished work and fast-forward merges it into the
checkout. `docs/workflows/worktrees.md` (and the Unreleased **Changed** entry
added with 9320e3ead) say the opposite: "If you stop or cancel a run before it
completes … ctrlyoke still commits its changes to the run's branch but does not
merge them … its work is merged only after the run completes."

Stopping the same run while it is _running_ correctly keeps the work on its
branch unmerged.

## Steps to Reproduce

1. Run a workflow with `worktree: { mode: managed, merge: true }` that edits a
   file in its first step.
2. Pause it after that step, then press Stop.
3. The step's change is merged into the main checkout, and the run's settled
   worktree records `mergeOutcome: "fast-forward"`.

The integration test `src/test/integration/subWorkflowHost.integration.test.ts`
("stopping a paused managed merge run settles its worktree…") asserts this
merge today.

## Root Cause

9320e3ead ("keep cancelled worktree changes unmerged") added a `cancelled`
parameter (default `false`) to `WorkflowInstance.settleRunEndReservations`,
which forwards it to `settleActiveExecutionWorktree` so a cancelled run is
committed but not merged. Only `settleWorkflowExecution` passes it. The idle
paused-stop path, `stopIdlePausedRun` (`src/core/WorkflowInstance.ts` ~4597),
still calls the two-argument form, so `cancelled` is `false` and the configured
`merge` applies.

`settleWorkflowExecution` has a related gap: it computes
`cancelled = !paused && this.workflowRuntime.stopped && !this.workflowExecutor.endedOnPause()`,
so a Stop pressed while a confirmed pause is still unwinding (status
CANCELLING, `endedOnPause()` true) is also treated as not cancelled and merges.

## Suggested Fix

Pass `cancelled = true` (with the default cleanup argument) from
`stopIdlePausedRun`, and make `settleWorkflowExecution` treat a run that was
stopped (status CANCELLING/STOPPED, not merely paused) as cancelled even when
`endedOnPause()` is true. Update the integration test above to assert the work
is committed to the run's branch, `mergeOutcome` is unset, and the main checkout
does not have the change; the neighbouring 9320e3ead test ("a cancelled merge
lane commits to its branch and merges only after the parent continues it") is
the pattern. The Unreleased **Fixed** entry "Stopping a paused worktree run now
finishes it … committed, landed and merged as its `merge` setting says"
contradicts the docs; neither feature is in a tagged release, so rewrite that
entry in place rather than adding a new one.
