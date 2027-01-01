import { Log } from "../../utils/Log";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import type {
  ParallelGroupDefinition,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import { NODE_ERROR_CODES } from "../../types/DashboardConstants";
import type { OutputBookmarksFile } from "../../types/OutputBookmarkTypes";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import {
  mapOutputBookmarkText,
  OUTPUT_BOOKMARKS_READ_STATUS,
  parseOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";
import { getContinuationQueueStart } from "../../utils/StepStatusDerivation";
import {
  RUN_BUNDLE_CONTINUATION_KINDS,
  RUN_BUNDLE_FILES,
  RUN_BUNDLE_KIND,
  RUN_BUNDLE_SCHEMA_VERSION,
  type RunBundleEvent,
  type RunBundleManifest,
  type RunBundleRunManifest,
  type RunBundleContinuation,
  type RunBundleChildEntry,
} from "../../types/RunBundleTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import {
  createWorkspacePathResolver,
  mapJsonStrings,
} from "../../utils/RunBundlePaths";
import { LineTooLongError, streamFileLines } from "../../utils/TextLines";
import { isPathWithinDirectory } from "../../utils/PathSecurity";
import { childRunRelativeDir } from "../../utils/ChildRunAddress";
import {
  childPathKey,
  parseChildRunSegment,
  positiveInteger,
} from "../../utils/ChildRunSelector";
import type {
  ChildRunLaunchContext,
  ChildRunPath,
  ChildRunState,
} from "../../types/SubWorkflowTypes";
import {
  assertWritableSchema,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

/**
 * Reads a run bundle (dev/implemented/RUN_EXPORT_PLAN.md §3) into memory, with its
 * `${workspaceFolder}` paths resolved onto the loading workspace.
 *
 * A bundle is untrusted input (§6): it is validated before anything uses it,
 * its size is capped, and nothing in it chooses a path outside the bundle.
 * The loader never reads `sourceRoot` to locate anything.
 */

/** Small JSON bundle files are materialized and parsed in one allocation. */
const MAX_BUNDLE_FILE_BYTES = 64 * 1024 * 1024;
/** Room for 500 bookmarks, including JSON escaping and formatting. */
const MAX_BOOKMARKS_FILE_BYTES = 1024 * 1024;
/** A single JSONL event is bounded while the events file itself is streamed. */
const MAX_EVENT_LINE_BYTES = 64 * 1024 * 1024;
const MAX_BUNDLE_CHILDREN = 10_000;
const MAX_BUNDLE_EVENTS = 1_000_000;

export interface ReadRunBundleOptions {
  /** Override for tests that need to exercise the per-event limit cheaply. */
  maxEventLineBytes?: number;
  /** Override for tests exercising streaming past the former whole-file cap. */
  maxBundleFileBytes?: number;
  maxTotalBytes?: number;
  maxEventCount?: number;
  maxChildren?: number;
}

export interface RunBundleHeader {
  bundleDir: string;
  manifest: RunBundleManifest;
  runManifest: RunBundleRunManifest;
  definition: Record<string, unknown>;
  runtime?: Record<string, unknown>;
  bookmarks?: OutputBookmarksFile;
  /** Validated child runs, parents before their children. */
  children: RunBundleChildHeader[];
  /** Optional bundle data left out of the import, with reasons. */
  warnings: string[];
  resolve: <T>(value: unknown) => T;
}

/** A child run's validated bundle files (`children/<segment>/<attempt>/`). */
export interface RunBundleChildHeader {
  path: ChildRunPath;
  /** Absolute directory holding the child's bundle files. */
  dir: string;
  runManifest: RunBundleRunManifest;
  /** A joined child's `run.json`, exported as `CHILD_STATE`. */
  state: ChildRunState;
  /** The executing host's last live reading; absent for a settled child. */
  liveUsage?: Record<string, unknown>;
  bookmarks?: OutputBookmarksFile;
}

export interface LoadedRunBundle {
  bundleDir: string;
  manifest: RunBundleManifest;
  runManifest: RunBundleRunManifest;
  /** The authored workflow the run executed (`buildAuthoredWorkflow`). */
  definition: Record<string, unknown>;
  runtime?: Record<string, unknown>;
  events: RunBundleEvent[];
  bookmarks?: OutputBookmarksFile;
}

export class RunBundleFormatError extends Error {}

export async function readRunBundle(
  bundleDir: string,
  workspaceRoot: string,
  options: ReadRunBundleOptions = {}
): Promise<LoadedRunBundle> {
  const header = await readRunBundleHeader(bundleDir, workspaceRoot, options);
  const events: RunBundleEvent[] = [];
  for await (const event of streamRunBundleEvents(header, options))
    events.push(event);
  return {
    bundleDir: header.bundleDir,
    manifest: header.manifest,
    runManifest: header.runManifest,
    definition: header.definition,
    ...(header.runtime ? { runtime: header.runtime } : {}),
    ...(header.bookmarks ? { bookmarks: header.bookmarks } : {}),
    events,
  };
}

/** Validate bundle metadata and assets before an importer allocates any state. */
export async function readRunBundleHeader(
  bundleDir: string,
  workspaceRoot: string,
  options: ReadRunBundleOptions = {}
): Promise<RunBundleHeader> {
  const resolvedDir = path.resolve(bundleDir);
  const maxBundleFileBytes = options.maxBundleFileBytes;
  const manifest = (await readJson(
    resolvedDir,
    RUN_BUNDLE_FILES.BUNDLE,
    maxBundleFileBytes
  )) as Partial<RunBundleManifest> | undefined;
  if (manifest?.kind !== RUN_BUNDLE_KIND) {
    throw new RunBundleFormatError(
      `${resolvedDir} is not a ctrlyoke run bundle.`
    );
  }
  if (
    typeof manifest.schemaVersion !== "number" ||
    !Number.isInteger(manifest.schemaVersion) ||
    manifest.schemaVersion < 1 ||
    manifest.schemaVersion > RUN_BUNDLE_SCHEMA_VERSION
  ) {
    throw new RunBundleFormatError(
      `${resolvedDir} was written by a newer ctrlyoke (bundle schema ${String(manifest.schemaVersion)}).`
    );
  }
  if (typeof manifest.sourceRoot !== "string") {
    throw new RunBundleFormatError("run.json contains an invalid sourceRoot.");
  }

  await validateAssets(resolvedDir, manifest.assets);

  const resolve = createWorkspacePathResolver(workspaceRoot);
  const load = <T>(value: unknown): T => mapJsonStrings(value, resolve) as T;
  const resolveNative = createWorkspacePathResolver(
    workspaceRoot,
    path.sep === "\\" ? "\\" : "/"
  );
  const loadManifest = (raw: unknown): RunBundleRunManifest =>
    withNativeLaunchContextPaths(
      load<RunBundleRunManifest>(raw),
      raw,
      resolveNative
    );
  const rawRunManifest = await readJson(
    resolvedDir,
    RUN_BUNDLE_FILES.MANIFEST,
    maxBundleFileBytes
  );
  assertWritableSchema(
    PERSISTED_STORES.TIMELINE,
    rawRunManifest,
    path.join(resolvedDir, RUN_BUNDLE_FILES.MANIFEST)
  );
  const runManifest = loadManifest(rawRunManifest);
  if (
    !Number.isSafeInteger(runManifest.nextSequence) ||
    runManifest.nextSequence < 1 ||
    !Number.isFinite(runManifest.startedAt)
  ) {
    throw new RunBundleFormatError(
      "manifest.json contains invalid run metadata."
    );
  }
  const rawDefinition = await readJson(
    resolvedDir,
    RUN_BUNDLE_FILES.DEFINITION,
    maxBundleFileBytes
  );
  assertWritableSchema(
    PERSISTED_STORES.WORKFLOW_DEFINITION,
    rawDefinition,
    path.join(resolvedDir, RUN_BUNDLE_FILES.DEFINITION)
  );
  const definition = load<Record<string, unknown>>(rawDefinition);
  const runtime = await readOptionalJson(
    resolvedDir,
    RUN_BUNDLE_FILES.RUNTIME,
    maxBundleFileBytes
  );
  assertWritableSchema(
    PERSISTED_STORES.WORKFLOW_DEFINITION,
    runtime,
    path.join(resolvedDir, RUN_BUNDLE_FILES.RUNTIME)
  );
  assertWritableSchema(
    PERSISTED_STORES.RUN_FILE,
    runtime && (runtime as { _runtime?: unknown })._runtime,
    path.join(resolvedDir, RUN_BUNDLE_FILES.RUNTIME)
  );
  const continuation = manifest.continuation as
    RunBundleContinuation | undefined;
  if (
    continuation !== undefined &&
    (!continuation ||
      typeof continuation !== "object" ||
      !continuation.workspace ||
      typeof continuation.workspace !== "object")
  ) {
    throw new RunBundleFormatError(
      "run.json contains invalid continuation metadata."
    );
  }
  if (continuation?.workspace.patch) {
    if (
      continuation.workspace.patch.file !== RUN_BUNDLE_FILES.CHANGES ||
      typeof continuation.workspace.patch.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(continuation.workspace.patch.sha256)
    ) {
      throw new RunBundleFormatError(
        "run.json contains an invalid patch file."
      );
    }
    const patch = await readText(
      resolvedDir,
      continuation.workspace.patch.file,
      maxBundleFileBytes
    );
    const digest = crypto.createHash("sha256").update(patch).digest("hex");
    if (digest !== continuation.workspace.patch.sha256) {
      throw new RunBundleFormatError(
        `${continuation.workspace.patch.file} failed its SHA-256 check.`
      );
    }
  }
  const { children, warnings } = await readChildHeaders(
    resolvedDir,
    manifest.children,
    load,
    loadManifest,
    maxBundleFileBytes,
    options.maxChildren
  );
  let eventCount = 0;
  const maxEvents = options.maxEventCount ?? MAX_BUNDLE_EVENTS;
  for (const dir of [resolvedDir, ...children.map((child) => child.dir)]) {
    for await (const _event of readEvents(
      dir,
      load,
      options.maxEventLineBytes,
      maxEvents
    )) {
      if (++eventCount > maxEvents)
        throw new RunBundleFormatError(
          `events.jsonl exceeds the ${maxEvents}-event limit.`
        );
    }
  }
  const resolvedManifest = load<RunBundleManifest>(manifest);
  // sourceRoot is provenance, not an input path. Preserve the exporter's value
  // instead of resolving its workspace token onto the importing workspace.
  resolvedManifest.sourceRoot = manifest.sourceRoot;
  // The ancestry chain is also provenance; keep its portable roots intact.
  resolvedManifest.importedFrom = manifest.importedFrom;
  const files = [
    RUN_BUNDLE_FILES.BUNDLE,
    RUN_BUNDLE_FILES.MANIFEST,
    RUN_BUNDLE_FILES.DEFINITION,
  ];
  let totalBytes = 0;
  for (const name of files)
    totalBytes += (await fs.promises.stat(path.join(resolvedDir, name))).size;
  const eventsStat = await safeEventStat(resolvedDir);
  totalBytes +=
    eventsStat.size +
    (runtime === undefined
      ? 0
      : (
          await fs.promises.stat(
            path.join(resolvedDir, RUN_BUNDLE_FILES.RUNTIME)
          )
        ).size) +
    (continuation?.workspace.patch
      ? (
          await fs.promises.stat(
            path.join(resolvedDir, RUN_BUNDLE_FILES.CHANGES)
          )
        ).size
      : 0) +
    (manifest.assets ?? []).reduce((sum, asset) => sum + asset.bytes, 0) +
    (await sumChildBytes(children));
  const maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
  const checkTotalSize = (): void => {
    if (totalBytes > maxTotalBytes)
      throw new RunBundleFormatError(
        "Run bundle exceeds the total size limit."
      );
  };
  checkTotalSize();
  const bookmarkBytesLimit = Math.min(
    maxBundleFileBytes ?? MAX_BUNDLE_FILE_BYTES,
    MAX_BOOKMARKS_FILE_BYTES
  );
  const readBookmarks = async (dir: string, label: string) => {
    const result = await readBundleBookmarks(
      dir,
      label,
      resolve,
      bookmarkBytesLimit,
      warnings
    );
    totalBytes += result.bytes;
    checkTotalSize();
    return result.file;
  };
  const bookmarks = await readBookmarks(resolvedDir, "the root run");
  for (const child of children) {
    const childBookmarks = await readBookmarks(
      child.dir,
      `child run ${childPathKey(child.path)}`
    );
    if (childBookmarks) child.bookmarks = childBookmarks;
  }
  return {
    bundleDir: resolvedDir,
    manifest: resolvedManifest,
    runManifest,
    definition,
    children,
    warnings,
    ...(bookmarks ? { bookmarks } : {}),
    ...(runtime !== undefined
      ? { runtime: load<Record<string, unknown>>(runtime) }
      : {}),
    resolve: <T>(value: unknown): T => mapJsonStrings(value, resolve) as T,
  };
}

async function readBundleBookmarks(
  dir: string,
  label: string,
  resolve: (text: string) => string,
  maxBytes: number,
  warnings: string[]
): Promise<{ bytes: number; file?: OutputBookmarksFile }> {
  const name = RUN_BUNDLE_FILES.BOOKMARKS;
  const filePath = path.join(dir, name);
  let bytes = 0;
  const omitFile = (reason: string, count?: number) => {
    const omitted =
      count === undefined
        ? "all output bookmarks"
        : `${count} of the output bookmarks`;
    const unavailable = count === undefined ? " (count unavailable)" : "";
    warnings.push(
      `Left out ${omitted} for ${label}${unavailable}. ${name} ${reason}.`
    );
    return { bytes };
  };
  try {
    const stat = await fs.promises.lstat(filePath).catch((error: unknown) => {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
    });
    if (!stat) return { bytes };
    if (!stat.isFile() || stat.isSymbolicLink())
      return omitFile("is not a regular file");
    // Only files admitted by the per-file cap count toward the read budget.
    if (stat.size > maxBytes) return omitFile("is too large to load");
    bytes = stat.size;
    const flags =
      fs.constants.O_RDONLY |
      (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0);
    const handle = await fs.promises.open(filePath, flags);
    const chunks: Buffer[] = [];
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== stat.dev ||
        opened.ino !== stat.ino
      )
        return omitFile("changed while being read");
      // Bound the read even if the file grows after lstat.
      for await (const chunk of handle.createReadStream({
        start: 0,
        end: maxBytes,
        autoClose: false,
      }))
        chunks.push(chunk as Buffer);
    } finally {
      await handle.close();
    }
    const content = Buffer.concat(chunks);
    if (content.length > maxBytes) return omitFile("is too large to load");
    bytes = content.length;
    const result = parseOutputBookmarksFile(content.toString("utf8"));
    if (result.status !== OUTPUT_BOOKMARKS_READ_STATUS.OK) {
      const reason =
        result.status === OUTPUT_BOOKMARKS_READ_STATUS.NEWER
          ? "was written by a newer ctrlyoke"
          : "is malformed";
      return omitFile(reason, result.omittedCount);
    }
    if (result.omittedCount > 0)
      warnings.push(
        `Left out ${result.omittedCount} of the output bookmarks for ${label} due to invalid entries or the bookmark limit.`
      );
    result.file.bookmarks = result.file.bookmarks.map((bookmark) =>
      mapOutputBookmarkText(bookmark, resolve)
    );
    return { bytes, file: result.file };
  } catch {
    return omitFile("could not be read");
  }
}

