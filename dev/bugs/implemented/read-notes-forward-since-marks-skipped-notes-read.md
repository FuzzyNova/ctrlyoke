# `read_notes` with a forward `since` marks the notes it skipped as read

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/core/orchestration/ExecutionRootCoordination.ts`
- **Resolution:** fixed in this commit

## Symptom

An agent that reads "everything after my own note" loses every unread note
posted before that note. The natural pattern is: `post_note` returns `seq: S`,
then `read_notes { "since": S }` collects the replies. After that,
`read_notes {}` no longer returns notes that arrived between the agent's last
plain read and `S`, though the agent never saw them. Nothing in the response
says they were skipped, so coordination warnings ("I'm editing X", "the build
is broken by Y") disappear silently.

## Steps to Reproduce

Using `CoordinationParticipantRegistry` with a `reader` and a `writer`
participant (as in the `reader state` suite of
`src/test/unit/ExecutionRootCoordination.test.ts`):

1. `readNotes(reader)`. This sets the reader's cursor.
2. `postNote(writer, "unread-a")`.
3. `postNote(reader, "question")` returns `seq: S`.
4. `postNote(writer, "reply-b")`.
5. `readNotes(reader, { since: S })` returns `["reply-b"]`, which is correct.
6. `readNotes(reader)` returns `[]`. Expected `["unread-a"]`.

## Root Cause

`CoordinationParticipantRegistry.readNotes`
(`ExecutionRootCoordination.ts:759-765`) advances the stored cursor on every
unfiltered read:

```ts
const readThrough = result.nextCursor ?? boardHead;
const readCursor = filtered
  ? participant.readCursor
  : Math.max(participant.readCursor ?? 0, readThrough);
```

When `since` is past the participant's current cursor, the page starts after
the unread notes between the two. The cursor still jumps to `readThrough`, so
those notes are counted as read. The method's doc comment already applies the
right rule to `from` ("A `from` filter leaves the cursor alone, since notes it
skipped have not been read"), but not to a `since` that jumps ahead. The docs
(`docs/workflows/coordination.md`, "Pass `since` to re-read from a given
point") describe `since` only as re-reading, and never say it skips notes.

## Suggested Fix

Advance the cursor on a `since` read only when the page is contiguous with
what the participant has already read, meaning `since` is at or before the
stored cursor:

```ts
const contiguous =
  options.since === undefined ||
  (participant.readCursor !== undefined &&
    options.since <= participant.readCursor);
const readCursor =
  filtered || !contiguous
    ? participant.readCursor
    : Math.max(participant.readCursor ?? 0, readThrough);
```

`since: 0` and paging with a returned `nextCursor` keep working, and the
cursor still never moves backwards. Update the doc comment to match. Add a
test next to "a from filter does not mark skipped notes as read" in the
`reader state` suite that replays the steps above, and keep the existing
`since: 0` assertions passing.
