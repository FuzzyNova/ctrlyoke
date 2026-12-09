# Run files are read without format migrations, then stamped current on write

- **Found:** 2026-12-09 by Claude (bug-hunt final step), from this bug-hunt run's own file
- **Area:** `src/core/orchestration/RunFileReader.ts`, `src/utils/PersistedSchemaGuard.ts`, `src/core/WorkingFileManager.ts`
- **Resolution:** fixed in this commit

## Symptom

This run (`bug-hunt-2026-11-25T14-50-59-499/run-2026-12-09T18-56-09-915Z`) was
seeded with **Re-run** from `run-2026-11-25T15-01-55-880Z`, a workflow
definition at format 1 (`schemaVersion: 1`, condition preset `committed` with no
`usedAs`). The new run's `workflow.ctrlyoke.json` says `schemaVersion: 2`, but
`conditions.committed` still has no `usedAs`, which format 2 requires. The
v1→v2 migration (`migrateWorkflowV1ToV2`, "Infer condition preset uses") never
ran on it.

As a result, attaching that preset fails. MCP `append_step` with
`endCondition: { use: "committed" }` is refused with the garbled message
`endCondition: preset 'committed' is used as undefined; attach it as undefined.`
(`ConditionPresetResolver.ts` `usedAsMismatchMessage`). Every step in the
seeded run that references the preset hits the same resolver. Because the file
now claims format 2, no later read will ever migrate it: the corruption is
permanent.

This affects every run file written by the released 0.2.0, which uses
workflow-definition format 1, once it is re-run, continued or edited by the
current build.

## Steps to Reproduce

1. Make a run whose `workflow.ctrlyoke.json` has top-level `schemaVersion: 1`
   and `conditions: { committed: { script: "git status --porcelain", operator: "isEmpty", maxRetries: 2 } }`
   (no `usedAs`), with a step using `endCondition: { use: committed }`.
2. Re-run it from the dashboard (`WorkingFileManager` "Seeded lineage … into
   new run"), or continue it.
3. Read the new run's file: `schemaVersion: 2`, preset still without `usedAs`.
4. `append_step` with `endCondition: { use: "committed" }` → the error above.

## Root Cause

`.github/instructions/utils.instructions.md` requires persisted readers to call
`migrateToCurrent` before using a document. The parser does
(`PromptFileParser.validateWorkflowBeforeNormalization`, ~943, for both
`WORKFLOW_DEFINITION` and `RUN_FILE`), but the run-file read boundary
`normalizeParsedWorkingFile` (`src/core/orchestration/RunFileReader.ts` ~43)
only checks the version isn't newer (`assertWritableSchema`) and never migrates.
`readWorkingFileFromDisk`, `WorkingFileManager.readTrustedSourceDefinition`
(Re-run's source, ~2209) and the other `normalizeParsedWorkingFile` callers
(`mcp-server.ts`, `WorkflowOrchestrator`, `RunContinuationService`,
`WorkflowVariantService`, `SubWorkflowLauncher`, `ChildRunStore`,
`cli/StepCommands.ts`) all receive the unmigrated shape.

On write, `prepareRunFileForWrite` (`PersistedSchemaGuard.ts` ~215) stamps
`schemaVersion: CURRENT_SCHEMA_VERSIONS[WORKFLOW_DEFINITION]` (and the current
`_runtime.schemaVersion`) onto whatever it's given. So the unmigrated v1 content
is saved labelled v2.

## Suggested Fix

- In `normalizeParsedWorkingFile`, after the newer-version check, run
  `migrateToCurrent(PERSISTED_STORES.WORKFLOW_DEFINITION, …)` and, when
  `_runtime` is present, `migrateToCurrent(PERSISTED_STORES.RUN_FILE, …)`,
  matching `PromptFileParser`. Single-source the pair in one helper that both
  call. Check `verifyRunDefinitionFile` / `RunDefinitionAnchor`: a migrated
  in-memory shape must not register as "changed outside ctrlyoke" against the
  anchored hash of the on-disk v1 file.
- Repair files already damaged: a file stamped format 2 whose presets lack
  `usedAs` must still work. Either have the preset resolver infer `usedAs` the
  way `migrateWorkflowV1ToV2` does when it is missing, or re-run that inference
  in the read path for any preset missing `usedAs` (the migration already never
  overwrites an existing value). Make sure the resolver never prints
  "used as undefined".
- Tests: a v1 run file read through `readWorkingFileFromDisk` comes back with
  `usedAs` inferred; Re-run of a v1 run writes a v2 file with `usedAs`; a
  damaged v2-without-`usedAs` file resolves `endCondition: { use }`. Add a
  fixture if the format-migration fixtures in `src/test/` cover run files.
