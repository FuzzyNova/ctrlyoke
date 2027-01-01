# Output Pane Time Column Plan

**Status:** Not started (2026-12-08).

## Goal

An optional column on the left edge of the Output pane that shows, for each
row, when it started and, where the row has one, how long it took. Off by
default; one toggle turns it on for every run.

Reading a run's timing today means right-clicking each row and reading
**Copy Details** in the menu, one row at a time. The column makes the shape of a run
scannable: where the time went, which tool call was slow, and the gap between
ctrlyoke sending a step and the harness actually starting it.

## Background

- **Per-row timing tooltip, then Details** (`e8441384a`): every output row used
  to carry a start/duration/step tooltip. It covered the text under a resting
  pointer, so it moved into the context menu, now its Copy Details row
  (`describeRowDetails` in `src/ui/webview-react/utils/outputRowDetails.ts`).
- **Step header timestamp removed** (`675e88cbf`): the step header led with its
  start time, the only row that showed one inline. It is now
  `Step N · Name · Harness · Model`, and the start time is under Details. The
  column is where the header's time comes back.
- **Status rows** still print their time inline (`[12:03:21] Warning: …`,
  `StatusMessage`). With the column on, that prefix is redundant.

## Where the column goes

**Left**, which is where logs, terminals and CI consoles put time, so it reads
without explanation. The right edge is already busy: the step header's actions
(changes, hide, pin, drill-in) end there, and the minimap and scrollbar sit
next to it.

- Fixed width, sized for `HH:MM:SS` plus a short duration (`12.4s`, `3m 05s`)
  in `--cy-output-font-size-xs`, tabular numerals, `text-description-fg`.
- Lives inside each virtual row, not as a separate scrolling element, so it
  never drifts from its row and the virtualizer measures one element per row.
  Rows that opt out still reserve the width so content stays aligned.
- The sticky step header copy shows the header's cell too.
- Narrow tier (`narrowLayout`): drop the duration and keep the time, or hide the
  column entirely below a width threshold. Decide by looking at a phone-width
  pane.

## What each row shows

Timing already present on the rows (from `describeRowDetails`):

| Row kind (`OUTPUT_ROW_KINDS`) | Start                | Duration                                      |
| ----------------------------- | -------------------- | --------------------------------------------- |
| `CLI_HEADER`                  | `output.timestampMs` | Step elapsed, once the attempt has finished   |
| `SUB_WORKFLOW_HEADER`         | `child.startedAt`    | Child run duration (already in its summary)   |
| `STRUCTURED_EVENT`            | `event.timestamp`    | `completedTimestamp - timestamp` (tool calls) |
| `PLAIN_RESPONSE`              | `timestampMs`        | none                                          |
| `STATUS`                      | `status.timestampMs` | none                                          |

Rows with no timing of their own (prompt, stats, script output and verdict,
parallel-group header, hidden-step placeholders) leave the cell blank.
Continuation rows of one logical block (a long response split across rows)
show the time only on the first.

`describeRowDetails` and the column must read the same fields: extract one
`getRowTiming(row): { startMs?, durationMs? }` helper that both use, so Details
and the column never disagree.

### Dispatch-to-spawn gap

ctrlyoke can take a noticeable time between deciding to run a step and the
harness process actually starting (worktree setup, pre-condition, hook
installation, session resolution). Showing that is useful for users and for
debugging ctrlyoke itself.

- The attempt timeline already records when an attempt begins
  (`WORKFLOW_ATTEMPT_COMMANDS.BEGIN` transitions carry `timestampMs`).
- What is missing is a durable record of when the harness process was spawned.
  Add it as a timeline event (or a field on an existing one) written by the
  harness runtime at spawn, and project it onto the `CLI_COMMAND` row.
- The `CLI_COMMAND` row's cell would then show the spawn time, with the gap
  since the attempt began as its duration (or a separate "+4.2s" marker).

This part needs a host-side change and a timeline addition; the rest of the
plan is webview-only. It can ship second.

## Toggle

- An output context-menu item ("Show Time Column"), plus a control in the
  output header if there is room for one.
- Two precedents for where the preference lives; pick one:
  - a `uiStore` persisted field (`persistedFields` in `store/uiStore.ts`), like
    `runBannerPinned` and `stepHeaderPinned`: per dashboard, no settings
    plumbing;
  - a global setting, like `wordWrap` (`globalSettings.wordWrap`): shared
    across dashboards and visible in Settings, at the cost of a settings-schema
    addition.

  Lean toward the `uiStore` field; it is a reading preference, like the pins.

- When the column is on, `StatusMessage` drops its inline `[time]` prefix.

## Export and copy

Out of scope for the first version. Markdown export and Copy All already have
their own formats; adding times there is a separate option.

## Virtualization and find

- Row height does not change (the column is a fixed-width left track), but
  available content width shrinks, so the width passed to the row-height
  estimators in `utils/outputRows.ts` must subtract the column when it is on.
- Find in Output does not search the column.

## Testing

- `getRowTiming` unit tests per row kind, shared with the Details tests.
- Row rendering: the column present and aligned when on, absent when off; blank
  cells for rows without timing; the sticky copy shows the header's time.
- Estimator: content width reduced by the column width when on.

## Open questions

- Absolute time only, or a toggle for time since run start (`+00:04:12`), which
  is often more useful when reading a long run?
- Should the step header's duration update live while the step runs, or appear
  only once it finishes?
- Is the dispatch-to-spawn gap worth its own marker, or is the spawn time on the
  command row enough?
