# Managed no-change branch isn't deleted when its base isn't merged into the checkout's HEAD

- **Found:** 2026-12-09 by bug-hunt final step (pass 14)
- **Area:** `src/core/orchestration/WorktreeManager.ts` (`removeAfterLanding`, `reconcileBlockedManagedWorktrees`), `src/utils/GitUtils.ts` (`deleteLocalBranch`)
- **Resolution:** fixed in this commit

## Symptom

A managed-worktree run that changes nothing should delete its `ctrlyoke/<workflow>/<run>`
branch (`docs/workflows/worktrees.md`: "If the run changed nothing and the directory isn't
kept, the branch is deleted."). When the worktree's `base` is not an ancestor of the source
checkout's current HEAD, the directory is removed but the branch stays. The run reports:

```
Managed no-change branch deletion failed: Command failed: git -C …/repository branch -d -- ctrlyoke/review-only/run-1
error: the branch 'ctrlyoke/review-only/run-1' is not fully merged
```

The ownership record settles with `branchState: "present"`, so every such run leaves another
stray branch behind. The same happens in the failed-setup cleanup path.

## Steps to Reproduce

Reproduced with a scratch real-git test (`npm run test:extension`):

1. Repository with `main` and `feature`; `main` has a commit `feature` lacks; HEAD is on `feature`.
   (Equivalently: `base: origin/main` while local `main` hasn't been pulled.)
2. `ensureManagedWorktree({ base: "main", … })`, then `completeManagedRun(info)` with no changes.
3. Result: `landingOutcome: "no-changes"`, `directoryOutcome: "removed"`,
   `branchState: "present"`, and the "deletion failed … not fully merged" message above.
   `git branch` still lists `ctrlyoke/review-only/run-1`.

## Root Cause

`WorktreeManager.ts:1915` (`removeAfterLanding`, no-change branch) and `WorktreeManager.ts:3862`
(`reconcileBlockedManagedWorktrees`, cleanup after a failed setup) call
`deleteLocalBranch(repositoryRoot, branchName)` with the default `force = false`, which runs
`git branch -d`. Git only allows `-d` when the branch is merged into the source checkout's current
HEAD (or its upstream; managed branches have none). The branch tip is `baseCommit`, so when `base`
isn't an ancestor of HEAD git refuses.

Both call sites have already proven the branch is untouched (`branchTip === record.baseCommit`,
or `branchTip === lastVerifiedBranchTip` with the watermark still at `baseCommit`), so `-d`'s merge
check adds nothing. This is the same mistake fixed for `applyManagementAction`'s CLEANUP_BRANCH in
`dev/bugs/implemented/worktree-branch-cleanup-fails-when-head-not-target.md`; that fix didn't
cover these two paths.

## Suggested Fix

Delete without git's merge check at both call sites, since the untouched-branch check already
ran. Preferably make the check and delete atomic with a compare-and-delete,
`git update-ref -d refs/heads/<branch> <expectedTip>`, so a commit landing between the tip check and
the delete can't be lost (a helper in `GitUtils.ts`, next to `deleteLocalBranch`).

Tests in `src/test/unit/WorktreeManager.test.ts`, next to the existing real-git no-change tests:
one for settlement with `base` not merged into HEAD, one for failed-setup cleanup in the same
situation.
