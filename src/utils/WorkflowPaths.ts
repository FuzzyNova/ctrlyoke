import {
  childPathKey,
  childRunRelativeDir,
  formatChildRunSegment,
  parseChildRunSegment,
} from "./ChildRunAddress";
import type {
  ChildRunPath,
  ChildRunPathEntry,
  ChildRunSelector,
  ChildRunAddress,
  ChildRunLaunchTarget,
  RunAddress,
  SubWorkflowParentLink,
} from "../types/SubWorkflowTypes";
import {
  CHILD_RUN_LAYOUT,
  FINAL_STEP_PHASES,
  STEP_KEY_FORMAT,
} from "../types/DashboardConstants";
import { isSafeSegment } from "./SafePathSegment";
import { resolveChildSegmentStep } from "./ChildRunSelector";
import { childAddressOf } from "./ChildRunIdentity";
import * as fs from "fs";
import * as crypto from "crypto";
import * as path from "path";
import { PATH_CONSTANTS } from "./ConfigurationUtils";
import { isPathWithinDirectory } from "./PathSecurity";
import { pathsEqual } from "./PathCasing";
import { getFrozenRunHistoryLocation } from "./RunHistoryStoragePolicy";
import {
  projectStateRoot,
  userProjectDirForProjectStateRoot,
} from "./ProjectStatePaths";
import { TIMELINE_STORAGE_FILES } from "../types/WorkflowTimelineTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkflowRunAddress,
} from "../types/CtrlYokeTypes";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { hasErrnoCode } from "./ErrorUtils";

/**
 * Canonical, VS Code-free authority for the run-storage `.runs/<workflowKey>/...` layout.
 *
 * This is the *only* module allowed to construct a `.runs` path from raw parts, mint or
 * validate a `WorkflowKey`/`RunRef`, or decide whether a path is safely contained within
 * the runs root. Everything else — `WorkingFileManager`, `TimelineRecorder`,
 * `WorkflowLineageRepository`, `WorkflowLockManager`, `mcp-server.ts`, the CLI — goes
 * through here rather than joining path segments itself.
 *
 * Deliberately has no `vscode` or other extension-only dependency: `mcp-server.ts` (plain
 * Node/CJS) imports this module directly, mirroring the existing `FileLockUtils.ts` convention.
 */

export const WORKING_FILE_NAME = "workflow.ctrlyoke.json";
const DESCRIPTOR_FILE_NAME = "workflow.json";
export const RUNNER_LOCK_FILE_NAME = "runner.json";
/** A joined child run's execution state (`ChildRunState`), beside its manifest. */
export const CHILD_RUN_STATE_FILE_NAME = "run.json";
const STOP_REQUEST_FILE_PREFIX = "stop-request-";
const DRAFT_DIR_NAME = "draft";
const CREATING_PREFIX = ".creating-";
const CHILD_STAGING_PREFIX = ".staging-";
const DEFINITION_ANCHORS_DIR_NAME = ".definition-anchors";
const DEFINITION_BASELINE_FILE_NAME = "baseline.json";

const RUN_REF_PREFIX = "run-";
/** Matches `run-<ISO timestamp with `:`/`.` replaced by `-`>`, e.g. `run-2026-07-20T10-30-00-000Z`. */
const RUN_REF_PATTERN = /^run-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;
const WORKFLOW_KEY_TIMESTAMP_SUFFIX =
  /-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z?$/;

class WorkflowPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowPathError";
  }
}

/** Throws `WorkflowPathError` unless `value` is a syntactically valid `WorkflowKey`. */
export function assertValidWorkflowKey(
  value: string
): asserts value is WorkflowKey {
  if (!isSafeSegment(value)) {
    throw new WorkflowPathError(`Invalid workflowKey: "${value}"`);
  }
}

/** Throws `WorkflowPathError` unless `value` is a syntactically valid `RunRef`. */
export function assertValidRunRef(value: string): asserts value is RunRef {
  if (!isSafeSegment(value) || !RUN_REF_PATTERN.test(value)) {
    throw new WorkflowPathError(`Invalid runRef: "${value}"`);
  }
}

function isValidRunRef(value: string): value is RunRef {
  try {
    assertValidRunRef(value);
    return true;
  } catch {
    return false;
  }
}

function isValidWorkflowKey(value: string): value is WorkflowKey {
  try {
    assertValidWorkflowKey(value);
    return true;
  } catch {
    return false;
  }
}

/** `run-<UTC-ms-timestamp>` — the sortable grammar the whole layout relies on for "newest". */
export function formatRunRef(timestampMs: number): RunRef {
  const timestamp = new Date(timestampMs).toISOString().replace(/[:.]/g, "-");
  const runRef = `${RUN_REF_PREFIX}${timestamp}`;
  assertValidRunRef(runRef);
  return runRef;
}

/** Returns the timestamp encoded in a `RunRef`, or `undefined` if it doesn't parse. */
export function parseRunRefTimestamp(runRef: string): number | undefined {
  const match = runRef.match(RUN_REF_PATTERN);
  if (!match) {
    return undefined;
  }
  const restored = match[1].replace(
    /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3}Z)$/,
    "$1$2:$3:$4.$5"
  );
  const timestampMs = new Date(restored).getTime();
  return Number.isNaN(timestampMs) ? undefined : timestampMs;
}

