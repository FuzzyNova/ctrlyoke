# First inline edit after returning to a workflow hits a revision conflict

- **Found:** 2026-12-01 by the inline-workflow header review (Playwright, hosted dev dashboard)
- **Area:** `src/core/orchestration/InlineProjectionService.ts`, `src/ui/webview-react/messaging/inlineProjectionMessageHandlers.ts`
- **Resolution:** not reproducible: the original hosted-dashboard sequence, on both a draft and a completed run, saves the first edit after returning (2026-12-09)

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

## Investigation (2026-12-06)

Added extension cases for both leave paths in
`InlineProjectionReresolution.test.ts`: an inline edit is committed, the client
leaves through `leaveInlineProjectionForSwitch` or closes Back to the base, the
run view is loaded again, and a second inline edit is committed. Both variants
passed when run, so they do **not** reproduce the reported conflict or identify
which check throws. They are marked pending with the fixture limitation in the
test names so they do not imply that the bug is covered.

The test uses a resident instance registered against the run. Its first inline
commit therefore exercises `applyRunAddressedMutation`'s resident-instance path;
the run lifecycle reconciles that resident from disk before the write, and the
write advances its queue revision along with disk. This covers the ownership
context of the immediately preceding `fix: reattach workflow files after
restore` commit: a resident instance can outlive a view switch and retain its
working-file binding. The test does not itself exercise deleted-lineage
restoration or reproduce the possibility that a static run-addressed write
advances disk around a stale resident instance. The run-view reload and
`loadSession` both read the on-disk definition, so this sequence also provides
no evidence for candidate (a).

The original New → choose workflow interaction is not fully represented by this
fixture: it does not create the reported resident/disk divergence or establish
which writer path the first commit takes in that hosted dashboard sequence. The
root cause remains unconfirmed; do not apply a retry or refresh workaround until
that state and the throwing check are captured.

## Investigation (2026-12-06, static-writer variant)

Added a pending variant in `InlineProjectionReresolution.test.ts` that begins
with no resident instance for the run. The first inline commit therefore takes
`applyRunAddressedMutation`'s static branch and calls
`WorkingFileManager.replaceStepByKeyAtRun`; disk advances from revision 2 to 3
while the run still has no resident. The test then leaves through
`leaveInlineProjectionForSwitch` and returns through
`RunLifecycleService.switchClientToRunAddress` → `loadRunViewForClient` →
`RunViewPublisher.bindClientToAddressedLineage`. Because no resident exists for
the lineage, that path calls `loadFreshInstanceAndReplay`, which loads the run
file from disk. The reloaded instance reports revision 3. Reopening the inline
view calls `loadSession` → `readBaseDefinition`, also reading revision 3; the
second edit commits successfully and advances disk to revision 4.

Together with the preceding switch and Back cases, all three fixture sequences
pass when run. The static-writer case consequently does not reach either
candidate conflict check: `session.baseRevision` is primed at 3, and the
reloaded/bound instance is also at 3. The exact New → choose workflow dashboard
sequence and its session log remain unrepresented. This fixture did not attempt
the separate case of a pre-existing resident for the lineage bound to another
run before the static write; constructing that state through the run switcher
without changing the target run's resident writer selection remains the next
test setup to build. Keep the root cause unconfirmed and capture the hosted
dashboard's `[WorkingFileManager]` revision lines on the next reproduction.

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

## Investigation (2026-12-08, synthetic other-run resident variant)

Added a pending variant in `InlineProjectionReresolution.test.ts`. It loads a
copy of the run working-file JSON from a temporary path after assigning a
synthetic `runRef`, then commits to the original run, switches back, checks the
lineage binding, and attempts the second inline edit. This did not establish the
requested setup: the temporary JSON path is not a real run directory/address,
and the test failed while reopening the projection before it reached the
second commit. The fixture therefore did not tell us whether check (a) or (b)
throws, nor did it verify that the first commit took the static writer branch.
No production fix was made. The variant remains pending with that limitation in
its name; a proper second run must be created through the lineage/run lifecycle
before this investigation can answer the question.

## Investigation (2026-12-08, real other-run resident)

Replaced the synthetic JSON-path variant with a real second run allocated,
initialized, and published under the same `workflowKey` through
`WorkflowLineageRepository`. Registered its loaded instance as the resident on
run B, then opened run A's inline view as another client. A spy on
`WorkingFileManager.replaceStepByKeyAtRun` confirmed the first inline commit
used the static writer branch because no resident owned run A. Starting at
revision 1, that commit advanced run A on disk to revision 2 while the run B
resident remained at revision 1. After `leaveInlineProjectionForSwitch` and
`switchClientToRunAddress` back to run A, the client bound to the run B resident;
reopening the inline view primed `session.baseRevision` to 2 while the bound
instance remained at revision 1 and disk was at revision 2. The second inline
edit nevertheless committed successfully, advancing disk to revision 3. Thus
this fixture did not reproduce the reported conflict or establish either
throwing check, and no refresh/retry workaround is justified.

The same-lineage real-run fixture approach is exhausted. The next step needs a
hosted-dashboard reproduction with `diagnostics.verboseLogging` enabled to
capture the `[WorkingFileManager]` revision lines.

## Investigation (2026-12-09, hosted dashboard, closed)

Replayed the reported steps in the hosted dev dashboard (Playwright, shared
state, verbose logging on), checking the definition revision on disk after
each edit:

- **Draft lineage:** created a workflow with an inline step and queued an inner
  step (disk revision 3). Clicked **New** from inside the inline view, chose the
  workflow again in the switcher, reopened the inline view, and queued another
  step. It saved first time (revision 3 → 4).
- **Committed run (the state in the report):** an inline workflow of `echo`
  script steps, run once to completion. An inline follow-up took run 1 to
  revision 2. The same New → switcher → reopen sequence then queued the next
  step, which saved first time (2 → 3), exactly where the report had
  "expected 2, found 3". Repeating the round trip once more also saved
  (4 → 5).

Today's session logs contain no `Definition revision conflict` or
`Rejecting local definition mutation` lines. Together with the four fixture
variants above, none of which reproduced it, the bug is closed as not
reproducible. If it comes back, capture the `[WorkingFileManager]` revision
lines from the session log and reopen.

Separately, after the first round trip on the committed run, the inline step
list once failed to show the newly queued step until the page was reloaded,
although the tab title counted it and the step was on disk. This was a
different bug, unrelated to leaving and returning, and it is now fixed. The
frame was bound to the settled instance left by the earlier `echo two`
follow-up run. A child definition commit refreshes only active instances, so
that instance's queue was stale, and `RunViewPublisher.deliverRunView` laid its
`liveState` over the disk snapshot. Child views now use `liveState` only while
the bound instance is executing.
