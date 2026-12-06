# Onboarding dev host in a leased worktree cannot run workflows

- **Found:** 2026-12-01 by the inline-workflow plan's pass 27 Playwright review
- **Area:** `scripts/reset-dev-tempdir.mjs`, `scripts/dev-host.mjs`
- **Resolution:** fixed in this commit

## Symptom

`npm run dev:host:start:onboarding` puts its workspace in `.vscode-dev-tempdir/workspace`
inside the current checkout, with no `.git` of its own. When a ctrlyoke session is running
a workflow in that checkout (for example an orchestrating workflow in a long-lived
worktree), the first run in the dev host fails with
`Can't start — "<workflowKey>" is still holding the lease on this worktree`. The workspace
resolves to the enclosing repository's worktree, which the live session holds.

`/api/workflow-files` also returns 500 there (`git ls-files … fatal: internal error -
directory entry not superset of prefix`); that half is tracked by
`dev/bugs/backlog/workflow-files-api-fails-in-ignored-dir-of-parent-repo.md`.

## Workaround

`git init` inside `.vscode-dev-tempdir/workspace` fixes both. An empty repository is
enough; no initial commit is needed.

## Root Cause

`resolveExecutionRootScope` (`src/core/orchestration/ExecutionRootScope.ts:56-64`) takes the
lease identity from `absoluteGitDir`, which walks up to the enclosing repository. So
`.vscode-dev-tempdir/workspace` shares the outer checkout's lease. This is a product bug, not
just a dev-script bug: any folder inside a directory its enclosing repository ignores behaves
the same way, for example every folder under `~` when a dotfiles repo ignores `*`.

## Suggested Fix

Decided 2026-12-05: fix the product and **don't** `git init` in `reset-dev-tempdir.mjs`.
`git init` would hide the bug, and onboarding should stay a real non-git first run.

Fix this together with `workflow-files-api-fails-in-ignored-dir-of-parent-repo.md` in one
step. Use the `GitUtils` helper described there, which treats a workspace that its enclosing
repository ignores as not a repository, in `resolveExecutionRootScope`. That way the
workspace gets the non-git `scopeStorageRoot` fallback instead of the outer worktree's lease.

Test: run `resolveExecutionRootScope` for a directory inside an ignored subdirectory of a
scratch repository. It must not resolve to the outer repository's git dir or lease scope.