/** Why a bundle whose manifest disagrees with its runtime is view-only. */
export const RUN_BUNDLE_CONTINUATION_MISMATCH_REASON =
  "The bundle's continuation step does not match its runtime state, so it can only be imported view-only.";

/** Where a bundle's continuation would really resume, per its runtime file. */
export interface RunBundleContinuationStart {
  steps: WorkflowStep[];
  /** The queue index continuation enters, after any failed-step rewind. */
  queueStart: number;
  /**
   * The manifest's `continuation.nextStep` names a different place than the
   * runtime resumes from. Preview and import both treat the run as
   * view-only, so a preview can never hide work continuation would run.
   */
  mismatch: boolean;
}

/**
 * Derive where continuing an imported bundle starts. Continuation reads only
 * the runtime file (with the manifest's execution state, as
 * `normalizeImportedRuntime` writes it); `continuation.nextStep` is advisory
 * metadata from the same untrusted bundle and is checked against it.
 */
export function getRunBundleContinuationStart(
  header: Pick<
    RunBundleHeader,
    "manifest" | "runManifest" | "definition" | "runtime"
  >
): RunBundleContinuationStart {
  const runtime = header.runtime as
    | {
        steps?: WorkflowStep[];
        parallelGroups?: ParallelGroupDefinition[];
        _runtime?: { currentIndex?: unknown };
      }
    | undefined;
  const steps = (runtime?.steps ??
    header.definition.steps ??
    []) as WorkflowStep[];
  const runtimeIndex = runtime?._runtime?.currentIndex;
  const continuation = header.manifest.continuation;
  const queueStart = getContinuationQueueStart({
    executionState: continuation?.executionState,
    currentIndex:
      typeof runtimeIndex === "number"
        ? runtimeIndex
        : Array.isArray(runtime?.steps)
          ? runtime.steps.length
          : header.runManifest.stepCount,
    steps,
    parallelGroups: runtime?.parallelGroups,
  });
  const nextStep = continuation?.nextStep;
  const mismatch =
    nextStep?.kind === RUN_BUNDLE_CONTINUATION_KINDS.QUEUE
      ? nextStep.stepIndex !== queueStart
      : nextStep?.kind === RUN_BUNDLE_CONTINUATION_KINDS.FINAL_STEP &&
        queueStart < steps.length;
  return { steps, queueStart, mismatch };
}

