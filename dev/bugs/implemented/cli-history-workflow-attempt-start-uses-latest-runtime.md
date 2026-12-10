# CLI history gives every settled workflow-step attempt the latest attempt's start time

- **Found:** 2026-12-09 by bug-hunt final step (pass 16), reviewing a2362834a
- **Area:** `src/cli/HistoryInspectionCommands.ts` (`collectHistoryAttemptIndex`)
- **Resolution:** fixed in this commit

## Symptom

a2362834a made `history` count passes of a `finalStep` that is a workflow step,
and tried to fix the `0s` elapsed time those passes showed. It takes the start
time from the working file's `_runtime.startedAt`, but that block describes only
the step's *current* execution:

- A workflow `finalStep` has one `finalStep._runtime`, which each pass
  overwrites. In `history steps` / `history show` for a run with two final
  passes, pass 1 reports pass 2's start time as its `startedAt` (later than its
  own `completedAt`) and an elapsed time of 0s, because
  `max(0, pass1SettledAt - pass2StartedAt)` is 0. This is the two-pass scenario
  of `dev/bugs/implemented/cli-history-ignores-final-step-workflow-passes.md`,
  so that bug's "elapsed time of 0s" symptom is only fixed for the latest pass.
- A queue workflow step that failed and was retried has the same problem.
  `PromptQueue.resetStepForRetry` deletes `startedAt`, and the retry sets a new
  one, so the first attempt's settled event gets the retry's start time. A
  retry's own settled event also adds nothing to `elapsedMs` (the `existing`
  branch never updates it), so the reported elapsed time covers at most one
  attempt.

## Steps to Reproduce

1. Run a workflow whose `finalStep` is `type: workflow` with `loop` enabled for
   two passes (or a queue workflow step whose first child run fails and is
   retried).
2. `ctrlyoke history steps <workflow> --json` (or `history show --step final:1`).
3. Pass 1's `startedAt` equals pass 2's start, is later than its `completedAt`,
   and `elapsedSeconds` is 0.

## Root Cause

`collectHistoryAttemptIndex`, `SUB_WORKFLOW_SETTLED` branch (around line 515):
`runtimeStartedAt` is read from `workingDefinition.finalStep._runtime.startedAt`
or `steps[i]._runtime.startedAt` for *every* settled event of that target,
regardless of whether the event is the attempt that runtime block describes.
Workflow-step attempts write no `ATTEMPT_STARTED` record, so the settled event is
the only per-attempt timeline record.

## Suggested Fix

Get each attempt's start from data that belongs to that attempt, not the step's
shared runtime block. Options, in order of preference:

- The child run the attempt started: its `ChildRunState.startedAt` (joined inline
  children) or its run manifest / `run-<timestamp>` identity. The settled event's
  payload names the child run.
- Otherwise, use the runtime `startedAt` only when the settled event is the
  attempt that runtime describes (for the final step, `target.loopIndex` equals
  `_runtime.finalStep.loopCount`; for a queue step, the latest attempt), and
  fall back to the settled timestamp with elapsed `0` for older attempts.

Also add each settled attempt's duration to `elapsedMs` in the `existing`
branch, matching how prompt attempts accumulate. Cover both cases in
`src/test/unit/HistoryInspectionCommands.test.ts` with a run on disk that has a
working file (two final passes, and a retried queue workflow step).
