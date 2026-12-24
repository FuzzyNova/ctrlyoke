# The Workspace Viewer Has No Language Features in ctrlyoke's Worktrees

- **Found:** 2026-12-23 by the review of `TRUSTED_ROOTS_USER_AGENT_SPLIT_PLAN.md`
- **Area:** `src/server/lsp/`, `src/ui/webview-react/components/workspace-viewer/WorkspaceFileEditor.tsx`
- **Resolution:** fixed in this commit

## Symptom

In the browser's workspace viewer, a file in a worktree that ctrlyoke made for a
run has no hover, Go to Definition, or Find All References. The same file in the
workspace has them. This was already the case in 0.14.0.

## Steps to Reproduce

1. Turn on a language server, such as TypeScript.
2. Run a workflow with `worktree: { mode: managed }`.
3. While it runs, open one of the worktree's `.ts` files in the viewer.
4. Hover a symbol. Nothing shows.

## Root Cause

Found by reading the code. Two places refuse these files, and both must change:

- `WorkspaceFileEditor.tsx` turns language features off for every path outside
  the workspace folder. Runtime worktrees have such paths, although the server
  treats them as workspace files.
- `LanguageIntelligenceHost` passes no `trustedRoots` to
  `WorkspacePathContainment.ts`, so only the workspace folders are allowed.

`ManagedLanguageServerBackend.ts` also falls back to the first workspace folder
as the project root for a file that is in none of them.

## Suggested Fix

Allow the roots of `runtimeTrustedRootRegistry` in `LanguageIntelligenceHost`,
use the containing worktree as the project root, and let the client ask unless
the server marked the file `external`. Files in folders the user merely trusts
must still be refused. Each worktree would start its own language server, so
decide first whether that cost is acceptable.
[`WORKSPACE_VIEWER_WORKTREE_SWITCHER_PLAN.md`](../../backlog/WORKSPACE_VIEWER_WORKTREE_SWITCHER_PLAN.md)
touches the same area.
