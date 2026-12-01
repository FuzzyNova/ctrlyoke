# Inline workflow edits fail after its parent is deleted and restored

- **Found:** 2026-12-01 by the inline-workflow header review (Playwright, hosted dev dashboard)
- **Area:** `src/core/WorkflowOrchestrator.ts` (inline commit draft branches), `src/ui/DashboardMessageRouter.ts` (`REMOVE_WORKFLOW_HISTORY`)
- **Severity:** medium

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

The delete's `REMOVE_WORKFLOW_HISTORY` handler calls `clearWorkingFilePath` on the
client's bound instance. Parent edits after the restore are routed by address and
succeed. The inline commit's draft branches (`WorkflowOrchestrator`, the two
"no longer holds the draft" checks) require `getInstanceForClient(clientId)` to
hold the draft path. After the restore the client is never bound to an instance
holding it again. A tried fix reloaded the base view and reopened the chain
(`loadRunViewForClient` + `restoreChain`, as a reconnect does); it did not rebind
the instance and was not kept.

## Suggested Fix

Resolve the draft's owner for an inline commit the way parent draft mutations do
(by lineage, e.g. `findInstanceForLineage`, or a binding step after restore),
rather than requiring the client's bound instance to still hold the draft path.
Add a test: trash and restore the base lineage, then commit an inline edit.
