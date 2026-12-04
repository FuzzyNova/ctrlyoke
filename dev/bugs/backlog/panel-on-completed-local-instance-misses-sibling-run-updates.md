# Panel showing a completed local instance misses a sibling window's continuation of that run

- **Found:** 2026-12-04 by Nathan (daily driver + dev host on the same repo), diagnosed by Claude Code
- **Area:** `src/core/orchestration/ExternalRunWatchCoordinator.ts`, `src/ui/webview-react/messaging/inboundMessageRouter.ts`
- **Severity:** medium

## Symptom

Window A's panel is open on a completed run. Another VS Code window (B) appends a new
step to the same run and executes it. Window A's header correctly shows the
**Other VS Code Window** badge, but the panel never gains the new step: it keeps
showing the run as completed with the old step count, and receives none of the new
step's live output. Navigating away and back is the only way to see the new step.
The panel then loads the external-watch entry, so it shows running with N+1 steps.

## Steps to Reproduce

1. In window A, view a run whose last step has completed (`inst:1b0a31cc` in the
   observed session).
2. In window B, on the same workspace, append and run another step in that run.
3. Window A logs `external run watch session started` and adds a separate
   `inst:agent-pi` entry (the id is the workflow key). The panel stays on
   `inst:1b0a31cc` with 3 steps, and logs no `STEPS_EXTENDED` and no new output.
4. Switch to another workflow and back: the panel now shows 4 steps, running.

## Root Cause

- `ExternalRunWatchCoordinator.startExternalRunWatchSession` registers the external
  watch under `workflowId = workflowKey`, which is separate from any local
  `WorkflowInstance` for the same working file. It retires a conflicting local instance
  only when that instance is **paused** (`ExternalRunWatchCoordinator.ts:623`). A
  completed instance hits `continue` and stays the panel's active workflow.
- Every update from the watcher is addressed to the workflow-key id: the step-list
  update (`notifyCliPromptsExtended`, `:703`), the per-step status updates, and the
  live output (`notifyCliWatchOutput`, `:959`). The webview drops all of them because
  `isForInactiveWorkflow` compares that id with the active id `inst:1b0a31cc`
  (`inboundMessageRouter.ts:251`, `:1800`).
- The local instance's file watcher also refuses to pick the change up:
  `PromptFileWatcher` logs `Working file changed but ignoring reload (state: completed)
  to preserve dashboard view` (`PromptFileWatcher.ts:203`).

## Suggested Fix

When an external watch starts for a working file that a local *terminal* instance
also represents, hand that instance's viewers over to the watch entry:

- Retire the completed/stopped local instance too, not only a paused one, and move
  its viewers onto the watch entry (`setViewedWorkflowId` plus a full-state replay),
  so the panel switches to `agent-pi` and receives `STEPS_EXTENDED` and
  `CLI_WATCH_OUTPUT`.
- Or address watch messages to every instance id currently viewing that `RunRef`.

When the watch finishes, its viewers need to land back on a normal local instance of
the run, the same as the current path after `handleExternalRunFinished`.
