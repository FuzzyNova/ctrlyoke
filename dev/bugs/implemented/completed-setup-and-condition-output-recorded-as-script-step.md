# Completed setup and condition output is recorded as a script step's, hiding the step's real attempt

- **Found:** 2026-12-09 by bug-hunt final step (pass 5)
- **Area:** `src/core/orchestration/OutputHistoryManager.ts`, `src/core/orchestration/RunOutputResolver.ts`
- **Resolution:** fixed in this commit

## Symptom

When a step or final-step pass has a worktree setup script or a pre-condition,
readers that should skip that script return it instead of the step's own AI
attempt:

- MCP `read_output` for the first step of a workflow with a `worktree` preset
  that runs `npm ci` returns the `npm ci` log as the step's `responseText`, not
  the agent's reply. (Seen on the bug-hunt run
  `run-2026-12-09T18-56-09-915Z`, step 0.)
- MCP `workflow_status` omits `tokens`, `cost` and `contextWindow` for that step,
  and for every final-step pass that has a pre-condition.
- Every other caller of `resolveLatestAttempts`/`collectLatestAttemptUsage`
  (CLI history token columns, `SelfUsageResolver`, `CommitMessageGenerator`)
  is exposed in the same way.

## Steps to Reproduce

1. Run a workflow whose first step runs a worktree setup script (or give a
   step or `finalStep` a `preCondition`).
2. After the step completes, call `read_output` for it, or `workflow_status`.
3. `read_output` shows the setup/condition script's output as the response;
   `workflow_status` has no tokens for that step.

Running `RunOutputResolver.resolveLatestAttempts` on the bug-drain run
`run-2026-12-08T22-50-38-142Z` shows the same thing: every `final:N` target
resolves to `phase=preCondition kind=script`.

## Root Cause

Setup and condition scripts record their own attempts on the step's target
with the step's `runIndex`/`attemptIndex`, told apart by `phase`.
`isStepAttemptKind()` (`RunOutputResolver.ts:197`) is meant to drop them, based
on the attempt kind that `streamAttempts` reads from each
`cliOutputRecorded` event's `responseKind` (`RunOutputResolver.ts:~617`).

The streaming-start record writes the right kind (`OutputHistoryManager.ts:~581`,
`responseKind: attemptContext.kind`, i.e. `setup`/`condition`). But the
completed record, written by `saveTimelineExecutionOutput`
(`OutputHistoryManager.ts:~2249`), sets
`responseKind: cliOutput.source ? SCRIPT : AI`. Any source counts as `script`,
including `worktreeSetup`, `preCondition` and `endCondition`. The settled
attempt therefore reads as `script`, passes `isStepAttemptKind`, and, because a
pre-condition or setup attempt settles before the AI attempt with the same
indices, `isNewerAttempt` never lets the AI attempt replace it.

The mapping from source to attempt kind already exists privately as
`ScriptExecutionReporter.getAttemptKind` (`ScriptExecutionReporter.ts:~449`).

## Suggested Fix

- Single-source the mapping from `ScriptOutputSource` to `TimelineAttemptKind`
  (`script` → `SCRIPT`, `worktreeSetup` → `SETUP`, `preCondition`/`endCondition`
  → `CONDITION`), for example next to `getExecutionPhaseForScriptOutputSource`.
  Use it in both `ScriptExecutionReporter` and `saveTimelineExecutionOutput`.
- Existing run files already hold `responseKind: "script"` on these records, so
  the reader must also cope: in `streamAttempts`, derive the kind from
  `cliOutput.source` through the same helper when it is present (it is reliable
  on old records), falling back to `responseKind`.
- Tests: an `OutputHistoryManager` test that a completed `worktreeSetup`/
  `preCondition` output is recorded with the setup/condition kind, and a
  `RunOutputResolver` test that `resolveLatestAttempts` (and
  `collectLatestAttemptUsage`) return the AI attempt for a target whose
  pre-condition or setup attempt has the same indices and was recorded with
  the old `responseKind: "script"`.
