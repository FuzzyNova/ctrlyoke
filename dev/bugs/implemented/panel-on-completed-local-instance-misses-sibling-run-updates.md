# Panel showing a completed local instance misses a sibling window's continuation of that run

- **Found:** 2026-12-04 by Nathan (daily driver + dev host on the same repo), diagnosed by Claude Code
- **Area:** `src/core/orchestration/ExternalRunWatchCoordinator.ts`, `src/ui/webview-react/messaging/inboundMessageRouter.ts`
- **Resolution:** fixed in this commit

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

Line numbers verified 2026-12-05.

- `ExternalRunWatchCoordinator.createExternalRunWatchSession` registers the external
  watch under `workflowId = workflowKey`. That id is separate from any local
  `WorkflowInstance` for the same working file. The local-instance loop (around `:762-783`)
  retires a conflicting local instance only when it is **paused** (the `!== PAUSED → continue`
  check is at `:775`; `retireWorkflow` is at `:781`). A completed instance hits `continue` and
  stays the panel's active workflow.
- **Retiring an instance doesn't move its viewers.** `WorkflowInstanceRegistry.retireWorkflow`
  (`WorkflowInstanceRegistry.ts:574-622`) parks a viewed instance in `retiredInstances`
  without disposing it, and `notifyWorkflowDismissed` only drops it from the webview's
  `loadedWorkflows`. So the paused case is likely just as blind; only the completed case has
  been observed.
- Every update from the watcher is addressed to the workflow-key id:
  - the step-list update (`notifyCliPromptsExtended`, `:855`)
  - the per-step status updates
  - the live output (`notifyCliWatchOutput` in `handleExternalRunWatchOutput`, `:1111`)

  The webview drops all of them, because `isForInactiveWorkflow` (`inboundMessageRouter.ts:264`)
  compares that id with the active id `inst:1b0a31cc`. `STEPS_EXTENDED` is dropped at `:1029`
  and `CLI_WATCH_OUTPUT` at `:1860`.

- The local instance's file watcher also refuses to pick up the change:
  `PromptFileWatcher` logs `Working file changed but ignoring reload (state: completed)
to preserve dashboard view` (`PromptFileWatcher.ts:288`).
- `handleExternalRunFinished` (`:1120`) does **not** put viewers back on a local instance.
  It sends the final summary and step statuses under the workflow-key id, then calls
  `notifyWorkflowDismissed`.
- Navigating away and back works because `WorkflowOrchestrator.ts:1779` calls
  `ensureExternalRunWatchSession`, then `setViewedWorkflowId`, then `replayWorkflowStateTo`.
  The external branch of `replayWorkflowStateTo` (around `:1560-1574`) sends
  `ACTIVE_WORKFLOW_CHANGED` and a full-state replay.

## Suggested Fix

Move the viewers onto the watch entry. Don't address watch messages to every instance id
that views the run: that would fan out every broadcast, the local instance's queue is
stale, and its header controls would act on an instance that doesn't own the run.

- In `createExternalRunWatchSession`, after `notifyWorkflowAdded`, rebind every client
  viewing this run to the watch entry. That is every client whose view address
  (`getViewAddressRegistry()`) is this run's `workflowKey`/`runRef`, or whose viewed id
  belongs to a local instance of the same working file. Use the same path a reload takes:
  `setViewedWorkflowId(client, workflowKey)` plus `replayWorkflowStateTo(workflowKey, sink,
client)`, exposed to the coordinator as a new host-port method.
- Retire any local instance that isn't in flight (paused, completed, stopped or error), not
  only a paused one.
- In `handleExternalRunFinished`, after the terminal summary, reload the same viewers onto a
  local view of the run, for example through `RunLifecycleService.refreshRunViewsForLineages`
  (around `:1406`), so the panel isn't left on a dismissed id.
- Tests: cover both a paused and a completed local instance. The viewer switches to the
  watch entry, receives `STEPS_EXTENDED` and the live output, and lands on a local view after
  the watch finishes.

Fix this together with `sibling-window-records-resumed-session-as-follow-up.md` (same step),
or immediately before it. Both change the same local-instance loop in
`createExternalRunWatchSession`.
