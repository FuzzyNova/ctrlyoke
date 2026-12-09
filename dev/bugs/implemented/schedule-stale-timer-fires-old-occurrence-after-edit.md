# A schedule edited in one process still fires at its old time from another process

- **Found:** 2026-12-09 by bug-hunt final step (pass 4)
- **Area:** `src/core/orchestration/WorkflowScheduler.ts`
- **Resolution:** fixed in this commit

## Symptom

VS Code and `ctrlyoke server` open on the same workspace both own every
schedule, because ownership is `os.hostname()`
(`src/utils/WorkflowScheduleHost.ts`), and both arm timers for it. Each process
refreshes only its own timers when a schedule changes. If the user moves a
schedule in one process, the other process's old timer still fires at the old
time:

- **One-time schedule moved from 09:00 to 15:00 in VS Code:** at 09:00 the
  server's stale timer runs the workflow. Its post-fire write then sees the
  stored `trigger.at` (now 15:00) equal to the `at` it just re-read, and deletes
  the schedule. The workflow runs at 09:00 and never at 15:00.
- **Recurring schedule moved:** it fires at both the old and the new time.

## Steps to Reproduce

1. Create two `WorkflowScheduler` instances over one lineage repository with the
   same host ID and fake clocks, both started with a one-time schedule at 09:00.
2. Through scheduler A, save the schedule with `at` = 15:00 and refresh A only.
3. Advance both clocks to 09:00.
4. Scheduler B fires the workflow and deletes the schedule (reproduced with a
   scratch script driving `out/` modules: `fired: [ 'server@9:00:00 AM' ]
   schedule after: undefined`).

## Root Cause

`WorkflowScheduler.onWake` (~line 180) re-reads the descriptor but checks only
`schedule.enabled` and `schedule.hostId`. It never checks that `scheduledAt` is
still an occurrence of the schedule's *current* trigger, so a timer armed from
an older trigger fires anyway.

## Suggested Fix

In `onWake`, after re-reading the descriptor, verify that `scheduledAt` is an
occurrence of the current schedule: e.g.
`nextScheduleOccurrence(schedule, scheduledAt - 1, ownerScheduleCalendar(schedule, tz)) === scheduledAt`.
If it isn't, don't fire or record a miss; re-arm from the current schedule
(`nextOccurrenceFromNow`) instead. Add a test in
`src/test/unit/WorkflowScheduler.test.ts` with two schedulers sharing one
repository.
