# Headless session IDs found in the session log are still persisted only at exit

- **Found:** 2026-12-09 by Claude (bug-hunt final step), reviewing a53630f32
- **Area:** `src/core/harness/shared/HeadlessLogTail.ts`
- **Resolution:** fixed in this commit

## Symptom

a53630f32 (`headless-session-id-not-persisted-until-exit.md`) made a headless
step write `_runtime.sessionId` as soon as `HeadlessLogTail` learns the ID, so a
host crash mid-step still leaves a resumable session. That only works for an ID
that arrives from stdout (`captureSessionId`) or the control channel
(`setResolvedSessionId`). `HeadlessLogTail` has two other ways to learn the ID,
and neither calls `onSessionIdResolved`:

- `discoverLog()` sets `this.sessionId` from `options.extractSessionIdFromLogs`
  (around line 416). This is the **only** way Antigravity learns its ID in
  headless mode: `AntigravityHarnessAdapter` uses `headlessSource: LOG` and has
  no `extractSessionIdFromStdout`, only `extractSessionIdFromLogs` (statusline
  snapshot / `last_conversations.json`).
- `processEntries()` sets `this.sessionId` from `parser.extractSessionId(events)`
  (around line 466). Codex and Qwen fall back to this when stdout never yields
  an ID.

In both cases the ID is persisted only after the process exits, from
`collected.extractedSessionId`. If VS Code dies or is killed mid-step, the run
keeps no session ID for that step and a following `resumeSession: true` step
can't continue it — the exact failure the earlier fix was meant to close.

A side effect: an ID found this way also never aborts
`sessionlessDiscoveryAbort` (it only matters for the first path if discovery is
still pending elsewhere, but the two paths should behave the same).

## Steps to Reproduce

1. Unit level: build a `HeadlessLogTail` with `onSessionIdResolved` spied, no
   `extractSessionIdFromStdout`, and an `extractSessionIdFromLogs` that returns
   `"abc"`. `start()`, then `onStdoutChunk("x\n")` and await the queued tick.
2. Observe the spy is never called, although `getSessionId()` returns `"abc"`.
3. Same with a parser whose `extractSessionId(events)` returns an ID from the
   first log entry.

Real-world: run a headless antigravity-cli step, kill the VS Code window while
it is running, and look at that step's `_runtime.sessionId` in the run's
`workflow.ctrlyoke.json` — it is absent.

## Root Cause

`HeadlessLogTail.discoverLog()` and `HeadlessLogTail.processEntries()` assign
`this.sessionId` directly instead of going through the private
`onSessionIdResolved(sessionId)` notifier that a53630f32 wired to
`CliExecutionRunner.persistResolvedSessionId` (`CliExecutionRunner.ts` ~line
1375).

## Suggested Fix

Route every assignment of a newly learned ID through one private setter (e.g.
`adoptSessionId(id, source)`) that sets the field, logs, and calls
`onSessionIdResolved(id)`; use it in `captureSessionId`, `setResolvedSessionId`,
`discoverLog` and `processEntries`. Add `HeadlessLogTail.test.ts` cases for the
log-discovery and log-entry paths asserting the callback fires once, before
`finish()`.
