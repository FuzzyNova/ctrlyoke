# Collapsed attempt group hides silent end-condition rows

- **Found:** 2026-12-29 by Claude, while updating `dev/implemented/WORKFLOW_STEP_PANEL_IMPROVEMENTS.md`
- **Area:** `src/ui/webview-react/utils/outputRows.ts`, `src/ui/webview-react/hooks/useOutputRowsModel.ts`
- **Resolution:** fixed in this commit

## Symptom

A step that retried, and whose condition script printed nothing, shows a "2 attempts" stub in the
middle of its output, between the first attempt and the retry. Both attempts' AI output is fully
visible, so the stub looks meaningless. The condition scripts' rows (command, exit code, verdict)
are missing until the stub is expanded. In a live run, the stub collapses again on the next message.

## Steps to Reproduce

Reproduced with a throwaway unit test (not committed) that passed these entries through
`mapOrderedHistoryEntriesToMessages`, `getCollapsibleAttemptGroupKeys` and `buildOutputRows`:

1. One queue step, run 0, attempts 0 and 1, each with a prompt entry and a `structured` activity.
2. An `endCondition` CLI entry for each attempt, with no activity (the script printed nothing).
3. Resulting rows: attempt 0's header, prompt, event and stats, then `queue:0:run0:summary`, then
   attempt 1's header, prompt, event and stats. Neither end condition has a row.

Without the two condition entries, the same input gives no summary row and nothing is collapsed.

## Root Cause

Two passes disagree about what a group contains:

- `getCollapsibleAttemptGroupKeys` counts attempts over every CLI message, activity slices included,
  so the step's run is "collapsible" and starts collapsed.
- `buildOutputRows` fills `attemptGroups` and `attemptGroupByMessageIndex` from non-activity messages
  only (`if (message.isActivity) continue;`). Attempts with activity, which is what current runs
  record, are never collapsed. The only members left are aggregates that no activity replaced, such
  as a silent condition script, and those are what the stub swallows.

The re-collapse comes from `useOutputRowsModel`'s effect on `collapsibleAttemptGroupKeys`. It adds
every collapsible key back whenever the set gets a new identity, which is on every message batch, so
an expanded group closes again.

## Suggested Fix

Remove attempt-group collapsing: `ATTEMPT_GROUP_SUMMARY`, `collapsedAttemptGroupKeys` and
`getCollapsibleAttemptGroupKeys`. It already does nothing for attempts that have activity, and the
step panel plan moves the attempt count into the steps panel. This is phase 2 of
`dev/implemented/WORKFLOW_STEP_PANEL_IMPROVEMENTS.md`.
