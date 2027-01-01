# Closing the terminal of `ctrlyoke server` leaves programs that ignore HUP and TERM

- **Found:** 2026-12-31 by the self-update trials
- **Area:** `src/cli/ServerCommand.ts` shutdown, `src/core/harness/PtyProcessManager.ts`
- **Severity:** medium

## Symptom

On macOS, closing the terminal that runs `ctrlyoke server` ends the server, but programs it started
that ignore HUP and TERM keep running: a harness CLI, and programs in dashboard terminals. Ctrl+C
twice on the same setup leaves none. No process replacement is involved.

## Steps to Reproduce

1. Run `ctrlyoke server` from an interactive shell.
2. Open a harness step, and in a dashboard terminal run `sh -c 'trap "" HUP TERM; exec sleep 100'`.
3. Close the terminal window. Both are still running 15 s later (seen 2 of 2 times, with a fake
   harness that ignores the signals).

## Root Cause

Not established. Inferred: the shutdown does not finish, perhaps because writing to the closed
terminal fails before `SIGKILL` is sent. The pseudo-terminal was closed by a test script, not by
Terminal.app.

## Suggested Fix

Capture the server's log across a hangup first. If writes to stdout or stderr are the cause, ignore
their errors during shutdown.
