# Final-step pass that appends steps loses its workflow-step output in prior-context reads

- **Found:** 2026-11-30 by the inline-workflow round 6 resolution step (claude-cli, sonnet); confirmed in round 7
- **Area:** `src/core/orchestration/RunOutputResolver.ts`, `src/core/orchestration/TimelineRecorder.ts`
- **Resolution:** fixed in this commit. Confirmed: `OutputHistoryManager.recordSubWorkflowSettled` stamped its event with the current definition revision but, unlike the streaming/save output writers, never committed that revision first, and a workflow step's settle event is its only output. It now calls `commitDefinitionRevisionIfNeeded` before appending. No event-format change.

## Symptom

When a final-step pass appends queue steps mid-pass, the pass's settle event is recorded with
the new definition revision (2), but the `definitionRevisionCommitted` event for revision 2 is
recorded _after_ that settle event. `RunOutputResolver.resolvePriorContextItems` then finds no
definition for the settled step at the point it is streamed and drops a final-step pass item
whose step is a workflow step (`type: workflow`). Reported while trying to assert end to end
that a pass-2 final-step child sees pass 1 through `$parent:finalStep`; it likely also affects
local `$finalStep` / `$allFinalStep` reads of such a pass.

## Steps to Reproduce

1. A workflow whose `finalStep` is a workflow step and whose pass 1 appends a queue step.
2. In pass 2 (or in a queue step after pass 1), read `$finalStep`.
3. The pass-1 output is missing from the injected prior context.

## Root Cause

Event ordering: the revision commit is timeline-recorded after the attempt that caused it
settles, while the resolver looks definitions up by revision as it streams. Not yet confirmed
with a failing test.

## Suggested Fix

Confirm with a failing test first. Then either record `definitionRevisionCommitted` before the
settle event that references the new revision, or have the resolver look up a settled step's
definition by revision after the stream (not only at the point it is reached).