/** Stream validated JSONL events, enforcing line and total event caps. */
export async function* streamRunBundleEvents(
  header: RunBundleHeader,
  options: ReadRunBundleOptions = {}
): AsyncGenerator<RunBundleEvent, void, undefined> {
  for await (const event of readEvents(
    header.bundleDir,
    <T>(value: unknown) => header.resolve<T>(value),
    options.maxEventLineBytes,
    options.maxEventCount
  )) {
    yield event;
  }
}

/** Stream one child's validated JSONL events (same caps as the root's). */
export async function* streamRunBundleChildEvents(
  header: RunBundleHeader,
  child: RunBundleChildHeader,
  options: ReadRunBundleOptions = {}
): AsyncGenerator<RunBundleEvent, void, undefined> {
  yield* readEvents(
    child.dir,
    <T>(value: unknown) => header.resolve<T>(value),
    options.maxEventLineBytes,
    options.maxEventCount
  );
}

async function sumChildBytes(
  children: readonly RunBundleChildHeader[]
): Promise<number> {
  let total = 0;
  for (const child of children) {
    for (const name of [
      RUN_BUNDLE_FILES.MANIFEST,
      RUN_BUNDLE_FILES.EVENTS,
      RUN_BUNDLE_FILES.CHILD_STATE,
      ...(child.liveUsage ? [RUN_BUNDLE_FILES.LIVE_USAGE] : []),
    ]) {
      total += (await fs.promises.stat(path.join(child.dir, name))).size;
    }
  }
  return total;
}