function sanitizeNameForKey(nameHint: string): string {
  const fileName = path.basename(nameHint);
  const base = fileName.replace(/\.ctrlyoke\.(?:json|ya?ml)$/i, "");
  const nameWithoutExtension =
    base === fileName ? path.basename(fileName, path.extname(fileName)) : base;
  const sanitized = nameWithoutExtension
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized || "workflow";
}

/**
 * A lineage key minus its timestamp suffix: the slug the key was minted from,
 * and the display name of last resort when a lineage has no descriptor name.
 */
export function workflowNameFromKey(workflowKey: string): string {
  return workflowKey.replace(WORKFLOW_KEY_TIMESTAMP_SUFFIX, "");
}

// ---- Root/lineage/run path construction ----

/** Resolve the `.runs` root for the project identified by `stateRoot`. */
export function runsRoot(stateRoot: string): string {
  return path.join(
    projectStateRoot(stateRoot, getFrozenRunHistoryLocation()),
    PATH_CONSTANTS.RUNS_DIR
  );
}

/** Resolve `.runs` beneath an already-selected project state root. */
export function runsRootForProjectState(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), PATH_CONSTANTS.RUNS_DIR);
}

// ---- Recently deleted (`.trash`, a sibling of `.runs`) ----

const TRASH_ENTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
const PENDING_TRASH_ENTRY_SUFFIX = ".pending";

/** Resolve the Recently deleted root beside `.runs` for `stateRoot`'s project. */
export function trashRoot(stateRoot: string): string {
  return path.join(
    projectStateRoot(stateRoot, getFrozenRunHistoryLocation()),
    PATH_CONSTANTS.TRASH_DIR
  );
}

export function isValidTrashEntryId(entryId: string): boolean {
  return TRASH_ENTRY_ID_PATTERN.test(entryId);
}

function trashEntryPath(stateRoot: string, name: string): string {
  const root = trashRoot(stateRoot);
  const dir = path.join(root, name);
  if (!isPathWithinDirectory(path.resolve(dir), path.resolve(root))) {
    throw new WorkflowPathError(`Path escapes .trash root: "${dir}"`);
  }
  return dir;
}

/** A committed Recently deleted entry directory. */
export function trashEntryDir(stateRoot: string, entryId: string): string {
  if (!isValidTrashEntryId(entryId)) {
    throw new WorkflowPathError(`Invalid trash entry id: "${entryId}"`);
  }
  return trashEntryPath(stateRoot, entryId);
}

/** The staging directory an entry is assembled in before it is committed. */
export function pendingTrashEntryDir(
  stateRoot: string,
  entryId: string
): string {
  if (!isValidTrashEntryId(entryId)) {
    throw new WorkflowPathError(`Invalid trash entry id: "${entryId}"`);
  }
  return trashEntryPath(stateRoot, `${entryId}${PENDING_TRASH_ENTRY_SUFFIX}`);
}

/** The entry id of a `.trash` child, and whether it is still pending; undefined otherwise. */
export function parseTrashEntryDirName(
  name: string
): { entryId: string; pending: boolean } | undefined {
  const pending = name.endsWith(PENDING_TRASH_ENTRY_SUFFIX);
  const entryId = pending
    ? name.slice(0, -PENDING_TRASH_ENTRY_SUFFIX.length)
    : name;
  return isValidTrashEntryId(entryId) ? { entryId, pending } : undefined;
}

export function lineageDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): string {
  assertValidWorkflowKey(workflowKey);
  const dir = path.join(runsRoot(workspaceRoot), workflowKey);
  assertContained(workspaceRoot, dir);
  return dir;
}

export function descriptorPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): string {
  return path.join(
    lineageDir(workspaceRoot, workflowKey),
    DESCRIPTOR_FILE_NAME
  );
}

export function runnerLockPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): string {
  return path.join(
    lineageDir(workspaceRoot, workflowKey),
    RUNNER_LOCK_FILE_NAME
  );
}

/** Resolve a runner lock when the caller already has the selected state root. */
export function runnerLockPathForProjectState(
  projectStateRootPath: string,
  workflowKey: WorkflowKey
): string {
  assertValidWorkflowKey(workflowKey);
  const lineagePath = path.join(
    runsRootForProjectState(projectStateRootPath),
    workflowKey
  );
  assertContained(
    projectStateRootPath,
    lineagePath,
    runsRootForProjectState(projectStateRootPath)
  );
  return path.join(lineagePath, RUNNER_LOCK_FILE_NAME);
}

/** Resolve the owner-token-scoped stop request sentinel for a live run. */
export function stopRequestPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  ownerToken: string
): string {
  if (!/^[A-Za-z0-9_-]+$/.test(ownerToken)) {
    throw new WorkflowPathError("Invalid runner owner token");
  }
  return path.join(
    lineageDir(workspaceRoot, workflowKey),
    `${STOP_REQUEST_FILE_PREFIX}${ownerToken}.json`
  );
}

export function draftDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): string {
  return path.join(lineageDir(workspaceRoot, workflowKey), DRAFT_DIR_NAME);
}

export function draftFilePath(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): string {
  return path.join(draftDir(workspaceRoot, workflowKey), WORKING_FILE_NAME);
}

export function runDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  assertValidRunRef(runRef);
  const dir = path.join(lineageDir(workspaceRoot, workflowKey), runRef);
  assertContained(workspaceRoot, dir);
  return dir;
}

