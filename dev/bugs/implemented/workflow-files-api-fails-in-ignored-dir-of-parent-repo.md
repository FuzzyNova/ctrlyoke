# Workflow file list fails for a workspace inside an ignored directory of another repository

- **Found:** 2026-12-01 by the inline-workflow orchestrator's Playwright pass (round 22 review)
- **Area:** `src/server/` (`/api/workflow-files`), `src/utils/GitUtils.ts`
- **Resolution:** fixed in this commit

## Symptom

The hosted dashboard's **Load from File** list is empty. `/api/workflow-files` returns 500, and
the log shows `git ls-files ... --directory` failing with "directory entry not superset of
prefix".

## Steps to Reproduce

1. `npm run dev:host:start:onboarding`. Its workspace, `.vscode-dev-tempdir/workspace`, is
   not a git repository but sits inside this repo's gitignored `.vscode-dev-tempdir/`.
2. Add a `*.ctrlyoke.yaml` file to the workspace and open **Load from File** in the hosted
   dashboard.
3. The list is empty, and the request returns 500. Running `git init` inside the workspace
   makes it work.

## Root Cause

Traced and reproduced with git 2.56.1 on 2026-12-05.

The endpoint (`src/server/CtrlYokeHostedServer.ts:1567`) calls `findWorkflowFilesInWorkspace`
(`src/utils/WorkflowFileDiscovery.ts:78`). That call doesn't go through `getIgnoredEntryNames`,
which catches errors, and `WorkspaceSearchFileWalker` isn't involved. Run from inside a
directory that the enclosing repository ignores:

- `getGitTrackedFiles` (`ls-files --cached --others --exclude-standard`) exits 0 with
  **empty output**. With `includeGitIgnored` off, the list is silently empty, with no 500,
  and the endpoint reports `isGitRepo: true`.
- `getGitIgnoredEntries` (`GitUtils.ts:1708`, `ls-files --others --ignored --exclude-standard
--directory`) fails with `fatal: ... directory entry not superset of prefix` (exit 128).
  `isGitUnavailableError` (`GitUtils.ts:411`) doesn't match that error, so it is rethrown and
  the endpoint returns 500. This happens only when `includeGitIgnored` is on.
- `HostedWorkspaceViewerService.searchRootFiles` (around `:1041-1067`) has the same rethrow
  and the same bug.

The root cause is the same as in `onboarding-dev-host-blocked-by-worktree-lease.md`: ctrlyoke
treats a folder that its enclosing repository ignores as part of that repository. Real users
hit this too, for example with a home-directory dotfiles repo that ignores `*`.

## Suggested Fix

Decided 2026-12-05: fix this in the product, together with
`onboarding-dev-host-blocked-by-worktree-lease.md` in one step.

Falling back to the filesystem only when git fails is not enough, because it fixes the 500
but leaves the default list empty. Instead:

- Add one `GitUtils` helper, e.g. `workspaceGitRoot(dir)`. It returns `null` (not a repo) when
  `repoToplevel(dir)` differs from `dir` **and** `git check-ignore -q .` run in `dir` exits 0.
  A toplevel mismatch alone must still count as a repo, because opening a tracked subfolder of
  a monorepo is legitimate.
- When the helper returns `null`:
  - `findWorkflowFilesInWorkspace` walks the filesystem;
  - the endpoint reports `isGitRepo: false`;
  - `HostedWorkspaceViewerService.searchRootFiles` walks the filesystem.
- Use the same helper for lease scope (see the onboarding bug).
- Tests: in a scratch git repo with an ignored subdirectory, run the helper, workflow-file
  discovery and root search from inside that subdirectory. Add a tracked-subfolder case that
  must still count as a repo.