/** Launch-context fields that hold one filesystem path each. */
const LAUNCH_CONTEXT_PATH_FIELDS = [
  "sourceDefinitionPath",
  "trustIdentityPath",
  "sourceCheckoutRoot",
  "executionRoot",
  "executionCheckoutRoot",
] as const satisfies readonly (keyof ChildRunLaunchContext)[];

/**
 * Bundle text is restored with forward slashes (see
 * `createWorkspacePathResolver`), but a launch context's paths are compared
 * with natively-built ones (`isPathWithinDirectory`, a direct continue's
 * execution root), so restore those from the raw, still-tokenized values in
 * the platform's own spelling.
 */
function withNativeLaunchContextPaths(
  manifest: RunBundleRunManifest,
  raw: unknown,
  resolveNative: (text: string) => string
): RunBundleRunManifest {
  const rawContext = (raw as { launchContext?: ChildRunLaunchContext } | null)
    ?.launchContext;
  if (!manifest.launchContext || !rawContext) return manifest;
  const native: {
    -readonly [K in (typeof LAUNCH_CONTEXT_PATH_FIELDS)[number]]?: string;
  } & { ancestorPaths?: readonly string[] } = {};
  for (const field of LAUNCH_CONTEXT_PATH_FIELDS) {
    const value: unknown = rawContext[field];
    if (typeof value === "string") native[field] = resolveNative(value);
  }
  if (Array.isArray(rawContext.ancestorPaths)) {
    native.ancestorPaths = rawContext.ancestorPaths.map((entry: unknown) =>
      typeof entry === "string" ? resolveNative(entry) : String(entry)
    );
  }
  const inputs = rawContext.definitionInputs;
  const restoredInputs = manifest.launchContext.definitionInputs;
  return {
    ...manifest,
    launchContext: {
      ...manifest.launchContext,
      ...native,
      ...(inputs && restoredInputs
        ? {
            definitionInputs: {
              ...restoredInputs,
              inherited: mapJsonStrings(inputs.inherited, resolveNative),
              settingsDefaults: mapJsonStrings(
                inputs.settingsDefaults,
                resolveNative
              ),
            },
          }
        : {}),
    },
  };
}

