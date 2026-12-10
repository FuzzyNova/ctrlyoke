# On macOS, killing a PTY's process group can throw EPERM and abort the cancel or stop

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/utils/ProcessGroup.ts`, `src/core/harness/PtyProcessManager.ts`
- **Resolution:** fixed in this commit

## Symptom

Every so often, cancelling a step or stopping a workflow that has a live PTY
session rejects with `EPERM`:

- `killSession` throws before `retireSession`, so the session stays registered.
- `CliTransportCoordinator.cancel()` rejects before it clears
  `currentPtySession` and before `processManager.cancel()`.
- `WorkflowInstance.stop()` calls `killSession` unguarded (around line
  4469) for interactive script-step PTYs. That happens after `requestStop()`,
  so the run is left in CANCELLING and never reaches `integration.cancel()`,
  `confirmStopped` or the 10 s fallback timer. Other unguarded callers are at
  about lines 1414 and 1501.
- `closeTerminal` uses `void gracefulKillAiCliSession`, so there the throw
  becomes an unhandled rejection.
- If the 3 s SIGKILL escalation timer hits it, it is an uncaught exception
  inside a timer.

## Steps to Reproduce

1. On macOS, spawn many short PTY sessions (`/bin/sleep 60`) through
   `PtyProcessManager.spawnPty` and kill each with `killSession`.
2. Roughly 1–10% of kills throw `EPERM`. An 800-session scratch test in the
   extension host gave `{errors: 1, codes: ['EPERM'], unretiredAfterThrow: 1}`.
   A plain node-pty loop of `pty.kill()` then `process.kill(-pid)` hit EPERM
   5–30 times in 300. A perl probe confirmed that `kill(-zombiePgid)` returns
   EPERM on Darwin, while `kill(zombiePid)` succeeds.

## Root Cause

`killPtyProcess` (`PtyProcessManager.ts`, around line 1339) calls
`session.pty.kill()` (SIGHUP) and then immediately signals the group with
`kill(-pid, SIGTERM)`. The child often dies from the SIGHUP before node-pty
reaps it. When every member of the group is a zombie, Darwin returns EPERM
for a group kill, not ESRCH. `signalProcessGroup` (`ProcessGroup.ts`,
around line 33) swallows only ESRCH and re-throws everything else, and none
of the callers catch it.

## Suggested Fix

Killing the group is best effort. Have `killPtyProcess` and the escalation
timer catch errors from `signalProcessGroup` and log them, or have
`signalProcessGroup` also accept EPERM, at least once the leader has exited.
Either way, `killSession` must always reach `retireSession`. Test in
`src/test/unit/PtyProcessManager.test.ts` by injecting a group-signal
function that throws EPERM, and assert that `killSession` resolves and
retires the session.
