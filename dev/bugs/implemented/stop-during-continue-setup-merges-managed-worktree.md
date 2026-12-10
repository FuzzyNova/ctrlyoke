# Stopping a Continue during startup or worktree setup merges the unfinished run

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/core/orchestration/WorkflowStartupPipeline.ts`, `src/core/WorkflowInstance.ts`
- **Resolution:** fixed in this commit

## Symptom

A managed-worktree run with `merge: true` is stopped mid-run. Its work is
committed on its branch and correctly left unmerged. The user presses
Continue, then Stop while the Continue is still reattaching or setting up
the worktree. The run ends `stopped` and its remaining steps never run, but
the branch is fast-forward merged into the user's checkout. This contradicts
the docs: "its work is merged only after the run completes."

## Steps to Reproduce

1. Use `pausedWorktreeRun` from
   `src/test/integration/subWorkflowHost.integration.test.ts`: a managed run
   with `merge: true`, stopped after its first step.
2. Call `continueParent`, poll until RUNNING, then stop it again
   immediately.
3. Result: `{status: 'stopped', secondRan: false, mergeOutcome:
   'fast-forward', merged: true}`. The log shows `stop() during startup
   setup`, followed by `Settling managed worktree … (merge=true)`.

Confirmed with a scratch integration test (bug-hunt pass 12).

## Root Cause

9320e3ead and 60c0b1f0f force `merge: false` on the `settleWorkflowExecution`
and `stopIdlePausedRun` paths only. `releaseReservationsAfterSetupStop`
(`WorkflowStartupPipeline.ts`, around line 1611, reached from about lines 493,
1140 and 1160) calls the port's `settleManagedWorktree`
(`WorkflowInstance.ts`, around line 2863). The port uses the workflow's
default settlement, so `merge` stays true. Because the record's
`finalBranchTip` is already past `baseCommit` from the earlier partial run,
`completeManagedNoChange(merge=true)` merges that earlier work even though
the Continue added nothing.

## Suggested Fix

Let the port's `settleManagedWorktree` take a settlement override. Have
`releaseReservationsAfterSetupStop` pass `{ ...managedWorktreeSettlement(config),
merge: false }`, as `settleActiveExecutionWorktree` does for a cancelled run.
Add an integration test next to "stopping a paused managed merge run settles
its worktree…" in `subWorkflowHost.integration.test.ts`.

Not covered here, because it is a policy question:
`settleProvisionedWorktreeAfterEarlyFailure` (around line 1576) also merges
with the default settlement, so an early failure on a Continue merges the
unfinished work. This matches how errored runs settle today.
