import * as fs from "fs/promises";
import * as path from "path";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import {
  INITIAL_TIMELINE_REVISION,
  NODE_ERROR_CODES,
  PROMPT_PROPERTIES,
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
import {
  CHILD_RUN_STATE_FILE_NAME,
  childRunStatePathForWorkingFile,
} from "../../utils/WorkflowPaths";
import { visitInlineDefinitionBoundaries } from "../../utils/InlineWorkflowDefinitionWalker";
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
 * The `run.json` of a joined child from the working-file shape its queue
 * holds. The timeline revision is the child's own counter (design §5.5), never
 * the join's `definitionRevision` (that carries the root's): it starts at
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
  const definitionHash = timelineDefinitionHashOf(definition as WorkingFile);
  const timelineRevision = !previous
    ? INITIAL_TIMELINE_REVISION
    : previous.definitionHash === definitionHash
      ? previous.timelineRevision
      : previous.timelineRevision + 1;
  return splitChildRun(workingFile, definitionHash, timelineRevision);
}

/** Hash only the definition content recorded on this child's timeline (§4.5). */
export function timelineDefinitionHashOf(definition: WorkingFile): string {
  const copy = structuredClone(definition);
  visitInlineDefinitionBoundaries(copy, "", ({ node }) => {
    delete node[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
  });
  return runDefinitionHashOf(copy);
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
 * The `run.json` of a joined child, from any path that addresses its run (its
 * `workflow.ctrlyoke.json` address or `run.json` itself); `undefined` for a
 * root run, a draft, or a self-contained child, which has no `run.json`. A
 * joined child writes no `workflow.ctrlyoke.json` (design §5.3), so this is
 * the file every writer of its state locks and writes.
 */
export async function joinedChildStatePath(
  workingFilePath: string
): Promise<string | undefined> {
  const statePath = childRunStatePathForWorkingFile(workingFilePath);
  if (!statePath) return undefined;
  try {
    await fs.access(statePath);
    return statePath;
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
    throw error;
  }
}

/**
 * A write was aimed at a joined child's `run.json` that is not there. The
 * child's directory outlived its state, so writing would put a self-contained
 * run file where its execution state belongs.
 */
export class ChildRunStateMissingError extends Error {
  constructor(public readonly statePath: string) {
    super(
      `The joined child run's state file is missing, so it cannot be written: ${statePath}`
    );
    this.name = "ChildRunStateMissingError";
  }
}

/**
 * {@link joinedChildStatePath} for a writer: a path that names a child's
 * `run.json` (a joined child's queue is addressed by it) is never a
 * self-contained file, so its absence refuses rather than falling through to
 * the self-contained write.
 */
export async function joinedChildStatePathForWrite(
  workingFilePath: string
): Promise<string | undefined> {
  const statePath = await joinedChildStatePath(workingFilePath);
  if (
    !statePath &&
    path.basename(workingFilePath) === CHILD_RUN_STATE_FILE_NAME
  )
    throw new ChildRunStateMissingError(workingFilePath);
  return statePath;
}

/**
 * The path a run's writers serialize on: a joined child's `run.json`, else
 * the run's working file. The one place that maps a run to its write lock.
 */
export async function runWriteLockPath(
  workingFilePath: string
): Promise<string> {
  return (
    (await joinedChildStatePathForWrite(workingFilePath)) ?? workingFilePath
  );
}

/** `withFileLock` on {@link runWriteLockPath}. */
export async function withRunWriteLock<T>(
  workingFilePath: string,
  action: () => Promise<T>
): Promise<T> {
  return withFileLock(await runWriteLockPath(workingFilePath), action);
}

/**
 * Write a joined child's `run.json` from the working-file shape its queue (or
 * a transaction) holds, moving the child's own timeline revision only when the
 * built definition changed. The caller holds the `run.json` lock
 * ({@link withRunWriteLock}) unless it passes no `skipLock`.
 */
export async function writeJoinedChildState(
  statePath: string,
  workingFile: WorkingFile,
  options: { skipLock?: boolean } = {}
): Promise<void> {
  const write = async () => {
    const previous = (await readJsonIfPresent(statePath)) as
      ChildRunState | undefined;
    await writeChildRunStateFile(
      statePath,
      childRunStateOf(workingFile, previous),
      { skipLock: true }
    );
  };
  if (options.skipLock) await write();
  else await withFileLock(statePath, write);
}