export function runFilePath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  return path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    WORKING_FILE_NAME
  );
}

/** Recovery directory owned by a promoted run while a same-run rewind is edited. */
export function pendingRewindDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  const dir = path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    "pending-rewind"
  );
  assertContained(workspaceRoot, dir);
  return dir;
}

/** Full pre-rewind recovery snapshot; never use this as an execution definition. */
export function pendingRewindBaseFilePath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  const filePath = path.join(
    pendingRewindDir(workspaceRoot, workflowKey, runRef),
    "base.ctrlyoke.json"
  );
  assertContained(workspaceRoot, filePath);
  return filePath;
}

export function manifestPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  return path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    TIMELINE_STORAGE_FILES.MANIFEST
  );
}

export function eventsPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  return path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    TIMELINE_STORAGE_FILES.EVENTS
  );
}

/** Resolves a run's `events.jsonl` sibling from its `manifest.json` path. */
export function eventsPathFromManifestPath(manifestPath: string): string {
  return path.join(path.dirname(manifestPath), TIMELINE_STORAGE_FILES.EVENTS);
}

/** The run's `live-usage.json`, written while an attempt runs. */
export function liveUsagePath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  return path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    TIMELINE_STORAGE_FILES.LIVE_USAGE
  );
}

/** A root run's `bookmarks.json`. */
export function bookmarksPath(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): string {
  return path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    TIMELINE_STORAGE_FILES.BOOKMARKS
  );
}

/** Hidden staging directory for a run being created, promoted via atomic rename. */
export function stagingRunDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  stagingId: string
): string {
  if (
    !stagingId ||
    stagingId.includes("/") ||
    stagingId.includes("\\") ||
    stagingId.includes("..")
  ) {
    throw new WorkflowPathError(`Invalid staging id: "${stagingId}"`);
  }
  const dir = path.join(
    lineageDir(workspaceRoot, workflowKey),
    `${CREATING_PREFIX}${stagingId}`
  );
  assertContained(workspaceRoot, dir);
  return dir;
}

function assertContained(
  workspaceRoot: string,
  candidate: string,
  selectedRunsRoot?: string
): void {
  const root = path.resolve(selectedRunsRoot ?? runsRoot(workspaceRoot));
  const resolved = path.resolve(candidate);
  if (!isPathWithinDirectory(resolved, root)) {
    throw new WorkflowPathError(
      `Path escapes .runs root: "${candidate}" (root "${root}")`
    );
  }
}

// ---- Directory-entry classification (for scans) ----

/** True for direct children of the run-storage `.runs/` root that are real lineage directories. */
export function isLineageDirEntry(entry: fs.Dirent): boolean {
  return (
    entry.isDirectory() &&
    isSafeSegment(entry.name) &&
    !entry.name.startsWith(".")
  );
}

/** True for direct children of a lineage dir that are promoted run directories. */
export function isRunDirEntry(entry: fs.Dirent): boolean {
  return (
    entry.isDirectory() &&
    entry.name !== DRAFT_DIR_NAME &&
    isValidRunRef(entry.name)
  );
}

/** Whether a lineage child directory is the mutable draft working-file directory. */
export function isDraftDirEntry(entry: fs.Dirent): boolean {
  return entry.isDirectory() && entry.name === DRAFT_DIR_NAME;
}

/** True for direct children of a lineage dir that are stale/interrupted staging leftovers. */
export function isStagingDirEntry(entry: fs.Dirent): boolean {
  return entry.isDirectory() && entry.name.startsWith(CREATING_PREFIX);
}

// ---- Parsing ----

export interface ParsedRunFilePath {
  workflowKey: WorkflowKey;
  runRef: RunRef;
}

/**
 * Parses a run-storage `.runs/<workflowKey>/<runRef>/workflow.ctrlyoke.json` path back into its address.
 * Returns `undefined` for anything that isn't exactly that shape (draft files, other
 * artifacts, and paths outside the runs root all return `undefined` — use
 * `parseRunArtifactPath` for the more permissive form).
 */
export function parseRunFilePath(
  workspaceRoot: string,
  filePath: string
): ParsedRunFilePath | undefined {
  const parsed = parseRunArtifactPath(workspaceRoot, filePath);
  if (!parsed || path.basename(filePath) !== WORKING_FILE_NAME) {
    return undefined;
  }
  return { workflowKey: parsed.workflowKey, runRef: parsed.runRef };
}

export interface ParsedRunArtifactPath {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  fileName: string;
}

/** Parses any file directly inside a promoted run directory (manifest, events, definition, ...). */
export function parseRunArtifactPath(
  workspaceRoot: string,
  filePath: string
): ParsedRunArtifactPath | undefined {
  const root = path.resolve(runsRoot(workspaceRoot));
  const resolved = path.resolve(filePath);
  if (!isPathWithinDirectory(resolved, root)) {
    return undefined;
  }
  const relative = path.relative(root, resolved);
  const segments = relative.split(path.sep);
  if (segments.length !== 3) {
    return undefined;
  }
  const [workflowKeySegment, runRefSegment, fileName] = segments;
  if (
    !isValidWorkflowKey(workflowKeySegment) ||
    !isValidRunRef(runRefSegment)
  ) {
    return undefined;
  }
  return {
    workflowKey: workflowKeySegment,
    runRef: runRefSegment,
    fileName,
  };
}

