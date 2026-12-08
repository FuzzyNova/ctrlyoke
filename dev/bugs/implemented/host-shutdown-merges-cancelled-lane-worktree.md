# Host shutdown merges a cancelled lane's unfinished worktree into the parent checkout

- **Found:** 2026-12-07 by Claude (claude-cli), diagnosing a VS Code window crash with Nathan
- **Area:** `src/core/WorkflowInstance.ts` (`resolveRunEndReservation`, `settleActiveExecutionWorktree`, `settleManagedWorktree`)
- **Resolution:** fixed in this commit

## Symptom

The VS Code workbench renderer crashed (unrelated cause). The extension then deactivated cleanly, and `gracefulShutdownAllAiCliSessions` cancelled a workflow whose parallel group was running three agent-queued lanes with `merge: true` managed worktrees. One lane, "Agent access checkbox and unused warning", was settled as if it had finished. ctrlyoke auto-committed its half-done work (`chore(ctrlyoke): auto-commit changes for "Agent access checkbox and unused warning"`, 13 files, +752 lines) and merged it into the parent's `big-feature` branch. Its end condition (`git status --porcelain` empty) never ran and the agent never finished. The two sibling lanes were killed before settlement reached them, so their partial work stayed uncommitted in their worktrees. One shutdown left three lanes in two different states.

Session log excerpt:

```
[21:43:15.877Z] DEBUG: [Extension] ctrlyoke: Extension deactivating...
[21:43:15.894Z] DEBUG: [inst:e428481a] Step 1 cancelled (attempt 1)
[21:43:16.875Z] DEBUG: [inst:e428481a] Settling managed worktree ctrlyoke/agent-access-checkbox-and-unused-warning/run-…-cc46d8141d4e4 (merge=true)
```

## Steps to Reproduce

1. Run a workflow with a parallel group of inline sub-workflow lanes, each using a managed worktree preset with `merge: true`.
2. While the lanes are mid-step, reload or close the VS Code window (or Stop the run).
3. Lanes whose settlement runs before the host exits are auto-committed and merged into the parent checkout with incomplete work. The others are left uncommitted.

## Root Cause

`resolveRunEndReservation(paused)` only preserves the worktree for a pause (or named-worktree terminal reuse). Every other end, including a cancellation, sets `terminalWorktreeRun`/`managedTerminalRun`. `settleActiveExecutionWorktree` then calls `settleManagedWorktree` with the configured `merge`, so a cancelled child lands like a completed one. Nothing distinguishes "the lane finished and passed its end condition" from "the host is shutting down".

Merging is also unnecessary for resuming: `continue` on the parent reconnects to the stopped child and recreates its worktree from the child's branch. Committing to the branch would have been enough to keep the work.

## Suggested Fix

- A run that ends cancelled, and especially one cancelled by extension deactivation, should commit to its branch (so nothing is lost) but skip `merge`. Leave merging to the run's eventual successful completion.
- At minimum, shutdown-driven cancellation should settle all lanes the same way, not depending on how far each got before the host died.
- Check the documented "When the run ends … with `merge: true`, the branch is merged" in `docs/workflows/worktrees.md`. If a user-initiated Stop is meant to merge, say so there, and still exclude host shutdown.
