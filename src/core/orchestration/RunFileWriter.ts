import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { collapseLinkedStepsLogged } from "../../types/LinkedStepWrites";
import {
  isNewerSchemaError,
  prepareRunFileForWrite,
} from "../../utils/PersistedSchemaGuard";
import {
  isRunDefinitionChangedError,
  writeAnchoredRunDefinition,
  type AnchoredWriteOptions,
} from "../../utils/RunDefinitionAnchor";
import { runStateWriteOptions } from "../../utils/RunStateWrites";
import { withInlineIdentities } from "../InlineIdentity";
import { invalidateRunSummaryFor } from "./RunSummaryCache";

/**
 * The run and working file write boundary for linked steps
 * (`collapseLinkedSteps`): an unchanged linked step is written as its
 * `{ preset, … }` reference, and any other is written in full, with a log
 * line, so a write never replaces an edit with the preset's text. No
 * `presetLink` marker reaches disk.
 */
export function collapseLinkedStepsForWrite<T extends WorkingFile>(
  workingFile: T,
  filePath: string
): T {
  return collapseLinkedStepsLogged(workingFile, filePath);
}

/**
 * The anchored writer of a run file that a static transaction rebuilt from
 * the file it read under the run-file lock (`RunContinuationService`,
 * `ChildDefinitionTransaction`). Callers hold that lock.
 *
 * These are run working files mid-execution, so they get the same
 * transient-rename budget `WorkingFileManager`'s writes get: a hand-rolled
 * `writeFile` + `rename` pair here had none, and a Windows `EPERM` from a
 * reader holding the destination for a few milliseconds failed the whole run.
 *
 * `invalidateRunSummaryFor` is the write-through hook `RunSummaryCache`
 * requires of every in-process writer of a cached run file. `anchor` is
 * passed to the anchored write; only a writer whose content does not derive
 * from an outside change may set `overwriteChangedDefinition`.
 */
export async function writeRunFileAtomic(
  filePath: string,
  workingFile: WorkingFile,
  anchor: AnchoredWriteOptions = {}
): Promise<void> {
  // No run-storage file is written with an inline body missing its ids
  // (`withInlineIdentities`), so a step or group keeps its name from here on.
  const stamped = prepareRunFileForWrite(
    withInlineIdentities(collapseLinkedStepsForWrite(workingFile, filePath)),
    filePath
  );
  try {
    // Every transaction here builds its content from the file it read, so a
    // definition changed outside ctrlyoke is refused rather than anchored.
    await writeAnchoredRunDefinition(
      filePath,
      stamped,
      () =>
        writeFileAtomic(
          filePath,
          JSON.stringify(stamped, null, 2),
          runStateWriteOptions(filePath, "RunContinuationService")
        ),
      anchor
    );
  } catch (error) {
    if (isRunDefinitionChangedError(error) || isNewerSchemaError(error)) {
      throw error;
    }
    throw new Error(`Failed to write working file: ${getErrorMessage(error)}`);
  } finally {
    invalidateRunSummaryFor(filePath);
  }
}
