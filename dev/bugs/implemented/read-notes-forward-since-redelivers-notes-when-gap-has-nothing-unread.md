# `read_notes` re-delivers notes after a forward `since` read whose gap held nothing unread

- **Found:** 2026-12-09 by bug-hunt final step (pass 15)
- **Area:** `src/core/orchestration/ExecutionRootCoordination.ts` (`CoordinationParticipantRegistry.readNotes`)
- **Resolution:** fixed in this commit

## Symptom

After an agent reads with a `since` that is past its read cursor, the notes that
read returned are never marked read. Its next plain `read_notes` returns them
again. Paging forward with a returned `nextCursor` re-delivers every page the
same way.

## Steps to Reproduce

1. A reader calls `read_notes {}`, which sets its read cursor.
2. It calls `post_note`, which returns `seq: S`.
3. Another participant posts "reply".
4. The reader calls `read_notes {since: S}` and gets `["reply"]`.
5. Its next `read_notes {}` returns `["reply"]` again; `[]` is expected.

Confirmed with a scratch Mocha test through `npm run test:extension`
(`plain read after forward since: [ 'reply' ]`). This is the "natural pattern"
named in `dev/bugs/implemented/read-notes-forward-since-marks-skipped-notes-read.md`.

## Root Cause

16437b3ec made `readNotes` (around lines 766–772) treat any `since` past the
stored `readCursor` as non-contiguous and leave the cursor where it was. It does
not check whether any note this reader can see lies between the cursor and
`since`. Usually only the reader's own note and its own refresh join entries lie
there, and the reader never sees either, so nothing was skipped. Every read also
refreshes the reader with a new join entry above the cursor it just stored, so a
`since` taken from a later `post_note` or `nextCursor` is always past the cursor.

`docs/workflows/coordination.md` says only that "starting after that place
leaves earlier unread notes unread", not that the notes returned stay unread.

## Suggested Fix

Treat a `since` read as contiguous when no note visible to this reader has a
`seq` in `(readCursor ?? 0, since]`. Select with the same filter the page uses
(`kind: NOTE`, `recipient`, `excludeFrom: participantId`, `since: readCursor ?? 0`,
`limit: 1`) and check whether its first entry's `seq` is `<= since`. Without a
cursor, start the gap at 0, matching 9552f0672. A forward read that does skip
unread notes still leaves them unread, as documented.

Test in `src/test/unit/ExecutionRootCoordination.test.ts`, `reader state` suite,
next to "a forward since read does not mark skipped notes as read" (which must
keep passing, since its gap contains an unread note). Add a paging case that
follows `nextCursor`.
