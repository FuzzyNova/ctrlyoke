# The changes drawer keeps showing the previous workflow's changes after switching workflows

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/hooks/useOutputUndoActions.ts`
- **Resolution:** fixed in this commit

## Symptom

Open Step changes or Workflow changes for workflow A, then switch to workflow B with the header's workflow switcher, or with back/forward. The header now names B, but the drawer still lists A's files. The drawer's subtitle no longer names the workflow, so nothing shows that those changes belong to A. The undo gate also uses B's `undoBlockedReason`, because it is computed from the workflow on screen, while the undo itself still targets A's `workflowKey`/`runRef`. The extension host re-checks undo, so the wrong gate only affects what the dialog offers. This contradicts the CHANGELOG and `docs/guide/file-changes.md`, which say the header keeps showing which workflow the changes belong to.

## Steps to Reproduce

1. Open a run of workflow A and open **Workflow changes**.
2. Pick workflow B in the header's workflow switcher.
3. The drawer still shows A's files under B's header.

Executed: a Vitest test opened the workflow dialog under run A, set `displayedViewAddress` to run B, and found that the dialog state still held A's address and entries.

## Root Cause

Commit `19dbe419a` turned the full-window modal into a drawer below the header. The header now stays usable, including the switcher, back/forward and Run. That commit also removed the workflow name from the dialog's subtitle. `minimapDialogState` and `workflowDialogState` (`useOutputUndoActions.ts:207-210`) are local state in `OutputSection`, which is not keyed by workflow, so they survive a change of the displayed address. Child-run dialogs already handle this: `uiStore.childChangesPatchForAddress` clears `childChangesDialog` when the address changes. Step and workflow dialogs have no equivalent.

## Suggested Fix

Close both dialog states when the displayed view's `workflowKey`/`runRef` changes, mirroring `childChangesPatchForAddress`. Prefer the drawer's `requestClose` path so that it slides out.

Test: `src/ui/webview-react/test/hooks/useOutputUndoActions.test.ts`. Open the workflow dialog and the step (minimap) dialog under run A, change the displayed address to run B, and assert that both are cleared. Also assert that a re-render with the same address keeps them open.
