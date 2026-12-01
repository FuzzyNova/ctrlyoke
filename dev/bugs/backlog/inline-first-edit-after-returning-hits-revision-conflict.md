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

Not yet investigated. The edit carries the revision from before the step-1
commit, so either the reopened view publishes a stale `definitionRevision` or
the client keeps one across the switch. Not yet checked whether leaving through
**Back** (rather than New, which uses the leave-at-switch path added on
2026-12-01) reproduces it, so it may be a regression of that change.

## Suggested Fix

Reproduce in a test (commit, leave via a switch, reload the run view, reopen,
commit) and compare the revision the reopened view publishes with the base's.
