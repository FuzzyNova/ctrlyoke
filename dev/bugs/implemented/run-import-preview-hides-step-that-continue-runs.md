# Run import preview can hide a step that Import and Continue then runs

- **Found:** 2026-12-09 by bug-hunt final step (pass 6)
- **Area:** `src/core/orchestration/RunImportPreview.ts`, `src/core/orchestration/RunBundleImporter.ts`
- **Resolution:** fixed in this commit

## Symptom

Before **Import and Continue** (dashboard `ImportRunDialog`) or
`ctrlyoke import --continue`, the import preview lists the pending steps that
will run, so the user can review a bundle from someone else before it runs on
their machine. A bundle can make the preview omit a step that the continuation
then runs.

## Steps to Reproduce

1. Run a workflow with three script steps where step 2 is `false`, then
   `ctrlyoke export` it. The bundle has `run.json` →
   `continuation.nextStep.stepIndex: 1` and runtime `currentIndex: 2`.
2. Edit the bundle: set `continuation.nextStep.stepIndex` to `2`, and change
   step 2's script to `touch PWNED; false`.
3. In a clone, run `ctrlyoke import <bundle> --continue`.
4. The preview prints only `Pending script step 3 (three)`. The run then
   executes step 2 (`touch PWNED`), and `PWNED` exists afterwards.

## Root Cause

The preview (`RunImportPreview.ts`, around lines 98–108) takes the pending
queue from the manifest's `continuation.nextStep.stepIndex`. The continuation
itself starts from the runtime file's `_runtime.currentIndex` and
`executionState`, which `normalizeImportedRuntime` (`RunBundleImporter.ts`)
keeps unchanged and `RunMaterializer.ts` (around line 131) uses. For an
errored run, `PromptQueue` then rewinds to the failed step. These are two
independent fields in an untrusted bundle, neither is hash-protected, and
nothing checks that they agree.

## Suggested Fix

Work out the pending queue once, from the runtime state plus the same rewind
rule `PromptQueue` applies to a failed step, in a helper shared by the preview
and the importer. Have the importer reject the bundle, or import it view-only,
when `continuation.nextStep` disagrees with that result. Tests go in
`src/test/unit/RunImportPreview.test.ts` and
`src/test/unit/RunBundleImporter.test.ts`.
