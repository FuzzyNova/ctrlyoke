import * as fs from "fs/promises";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import {
  INITIAL_TIMELINE_REVISION,
  NODE_ERROR_CODES,
} from "../../types/DashboardConstants";
import type { ChildRunState } from "../../types/SubWorkflowTypes";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import { withFileLock } from "../../utils/FileLockUtils";
import {
  assertWritableSchema,
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { runDefinitionHashOf } from "../../utils/RunDefinitionAnchor";
import { runStateWriteOptions } from "../../utils/RunStateWrites";
import { childRunStatePathForWorkingFile } from "../../utils/WorkflowPaths";
import { splitChildRun } from "../ChildDefinitionBuilder";

/**
 * A joined child's `run.json` (design §3.1): its execution state, never its
 * definition. Kept apart from `ChildRunStore` so `WorkingFileManager`, which
 * mirrors every write of a joined child's copy into it, can import it.
 */

export async function readJsonIfPresent(filePath: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
    throw error;
  }
  return JSON.parse(raw) as unknown;
}

/**
 * The `run.json` a joined child's derived copy mirrors (until 17b). The
 * timeline revision is the child's own counter (design §5.5), never the copy's
 * `definitionRevision` (that carries the root's): it starts at
 * {@link INITIAL_TIMELINE_REVISION} and moves only when the built definition's
 * hash differs from the one `previous` recorded.
 */
export function childRunStateOf(
  workingFile: WorkingFile,
  previous?: Pick<ChildRunState, "timelineRevision" | "definitionHash">
): ChildRunState {
  // `definitionRevision` and `startedAt` are part of the anchored hash of a
  // run file but not of its definition: the revision is the root's, and moves
  // with every root edit, so hashing it would make each one look like a change.
  const {
    definitionRevision: _revision,
    startedAt: _startedAt,
    ...definition
  } = workingFile;
  void _revision;
  void _startedAt;
  const definitionHash = runDefinitionHashOf(definition as WorkingFile);
  const timelineRevision = !previous
    ? INITIAL_TIMELINE_REVISION
    : previous.definitionHash === definitionHash
      ? previous.timelineRevision
      : previous.timelineRevision + 1;
  return splitChildRun(workingFile, definitionHash, timelineRevision);
}

/**
 * Write a `run.json`: stamps the store version and refuses to replace a file
 * a newer ctrlyoke wrote. Takes the file's own lock unless the caller holds it.
 */
export async function writeChildRunStateFile(
  statePath: string,
  state: ChildRunState,
  options: { skipLock?: boolean } = {}
): Promise<void> {
  const write = async () => {
    const existing = await readJsonIfPresent(statePath);
    if (existing !== undefined)
      assertWritableSchema(
        PERSISTED_STORES.CHILD_RUN_STATE,
        existing,
        statePath
      );
    const stamped: ChildRunState = {
      ...state,
      schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.CHILD_RUN_STATE],
    };
    await writeFileAtomic(
      statePath,
      JSON.stringify(stamped, null, 2),
      runStateWriteOptions(statePath, "ChildRunState")
    );
  };
  if (options.skipLock) await write();
  else await withFileLock(statePath, write);
}

/**
 * Mirror a just-written child copy into the `run.json` beside it. Only a
 * joined child has one (its publish writes the first), so a self-contained
 * child or a root run file is left alone. Callers hold the copy's lock; the
 * `run.json` lock is taken inside it (root file, then copy, then `run.json`).
 */
export async function mirrorChildRunState(
  workingFilePath: string,
  workingFile: WorkingFile
): Promise<void> {
  const statePath = childRunStatePathForWorkingFile(workingFilePath);
  if (!statePath) return;
  const previous = (await readJsonIfPresent(statePath)) as
    ChildRunState | undefined;
  if (previous === undefined) return;
  await writeChildRunStateFile(
    statePath,
    childRunStateOf(workingFile, previous)
  );
}
