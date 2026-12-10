# CLI history and `run --json` ignore passes of a `finalStep` that is a workflow step

- **Found:** 2026-12-09 by bug-hunt final step (pass 15)
- **Area:** `src/cli/HistoryInspectionCommands.ts` (`collectHistoryAttemptIndex`), `src/core/orchestration/RunOutputResolver.ts` (`resolveAttemptProjection`)
- **Resolution:** fixed in this commit

## Symptom

A workflow's `finalStep` may be `type: workflow` ("Sub-workflow steps can appear
in `steps` or `finalStep`"). For a run whose workflow `finalStep` has run two
passes:

- `ctrlyoke history show --step final:latest` shows nothing and prints
  `--step final:latest: the final step is completed but has no recorded pass`.
- `--step final:9` is accepted instead of failing with "valid final pass numbers
  are 1 to 2".
- `ctrlyoke run --json` (and `continue --json`) reports `finalStep.attempts: 0`
  and `lastPass: null`.
- In `history steps`, a final pass that was cancelled shows as `failed`, with an
  elapsed time of 0s.

## Steps to Reproduce

1. Append two `SUB_WORKFLOW_SETTLED` events targeting final passes 0 and 1 to a
   run's timeline (or run a workflow whose `finalStep` is a workflow step with
   `loop` enabled for two passes).
2. Run `history show --step final:latest`, or call `buildCliJsonResult`.
3. No pass is found, and `finalStep.attempts` is 0.

Both were confirmed with scratch tests in `HistoryInspectionCommands.test.ts`
(`+ [] - [1]` plus the "has no recorded pass" notice) and in
`CliJsonResultBuilder.test.ts`'s "subWorkflowRuns from timeline events" suite
(`0 !== 1` on `finalStep.attempts`).

## Root Cause

00dc7f052 ("count sub-workflow attempts in cli history") counted workflow-step
attempts for queue steps only:

- `HistoryInspectionCommands.ts`, the `SUB_WORKFLOW_SETTLED` branch of
  `collectHistoryAttemptIndex` (around lines 505–536), never updates
  `finalPassCount`. Only the `ATTEMPT_STARTED` branch (around line 479) sets it,
  and a workflow step records no `attemptStarted`.
- `RunOutputResolver.ts` `resolveAttemptProjection` (around line 1028) sends a
  settled workflow attempt only to `queueAccumulators`, never to
  `finalAccumulator` or `latestFinalLoop`.
- The loop that marks a still-running workflow step (`HistoryInspectionCommands.ts`
  around lines 558–596) walks only `workingDefinition.steps`, so a running
  workflow final pass is never marked running.
- The settled-outcome mapping turns a `cancelled` child outcome into `failed`,
  and the later `attemptTerminated` event that carries `cancelled` is ignored
  because the attempt has no phase entry; `stepAttemptStarts` is never set, so
  elapsed time is 0.

## Suggested Fix

- In the `SUB_WORKFLOW_SETTLED` branch, update `finalPassCount` when the target
  is a final-step pass, and register the attempt the way the `ATTEMPT_STARTED`
  path does for final passes.
- In `resolveAttemptProjection`, when the target is a final-step key, also
  record the workflow attempt on `finalAccumulator` and on the loop accumulator
  (creating `latestFinalLoop` as the `ATTEMPT_STARTED` path does).
- Cover a running workflow `finalStep` in the running-step loop.
- Map a `cancelled` child outcome to `TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED`
  wherever the settled outcome is converted (single-source the mapping).

Tests: `src/test/unit/HistoryInspectionCommands.test.ts` and
`src/test/unit/CliJsonResultBuilder.test.ts`.
