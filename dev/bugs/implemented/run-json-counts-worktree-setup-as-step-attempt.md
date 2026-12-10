# `run --json` counts a worktree setup script as an attempt of step 1

- **Found:** 2026-12-09 by bug-hunt final step (pass 15)
- **Area:** `src/core/orchestration/RunOutputResolver.ts` (`resolveAttemptProjection`)
- **Resolution:** fixed in this commit

## Symptom

For a workflow that runs in a managed worktree with a `setup` command (for
example `npm ci`), `ctrlyoke run --json` and `continue --json` report
`steps[0].attempts: 2` although step 1 ran once, and `lastAttempt.number` is one
too high.

## Steps to Reproduce

1. On `queue:0`, append an `attemptStarted` with kind `setup` and its
   termination, then an AI `attemptStarted` and its termination (this is what
   worktree setup followed by step 1 writes).
2. Call `resolveAttemptProjection` (or `buildCliJsonResult`).
3. The step reports 2 attempts (confirmed with a scratch test in
   `RunOutputResolver.test.ts`: `2 !== 1`).

## Root Cause

Worktree setup records its script as an attempt with `kind: "setup"` on target
`queue:0` (`WorkflowInstance.ts`, via `ScriptExecutionReporter` and
`OutputHistoryManager.startStreamingExecutionOutput`). In
`RunOutputResolver.ts` `resolveAttemptProjection` (around line 1061), the
`ATTEMPT_STARTED` branch skips only `TIMELINE_ATTEMPT_KINDS.CONDITION`, so the
setup start is counted as a step attempt. Every other reader already filters with
`isStepAttemptKind()` (same file, line 205), which drops both condition and setup
attempts; 2608e4ec4 introduced that distinction but missed this caller.

## Suggested Fix

Replace the check with `if (!isStepAttemptKind(event.attemptKind)) continue;`
and make sure the matching termination of a setup attempt is not counted either.
Test in `src/test/unit/RunOutputResolver.test.ts`, next to "projects a settled
workflow step attempt…", plus an end-to-end assertion in
`src/test/unit/CliJsonResultBuilder.test.ts`.
