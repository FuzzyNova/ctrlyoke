# Onboarding dev host in a leased worktree cannot run workflows

- **Found:** 2026-12-01 by the inline-workflow plan's pass 27 Playwright review
- **Area:** `scripts/reset-dev-tempdir.mjs`, `scripts/dev-host.mjs`
- **Severity:** low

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

`git init` inside `.vscode-dev-tempdir/workspace` fixes both.

## Suggested fix

Have `reset-dev-tempdir.mjs` `git init` the onboarding workspace (with an initial commit
if anything needs a HEAD), so it never resolves to the enclosing checkout.
