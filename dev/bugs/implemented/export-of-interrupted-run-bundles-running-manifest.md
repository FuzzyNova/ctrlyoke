# Exporting an interrupted, non-continuable run writes a bundle that won't import

- **Found:** 2026-12-09 by bug-hunt final step (pass 17)
- **Area:** `src/core/orchestration/RunBundleExporter.ts` (`exportRunBundle`), `src/core/orchestration/RunBundleImporter.ts`
- **Resolution:** fixed in this commit

## Symptom

Exporting a run whose owner died mid-run succeeds, but importing the bundle fails
with "Imported runs must have a settled execution state." whenever the bundle is
not continuable: a crash during the last step or the final step, or any workspace
without git. Runs left by `lock-takeover-leaves-dead-run-manifest-running.md`
(stopped run file, running manifest) hit this too.

## Steps to Reproduce

1. Non-git workspace, orphaned run with root working file and manifest RUNNING,
   step 2 in flight, no lock.
2. Export: returns `continuable: false`; bundle `manifest.json` has
   `executionState: running`.
3. `importRun` throws "Imported runs must have a settled execution state."

(Confirmed with a scratch Mocha test, since deleted.)

## Root Cause

`readExportableWorkingFile` (`RunBundleExporter.ts` ~192-209) settles a RUNNING
working file to STOPPED, and `writeChildRuns` copies the settled state into each
child's portable manifest (`portable.executionState = settled.state`), but the
root's portable manifest (~504-512) keeps the on-disk manifest's `running`. A
continuable bundle hides this because it carries
`continuation.executionState = stopped`; the importer's history-only branch uses
`header.runManifest.executionState` (`RunBundleImporter.ts` ~330), which
`RunMaterializer.materialize` rejects.

## Suggested Fix

In `exportRunBundle`, set the root portable manifest's `executionState` from the
settled working file when the manifest's state is active, matching
`writeChildRuns`. Optionally also settle an active manifest state to STOPPED in
the importer's history-only branch so bundles already exported this way import.

Test: `src/test/unit/RunBundleExporter.test.ts`, next to "a run whose owner died
mid-step exports as continuing natively would", importing the non-continuable
variant.
