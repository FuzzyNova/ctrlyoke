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
