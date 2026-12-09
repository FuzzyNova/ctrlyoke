# A scheduled workflow restored from Recently deleted is never re-armed

- **Found:** 2026-12-09 by bug-hunt final step (pass 4)
- **Area:** `src/ui/WorkflowLibraryHandlers.ts`
- **Resolution:** fixed in this commit

## Symptom

A workflow with a daily 09:00 schedule is moved to Recently deleted at 08:00 and
restored at 10:00. The dashboard's Scheduled section shows "Next run: tomorrow
09:00", but nothing fires until VS Code or `ctrlyoke server` restarts.

## Steps to Reproduce

1. Schedule a workflow daily at 09:00.
2. Move its run history to Recently deleted before 09:00.
3. At 09:00 the scheduler's timer wakes. `readDescriptor` throws because the
   lineage is in trash, the catch's `refresh` throws too, and no timer is armed.
4. Restore the workflow from Recently deleted.
5. The schedule never fires again in this session.

## Root Cause

The `HISTORY_TRASH_ACTIONS.RESTORE` case in
`WorkflowLibraryHandlers.handleHistoryTrashAction` (~line 1813) reattaches
working files and refreshes run views, but never calls
`getManager()?.refreshSchedule(key)` (`WorkflowOrchestrator.refreshSchedule`).
The only callers of `refreshSchedule` are set and clear schedule (~lines 1577
and 1612), and the scheduler has no file watcher. The Scheduled section computes
its "next run" from the trigger when the stored `scheduleNextRunAt` is stale
(`upcomingScheduleRunAt`), so it looks armed.

## Suggested Fix

After a restore, call `this.getManager()?.refreshSchedule(key)` for each key in
`restored.restoredWorkflowKeys`. Cover it in
`src/test/unit/WorkflowLibraryHandlers.test.ts`, which already tests
`HISTORY_TRASH_ACTIONS.RESTORE`. (`ctrlyoke history trash restore` from the CLI
can't reach a running host; that remains until the host restarts and is out of
scope.)