export interface ParsedWorkingFileAddress {
  workflowKey: WorkflowKey;
  /** Undefined means this is the lineage's draft, not a promoted run. */
  runRef?: RunRef;
}

/**
 * Reconstructs `{workflowKey, runRef?}` from a `workflow.ctrlyoke.json` path by its
 * directory shape alone (`.../<workflowKey>/draft/workflow.ctrlyoke.json` or
 * `.../<workflowKey>/<runRef>/workflow.ctrlyoke.json`) — no `workspaceRoot` or containment
 * check required, since this is meant for reconstructing identity from a path ctrlyoke
 * itself already persisted (e.g. into `QueueState.workingFilePath`), not for validating
 * untrusted input. Use `parseRunFilePath`/`parseRunArtifactPath` when a `workspaceRoot`
 * is available and containment matters.
 */
export function parseWorkingFileAddressFromPath(
  filePath: string
): ParsedWorkingFileAddress | undefined {
  if (path.basename(filePath) !== WORKING_FILE_NAME) {
    return undefined;
  }
  const parentDir = path.basename(path.dirname(filePath));
  const grandparentDir = path.basename(path.dirname(path.dirname(filePath)));
  if (!isValidWorkflowKey(grandparentDir)) {
    return undefined;
  }
  if (parentDir === DRAFT_DIR_NAME) {
    return { workflowKey: grandparentDir };
  }
  if (isValidRunRef(parentDir)) {
    return { workflowKey: grandparentDir, runRef: parentDir };
  }
  return undefined;
}

/**
 * The run (or draft) directory containing a working file. Every working-file
 * path is built as `path.join(runDir|draftDir, WORKING_FILE_NAME)`, so the
 * parent is the directory by construction — this exists so callers do not
 * encode that layout fact themselves.
 */
export function runDirectoryForWorkingFile(workingFilePath: string): string {
  return path.dirname(path.resolve(workingFilePath));
}

/**
 * Stable, filesystem-safe identity for temporary artifacts owned by a working file.
 * Run and draft files share the same basename, so include their lineage/run address.
 * Nonstandard working-file paths use a short hash of their normalized absolute path.
 */
export function runArtifactStem(workingFilePath: string): string {
  const address = parseWorkingFileAddressFromPath(workingFilePath);
  if (address) {
    return `${address.workflowKey}-${address.runRef ?? DRAFT_DIR_NAME}`;
  }

  const normalizedPath = path.normalize(path.resolve(workingFilePath));
  return crypto
    .createHash("sha256")
    .update(normalizedPath)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Where the definition anchor for a run/draft working file lives:
 * `<user project dir>/.definition-anchors/<workflowKey>/<runRef|draft>.json`.
 *
 * Always under the user state home, in both storage modes. In workspace mode
 * the working file sits inside every harness's writable workspace, so its
 * anchor must not. Returns `undefined` for a path that is not a run-storage
 * working file (nonstandard test paths, staging directories).
 */
export function definitionAnchorPath(
  workingFilePath: string
): string | undefined {
  return definitionAnchorLayout(workingFilePath)?.anchorPath;
}

/**
 * The anchor of a working file together with the run storage it belongs to
 * and that storage's baseline marker
 * (`<user project dir>/.definition-anchors/baseline.json`), which records that
 * every run present when anchoring began was anchored.
 */
export function definitionAnchorLayout(workingFilePath: string):
  | {
      anchorPath: string;
      baselinePath: string;
      runsRoot: string;
      /**
       * The run storage is itself under the user state home (user storage
       * mode), beside its anchors: anything able to write a run there could
       * write its anchor too.
       */
      runsInUserStateHome: boolean;
    }
  | undefined {
  const address = parseWorkingFileAddressFromPath(workingFilePath);
  if (!address) {
    return childDefinitionAnchorLayout(workingFilePath);
  }
  const runsRootDir = path.dirname(
    path.dirname(path.dirname(path.resolve(workingFilePath)))
  );
  if (path.basename(runsRootDir) !== PATH_CONSTANTS.RUNS_DIR) {
    return undefined;
  }
  const projectStateDir = path.dirname(runsRootDir);
  const projectDir = userProjectDirForProjectStateRoot(projectStateDir);
  if (!projectDir) {
    return undefined;
  }
  const anchorsRoot = path.join(projectDir, DEFINITION_ANCHORS_DIR_NAME);
  return {
    anchorPath: path.join(
      anchorsRoot,
      address.workflowKey,
      `${address.runRef ?? DRAFT_DIR_NAME}.json`
    ),
    baselinePath: path.join(anchorsRoot, DEFINITION_BASELINE_FILE_NAME),
    runsRoot: runsRootDir,
    runsInUserStateHome: pathsEqual(projectStateDir, projectDir),
  };
}

// ---- WorkflowKey allocation ----

/**
 * Exclusively creates a new lineage directory and returns its `WorkflowKey`. Sanitizes
 * `nameHint` into a slug, appends a creation timestamp, and retries with an advancing
 * suffix on collision — mirrors the pre-refactor working-file naming grammar, but the
 * directory create is now the exclusivity primitive instead of a bare path string.
 */
export async function allocateWorkflowKey(
  workspaceRoot: string,
  nameHint: string,
  now: () => number = Date.now
): Promise<WorkflowKey> {
  const slug = sanitizeNameForKey(nameHint);
  const root = runsRoot(workspaceRoot);
  await fs.promises.mkdir(root, { recursive: true });

  const maxAttempts = 25;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const timestamp = new Date(now() + attempt)
      .toISOString()
      .replace(/[:.]/g, "-")
      .replace(/Z$/, "");
    const candidate = `${slug}-${timestamp}`;
    assertValidWorkflowKey(candidate);
    const dir = path.join(root, candidate);
    try {
      await fs.promises.mkdir(dir);
      return candidate;
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.EEXIST)) {
        throw error;
      }
      // Collision — retry with an advanced timestamp.
    }
  }
  throw new WorkflowPathError(
    `Failed to allocate a unique workflowKey for "${nameHint}" after ${maxAttempts} attempts`
  );
}

