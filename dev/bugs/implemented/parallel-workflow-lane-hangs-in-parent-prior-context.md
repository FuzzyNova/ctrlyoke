# A parallel workflow lane can hang while resolving `$parent:` prior context

- **Found:** 2026-12-02 by the sub-workflow redesign round 3 review (`npm test`)
- **Area:** prior-context resolution for a child run (`resolvePriorContextItems` →
  `AddressedPriorContextResolver` / `RunOutputResolver`), parallel sub-workflow lanes
- **Resolution:** fixed in this commit (a test-fixture race, not a production hang; see round 12e)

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

## Root cause found and fixed (2026-12-03, round 12e)

**It was never a production hang and never in prior-context resolution.** The test gave one
`MockHarnessIntegration` to every instance (`makeInstanceFactory(workspace, recorder)` →
`MockIntegrationFactory.createForExecution` returns that same object each call). Each instance disposes
its execution integration when its run ends, and `HarnessIntegration.dispose()` calls
`removeAllListeners()` on every emitter. So when one lane's instance finished, it stripped the
`onResponseComplete` listener of any lane still running on the same object. That lane later fired its
own response into an emitter nobody listened to, and `WorkflowExecutor.waitForResponseComplete` waited
forever (it has no timeout by design). Production gives each instance its own integration, so it cannot
happen there.

Evidence from `/tmp/lane-hang-r11-a.log` and `-b.log` (same shape in both):

- The parent ran step 1, then launched `READS-ALL $parent:all`, `READS-SIBLING $parent:step:2` and the
  plain `sibling-gamma` prompt.
- `READS-SIBLING` failed inside the resolver (the expected "Parent step 2 is not visible" error, thrown
  in `AddressedPriorContextResolver.resolveParent`), logged `Workflow failed`, and its instance disposed
  the shared recorder, about 25 ms after `READS-ALL` logged `Executing prompt 1/1` (a: 20.487 vs
  20.525; b: 38.291 vs 38.321).
- `READS-ALL` logged nothing after `Executing prompt`. No `still pending after` line exists in either
  log because **no traced await was ever pending**: the resolver finished, and the stall was in the
  response wait that `tracedAwait` does not cover. That is why the round 4b and 6e instrumentation never
  named anything.
- The first occurrence fits too: a lane completed, its instance disposed the shared recorder, and the
  other lane (`parentReadingHarness`'s `prepareSentPrompt` awaiting the resolver) fired into the stripped
  emitter. The second one (round 6e) has the same shape. The "locking" hypothesis above was wrong; the
  lock-free read path it describes was correct.

The converse also exists: one instance's `responseCompleteEmitter.fire` completes the wait of any other
instance on the same object, early. That only hides the bug in tests where the other lane fires first.

Fix (test side only):

- `parentReadingHarness()` now returns `ParentReadingHarnesses`: `create()` builds a fresh
  `MockHarnessIntegration` per instance, sharing only the `sentPrompts` list and the (replaceable)
  `prepareSentPrompt`. The seven `parentReadingHarness` tests pass `recorder.create`.
- Regression test `a parallel lane still preparing its prompt completes after a sibling lane fails and
disposes its integration`: lane SLOW is held in preparation (already listening), lane FAILING fails in
  its own preparation and disposes, then SLOW is released. Built with deferred promises, so it is
  deterministic. With the old shared recorder it times out at 30 s (0 passing); with the fix it passes
  in about a second.
- `MockIntegrationFactory` now documents that a single shared instance is only safe for one running
  instance at a time.

Verification: the file passed 5 of 5 consecutive runs beside `npm run test:ui` (135 tests each), where
it used to fail about one run in five.

Remaining: other tests that pass one recorder to concurrent child runs (for example the
`recorder.onSend`/`prepareSentPrompt` tests further down the file) have the same latent hazard. They
have not flaked, and each would need its own per-instance harness if it does.
