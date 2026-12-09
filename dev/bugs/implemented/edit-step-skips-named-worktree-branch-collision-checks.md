# `edit_step` accepts named-worktree branch conflicts that `append_step` refuses

- **Found:** 2026-12-09 by Claude (bug-hunt final step, MCP review subagent)
- **Area:** `src/mcp-server.ts`, `src/core/orchestration/RunContinuationService.ts`
- **Resolution:** fixed in this commit

## Symptom

`append_step` refuses two kinds of named-worktree lane conflicts before it writes
anything (`src/mcp-server.ts` ~2276-2294):

- a lane whose named branch is the branch the attached run itself holds
  (`append_step: named worktree branch "<b>" is held by the attached run.`);
- two members of one parallel group that resolve to the same named branch
  (`worktreeCollisionIssueAmong`, "same named worktree").

Joining the running group (`parallelWithCurrent`) runs the same collision check
(`RunContinuationService.ts` ~1866).

`edit_step` with `updates.worktree: { use: <named preset> }` runs neither check.
It reports `{ success: true, changed: true }`, and the conflict only shows up
later: the group fails with `WORKTREE_COLLISION` when it starts, or the lane
can't take the named worktree's lease. `extension.instructions.md` asks these
tools to prefer refusing over a success that later fails.

`worktreeCollisionIssueAmong` is called only from `handleAppendStep` and the
`parallelWithCurrent` join. `transformEdit` (`RunContinuationService.ts`
~1948-2012) only checks merging into the shared checkout
(`assertEditDoesNotMergeIntoSharedRoot`).

## Steps to Reproduce

(Reproduced by the reviewer in a scratch copy of `src/test/**/McpServer.test.ts`.)

1. Worktree presets `docs: { mode: named, branch: agent/docs }` and
   `alias: { mode: named, branch: refs/heads/agent/docs }`; run in RUNNING state.
2. `append_step { position: end, steps: [{ parallel: [{ prompt: "one", worktree: { use: "docs" } }, { prompt: "two" }] }] }` succeeds.
3. `edit_step { index: <second member>, updates: { worktree: { use: "alias" } } }`
   returns success. Both members now target `agent/docs`. Submitting that same
   group through `append_step` is rejected with `same named worktree "agent/docs"`.
4. With the run's own `worktree` set to `{ mode: named, branch: agent/docs }`,
   append a plain step, then `edit_step { updates: { worktree: { use: "docs" } } }`:
   succeeds, although `append_step` with that lane fails with
   `held by the attached run`.

## Expected

`edit_step` refuses both edits with the same messages `append_step` uses and
writes nothing.

## Root Cause

The checks live inline in `handleAppendStep` (`branchOf`, `ownBranch`, the
per-group `worktreeCollisionIssueAmong` loop) and were never shared with
`handleStepEdit` when named presets were added to MCP lanes (d53d95423).

## Suggested Fix

Extract the two checks into one helper (ideally in `RunContinuationService` /
`ParallelGroupPreflight`, so the dashboard and CLI edit paths get them too) and
call it from the edit path once the effective edited step is known:
check its named branch against the selected run's own branch, and, when the
edited index is in a parallel group (pending or running), run
`worktreeCollisionIssueAmong` over the group with the edited step substituted.
Add a regression test beside "append_step rejects named lanes sharing a
parallel branch or the run branch".