/**
 * Validate the manifest's `children` list and read each child's files. A
 * child's directory comes only from a validated {@link ChildRunPath}, so
 * nothing in the bundle chooses a location outside `children/`.
 */
async function readChildHeaders(
  bundleDir: string,
  entries: unknown,
  load: <T>(value: unknown) => T,
  loadManifest: (raw: unknown) => RunBundleRunManifest,
  maxBytes: number | undefined,
  maxChildren = MAX_BUNDLE_CHILDREN
): Promise<{ children: RunBundleChildHeader[]; warnings: string[] }> {
  if (entries === undefined) return { children: [], warnings: [] };
  if (!Array.isArray(entries)) {
    throw new RunBundleFormatError("run.json children must be an array.");
  }
  if (entries.length > maxChildren)
    throw new RunBundleFormatError(
      `run.json exceeds the ${maxChildren}-child limit.`
    );
  const bundleReal = await fs.promises.realpath(bundleDir);
  const seen = new Set<string>();
  const result: RunBundleChildHeader[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];
  for (const raw of entries as RunBundleChildEntry[]) {
    const childPath = raw?.path;
    if (
      !Array.isArray(childPath) ||
      !childPath.length ||
      childPath.some(
        (entry) =>
          !entry ||
          typeof entry.segment !== "string" ||
          !parseChildRunSegment(entry.segment) ||
          !Number.isSafeInteger(entry.attempt) ||
          !positiveInteger(entry.attempt)
      )
    ) {
      throw new RunBundleFormatError("run.json contains an invalid child run.");
    }
    const key = childPathKey(childPath);
    const parentKey =
      childPath.length > 1 && childPathKey(childPath.slice(0, -1));
    if (seen.has(key) || (parentKey && !seen.has(parentKey))) {
      throw new RunBundleFormatError(
        `run.json lists child run ${key} twice or before its parent.`
      );
    }
    seen.add(key);
    if (
      skipped.some((prefix) => key === prefix || key.startsWith(`${prefix}/`))
    )
      continue;
    const dir = path.join(bundleDir, childRunRelativeDir(childPath));
    let realDir: string;
    try {
      realDir = await fs.promises.realpath(dir);
    } catch {
      throw new RunBundleFormatError(`Child run ${key} has no bundle files.`);
    }
    if (!isPathWithinDirectory(realDir, bundleReal)) {
      throw new RunBundleFormatError(`Child run ${key} escapes the bundle.`);
    }
    const rawManifest = await readJson(
      dir,
      RUN_BUNDLE_FILES.MANIFEST,
      maxBytes
    );
    assertWritableSchema(
      PERSISTED_STORES.TIMELINE,
      rawManifest,
      path.join(dir, RUN_BUNDLE_FILES.MANIFEST)
    );
    const runManifest = loadManifest(rawManifest);
    if (
      !Number.isSafeInteger(runManifest.nextSequence) ||
      runManifest.nextSequence < 1 ||
      !Number.isFinite(runManifest.startedAt)
    ) {
      throw new RunBundleFormatError(
        `Child run ${key} contains invalid run metadata.`
      );
    }
    const rawState = await readOptionalJson(
      dir,
      RUN_BUNDLE_FILES.CHILD_STATE,
      maxBytes
    );
    if (rawState === undefined) {
      skipped.push(key);
      const warning = `Skipped child run ${key} and its descendants: the bundle has no child state for it (it may be truncated or damaged).`;
      warnings.push(warning);
      Log.warn(`${warning} (while reading bundle)`);
      continue;
    }
    {
      assertWritableSchema(
        PERSISTED_STORES.CHILD_RUN_STATE,
        rawState,
        path.join(dir, RUN_BUNDLE_FILES.CHILD_STATE)
      );
      const runtime = (rawState as { runtime?: unknown } | null)?.runtime;
      if (
        !rawState ||
        typeof rawState !== "object" ||
        !runtime ||
        typeof runtime !== "object" ||
        typeof (rawState as { stepRuntime?: unknown }).stepRuntime !== "object"
      ) {
        throw new RunBundleFormatError(
          `Child run ${key} contains invalid child state.`
        );
      }
    }
    await safeEventStat(dir);
    const liveUsage = await readOptionalJson(
      dir,
      RUN_BUNDLE_FILES.LIVE_USAGE,
      maxBytes
    );
    result.push({
      path: childPath,
      dir,
      runManifest,
      state: load<ChildRunState>(rawState),
      ...(liveUsage && typeof liveUsage === "object"
        ? { liveUsage: liveUsage as Record<string, unknown> }
        : {}),
    });
  }
  return { children: result, warnings };
}

