# Opening a run in the dashboard writes `stopped` into a run another process is executing

- **Found:** 2026-12-07 by Claude (claude-cli), monitoring a CLI-driven run with Nathan
- **Area:** `src/core/PromptQueue.ts` (`restoreFromWorkingFile`, `preventRunningAutoStart`), the dashboard load path into it, `WorkflowOrchestrator` external-execution resolution
- **Resolution:** fixed in this commit

## Symptom

A workflow run was executing under `ctrlyoke continue` (CLI PID 63307, live runner lock and heartbeat). The final step was on pass 8 and was about to queue the next round with MCP `append_step`. Meanwhile, another agent (workflow `cli-view-2026-12-08T02-33-33-205`) investigating a display issue ran `npm run dev:host:start:shared` and drove the hosted dashboard with Playwright. Activating that shared-state host restored the dashboard's view of this run (the write came seconds after activation, before any click), so starting a second host with shared state was enough. That host's session log, at 02:51:47Z:

```
INFO: [PromptQueue] Working file load: forced active state to STOPPED to prevent auto-start
TRACE: [WorkingFileManager] updateWorkingFile - Writing 19 steps to …/run-2026-12-07T20-15-21-456Z/workflow.ctrlyoke.json
DEBUG: [WorkflowOrchestrator] external execution resolution: {… "lockLiveness":"not-inspected","externalWatchEligible":false,"watchAction":"rejected" …}
```

The CLI kept executing from its in-memory state, but the run file now said `stopped`. A few minutes later the final step's `append_step` was refused by `assertRunAcceptsMutation` (`src/mcp-server.ts`): "the attached ctrlyoke workflow run is no longer executing (state: stopped)". So the planned round was never queued, the agent wrote "not queued: the run was stopped" into the plan doc, and the CLI run then ended `completed` with work left undone. The run's `events.jsonl` has no `requestStop` transition for this: the state change exists only in the file write.

The same host then created a second, idle run in the lineage (`run-2026-12-08T02-52-00-334Z`). That was the Playwright agent's click landing on **Edit in a new run**, not this bug, though it was only allowed because the lineage no longer looked executing.

## Steps to Reproduce

1. Start a run from the CLI (`ctrlyoke run` or `continue`) and leave it executing.
2. In a VS Code window or hosted dashboard (shared state), open that run from the workflow dropdown or history while it executes.
3. The run file's `_runtime.executionState` becomes `stopped`, and the in-flight step claim is settled by `settleInterruptedRun`. MCP mutation tools in the live harness now refuse, and anything else reading the file sees a stopped run.

## Root Cause

`restoreFromWorkingFile(…, preventRunningAutoStart = true)` assumes that a run whose file says `running`/`pausing`/`cancelling` has an owner that is gone (the comment says so). It forces `STOPPED`, calls `settleInterruptedRun`, and persists that with `updateWorkingFile`. It never checks the runner lock, so a live external runner (fresh heartbeat, live PID) is treated as a crashed one. The external-execution resolution logged next to it reports `lockLiveness: "not-inspected"` and rejects the external watch, so the dashboard also never attached as an observer.

The 02:51:47Z write came from the panel's `READY` on host startup: `handleClientReady` → `loadRunViewForClient` → `RunViewPublisher.bindClientToAddressedLineage` → `loadFreshInstanceAndReplay`. `bindClientToAddressedLineage` uses the external watch only when `externalRunWatch.hasSession(workflowKey)` is already true. At startup the watch sessions are created after the first `READY` is served, so a window reload whose panel remembers a CLI-executing run takes the fresh-instance path every time.

## Suggested Fix

- Before forcing `STOPPED`, check the lineage's `runner.json`. If it names this `RunRef` with a live PID and a fresh heartbeat, load the run read-only as an external execution (the `ExternalRunWatchSession` path) and write nothing.
- More generally, a display load should never persist runtime state for a run held by a live runner lock. Make the forced-stop a read-only view transform, and only persist the settlement when the lock is reclaimable.
- Add a test: a live CLI runner lock plus a dashboard load of the same run must leave the run file byte-identical.
