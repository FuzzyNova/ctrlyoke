# A sibling window records another window's resumed step as a follow-up of the previous step

- **Found:** 2026-12-04 by Nathan (daily driver + dev host on the same repo), diagnosed by Claude Code
- **Area:** `src/core/orchestration/SessionActivityRecorder.ts`, `src/core/orchestration/ExternalRunWatchCoordinator.ts`
- **Resolution:** fixed in this commit

## Symptom

Window A runs a step as an interactive Claude step, and the step completes. Window B
(another VS Code instance on the same workspace, here a dev host) then takes over the
run and starts the next step, which resumes the same Claude session. From then on:

- Window A's panel shows window B's step output live, under the previous step,
  with a `Follow-up — <time>` divider.
- The run's `events.jsonl` gets a second copy of every event from the new step. Each
  copy is a `followUpResponseAppended` + `cliOutputEventsAppended` pair targeting the
  **previous** step index, written 10–50 ms after window B's real event.
- After any history reload (navigate away and back, or any other client), every
  event of the new step appears twice: once under the previous step and once under
  the new one. The duplicates are persisted, so they never go away for that run.

Observed run: `agent-picker-and-ui-2026-12-04T20-16-53-018/run-2026-12-04T20-16-58-346Z`.
After step 4 started, 152 events were written under step index 2 and 52 under step
index 3. The last stray event was at 21:06:13, just before step 4 completed.

## Steps to Reproduce

1. In window A (daily driver), run a workflow whose step N is an interactive
   `claude-cli` step, and let it complete. Leave the step's interactive terminal open,
   which is the default.
2. Start a dev host (window B) on the same folder. From a client connected to B
   (here an iPhone on B's hosted server), append step N+1, which continues step N's
   session, and run it.
3. B spawns `claude -r <step N session id> …`. A's panel shows a `Follow-up` divider
   under step N and B's output streaming into it.
4. Navigate away from the workflow in A and back. Every step N+1 event is shown under
   both step N and step N+1.

## Root Cause

- Step N's interactive Claude TUI (`ai-cli-1`, session `05f85e6e…`) stays alive in
  window A after the step completes, and its transcript watcher keeps feeding
  `SessionActivityRecorder.handleSessionActivityResumed`
  (`SessionActivityRecorder.ts:191`). That handler attributes any new transcript
  lines to the session's last completed target (step N) and persists them through
  `persistResumedSessionActivity` → `recordFollowUpResponse` (`:287`, `:342`).
- Window B resumes the same session with `-r`, so a second Claude process appends to
  the same transcript `.jsonl`. Window A cannot tell those lines apart from a genuine
  follow-up typed into its own TUI.
- Taking over the run with B's lock does nothing to window A's per-session follow-up
  capture. Window A keeps writing timeline events into a run it no longer holds the
  lock for. Two processes are now attached to one Claude session, so typing into
  A's still-open TUI would also fork the conversation under B.
- The follow-up persist path logs nothing on success, so the 150+ stray writes left
  no trace in window A's session log.

## Suggested Fix

Reviewed and decided 2026-12-05. The `SessionActivityRecorder.ts` line numbers above
(`:191`, `:287`, `:342`) are still accurate.

**Don't gate on "this process doesn't hold the runner lock".** A finished run releases its
lock (`WorkflowInstance.ts:7594`, the `finally` block in `startWorkflowExecution`), so a
genuine follow-up typed into window A's own terminal after the run completes always arrives
without the lock. That gate would break the follow-up feature. The condition has to be
"**another host actively holds the lock**".

1. **When an external watch starts, close the old terminal.** In the local-instance loop of
   `ExternalRunWatchCoordinator.createExternalRunWatchSession` (around `:762-783`), find every
   local instance of the run's working file, including retired ones (they stay alive while
   someone views them or while they hold a terminal). For each one:
   - stop its follow-up capture;
   - end its interactive terminals with `TERMINAL_END_REASONS.SUPERSEDED`, which
     `DashboardConstants.ts:5100` already defines as "a new process replaces it".

   Closing is the smallest safe behavior. A read-only terminal mode doesn't exist in
   `PtyProcessManager`, and window B can't warn before resuming because it can't see A's
   terminals. Anything typed but not yet sent in A's terminal is lost; that's acceptable
   because B already owns the session. Add a **Changed** entry to `CHANGELOG.md`.

2. **Backstop for the gap between watch polls:** skip both `persistResumedSessionActivity`
   and the live `updateCliStreamingEvents` when another host holds the run's lock.
   `SessionActivityRecorder` can't query the lock today. Pass in a port callback built on
   `readWorkflowLockOwnershipInspection(stateRoot, workflowKey, runnerHostIdentity)` and
   `isExternalOwnedLock` (`WorkflowLockInspector.ts:372`, `:92`).
   `WorkflowInstance.ownsRunnerLock()` (around `:2205`) doesn't fit, because it only reports
   this instance's own lock.
3. Log each persisted follow-up burst at debug level, with the target, event count and
   session id.

Not in scope: repairing runs that are already affected. That would be a heuristic rewrite
of persisted timelines and would need a migrate-on-read change, which is out of proportion
for a two-window edge case. Start a fresh run instead.

Fix this in the same step as `panel-on-completed-local-instance-misses-sibling-run-updates.md`,
or immediately after it. Both change the same local-instance loop.

Tests:

- Starting an external watch on a run whose local instance has an open interactive terminal
  ends that terminal as SUPERSEDED and stops follow-up capture.
- With an external lock holder, `handleSessionActivityResumed` persists nothing and streams
  nothing.
- Without one, a genuine follow-up is still recorded.
