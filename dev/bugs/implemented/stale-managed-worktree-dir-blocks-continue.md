# A leftover managed worktree directory blocks `continue` with "Managed worktree path collision"

- **Found:** 2026-12-07 by Claude (claude-cli), resuming a crashed workflow with Nathan
- **Area:** `src/core/orchestration/WorktreeManager.ts` (`assertManagedPathIsAvailable`), harness process-tree kill
- **Resolution:** fixed in this commit; the detached-descendant process-tree kill investigation is tracked in `dev/bugs/backlog/cancelled-harness-tree-kill-misses-detached-descendants.md`

## Symptom

After a host shutdown cancelled a run, `ctrlyoke continue` reconnected the stopped lanes. One lane failed at once:

```
Execution failed: Managed worktree path collision: /Users/nathan/dev/ctrlyoke.worktrees/agent-access-checkbox-and-unused-warning-446134eb6fea
```

Git no longer knew about that path (`git worktree list` did not show it). The directory held only 36 KB of leftovers written 1–2 minutes after ctrlyoke removed the worktree: `.ctrlyoke/temp/mcp-config-*.json` (pointing at that worktree's `out/mcp-server.js`), an empty `.ctrlyoke/dev/`, and `.vscode-test/ctrlyoke-test-timings.json`. The parallel group failed, the run ended `error`, and the user had to delete the directory by hand and `continue` a second time.

## Steps to Reproduce

1. A lane in a managed worktree runs `npm test` (which launches a VS Code test instance from the worktree).
2. The run is cancelled by extension deactivation. ctrlyoke SIGKILLs the harness process tree, settles the lane and removes its worktree.
3. The test instance survives the kill and writes into its cwd, recreating the directory.
4. `ctrlyoke continue` on the parent: the lane fails with the collision error.

## Root Cause

Two issues combine:

1. **Orphaned grandchild.** The process-tree SIGKILL on cancellation did not reach the `npm test` VS Code instance the agent started (most likely detached or reparented to its own process group). It kept running in a worktree that no longer existed. The file names point to this, but it has not been reproduced.
2. **Strict collision check.** `assertManagedPathIsAvailable` treats any existing directory at the target path as a collision, even when Git does not register it as a worktree and it contains only ignored or runtime files. The error gives no hint about what is there or how to clear it.

## Suggested Fix

- When recreating a stopped child's managed worktree, if the path exists and is not a registered worktree, check whether it contains only ctrlyoke runtime paths (`.ctrlyoke/temp`, `.ctrlyoke/dev`, `.vscode-test` and similar). If so, remove it and proceed. Otherwise fail with a message that lists the contents and says to remove the directory.
- Look into whether the harness kill path (`PtyProcessManager` / `CliIntegration` tree kill) misses detached descendants, and whether a cancelled lane should wait for its worktree to go quiet before removing it.
