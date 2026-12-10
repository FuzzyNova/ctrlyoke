# `ctrlyoke import --continue` tries to continue a bundle it just imported view-only

- **Found:** 2026-12-09 by bug-hunt final step (pass 13)
- **Area:** `src/cli/RunImportCommand.ts`, `src/core/orchestration/RunBundleImporter.ts`
- **Resolution:** fixed in this commit

## Symptom

When a bundle's `continuation.nextStep` disagrees with its runtime state (the
check added in e2c218ed6), the importer correctly imports the run view-only and
the preview reports `continuable: false` with a `continuation-mismatch`
blocker. But `ctrlyoke import --continue` still tries to continue it: the JSON
envelope says `"continued": true` (text mode prints "Continuing imported run."),
`continueRun` is refused with `Error: This run was imported view-only: …`, and
the command exits 2 even though the import itself succeeded.

## Steps to Reproduce

Executed as a scratch test in `src/test/unit/RunBundleImporter.test.ts`:

1. Build a bundle with `makeContinuableBundle()` and set
   `continuation.nextStep = { kind: "queue", stepIndex: 3 }` while the runtime
   resumes at step 2.
2. Call `importRunCommand` with `{ continue: true, changes: "skip", json: true }`
   and a `continueRun` stub that calls `RunContinuationService.validateContinuationTarget`.
3. Observed: `"status":"imported"`, `"changes":null`, `"continued":true`,
   `preview.continuable: false`; `continueRun` called once and rejected with
   the view-only error; exit code 2.

## Root Cause

On the mismatch branch, `RunBundleImporter.importRun` writes the run view-only
and returns from `beforeEvents` before it calls `changesPlacer.place`, so the
result has no `placement`. `RunImportCommand` (`shouldContinue`, around lines
135-143) only consults `placement`: with it undefined,
`placement?.canContinue !== false` and `placement?.applied !== false` are both
true, so continuation is attempted.

## Suggested Fix

Have `importRun` state whether the imported run can continue (for example a
`viewOnlyReason` on the `IMPORTED` result, set on the mismatch branch and on the
placement-refused branch) and gate `shouldContinue` on it rather than on
`placement` being present. When `--continue` is skipped for that reason, add a
warning ("--continue was ignored: <reason>"), report `continued: false`, and
exit 0, the same way history-only bundles are handled. Test in
`src/test/unit/RunImportCommand.test.ts` (mismatched bundle with
`--continue --json`: `continueRun` not called, `continued: false`, warning
present, no exit code set) and assert the new field next to the existing
view-only continuation tests in `src/test/unit/RunBundleImporter.test.ts`.
