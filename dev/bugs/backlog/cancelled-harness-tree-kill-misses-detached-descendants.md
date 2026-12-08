# Cancellation can miss detached harness descendants

- **Found:** 2026-12-08 by Codex, investigating `stale-managed-worktree-dir-blocks-continue`
- **Area:** `src/core/harness/PtyProcessManager.ts`, `src/core/harness/CliIntegration.ts`, `src/utils/CliProcessManager.ts`
- **Severity:** medium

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

Investigate platform-specific descendant tracking that remains valid after reparenting or process-group changes, and add a deterministic test proving that cancellation reaches such a descendant. Ensure a cleanup strategy does not signal unrelated processes or rely only on the original PPID tree.
