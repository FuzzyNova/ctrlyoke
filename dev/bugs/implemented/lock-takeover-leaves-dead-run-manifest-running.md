# Lock takeover leaves a dead run's manifest running, so it can never be deleted or pruned

- **Found:** 2026-12-09 by bug-hunt final step (pass 17)
- **Area:** `src/utils/WorkflowLockManager.ts` (`acquireLock`, `settleDeadRunTree`), `src/core/orchestration/ChildRunDeleter.ts`
- **Resolution:** fixed in this commit

## Symptom

After a run's process dies (e.g. a killed `ctrlyoke run`) and the next run of the
same workflow takes over its stale `runner.json`, the dead run shows as stopped in
the dashboard but:

- **Delete Run** fails with "Cannot delete a protected run".
- `pruneOldRuns` keeps it forever, past `runs.maxRuns`.
- **Delete Child Run…** on a child that was running fails with "Cannot delete a
  child run that is paused or still running; stop it first", though there is
  nothing to stop.

## Steps to Reproduce

1. Lineage with run A: `workflow.ctrlyoke.json` and `manifest.json` both RUNNING,
   one child running, `runner.json` with a dead PID and old heartbeat.
2. `acquireLock` for a successor run, then release it.
3. Run file and child `run.json` are `stopped`; root and child `manifest.json`
   still say `running`. `deleteRunByRef` is refused as protected and
   `deleteChildRunAttempt` as active.

(Confirmed with a scratch Mocha test, since deleted.)

## Root Cause

`acquireLock`'s stale-lock branch (`WorkflowLockManager.ts` ~326-337) calls
`settleDeadRunTree`, which stops the dead run file and its children's `run.json`
and returns the recovered paths, but the result is discarded and no
`manifest.json` is touched. Only the startup path
(`ExternalRunWatchCoordinator.ts` ~398-460) passes recovered paths to
`OutputHistoryManager.recoverInterruptedRunAt`. Once the lock is reclaimed a later
startup has nothing left to recover, and the CLI never runs
`normalizeStaleLocks`. `getProtectedRunRefs` (`OutputHistoryManager.ts`) and
`ChildRunDeleter.isActive` read only the manifest, so the run stays "active".

## Suggested Fix

Finalize manifests whenever a dead tree is settled: either have `acquireLock`
report the recovered paths so its callers (`RunnerLockCoordinator.acquire`,
`RunTreeLockHost.acquire`) run `recoverInterruptedRunAt` for each, as startup
does, or finalize the manifests inside `settleDeadRunTree`. Separately, make
`ChildRunDeleter.isActive` use the same `run.json`-first rule as
`findActiveDescendant`.

Tests: `src/test/unit/WorkflowLockManager.test.ts` (successor-acquire case) and
`src/test/unit/ChildRunDeleter.test.ts`.