// Child-run APIs are opt-in: the original parsers remain strictly top-level.
export function childRunsDir(runDirPath: string): string {
  return path.join(runDirPath, CHILD_RUN_LAYOUT.CHILDREN_DIR);
}

export function childRunDir(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  childPath: ChildRunPath
): string {
  const dir = path.join(
    runDir(workspaceRoot, workflowKey, runRef),
    childRunRelativeDir(childPath)
  );
  assertContained(workspaceRoot, dir);
  return dir;
}

export function childManifestPath(
  root: string,
  key: WorkflowKey,
  ref: RunRef,
  childPath: ChildRunPath
): string {
  return path.join(
    childRunDir(root, key, ref, childPath),
    TIMELINE_STORAGE_FILES.MANIFEST
  );
}
export function childEventsPath(
  root: string,
  key: WorkflowKey,
  ref: RunRef,
  childPath: ChildRunPath
): string {
  return path.join(
    childRunDir(root, key, ref, childPath),
    TIMELINE_STORAGE_FILES.EVENTS
  );
}
export function childLiveUsagePath(
  root: string,
  key: WorkflowKey,
  ref: RunRef,
  childPath: ChildRunPath
): string {
  return path.join(
    childRunDir(root, key, ref, childPath),
    TIMELINE_STORAGE_FILES.LIVE_USAGE
  );
}
/** A child run's `bookmarks.json`. */
export function childBookmarksPath(
  root: string,
  key: WorkflowKey,
  ref: RunRef,
  childPath: ChildRunPath
): string {
  return path.join(
    childRunDir(root, key, ref, childPath),
    TIMELINE_STORAGE_FILES.BOOKMARKS
  );
}

function parseChildParts(parts: string[]): ChildRunPath | undefined {
  if (parts.length % 3 !== 0) return undefined;
  const result: ChildRunPathEntry[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    const [marker, segment, attemptText] = parts.slice(i, i + 3);
    const attempt = Number(attemptText);
    if (
      marker !== CHILD_RUN_LAYOUT.CHILDREN_DIR ||
      !parseChildRunSegment(segment) ||
      !/^[1-9]\d*$/.test(attemptText) ||
      !Number.isSafeInteger(attempt)
    )
      return undefined;
    result.push({ segment, attempt });
  }
  return result;
}

export interface ParsedRunTreeArtifactPath extends ParsedRunArtifactPath {
  childPath?: ChildRunPath;
}
export function parseRunTreeArtifactPath(
  workspaceRoot: string,
  filePath: string
): ParsedRunTreeArtifactPath | undefined {
  const root = path.resolve(runsRoot(workspaceRoot));
  const resolved = path.resolve(filePath);
  if (!isPathWithinDirectory(resolved, root)) return undefined;
  const parts = path.relative(root, resolved).split(path.sep);
  if (parts.length < 3) return undefined;
  const [workflowKey, runRef] = parts;
  const fileName = parts[parts.length - 1];
  const childPath = parseChildParts(parts.slice(2, -1));
  if (
    !isValidWorkflowKey(workflowKey) ||
    !isValidRunRef(runRef) ||
    !isSafeSegment(fileName) ||
    !childPath
  )
    return undefined;
  return {
    workflowKey,
    runRef,
    ...(childPath.length ? { childPath } : {}),
    fileName,
  };
}

export function parseTreeWorkingFileAddressFromPath(
  filePath: string
): (ParsedWorkingFileAddress & { childPath?: ChildRunPath }) | undefined {
  const direct = parseWorkingFileAddressFromPath(filePath);
  if (direct) return direct;
  const fileName = path.basename(filePath);
  // A joined child's `run.json` names its run as its working file does, but
  // only a child has one: `run-<ts>/run.json` is no run's address.
  if (fileName !== WORKING_FILE_NAME && fileName !== CHILD_RUN_STATE_FILE_NAME)
    return undefined;
  let dir = path.dirname(filePath);
  const reversed: string[][] = [];
  while (
    path.basename(path.dirname(path.dirname(dir))) ===
    CHILD_RUN_LAYOUT.CHILDREN_DIR
  ) {
    reversed.unshift([
      CHILD_RUN_LAYOUT.CHILDREN_DIR,
      path.basename(path.dirname(dir)),
      path.basename(dir),
    ]);
    dir = path.dirname(path.dirname(path.dirname(dir)));
  }
  const childPath = parseChildParts(reversed.flat());
  const runRef = path.basename(dir);
  const workflowKey = path.basename(path.dirname(dir));
  if (
    !childPath?.length ||
    !isValidRunRef(runRef) ||
    !isValidWorkflowKey(workflowKey)
  )
    return undefined;
  return { workflowKey, runRef, childPath };
}