async function safeEventStat(bundleDir: string): Promise<fs.Stats> {
  const filePath = path.join(bundleDir, RUN_BUNDLE_FILES.EVENTS);
  try {
    const stat = await fs.promises.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error();
    return stat;
  } catch {
    throw new RunBundleFormatError(
      `${bundleDir} has no ${RUN_BUNDLE_FILES.EVENTS}.`
    );
  }
}

async function validateAssets(
  bundleDir: string,
  assets: RunBundleManifest["assets"]
): Promise<void> {
  if (assets === undefined) return;
  if (!Array.isArray(assets)) {
    throw new RunBundleFormatError("run.json assets must be an array.");
  }
  const bundleRealPath = await fs.promises.realpath(bundleDir);
  for (const asset of assets) {
    if (
      !asset ||
      typeof asset.path !== "string" ||
      !asset.path ||
      path.isAbsolute(asset.path) ||
      path.posix.isAbsolute(asset.path) ||
      asset.path.includes("\\") ||
      typeof asset.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(asset.sha256) ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 0
    ) {
      throw new RunBundleFormatError(
        "run.json contains an invalid asset record."
      );
    }
    const filePath = path.resolve(bundleDir, asset.path);
    if (!isPathWithinDirectory(filePath, bundleDir)) {
      throw new RunBundleFormatError(
        `Bundle asset path "${asset.path}" escapes the bundle directory.`
      );
    }
    let stats: fs.Stats;
    let realPath: string;
    try {
      [stats, realPath] = await Promise.all([
        fs.promises.lstat(filePath),
        fs.promises.realpath(filePath),
      ]);
    } catch {
      throw new RunBundleFormatError(
        `Bundle asset "${asset.path}" is missing or unreadable.`
      );
    }
    if (!stats.isFile() || !isPathWithinDirectory(realPath, bundleRealPath)) {
      throw new RunBundleFormatError(
        `Bundle asset "${asset.path}" is not a regular file inside the bundle.`
      );
    }
    if (stats.size !== asset.bytes) {
      throw new RunBundleFormatError(
        `Bundle asset "${asset.path}" failed its size check.`
      );
    }
    const hash = crypto.createHash("sha256");
    try {
      for await (const chunk of fs.createReadStream(filePath))
        hash.update(chunk);
    } catch {
      throw new RunBundleFormatError(
        `Bundle asset "${asset.path}" is missing or unreadable.`
      );
    }
    if (hash.digest("hex") !== asset.sha256) {
      throw new RunBundleFormatError(
        `Bundle asset "${asset.path}" failed its SHA-256 check.`
      );
    }
  }
}

