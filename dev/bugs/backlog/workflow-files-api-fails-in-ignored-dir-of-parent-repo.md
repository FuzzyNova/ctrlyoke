# Workflow file list fails for a workspace inside an ignored directory of another repository

- **Found:** 2026-12-01 by the inline-workflow orchestrator's Playwright pass (round 22 review)
- **Area:** `src/server/` (`/api/workflow-files`), `src/utils/GitUtils.ts`
- **Severity:** low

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

Not yet traced. The workflow-file listing runs a `git ls-files --others ... --directory`
command scoped to the workspace. When the workspace lies inside an ignored directory of an
enclosing repository, git resolves that outer repository, and the pathspec prefix does not
match the ignored-directory entry it would print. Check which call the endpoint makes
(compare `getIgnoredEntryNames` in `src/utils/GitUtils.ts` and
`src/utils/WorkspaceSearchFileWalker.ts`).

## Suggested Fix

Treat a git failure here as "not a repository" and fall back to the filesystem walk instead
of failing the whole request. Alternatively, detect that the workspace is ignored by the
enclosing repository and skip git.
