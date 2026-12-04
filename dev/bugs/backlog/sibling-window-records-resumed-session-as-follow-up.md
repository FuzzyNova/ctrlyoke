# A sibling window records another window's resumed step as a follow-up of the previous step

- **Found:** 2026-12-04 by Nathan (daily driver + dev host on the same repo), diagnosed by Claude Code
- **Area:** `src/core/orchestration/SessionActivityRecorder.ts`, `src/core/orchestration/ExternalRunWatchCoordinator.ts`
- **Severity:** high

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

- When this process does not hold the run's runner lock, it must not write follow-up
  activity to that run. Either gate `persistResumedSessionActivity` on lock ownership,
  or have the external-watch start (`ExternalRunWatchCoordinator.startExternalRunWatchSession`)
  retire follow-up capture for the local instance's sessions. Either way, live streaming
  of those events to this window's dashboard should stop too.
- Decide what happens to the old owner's still-open interactive terminal when another
  instance resumes its session. Options: close it, detach it (read-only), or warn
  before resuming a session that a sibling process still has attached. The lock alone
  does not stop two Claude processes from sharing one session.
- Add a debug log line for each persisted follow-up burst (target, event count, session id).
- Consider a repair for runs that are already affected: drop follow-up events on a
  target that overlap events of a later step in the same session.
