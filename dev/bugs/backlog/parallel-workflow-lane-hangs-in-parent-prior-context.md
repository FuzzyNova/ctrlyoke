# A parallel workflow lane can hang while resolving `$parent:` prior context

- **Found:** 2026-12-02 by the sub-workflow redesign round 3 review (`npm test`)
- **Area:** prior-context resolution for a child run (`resolvePriorContextItems` →
  `AddressedPriorContextResolver` / `RunOutputResolver`), parallel sub-workflow lanes
- **Severity:** low (one intermittent test timeout seen; not reproduced in isolation)

## Symptom

`Sub-workflow host end to end > parallel workflow lanes record one shared parent scope and read the
step before their group` (`src/test/integration/subWorkflowHost.integration.test.ts`) timed out at
30 s in a full `npm test` run. It passed 3 out of 3 times when its file ran alone.

## Evidence (full output `.ctrlyoke/logs/test-runs/npm-test-2026-12-02T22-56-33-736Z.log`)

- The parent ran steps 1–2, then started both lanes about 70 ms apart.
- Lane A (`inst:167d24b4`) completed its one step, and the parent recorded step 3 as completed
  (`22:57:10.737`).
- Lane B (`inst:acc70b7b`) logged `Step 1/1 started` and `selecting spawn identity` at
  `22:57:10.591`, and then nothing more. Its step runs `LANE-B $parent:previous` through the test's
  `parentReadingHarness`, whose `prepareSentPrompt` awaits `workflowContext.resolvePriorContextItems`.
  So the hang is in resolving the parent's prior context. That ran while lane A was settling and the
  parent was writing its run file and timeline.
- Four minutes later both instances were still alive. Lane B's lock heartbeat and the parent's
  stop-request polling only failed after the test's teardown had reset the history location.

## Suspected cause

A lock-order or wait cycle between a lane reading the parent run (file lock on the parent run file,
manifest or timeline) and the parent recording a sibling lane's settlement under the same locks.
This is unconfirmed.

## Next step

Instrument before guessing. Add debug logging with elapsed time around each await in the child's
`$parent:` resolution path, and around the parent's settle-and-record of a lane, so the next failure
names the await that never returns. Then try to reproduce under load: run the file while
`npm run test:ui` runs beside it, per `.github/instructions/test.instructions.md`.

## Instrumentation added (2026-12-02, round 4b)

- `tracedAwait(scope, label, operation)` (`src/utils/TracedAwait.ts`) logs a debug line when an await
  starts and another with the elapsed time when it settles (or fails). A start line with no matching
  `done in …ms` line names the await that never returned.
- The child's `$parent:` path (`AddressedPriorContextResolver.resolveParent`) traces: `resolveParent`
  as a whole, `read own manifest`, `read verified launch context`, `resolve parent source`,
  `authorize parent run`, `read parent manifest` and `resolve parent prior-context items`.
- The parent's settle-and-record of a lane (`SubWorkflowStepRunner.recordSubWorkflowSettlement`)
  traces `record settlement of step <stepId>`, which is the write that overlapped lane B's read.

Look for them with `[AddressedPriorContextResolver]` and `[SubWorkflowStepRunner]` in the session log
or the `npm test` output (debug lines print in dev builds and test runs).

## Reproduction attempt (2026-12-02)

Ran `subWorkflowHost.integration` once while `npm run test:ui` ran beside it: the file passed
(exit 0) and the UI suite passed (5527 tests). Not reproduced, and no cause is proven, so the bug
stays open. The next failure in a full `npm test` run should now show which traced await is the last
one started.

## Second occurrence analysed (2026-12-03, round 6e)

`Sub-workflow host end to end > a parallel member reads only the steps before its group` timed out
at 30 s in a full `npm test` (log kept at `/tmp/lane-hang-npm-test-2026-12-03.log`, shard 1/2, run
`ctrlyoke-parent-read-group-*`, starting `02:30:21`).

What the log shows:

- The parent ran step 1, then launched three parallel members: lane `inst:0bbb052c`
  (`READS-ALL $parent:all`), lane `inst:e490e796` (`READS-SIBLING $parent:step:2`) and the plain
  `sibling-gamma` prompt.
- `e490e796` failed at once with the expected "Parent step 2 is not visible" error thrown from
  `AddressedPriorContextResolver.resolveParent`, and `sibling-gamma` completed. The parent recorded
  both settlements.
- `0bbb052c` logged `Step 1/1 started`, `selecting spawn identity` and `Executing prompt 1/1`
  (`02:30:21.392`) and then nothing. The parent kept waiting for it until the test timed out.
  Same shape as the first occurrence: one lane stalls after its start while a sibling settles.

What the log cannot show: **no `[AddressedPriorContextResolver]` or `[SubWorkflowStepRunner]` trace
line exists for this test, not even for the lane that failed in `resolveParent`.** `tracedAwait`
logs at debug level, the log level was INFO while this test ran (debug lines appear only later,
from a test that raised it), so the instrumentation was filtered out. The stalled await is
therefore still unnamed. Reading the path found no lock to cycle on: `getManifest`,
`readVerifiedLaunchContext`, `assertAuthorizedRun` and the cut-off event stream
(`streamEvents` → `applyReadCutoff`) are all lock-free reads, and the settlement write is the only
one taking file locks. No cause is proven, so nothing was fix-guessed.

Instrumentation added (round 6e) so the next failure names the await regardless of log level:

- `tracedAwait` now also logs a **warn** line when an await is still pending after 10 s
  (`TRACED_AWAIT_STALL_MS`, well under the 30 s test timeout), and another when it settles.
- The production prior-context callback (`createPriorContextResolver`) is traced as a whole
  (`resolve prior context`) and its same-run read separately (`resolve same-run prior context`), so
  a stall before `resolveParent` is named too.

Next failure: grep the log for `still pending after` in `[AddressedPriorContextResolver]` and
`[SubWorkflowStepRunner]`. No pending line for the stalled lane would mean the stall is before the
resolver is called (in `WorkflowExecutor` between `Executing prompt` and `prepareSentPrompt`).