async function* readEvents(
  bundleDir: string,
  load: <T>(value: unknown) => T,
  maxEventLineBytes = MAX_EVENT_LINE_BYTES,
  maxEventCount = MAX_BUNDLE_EVENTS
): AsyncGenerator<RunBundleEvent, void, undefined> {
  const fileName = RUN_BUNDLE_FILES.EVENTS;
  const filePath = path.join(bundleDir, fileName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch {
    throw new RunBundleFormatError(`${bundleDir} has no ${fileName}.`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new RunBundleFormatError(
      `${fileName} in ${bundleDir} is not a regular file.`
    );
  }

  let lineNumber = 0;
  let eventCount = 0;
  try {
    for await (const line of streamFileLines(filePath, {
      maxLineLength: maxEventLineBytes,
    })) {
      lineNumber++;
      if (Buffer.byteLength(line, "utf8") > maxEventLineBytes) {
        throw new RunBundleFormatError(
          `${fileName} line ${lineNumber} exceeds the ${maxEventLineBytes}-byte limit.`
        );
      }
      if (line.trim().length === 0) continue;
      if (eventCount >= maxEventCount) {
        throw new RunBundleFormatError(
          `events.jsonl exceeds the ${maxEventCount}-event limit.`
        );
      }
      let event: RunBundleEvent;
      try {
        event = load<RunBundleEvent>(JSON.parse(line));
      } catch (error) {
        if (error instanceof RunBundleFormatError) throw error;
        throw new RunBundleFormatError(
          `${fileName} line ${lineNumber} is not valid JSON.`
        );
      }
      if (
        !event ||
        typeof event !== "object" ||
        !Object.values(TIMELINE_EVENT_TYPES).includes(event.eventType)
      ) {
        throw new RunBundleFormatError(
          `${fileName} line ${lineNumber} is not a recognized timeline event.`
        );
      }
      eventCount++;
      yield event;
    }
  } catch (error) {
    if (error instanceof RunBundleFormatError) throw error;
    if (error instanceof LineTooLongError) {
      throw new RunBundleFormatError(
        `${fileName} line ${error.lineNumber} exceeds the ${maxEventLineBytes}-byte limit.`
      );
    }
    throw error;
  }
}

async function readText(
  bundleDir: string,
  fileName: string,
  maxBytes = MAX_BUNDLE_FILE_BYTES
): Promise<string> {
  const filePath = path.join(bundleDir, fileName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch {
    throw new RunBundleFormatError(`${bundleDir} has no ${fileName}.`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new RunBundleFormatError(
      `${fileName} in ${bundleDir} is not a regular file.`
    );
  }
  if (stat.size > maxBytes) {
    throw new RunBundleFormatError(
      `${fileName} in ${bundleDir} is too large to load.`
    );
  }
  return fs.promises.readFile(filePath, "utf8");
}

async function readJson(
  bundleDir: string,
  fileName: string,
  maxBytes?: number
): Promise<unknown> {
  const text = await readText(bundleDir, fileName, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new RunBundleFormatError(
      `${fileName} in ${bundleDir} is not valid JSON.`
    );
  }
}

async function readOptionalJson(
  bundleDir: string,
  fileName: string,
  maxBytes?: number
): Promise<unknown | undefined> {
  try {
    await fs.promises.lstat(path.join(bundleDir, fileName));
  } catch {
    return undefined;
  }
  return readJson(bundleDir, fileName, maxBytes);
}
