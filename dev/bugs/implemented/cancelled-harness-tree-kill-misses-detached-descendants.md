# Cancellation can miss detached harness descendants

- **Found:** 2026-12-08 by Codex, investigating `stale-managed-worktree-dir-blocks-continue`
- **Area:** `src/core/harness/PtyProcessManager.ts`, `src/core/harness/CliIntegration.ts`, `src/utils/CliProcessManager.ts`
- **Resolution:** fixed in this commit

## Symptom

A detached or reparented descendant of an interactive harness can survive cancellation. In the reported case, an `npm test` VS Code test instance continued writing runtime files in a managed worktree after ctrlyoke removed it.

## Steps to Reproduce

1. Run a harness step in a managed worktree that launches a descendant process which detaches from or is reparented away from the harness shell.
2. Cancel the workflow while that descendant is still running.
3. Observe whether the descendant survives and writes into the removed worktree path.

## Root Cause

`PtyProcessManager.killSession()` calls `pty.kill()`. In the extension path, `CliIntegration.cancelImplementation()` delegates cancellation to the transport coordinator, which kills the PTY session. The separate `CliProcessManager` headless path uses `tree-kill` by default. The installed `tree-kill` 1.2.2 implementation on macOS walks `pgrep -P <pid>` and on Linux walks `ps --ppid <pid>` recursively; Windows uses `taskkill /T`. These discover current parent-child relationships and do not enumerate descendants that have changed process group/session or been reparented. `CliProcessManager` has a negative-PID process-group kill only for processes it spawned detached itself; the extension PTY is created by node-pty without that process-group tracking.

The reproduction was not available during this investigation, and adding a robust cross-platform process inventory for descendants that leave the original process group/session is not a contained change. No kill-path change or process-level test was made.

## Suggested Fix

Use the process group the PTY already gives us, instead of a general descendant inventory (refined 2026-12-08 during the bug-drain review):

- On POSIX, node-pty starts the harness through `forkpty`, so the harness process is a session and process-group leader (`pgid === pty.pid`). A descendant that is reparented to init when its parent exits keeps that process group, so `process.kill(-pty.pid, signal)` reaches it where a PPID walk (`tree-kill`, `pgrep -P`) cannot. `CliProcessManager.signalProcessTree` already does this for its detached children; the PTY path never does.
- In `PtyProcessManager.killSession` (and `dispose`, and the hard kill after the graceful Ctrl+C in `gracefulKillAiCliSession`), on non-Windows: after `session.pty.kill()`, send `SIGHUP`/`SIGTERM` to `-pid`, then `SIGKILL` to `-pid` after a short grace delay (reuse an existing constant or timer helper; check `src/utils/` first). Ignore `ESRCH`. Capture the pid before killing, since the session object is retired. In `dispose`, which runs at deactivation and cannot wait, send `SIGKILL` to the group directly.
- On Windows, run `tree-kill` (`taskkill /T /F`) on `pty.pid` before `pty.kill()`, so the console's descendants are taken down while their parent links still exist.
- Factor the group-signal helper into one place shared with `CliProcessManager.signalProcessTree` rather than duplicating it.
- Known limit, to document in the code comment: a descendant that calls `setsid`/`setpgid` itself (a deliberate daemon) leaves the group and still escapes. That is accepted; do not scan the process table by cwd or name.
- Test (POSIX only, skipped on Windows): spawn a real PTY through `PtyProcessManager` running a shell that starts a background `sleep` in a subshell which outlives its parent (`sh -c '(sleep 60 & echo $! > pidfile) ; exec sleep 60'` or similar, so the sleeper is reparented), kill the session, and assert the sleeper's pid is gone within a bounded wait.