/**
 * The lineage folder (`.runs/<workflowKey>`) that holds a draft, run, or child
 * run working file, by the path's shape alone, so it works in both storage
 * modes. Undefined for any other file, including a user's own
 * `…/draft/workflow.ctrlyoke.json` outside a `.runs` folder.
 */
export function lineageDirOfWorkingFile(filePath: string): string | undefined {
  const address = parseTreeWorkingFileAddressFromPath(filePath);
  if (!address) return undefined;
  // `draft` or `run-<ts>`, then three folders for each child level.
  let dir = runDirectoryForWorkingFile(filePath);
  for (let level = 0; level < (address.childPath?.length ?? 0); level++) {
    dir = path.dirname(path.dirname(path.dirname(dir)));
  }
  const lineage = path.dirname(dir);
  return path.basename(path.dirname(lineage)) === PATH_CONSTANTS.RUNS_DIR
    ? lineage
    : undefined;
}

export async function* listChildRunDirs(
  runDirPath: string
): AsyncGenerator<{ path: ChildRunPath; dir: string }> {
  async function* walk(
    parent: string,
    prefix: ChildRunPath
  ): AsyncGenerator<{ path: ChildRunPath; dir: string }> {
    let segments: fs.Dirent[];
    try {
      segments = await fs.promises.readdir(childRunsDir(parent), {
        withFileTypes: true,
      });
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return;
      throw error;
    }
    for (const segment of segments) {
      if (!segment.isDirectory() || !parseChildRunSegment(segment.name))
        continue;
      const segmentDir = path.join(childRunsDir(parent), segment.name);
      let attempts: fs.Dirent[];
      try {
        attempts = await fs.promises.readdir(segmentDir, {
          withFileTypes: true,
        });
      } catch (error) {
        if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) continue;
        throw error;
      }
      for (const attempt of attempts) {
        if (
          !attempt.isDirectory() ||
          !/^[1-9]\d*$/.test(attempt.name) ||
          !Number.isSafeInteger(Number(attempt.name))
        )
          continue;
        const childPath = [
          ...prefix,
          { segment: segment.name, attempt: Number(attempt.name) },
        ];
        const dir = path.join(segmentDir, attempt.name);
        yield { path: childPath, dir };
        yield* walk(dir, childPath);
      }
    }
  }
  yield* walk(runDirPath, []);
}

export function childDefinitionAnchorLayout(
  workingFilePath: string
): ReturnType<typeof definitionAnchorLayout> {
  const address = parseTreeWorkingFileAddressFromPath(workingFilePath);
  if (!address?.childPath) return undefined;
  let runDirPath = path.dirname(path.resolve(workingFilePath));
  for (const _entry of address.childPath)
    runDirPath = path.dirname(path.dirname(path.dirname(runDirPath)));
  const parentLayout = definitionAnchorLayout(
    path.join(runDirPath, WORKING_FILE_NAME)
  );
  if (!parentLayout) return undefined;
  const parentAnchorDir = parentLayout.anchorPath.slice(0, -".json".length);
  return {
    ...parentLayout,
    anchorPath: `${path.join(parentAnchorDir, childRunRelativeDir(address.childPath))}.json`,
  };
}

export function runAddressDir(root: string, address: RunAddress): string {
  return address.child
    ? childRunDir(root, address.workflowKey, address.runRef, address.child)
    : runDir(root, address.workflowKey, address.runRef);
}
/** The writable state of a run: a root working file or a child's runtime. */
export function runStatePath(root: string, address: RunAddress): string {
  return address.child
    ? childRunStatePath(root, address as ChildRunAddress)
    : runFilePath(root, address.workflowKey, address.runRef);
}

/** A child run's `run.json` (its execution state when it is joined). */
export function childRunStatePath(
  root: string,
  address: ChildRunAddress
): string {
  return path.join(runAddressDir(root, address), CHILD_RUN_STATE_FILE_NAME);
}
/** The `run.json` beside a child run's working file, or `undefined` for a root or draft file. */
export function childRunStatePathForWorkingFile(
  workingFilePath: string
): string | undefined {
  const parsed = parseTreeWorkingFileAddressFromPath(workingFilePath);
  return parsed?.runRef && parsed.childPath?.length
    ? path.join(path.dirname(workingFilePath), CHILD_RUN_STATE_FILE_NAME)
    : undefined;
}
/**
 * The top-level run file a child run's working file sits under, by directory
 * shape alone (as `childDefinitionAnchorLayout` does); `undefined` for any
 * path that is not a child run's.
 */
