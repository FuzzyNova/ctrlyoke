# Inline workflow edits fail after its parent is deleted and restored

- **Found:** 2026-12-01 by the inline-workflow header review (Playwright, hosted dev dashboard)
- **Area:** `src/core/WorkflowOrchestrator.ts` (inline commit draft branches), `src/ui/DashboardMessageRouter.ts` (`REMOVE_WORKFLOW_HISTORY`)
- **Resolution:** fixed in this commit

## Symptom

After a workflow is deleted and restored (Undo, or Recently deleted → Restore),
every edit inside one of its inline workflows is refused with
"This edit could not be saved to the parent workflow" and
"This client's workflow no longer holds the draft the inline workflow belongs to".
Edits to the parent itself work. Going **Back** to the parent and reopening the
inline workflow, or switching away and back, does not help.

## Steps to Reproduce

1. Load a workflow whose step is an inline workflow; open it (**Edit inline workflow →**).
2. Right-click the workflow name → **Delete Workflow**, then **Undo** in the toast.
3. Queue a step inside the inline workflow: refused as above.

## Root Cause

- On delete, the `REMOVE_WORKFLOW_HISTORY` handler calls `clearWorkingFilePath` on the
  client's bound instance (`DashboardMessageRouter.ts:4589`). `CLEAR_WORKFLOW_HISTORY` does the
  same (`:3722`). `PromptQueue.clearWorkingFilePath` (`PromptQueue.ts:458`) clears only the
  path. The instance keeps its `workflowKey`.
- The inline commit's draft branches require `getInstanceForClient(clientId)` to hold the
  draft path: `WorkflowOrchestrator.ts:4790-4800` (commit into an existing wrapper) and
  `:4941-4954` (commit of a new wrapper).
- Restore never points that instance back at its file. It runs
  `refreshRunViewsForLineages` and then `bindClientToAddressedLineage` (`RunViewPublisher.ts`).
  That call finds `resident === boundId` and returns early, so no fresh instance is loaded.
  `RunLifecycleService.ts:1440` also skips inline-projection clients when the target address
  hasn't changed. This is why the tried fix (`loadRunViewForClient` + `restoreChain`, as a
  reconnect does) changed nothing.
- Resolving the owner by lineage would not help. `findInstanceForLineage`
  (`WorkflowInstanceRegistry.ts:703`) returns the same path-less instance, because it still
  carries the `workflowKey`.
- **Parent edits probably don't really work either.** Parent draft edits also go through
  `getInstanceForClient` (`dispatchDefinitionMutation`, `WorkflowOrchestrator.ts:6603`).
  `WorkflowInstance.insertWorkflowStepAfterIndex` (around `:5045`) calls
  `ensureEphemeralWorkingFile`, which ends in `createLineage`. So a parent edit after
  delete-and-restore most likely writes a _new_ lineage and leaves the restored one untouched.
  Confirm this in the test.

## Suggested Fix

Decided 2026-12-05: reattach the instance when the workflow is restored.

- In the `HISTORY_TRASH_RESTORE` branch (`WorkflowLibraryHandlers.ts`, around line 1710),
  after `trash.restore`, call a new orchestrator method such as
  `reattachRestoredWorkingFiles(restoredWorkflowKeys)`. For every registered instance, live
  or retired, whose `workflowKey` is one of the restored keys and whose `workingFilePath` is
  unset, point the instance back at its file: the run's working file when `runRef` is set,
  otherwise the lineage's draft file.
- Add a small `PromptQueue.reattachWorkingFilePath(path)` that sets the path and emits a state
  change. It is the counterpart of `clearWorkingFilePath`.
- Cover the Undo-toast path as well, if it doesn't already go through `HISTORY_TRASH_RESTORE`.
- Tests: trash and restore the base lineage, then (a) commit an inline edit and (b) make a
  parent draft edit. Assert that both land in the _original_ lineage and that no new lineage
  is created.
