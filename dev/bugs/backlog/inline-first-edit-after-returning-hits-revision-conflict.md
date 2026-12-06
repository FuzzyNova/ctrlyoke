# First inline edit after returning to a workflow hits a revision conflict

- **Found:** 2026-12-01 by the inline-workflow header review (Playwright, hosted dev dashboard)
- **Area:** `src/core/orchestration/InlineProjectionService.ts`, `src/ui/webview-react/messaging/inlineProjectionMessageHandlers.ts`
- **Severity:** low

## Symptom

The first edit inside an inline workflow, reopened after leaving and returning
to its parent, is refused: "Definition revision conflict: expected 2, found 3".
The refusal reloads the inline view, and the same edit then succeeds.

## Steps to Reproduce

1. Load a workflow with an inline step; open it and queue a step (revision 2 → 3).
2. Click **New** while still inside the inline workflow (leaves it at the switch,
   `leaveInlineProjectionForSwitch`), then choose the first workflow again in the
   workflow switcher.
3. Open the inline workflow again and queue a step: refused with the conflict;
   queue it again: it saves.

## Root Cause

Not confirmed. The search is narrowed to two candidates (2026-12-05 review):

- **The client's revision is not the source.** For a committed frame, the server ignores the
  revision the client sends and uses `frame.session.baseRevision`
  (`InlineProjectionService.ts:1522-1525`). `DefinitionAuthorLedger` only ever moves an
  expected revision forward (`DefinitionAuthorLedger.ts:42-53`), so it can't produce the
  stale 2.
- Switching back re-reads from disk: `replayWorkflowStateTo` → `loadRunViewForClient`
  (`WorkflowOrchestrator.ts:1517`), and reopening the inline view calls `loadSession` →
  `readLineageDefinition` (`InlineProjectionService.ts:1663`).
- Two checks can throw "expected 2, found 3":
  - **(a)** the primed expectation (`WorkingFileManager.ts:1214-1220`), meaning the
    session's `baseRevision` is stale;
  - **(b)** the bound instance's in-memory revision being behind the file on disk
    (`WorkingFileManager.ts:3615-3621`). This path logs
    `[WorkingFileManager] Rejecting local definition mutation based on revision 2`.
- **(b) is the leading hypothesis.** Its refusal path re-syncs the queue from disk, which
  matches "the same edit then succeeds". It fits if the first commit wrote around the
  instance the client is bound to after the switch, for example through the static run-route
  write in `applyRunAddressedMutation` when no resident instance exists.

Not yet checked: whether leaving through **Back**, rather than New (which uses the
leave-at-switch path added on 2026-12-01), also reproduces it.

## Suggested Fix

1. Write a failing test first: commit an inline edit, leave through a switch
   (`leaveInlineProjectionForSwitch`), reload the run view, reopen the inline view, commit
   again. Add a variant that leaves through **Back**.
2. Find out which check throws. If it is (b), make the first commit's write update the
   resident instance, or have the reload rebind to an instance that is current with the file
   on disk. If it is (a), refresh `session.baseRevision` from the file on disk when
   `loadSession` reopens the view.
3. If the cause can't be pinned down in one session, record what you found in this doc and
   leave the bug in the backlog rather than adding a retry workaround.