export function rootRunFilePathForChildWorkingFile(
  workingFilePath: string
): string | undefined {
  const parsed = parseTreeWorkingFileAddressFromPath(workingFilePath);
  if (!parsed?.runRef || !parsed.childPath?.length) return undefined;
  let runDirPath = path.dirname(path.resolve(workingFilePath));
  for (const _entry of parsed.childPath)
    runDirPath = path.dirname(path.dirname(path.dirname(runDirPath)));
  return path.join(runDirPath, WORKING_FILE_NAME);
}
export function runAddressManifestPath(
  root: string,
  address: RunAddress
): string {
  return address.child
    ? childManifestPath(
        root,
        address.workflowKey,
        address.runRef,
        address.child
      )
    : manifestPath(root, address.workflowKey, address.runRef);
}
export function runAddressEventsPath(
  root: string,
  address: RunAddress
): string {
  return address.child
    ? childEventsPath(root, address.workflowKey, address.runRef, address.child)
    : eventsPath(root, address.workflowKey, address.runRef);
}
export function runAddressLiveUsagePath(
  root: string,
  address: RunAddress
): string {
  return address.child
    ? childLiveUsagePath(
        root,
        address.workflowKey,
        address.runRef,
        address.child
      )
    : liveUsagePath(root, address.workflowKey, address.runRef);
}
/** The run or child run's `bookmarks.json`. */
export function runAddressBookmarksPath(
  root: string,
  address: RunAddress
): string {
  return path.join(
    runAddressDir(root, address),
    TIMELINE_STORAGE_FILES.BOOKMARKS
  );
}
export function parseRunAddressFromWorkingFile(
  root: string,
  filePath: string
): RunAddress | undefined {
  // Reject traversal even when normalization happens to bring it back inside the tree.
  if (filePath.split(/[\\/]/).includes("..")) return undefined;
  const parsed = parseTreeWorkingFileAddressFromPath(filePath);
  if (!parsed?.runRef) return undefined;
  const address: RunAddress = parsed.childPath?.length
    ? {
        workflowKey: parsed.workflowKey,
        runRef: parsed.runRef,
        child: parsed.childPath as ChildRunAddress["child"],
      }
    : { workflowKey: parsed.workflowKey, runRef: parsed.runRef };
  const expected =
    address.child && path.basename(filePath) === CHILD_RUN_STATE_FILE_NAME
      ? childRunStatePath(root, address as ChildRunAddress)
      : path.join(runAddressDir(root, address), WORKING_FILE_NAME);
  return pathsEqual(path.resolve(filePath), path.resolve(expected))
    ? address
    : undefined;
}
/**
 * The run a `manifest.json` belongs to, containment-checked against `root` the
 * way {@link parseRunAddressFromWorkingFile} is. Lexical: the run's working
 * file need not exist, which a joined child's does not once it stops writing
 * the derived copy.
 */
export function parseRunAddressFromManifestPath(
  root: string,
  manifestFilePath: string
): RunAddress | undefined {
  return parseRunAddressFromWorkingFile(
    root,
    path.join(path.dirname(manifestFilePath), WORKING_FILE_NAME)
  );
}
/**
 * What `CTRLYOKE_WORKING_FILE` names for a run: its working file, or, for a
 * child, its `run.json`, which holds execution state rather than a workflow.
 * A root run and a draft keep naming their working file.
 */
export function agentWorkingFilePath(workingFilePath: string): string {
  const statePath = childRunStatePathForWorkingFile(workingFilePath);
  return statePath ?? workingFilePath;
}
/**
 * The run a `manifest.json` (or any file beside the run's working file) belongs
 * to, by directory shape alone: for reconstructing identity from a path
 * ctrlyoke persisted, not for validating untrusted input. A draft has none.
 */
export function runAddressOfManifestPath(
  manifestFilePath: string
): RunAddress | undefined {
  const parsed = parseTreeWorkingFileAddressFromPath(
    path.join(path.dirname(manifestFilePath), WORKING_FILE_NAME)
  );
  if (!parsed?.runRef) return undefined;
  return parsed.childPath?.length
    ? childAddressOf(
        { workflowKey: parsed.workflowKey, runRef: parsed.runRef },
        parsed.childPath
      )
    : { workflowKey: parsed.workflowKey, runRef: parsed.runRef };
}
export function parentAddressOf(address: ChildRunAddress): RunAddress {
  const child = address.child.slice(0, -1);
  const root: WorkflowRunAddress = {
    workflowKey: address.workflowKey,
    runRef: address.runRef,
  };
  return child.length
    ? { ...root, child: [child[0], ...child.slice(1)] }
    : root;
}
/** The queue link carries the stored segment; resolve it against the parent definition. */
export function parentLinkOf(address: ChildRunAddress): SubWorkflowParentLink {
  const parent = parentAddressOf(address);
  const last = address.child[address.child.length - 1];
  const segment = parseChildRunSegment(last.segment);
  if (!segment) throw new Error("Invalid child run segment");
  const base = {
    workflowKey: parent.workflowKey,
    runRef: parent.runRef,
    ...(parent.child ? { child: parent.child } : {}),
  };
  return segment.pass === undefined
    ? { ...base, phase: FINAL_STEP_PHASES.QUEUE, stepId: segment.segment }
    : {
        ...base,
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: segment.pass - 1,
      };
}

/**
 * Where a parent step publishes its children: the parent run (root or child)
 * and the step's segment. The parent link is the step that launches; its
 * address is the parent's own run.
 */
