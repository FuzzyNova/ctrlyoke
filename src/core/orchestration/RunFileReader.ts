import * as fs from "fs/promises";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { STEP_TYPES } from "../../types/DashboardConstants";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { migrateWorkflowAndRunToCurrent } from "../../utils/FormatMigrations";
import {
  assertWritableSchema,
  isNewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { stripLegacyWorkingFileLineageMetadata } from "../../utils/WorkingFileMetadata";
import { stripTimelineDuplicatedWorkingFileOutput } from "../WorkflowStepSanitizer";

/**
 * The plain read of a run or draft `workflow.ctrlyoke.json`, the counterpart
 * of `RunFileWriter`. A leaf module on purpose: `ChildRunStore` reads the
 * root run file through it, and `WorkflowLockManager` and
 * `WorkflowLineageRepository` import `ChildRunStore` statically, which they
 * could not do while it reached them back through `WorkingFileManager`.
 */

/** Read a working file straight off disk, in its in-memory shape. */
export async function readWorkingFileFromDisk(
  workingFilePath: string
): Promise<WorkingFile> {
  try {
    const content = await fs.readFile(workingFilePath, "utf-8");
    return normalizeParsedWorkingFile(
      JSON.parse(content) as WorkingFile,
      workingFilePath
    );
  } catch (error) {
    if (isNewerSchemaError(error)) throw error;
    throw new Error(`Failed to read working file: ${getErrorMessage(error)}`);
  }
}

/**
 * The in-memory shape of a working file parsed from disk. This is the run
 * file read boundary for linked steps: every `{ preset, … }` reference comes
 * back expanded (`expandStepPresetReferences`).
 */
export function normalizeParsedWorkingFile(
  parsed: WorkingFile,
  workingFilePath: string
): WorkingFile {
  assertWritableSchema(
    PERSISTED_STORES.WORKFLOW_DEFINITION,
    parsed,
    `${workingFilePath.split(/[\\/]/).pop()} (JSON)`
  );
  const migrated = migrateWorkflowAndRunToCurrent(parsed) as WorkingFile;
  const workingFile = stripLegacyWorkingFileLineageMetadata(migrated);
  // Older parallel retries could persist a captured prompt session on the
  // queue's current step (a workflow lane wrapper). It is not meaningful on
  // that runtime arm and makes the otherwise valid childRun arm fail schema
  // validation. Drop the legacy stray field at the read boundary.
  for (const step of workingFile.steps ?? []) {
    const runtime = step._runtime as
      (NonNullable<typeof step._runtime> & Record<string, unknown>) | undefined;
    if (step.type === STEP_TYPES.WORKFLOW && runtime?.sessionId !== undefined) {
      const { sessionId: _sessionId, ...cleanRuntime } = runtime;
      step._runtime = cleanRuntime;
    }
  }
  return expandStepPresetReferences(
    stripTimelineDuplicatedWorkingFileOutput(workingFile)
  );
}
