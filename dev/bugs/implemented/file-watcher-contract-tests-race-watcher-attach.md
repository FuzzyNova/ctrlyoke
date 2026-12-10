# File-watcher contract tests race the watcher's attach under load

- **Found:** 2026-12-09 by bug-hunt final step (pass 17), full `npm test` run
- **Area:** `src/test/helpers/fileWatcherContract.ts` (`withWatcher`), `src/test/suite/VsCodeFileWatcher.test.ts`
  **Resolution:** fixed in this commit

## Symptom

During a full `npm test` (three suites concurrently, four extension shards), three
`VS Code file watcher` tests failed:

- reports create, change, and delete with absolute paths
- filters events by the base-relative glob
- reports dotfiles and files under dot directories for *_/_

each with `Timed out waiting for watcher create event for <tmp>/...`. Run on its
own (`npm run test:extension -- src/test/suite/VsCodeFileWatcher.test.ts`) all 9
tests pass. No production change in the round touched watchers.

## Steps to Reproduce

1. Run `npm test` on a loaded macOS machine.
2. Observe the first-event timeouts in the VS Code watcher suite; rerun the file
   alone and it passes.

## Root Cause

`withWatcher` creates the watcher and then waits a fixed 150 ms ("Give native and
VS Code watcher backends time to attach before mutations") before running the
test body. VS Code's `createFileSystemWatcher` attaches asynchronously through
the file-service watcher process; under load it can take longer than 150 ms. A
file written before the watcher attaches produces no event at all, so the first
`waitForPathEvent` times out after 5 s however long it waits.

## Suggested Fix

Replace the fixed sleep with a readiness probe: after creating the watcher,
repeatedly write a probe file the glob matches (e.g. a unique `.ready-<n>` name
for `**/*`, or a matching-extension name for `*.json`) and wait until the
watcher reports any create/change for it, retrying the write every ~100 ms up to
a generous bound, then delete it and drain its events before running the test
body. Tests that assert exact event counts must ignore the probe path. If a probe
cannot match a test's glob (single-file watches), keep a bounded retry around the
first mutation instead. Use the existing poll/retry helpers in `src/utils/`
rather than a hand-rolled loop.