export function childLaunchTargetOf(
  link: SubWorkflowParentLink,
  steps?: readonly { _runtime?: { stepId?: string } }[]
): ChildRunLaunchTarget {
  const root = { workflowKey: link.workflowKey, runRef: link.runRef };
  const parent: RunAddress = link.child?.length
    ? childAddressOf(root, link.child)
    : root;
  const segment =
    link.phase === FINAL_STEP_PHASES.QUEUE
      ? formatChildRunSegment(link.stepId)
      : formatChildRunSegment(STEP_KEY_FORMAT.FINAL_STEP, link.loopIndex + 1);
  if (steps && link.phase === FINAL_STEP_PHASES.QUEUE)
    resolveChildSegmentStep(steps, segment);
  return { parent, segment };
}

/** The `children/<segment>/` directory a launch target allocates attempts in. */
export function childSegmentDir(
  stateRoot: string,
  target: ChildRunLaunchTarget
): string {
  if (!parseChildRunSegment(target.segment)) {
    throw new WorkflowPathError(
      `Invalid child run segment: "${target.segment}"`
    );
  }
  const dir = path.join(
    childRunsDir(runAddressDir(stateRoot, target.parent)),
    target.segment
  );
  assertContained(stateRoot, dir);
  return dir;
}

/**
 * A child launch's staging directory, `children/<segment>/.staging-<token>/`:
 * the child's draft lives here until its execution starts and the directory
 * is renamed onto its attempt number. Scanners skip it (not a number).
 */
export function childStagingRunDir(
  stateRoot: string,
  target: ChildRunLaunchTarget,
  token: string
): string {
  if (!/^[A-Za-z0-9-]+$/.test(token)) {
    throw new WorkflowPathError(`Invalid staging id: "${token}"`);
  }
  const dir = path.join(
    childSegmentDir(stateRoot, target),
    `${CHILD_STAGING_PREFIX}${token}`
  );
  assertContained(stateRoot, dir);
  return dir;
}

/** Whether a directory is a child launch's staging directory. */
export function isChildStagingRunDir(dirPath: string): boolean {
  return (
    path.basename(dirPath).startsWith(CHILD_STAGING_PREFIX) &&
    path.basename(path.dirname(path.dirname(dirPath))) ===
      CHILD_RUN_LAYOUT.CHILDREN_DIR
  );
}

/**
 * The identity a run's execution lease and managed worktree are recorded
 * under. A top-level run is its own address. A child run has no lineage of
 * its own, so it takes its root's key and a ref derived from the root run and
 * its child path (design note Q4): unique per attempt, and still a valid
 * branch-name component.
 */
export function runExecutionIdentity(address: RunAddress): {
  workflowKey: WorkflowKey;
  runRef: RunRef;
} {
  if (!address.child) {
    return { workflowKey: address.workflowKey, runRef: address.runRef };
  }
  const hash = crypto
    .createHash("sha256")
    .update(childPathKey(address.child))
    .digest("hex")
    .slice(0, 12);
  return {
    workflowKey: address.workflowKey,
    runRef: `${address.runRef}-c${hash}` as RunRef,
  };
}

/** The attempt numbers on disk under `children/<segment>/` of a run directory, ascending. */
export async function listChildAttempts(
  runDirPath: string,
  segment: string
): Promise<number[]> {
  if (!parseChildRunSegment(segment)) return [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(
      path.join(childRunsDir(runDirPath), segment),
      { withFileTypes: true }
    );
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return [];
    throw error;
  }
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        /^[1-9]\d*$/.test(entry.name) &&
        Number.isSafeInteger(Number(entry.name))
    )
    .map((entry) => Number(entry.name))
    .sort((left, right) => left - right);
}

/** Resolve each selector level, preserving an attached run's pinned attempts. */
export async function resolveChildRunSelector(
  stateRoot: string,
  root: RunAddress,
  selector: ChildRunSelector,
  pinnedPrefix: ChildRunPath = []
): Promise<ChildRunAddress | undefined> {
  if (!selector.length || selector.length < pinnedPrefix.length)
    return undefined;
  const entries: ChildRunPathEntry[] = [];
  for (const [index, entry] of selector.entries()) {
    const pinned = pinnedPrefix[index];
    if (pinned) {
      if (
        entry.segment !== pinned.segment ||
        (entry.attempt !== undefined && entry.attempt !== pinned.attempt)
      )
        return undefined;
      entries.push(pinned);
      continue;
    }
    const parent = entries.length ? childAddressOf(root, entries) : root;
    const attempts = await listChildAttempts(
      runAddressDir(stateRoot, parent),
      entry.segment
    );
    const attempt = entry.attempt ?? attempts[attempts.length - 1];
    if (attempt === undefined || !attempts.includes(attempt)) return undefined;
    entries.push({ segment: entry.segment, attempt });
  }
  return childAddressOf(root, entries);
}

/**
 * The run a queue is bound to: a child run's address (Q1: its key and ref
 * stay undefined), else its top-level run; undefined for a draft.
 */
export function queueRunAddress(state: {
  readonly workflowKey?: WorkflowKey;
  readonly runRef?: RunRef;
  readonly childRun?: ChildRunAddress;
}): RunAddress | undefined {
  if (state.childRun) return state.childRun;
  return state.workflowKey && state.runRef
    ? { workflowKey: state.workflowKey, runRef: state.runRef }
    : undefined;
}

// Pure address comparison and construction live in the Node-free
// ChildRunIdentity module so the dashboard shares them; this is the host's
// established path for them.
export {
  childAddressOf,
  isRunAddressWithin,
  isSameRunAddress,
} from "./ChildRunIdentity";
