import * as crypto from "crypto";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type {
  PromptFile,
  RunRef,
  WorkflowKey,
  WorkingFile,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import { redactPreviewText } from "../../types/PreviewRedactor";
import type { OutputBookmarksFile } from "../../types/OutputBookmarkTypes";
import {
  RUN_BUNDLE_FILES,
  RUN_BUNDLE_KIND,
  RUN_BUNDLE_REDACTION_POLICY,
  RUN_BUNDLE_SCHEMA_VERSION,
  RUN_BUNDLE_CONTINUATION_KINDS,
  RUN_BUNDLE_WORKTREE_MODES,
  RUN_IMPORT_SOURCE_KINDS,
  type RunBundleEvent,
  type RunBundleManifest,
  type RunBundleRunManifest,
  type RunBundleContinuation,
  type RunBundleStepProvenance,
} from "../../types/RunBundleTypes";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_STORAGE_FILES,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
  type WorkflowTimelineEventType,
} from "../../types/WorkflowTimelineTypes";
import { renameWithTransientRetry } from "../../utils/AtomicFileUtils";
import {
  createPortablePathRewriter,
  isExternalAbsolutePath,
  mapJsonStrings,
} from "../../utils/RunBundlePaths";
import { RunSecretRedactor } from "../../utils/SecretRedactionService";
import {
  getDeclaredSecretGrants,
  MissingSecretError,
  resolveSecretValues,
  type SecretResolutionContext,
} from "../../utils/SecretResolver";
import {
  isActiveLock,
  readWorkflowLockInspection,
} from "../../utils/WorkflowLockInspector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { buildAuthoredWorkflow } from "../WorkflowStepSanitizer";
import { TimelineRecorder } from "./TimelineRecorder";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { analyzeWorkflowBundle } from "../../utils/WorkflowBundleAnalyzer";
import { writeWorkflowBundle } from "../../utils/WorkflowBundleWriter";
import { getTerminalFailureRetry } from "../../utils/StepStatusDerivation";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  WORKTREE_MODES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import {
  execGit,
  execGitBuffer,
  GIT_PATCH_FORMAT_OPTIONS,
  gitProbeEnv,
  isNotGitRepositoryError,
} from "../../utils/GitUtils";
import { settleInterruptedRun } from "../../utils/InterruptedRunSettlement";
import { assertRunHasWorkToContinue } from "./RunContinuationService";
import { getCliEntryKey } from "./OutputHistoryTimelineAdapter";
import { childRunRelativeDir } from "../../utils/ChildRunAddress";
import {
  formatChildRunSelector,
  parseChildRunSegment,
  positiveInteger,
} from "../../utils/ChildRunSelector";
import { isRecord } from "../../utils/JsonTypeGuards";
import {
  mapOutputBookmarkText,
  OUTPUT_BOOKMARKS_READ_STATUS,
  readOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";
import type {
  ChildRunAddress,
  ChildRunPath,
  ChildRunState,
} from "../../types/SubWorkflowTypes";
import { ChildRunStore } from "./ChildRunStore";
import type { RunBundleChildEntry } from "../../types/RunBundleTypes";
import { RunBundleBookmarkExport } from "./RunBundleBookmarkExport";

/**
 * Exports one settled run as a portable, redacted run bundle
 * (dev/implemented/RUN_EXPORT_PLAN.md §4). vscode-free, so the CLI and the
 * extension share it.
 *
 * Referenced generated attachments and prompt bodies are planned and copied
 * by the same analyzer/writer used by Save As.
 */

/** Events that carry workspace file contents; exported only on request (§9 Q4). */
const SNAPSHOT_EVENT_TYPES: ReadonlySet<WorkflowTimelineEventType> = new Set([
  TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
  TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_UPDATED,
  TIMELINE_EVENT_TYPES.UNDO_APPLIED,
  TIMELINE_EVENT_TYPES.REDO_APPLIED,
  TIMELINE_EVENT_TYPES.UNDO_RECORD_UPDATED,
]);

/** Properties whose string values are file paths, for `externalPaths`. */
const PATH_VALUED_KEYS: ReadonlySet<string> = new Set([
  "path",
  "filePath",
  "file",
  "files",
  "workingDirectory",
  "cwd",
]);

export interface RunBundleExportOptions {
  /** The state root whose run storage holds the run (`WorkflowPaths.runsRoot`). */
  stateRoot: string;
  /** The workspace the run executed in; paths under it become portable. */
  workspaceRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** The bundle directory to create. */
  bundleDir: string;
  exportedByVersion: string;
  /** Keep workspace snapshot, undo and redo events (they carry file contents). */
  includeSnapshots?: boolean;
  /** Keep streaming text deltas instead of collapsing them into sealed output. */
  includeStreamDeltas?: boolean;
  /** Omit the workspace patch while retaining the runtime continuation state. */
  includeChanges?: boolean;
  /** Include output bookmarks for the run and its children (default true). */
  includeBookmarks?: boolean;
  /**
   * Where the run's declared secrets resolve. Their current values are
   * removed from the bundle along with the heuristic matches (§2.1).
   */
  secrets?: SecretResolutionContext;
  /** Paths under it become `~/...`. */
  homeDir?: string;
  /** Replace an existing bundle at `bundleDir`. */
  replace?: boolean;
  now?: () => Date;
}

export interface RunBundleExportResult {
  bundleDir: string;
  manifest: RunBundleManifest;
  eventCount: number;
  warnings: string[];
  continuable: boolean;
  continuation?: RunBundleContinuation;
  changedFiles: string[];
}

export class RunBundleExportError extends Error {}

interface ContinuationInfo {
  executionRoot: string;
  baseCommit: string;
  branch: string;
  worktreeMode: (typeof RUN_BUNDLE_WORKTREE_MODES)[keyof typeof RUN_BUNDLE_WORKTREE_MODES];
}

export interface RunBundleExportPreview {
  continuable: boolean;
  changedFiles: string[];
  hasBookmarks: boolean;
}

function assertExportableRun(workingFile: WorkingFile): void {
  if (workingFile._runtime?.pendingRewind) {
    throw new RunBundleExportError(
      "This run has a pending rewind. Commit or discard the rewind first."
    );
  }
  const state = workingFile._runtime?.executionState;
  if (
    state === EXECUTION_STATES.PAUSING ||
    state === EXECUTION_STATES.CANCELLING
  ) {
    throw new RunBundleExportError(
      `This run is ${state} and has not settled yet. Export it once it settles.`
    );
  }
}

/**
 * Read the run's working file as it would continue natively (§10.8). The
 * caller has already checked that no live lock names this run, so a run still
 * recorded as RUNNING lost its owner mid-step. Continuing it natively settles
 * the in-flight step as cancelled and moves past it (`settleInterruptedRun`,
 * as `PromptQueue` does on load), so the export applies the same settlement
 * to its in-memory copy. The source run file is never written.
 */
async function readExportableWorkingFile(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): Promise<WorkingFile> {
  const workingFile = JSON.parse(
    await fs.promises.readFile(
      WorkflowPaths.runFilePath(stateRoot, workflowKey, runRef),
      "utf8"
    )
  ) as WorkingFile;
  assertExportableRun(workingFile);
  if (workingFile._runtime?.executionState === EXECUTION_STATES.RUNNING) {
    workingFile._runtime.executionState = EXECUTION_STATES.STOPPED;
    settleInterruptedRun(workingFile);
  }
  return workingFile;
}

async function getContinuationInfo(
  workingFile: WorkingFile,
  workspaceRoot: string
): Promise<ContinuationInfo | undefined> {
  const state = workingFile._runtime?.executionState;
  if (
    state !== EXECUTION_STATES.STOPPED &&
    state !== EXECUTION_STATES.PAUSED &&
    state !== EXECUTION_STATES.ERROR
  ) {
    return undefined;
  }
  try {
    assertRunHasWorkToContinue(state, false);
  } catch {
    return undefined;
  }
  const hasPendingWork = getPendingStepCount(workingFile) > 0;
  if (!hasPendingWork) return undefined;

  const worktree = workingFile._runtime?.worktree;
  const executionRoot = worktree?.executionRoot ?? workspaceRoot;
  let baseCommit = worktree?.baseCommit;
  if (!baseCommit) {
    try {
      baseCommit = (
        await execGit(["rev-parse", "--verify", "--quiet", "HEAD"], {
          cwd: executionRoot,
          env: gitProbeEnv(),
        })
      ).stdout.trim();
    } catch (error) {
      const gitError = error as { code?: unknown; stderr?: unknown };
      if (
        isNotGitRepositoryError(error) ||
        (gitError.code === 1 && !String(gitError.stderr ?? "").trim())
      ) {
        return undefined;
      }
      throw error;
    }
    if (!baseCommit) return undefined;
  }
  const branch =
    worktree?.branchName ??
    (
      await execGit(["branch", "--show-current"], { cwd: executionRoot })
    ).stdout.trim();
  return {
    executionRoot,
    baseCommit,
    branch,
    worktreeMode:
      worktree?.mode === WORKTREE_MODES.MANAGED
        ? RUN_BUNDLE_WORKTREE_MODES.MANAGED
        : worktree?.mode === WORKTREE_MODES.NAMED
          ? RUN_BUNDLE_WORKTREE_MODES.NAMED
          : RUN_BUNDLE_WORKTREE_MODES.NONE,
  };
}

/** Cheap dashboard preflight using the same continuation derivation as export. */
export async function getRunBundleExportPreview(
  stateRoot: string,
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): Promise<RunBundleExportPreview> {
  const manifestPath = WorkflowPaths.manifestPath(
    stateRoot,
    workflowKey,
    runRef
  );
  await assertRunSettled({ stateRoot, workflowKey, runRef }, manifestPath);
  const workingFile = await readExportableWorkingFile(
    stateRoot,
    workflowKey,
    runRef
  );
  const hasBookmarks = await runTreeHasBookmarks(stateRoot, workflowKey, runRef);
  const continuation = await getContinuationInfo(workingFile, workspaceRoot);
  if (!continuation)
    return { continuable: false, changedFiles: [], hasBookmarks };
  return {
    continuable: true,
    hasBookmarks,
    changedFiles: await collectWorkspaceChanges(
      continuation.executionRoot,
      continuation.baseCommit
    ).then((changes) => changes.files),
  };
}

async function runTreeHasBookmarks(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): Promise<boolean> {
  const rootDir = WorkflowPaths.runDir(stateRoot, workflowKey, runRef);
  const hasBookmarks = async (dir: string): Promise<boolean> => {
    const result = await readOutputBookmarksFile(
      path.join(dir, TIMELINE_STORAGE_FILES.BOOKMARKS)
    );
    return (
      result.status === OUTPUT_BOOKMARKS_READ_STATUS.OK &&
      result.file.bookmarks.length > 0
    );
  };
  if (await hasBookmarks(rootDir)) return true;

  const walk = async (parentDir: string): Promise<boolean> => {
    let segments: fs.Dirent[];
    try {
      segments = await fs.promises.readdir(
        WorkflowPaths.childRunsDir(parentDir),
        { withFileTypes: true }
      );
    } catch {
      return false;
    }
    for (const segment of segments) {
      if (!segment.isDirectory() || !parseChildRunSegment(segment.name))
        continue;
      const segmentDir = path.join(
        WorkflowPaths.childRunsDir(parentDir),
        segment.name
      );
      let attempts: fs.Dirent[];
      try {
        attempts = await fs.promises.readdir(segmentDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const attempt of attempts) {
        if (
          !attempt.isDirectory() ||
          !/^[1-9]\d*$/.test(attempt.name) ||
          !positiveInteger(Number(attempt.name))
        )
          continue;
        const childDir = path.join(segmentDir, attempt.name);
        if ((await hasBookmarks(childDir)) || (await walk(childDir))) return true;
      }
    }
    return false;
  };
  return walk(rootDir);
}

async function collectWorkspaceChanges(
  executionRoot: string,
  baseCommit: string,
  excludedPaths: string[] = []
): Promise<{ patch: Buffer; files: string[] }> {
  const indexPath = path.join(
    os.tmpdir(),
    `ctrlyoke-export-index-${randomUUID()}`
  );
  const env = { ...process.env, GIT_INDEX_FILE: indexPath };
  try {
    await execGit(["read-tree", baseCommit], { cwd: executionRoot, env });
    const pathspecs = excludedPaths.flatMap((excludedPath) => {
      const relativePath = path.relative(executionRoot, excludedPath);
      if (
        !relativePath ||
        relativePath === ".." ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)
      ) {
        return [];
      }
      return [`:(exclude,literal)${relativePath.replace(/\\/g, "/")}`];
    });
    await execGit(["add", "-A", "--", ".", ...pathspecs], {
      cwd: executionRoot,
      env,
    });
    const [{ stdout: patch }, { stdout: namesText }] = await Promise.all([
      execGitBuffer(
        [
          "diff",
          "--cached",
          "--binary",
          "--full-index",
          ...GIT_PATCH_FORMAT_OPTIONS,
          baseCommit,
        ],
        {
          cwd: executionRoot,
          env,
          maxBuffer: 500 * 1024 * 1024,
        }
      ),
      execGit(["diff", "--cached", "--name-only", "-z", baseCommit], {
        cwd: executionRoot,
        env,
        maxBuffer: 50 * 1024 * 1024,
      }),
    ]);
    return { patch, files: namesText.split("\0").filter(Boolean) };
  } finally {
    await fs.promises.rm(indexPath, { force: true });
  }
}

function getPendingStepCount(workingFile: WorkingFile): number {
  const steps = workingFile.steps ?? [];
  const currentIndex = getContinuationQueueIndex(workingFile);
  return steps.length - currentIndex + (workingFile.finalStep ? 1 : 0);
}

function getNextStep(
  workingFile: WorkingFile
): RunBundleContinuation["nextStep"] {
  const currentIndex = getContinuationQueueIndex(workingFile);
  const runtimeFinalStep = workingFile._runtime?.finalStep;
  if (
    currentIndex >= (workingFile.steps ?? []).length &&
    (runtimeFinalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP ||
      workingFile.finalStep)
  ) {
    return {
      kind: RUN_BUNDLE_CONTINUATION_KINDS.FINAL_STEP,
      pass: Math.max(1, (runtimeFinalStep?.loopCount ?? 0) + 1),
    };
  }
  return {
    kind: RUN_BUNDLE_CONTINUATION_KINDS.QUEUE,
    stepIndex: currentIndex,
  };
}

function getContinuationQueueIndex(workingFile: WorkingFile): number {
  const steps = workingFile.steps ?? [];
  const currentIndex = Math.min(
    workingFile._runtime?.currentIndex ?? 0,
    steps.length
  );
  const retry = getTerminalFailureRetry({
    executionState: workingFile._runtime?.executionState,
    currentIndex,
    steps,
    parallelGroups: workingFile.parallelGroups,
  });
  return retry?.headIndex ?? currentIndex;
}

async function writeChangesPatch(
  options: RunBundleExportOptions,
  executionRoot: string,
  baseCommit: string,
  stagingDir: string,
  transform: BundleTransform
): Promise<{
  patch?: RunBundleContinuation["workspace"]["patch"];
  files: string[];
}> {
  if (options.includeChanges === false) return { files: [] };

  const { patch, files } = await collectWorkspaceChanges(
    executionRoot,
    baseCommit,
    [stagingDir, path.resolve(options.bundleDir)]
  );
  const transformedPatch = redactPatchAddedLines(
    patch,
    transform,
    RUN_BUNDLE_FILES.CHANGES
  );
  await fs.promises.writeFile(
    path.join(stagingDir, RUN_BUNDLE_FILES.CHANGES),
    transformedPatch
  );
  const binary = (
    transformedPatch
      .toString("latin1")
      .match(/^(?:GIT binary patch|Binary files .* differ)$/gm) ?? []
  ).length;
  return {
    patch: {
      file: RUN_BUNDLE_FILES.CHANGES,
      sha256: crypto
        .createHash("sha256")
        .update(transformedPatch)
        .digest("hex"),
      files: files.length,
      binary,
    },
    files,
  };
}

export async function exportRunBundle(
  options: RunBundleExportOptions
): Promise<RunBundleExportResult> {
  const { stateRoot, workflowKey, runRef } = options;
  const manifestPath = WorkflowPaths.manifestPath(
    stateRoot,
    workflowKey,
    runRef
  );
  await assertRunSettled(options, manifestPath);

  const recorder = new TimelineRecorder();
  const runManifest = await recorder.readManifest(manifestPath);
  const workingFile = await readExportableWorkingFile(
    stateRoot,
    workflowKey,
    runRef
  );
  const descriptor = await new WorkflowLineageRepository().readDescriptor(
    stateRoot,
    workflowKey
  );

  const exactSecrets = options.secrets
    ? await resolveRunBundleSecrets(workingFile, options.secrets)
    : [];
  const worktree = workingFile._runtime?.worktree;
  const workspaceRoots = [
    options.workspaceRoot,
    worktree?.executionRoot,
    worktree?.executionCheckoutRoot,
    worktree?.worktreePath,
    worktree?.sourceCheckoutRoot,
    ...(worktree?.namedWorkspaceRoots.map((root) => root.fsPath) ?? []),
  ].filter((root): root is string => !!root);
  const portableWorkspaceRoots = withRealPathSpellings(workspaceRoots);
  const transform = createBundleTransform(
    options,
    exactSecrets,
    portableWorkspaceRoots
  );
  const continuationInfo = await getContinuationInfo(
    workingFile,
    options.workspaceRoot
  );
  const bundleDir = path.resolve(options.bundleDir);
  const stagingDir = path.join(
    path.dirname(bundleDir),
    `.${path.basename(bundleDir)}.staging-${randomUUID()}`
  );
  await fs.promises.mkdir(stagingDir, { recursive: true });
  try {
    const runWarnings: string[] = [];
    const eventCount = await writeRunEvents(
      recorder,
      manifestPath,
      stagingDir,
      transform,
      options,
      WorkflowPaths.bookmarksPath(stateRoot, workflowKey, runRef),
      RUN_BUNDLE_FILES.BOOKMARKS,
      runWarnings
    );
    const { workflowId: _workflowId, runId, ...portableManifest } = runManifest;
    portableManifest.eventCount = eventCount;
    if (workingFile._runtime?.executionState) {
      portableManifest.executionState = workingFile._runtime.executionState;
    }
    await writeJson(
      path.join(stagingDir, RUN_BUNDLE_FILES.MANIFEST),
      transform.apply<RunBundleRunManifest>(
        portableManifest,
        RUN_BUNDLE_FILES.MANIFEST
      )
    );
    const authoredWorkflow = buildAuthoredWorkflow(
      workingFile,
      descriptor.workflowName
    ) as Record<string, unknown>;
    const definitionPath = path.join(stagingDir, RUN_BUNDLE_FILES.DEFINITION);
    const analysis = await analyzeWorkflowBundle(authoredWorkflow, {
      workspaceRoot: options.workspaceRoot,
      trustedRoots: [
        ...new Set([options.workspaceRoot, options.stateRoot, stagingDir]),
      ],
      ...(descriptor.originalFile && path.isAbsolute(descriptor.originalFile)
        ? { sourceDefinitionPath: descriptor.originalFile }
        : {}),
      destinationPath: definitionPath,
      assetsDirectory: path.join(stagingDir, RUN_BUNDLE_FILES.ASSETS_DIR),
      missingGeneratedReferencesAreWarnings: true,
    });
    const writeResult = await writeWorkflowBundle({
      workflowPath: definitionPath,
      serializedWorkflow: `${JSON.stringify(
        transform.apply(analysis.workflow, RUN_BUNDLE_FILES.DEFINITION),
        null,
        2
      )}\n`,
      plan: { ...analysis.plan, blockers: [] },
      stagingDirectory: stagingDir,
      publishManifest: false,
      transformCopy: (content, copy) =>
        redactAssetContent(
          content,
          transform,
          copy.relativePath.replace(/^\.\//, "").replace(/\\/g, "/")
        ),
    });
    let continuation: RunBundleContinuation | undefined;
    let changedFiles: string[] = [];
    if (continuationInfo) {
      await writeJson(
        path.join(stagingDir, RUN_BUNDLE_FILES.RUNTIME),
        transform.apply(workingFile, RUN_BUNDLE_FILES.RUNTIME)
      );
      const patchResult = await writeChangesPatch(
        options,
        continuationInfo.executionRoot,
        continuationInfo.baseCommit,
        stagingDir,
        transform
      );
      changedFiles = patchResult.files;
      continuation = {
        executionState: workingFile._runtime!.executionState,
        nextStep: getNextStep(workingFile),
        pendingStepCount: getPendingStepCount(workingFile),
        worktreeMode: continuationInfo.worktreeMode,
        workspace: {
          baseCommit: continuationInfo.baseCommit,
          branch: continuationInfo.branch,
          ...(patchResult.patch ? { patch: patchResult.patch } : {}),
        },
      };
    }
    const children = await writeChildRuns(
      options,
      stagingDir,
      transform,
      recorder,
      runWarnings
    );
    const warnings = [
      ...analysis.plan.blockers.map((blocker) => blocker.message),
      ...analysis.plan.warnings.map((warning) => warning.message),
      ...writeResult.warnings,
      ...runWarnings,
    ];
    const importedFrom =
      workingFile._runtime?.importedFrom ??
      (descriptor.importedFrom?.kind === RUN_IMPORT_SOURCE_KINDS.RUN_BUNDLE
        ? {
            provenance: descriptor.importedFrom.provenance,
            sourceRoot: descriptor.importedFrom.sourceRoot,
            exportedAt: descriptor.importedFrom.exportedAt,
            exportedByVersion: descriptor.importedFrom.exportedByVersion,
          }
        : undefined);
    const bundleManifest: RunBundleManifest = {
      schemaVersion: RUN_BUNDLE_SCHEMA_VERSION,
      kind: RUN_BUNDLE_KIND,
      exportedAt: (options.now?.() ?? new Date()).toISOString(),
      exportedByVersion: options.exportedByVersion,
      // Only the home rewrite: the reader should see which checkout this was.
      sourceRoot: createPortablePathRewriter({
        homeDirs: options.homeDir
          ? withRealPathSpellings([options.homeDir])
          : undefined,
      })(options.workspaceRoot),
      lineage: transform.apply(
        {
          workflowName: descriptor.workflowName,
          ...(descriptor.originalFile
            ? { originalFile: descriptor.originalFile }
            : {}),
        },
        RUN_BUNDLE_FILES.BUNDLE
      ),
      provenance: {
        workflowKey,
        runRef,
        runId,
        steps: collectStepProvenance(workingFile),
      },
      ...(importedFrom ? { importedFrom } : {}),
      includesSnapshots: options.includeSnapshots === true,
      includesStreamDeltas: options.includeStreamDeltas === true,
      redaction: {
        policy: RUN_BUNDLE_REDACTION_POLICY,
        removedCount: transform.removedCount(),
        byRule: transform.removedByRule(),
        byFile: transform.removedByFile(),
      },
      externalPaths: transform.externalPaths(),
      ...(writeResult.files.length > 0 ? { assets: writeResult.files } : {}),
      ...(continuation ? { continuation } : {}),
      ...(children.length > 0 ? { children } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    await writeJson(
      path.join(stagingDir, RUN_BUNDLE_FILES.BUNDLE),
      bundleManifest
    );
    await publishStagedBundle(stagingDir, bundleDir, options.replace === true);
    return {
      bundleDir,
      manifest: bundleManifest,
      eventCount,
      warnings,
      continuable: continuation !== undefined,
      ...(continuation ? { continuation } : {}),
      changedFiles,
    };
  } catch (error) {
    await fs.promises.rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Writes every child run under the exported run into `children/` (same
 * redaction as the root, nested like the run storage), parents before their
 * children. A child that was live when its owner died is exported settled,
 * exactly as the root is (`readExportableWorkingFile`); `.staging-*`
 * directories are never listed.
 */
async function writeChildRuns(
  options: RunBundleExportOptions,
  stagingDir: string,
  transform: BundleTransform,
  recorder: TimelineRecorder,
  warnings: string[]
): Promise<RunBundleChildEntry[]> {
  const entries: RunBundleChildEntry[] = [];
  const rootDir = WorkflowPaths.runDir(
    options.stateRoot,
    options.workflowKey,
    options.runRef
  );
  const skipped: ChildRunPath[] = [];
  for await (const child of WorkflowPaths.listChildRunDirs(rootDir)) {
    if (
      skipped.some((prefix) =>
        prefix.every(
          (part, index) =>
            child.path[index]?.segment === part.segment &&
            child.path[index]?.attempt === part.attempt
        )
      )
    )
      continue;
    const label = formatChildRunSelector(child.path);
    const manifestFile = path.join(child.dir, TIMELINE_STORAGE_FILES.MANIFEST);
    // A child is its `run.json` (its definition is the root's wrapper). One
    // without readable state is skipped with its descendants and a warning.
    const joinedState = await readChildStateFile(child.dir);
    if (!joinedState) {
      skipped.push(child.path as ChildRunPath);
      warnings.push(
        `Skipped child run ${label} and its descendants: its run.json is missing or unreadable.`
      );
      continue;
    }
    if (!fs.existsSync(manifestFile)) {
      skipped.push(child.path as ChildRunPath);
      warnings.push(
        `Skipped child run ${label} and its descendants: manifest is missing.`
      );
      continue;
    }
    const outDir = path.join(stagingDir, childRunRelativeDir(child.path));
    await fs.promises.mkdir(outDir, { recursive: true });
    const relative = (name: string): string =>
      `${RUN_BUNDLE_FILES.CHILDREN_DIR}/${label}/${name}`;

    // A damaged child (corrupt manifest, missing or unreadable events) is
    // skipped with its subtree, like a missing run file: the importer refuses a
    // child without a readable timeline, and one bad child must not sink the
    // whole export.
    let childManifest: WorkflowRunManifest;
    let eventCount: number;
    const childAddress = WorkflowPaths.childAddressOf(
      { workflowKey: options.workflowKey, runRef: options.runRef },
      child.path
    ) as ChildRunAddress;
    const settled = await settleChildState(
      options.stateRoot,
      childAddress,
      joinedState
    );
    try {
      if (
        !fs.existsSync(
          TimelineRecorder.getEventsPathFromManifestPath(manifestFile)
        )
      ) {
        throw new Error("events.jsonl is missing");
      }
      childManifest = await recorder.readManifest(manifestFile);
      eventCount = await writeRunEvents(
        recorder,
        manifestFile,
        outDir,
        transform,
        options,
        WorkflowPaths.runAddressBookmarksPath(options.stateRoot, childAddress),
        relative(RUN_BUNDLE_FILES.BOOKMARKS),
        warnings
      );
    } catch (error) {
      await fs.promises.rm(outDir, { recursive: true, force: true });
      skipped.push(child.path as ChildRunPath);
      warnings.push(
        `Skipped child run ${label} and its descendants: ${
          error instanceof Error ? error.message : String(error)
        }.`
      );
      continue;
    }
    const {
      workflowId: _workflowId,
      runId: _runId,
      ...portable
    } = childManifest;
    portable.eventCount = eventCount;
    if (settled.state) portable.executionState = settled.state;
    await writeJson(
      path.join(outDir, RUN_BUNDLE_FILES.MANIFEST),
      transform.apply<RunBundleRunManifest>(
        portable,
        relative(RUN_BUNDLE_FILES.MANIFEST)
      )
    );

    await writeJson(
      path.join(outDir, RUN_BUNDLE_FILES.CHILD_STATE),
      transform.apply(
        settled.joinedState,
        relative(RUN_BUNDLE_FILES.CHILD_STATE)
      )
    );
    const liveUsage = await readJsonRecord(
      path.join(child.dir, TIMELINE_STORAGE_FILES.LIVE_USAGE)
    );
    if (liveUsage) {
      await writeJson(
        path.join(outDir, RUN_BUNDLE_FILES.LIVE_USAGE),
        transform.apply(liveUsage, relative(RUN_BUNDLE_FILES.LIVE_USAGE))
      );
    }
    entries.push({ path: child.path as ChildRunPath });
  }
  return entries;
}

async function readJsonRecord(
  filePath: string
): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(
      await fs.promises.readFile(filePath, "utf8")
    );
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function readChildStateFile(
  dir: string
): Promise<ChildRunState | undefined> {
  return (await readJsonRecord(
    path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
  )) as ChildRunState | undefined;
}

/** A joined child's state, exported stopped when it was live with no owner. */
async function settleChildState(
  stateRoot: string,
  address: ChildRunAddress,
  state: ChildRunState
): Promise<{
  joinedState: ChildRunState;
  state?: ExecutionState;
}> {
  const current = state.runtime?.executionState;
  const live = current && ACTIVE_EXECUTION_STATES.has(current);
  return {
    joinedState: live
      ? await ChildRunStore.settledState(stateRoot, address, state)
      : state,
    ...(live ? { state: EXECUTION_STATES.STOPPED } : {}),
  };
}

/** Redact UTF-8 text assets; binary attachment bytes remain byte-for-byte. */
function redactAssetContent(
  content: Buffer,
  transform: BundleTransform,
  fileName: string
): Buffer {
  if (content.includes(0)) return content;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
    return Buffer.from(transform.redactText(text, fileName), "utf8");
  } catch {
    return content;
  }
}

/** A run still being written has no stable `eventCount` (§4 step 1). */
async function assertRunSettled(
  options: Pick<RunBundleExportOptions, "stateRoot" | "workflowKey" | "runRef">,
  manifestPath: string
): Promise<void> {
  if (!fs.existsSync(manifestPath)) {
    throw new RunBundleExportError(
      `Run ${options.runRef} of ${options.workflowKey} has no timeline to export.`
    );
  }
  const lock = await readWorkflowLockInspection(
    options.stateRoot,
    options.workflowKey
  );
  if (isActiveLock(lock) && lock.lock.runRef === options.runRef) {
    throw new RunBundleExportError(
      `Run ${options.runRef} of ${options.workflowKey} is still executing. Export it once it finishes.`
    );
  }
}

interface BundleTransform {
  apply<T>(value: T, fileName: string): T;
  redactText(text: string, fileName: string): string;
  redactOnly(text: string, fileName: string): string;
  removedCount(): number;
  removedByRule(): Record<string, number>;
  removedByFile(): Record<string, number>;
  externalPaths(): string[];
}

/** Path rewrite, then redaction (§4 steps 4-5), over every string in a value. */
function createBundleTransform(
  options: RunBundleExportOptions,
  exactSecrets: readonly string[],
  workspaceRoots: readonly string[]
): BundleTransform {
  const rewrite = createPortablePathRewriter({
    workspaceRoots: withRealPathSpellings(workspaceRoots),
    homeDirs: options.homeDir
      ? withRealPathSpellings([options.homeDir])
      : undefined,
  });
  const byRule: Record<string, number> = {};
  const byFile: Record<string, number> = {};
  const external = new Set<string>();

  let activeFileName: string | undefined;
  const redact = (text: string): string => {
    const redacted = redactPreviewText(text, [], exactSecrets);
    for (const span of redacted.spans) {
      byRule[span.ruleId] = (byRule[span.ruleId] ?? 0) + 1;
      if (activeFileName) {
        byFile[activeFileName] = (byFile[activeFileName] ?? 0) + 1;
      }
    }
    return redacted.text;
  };
  const transformString = (text: string, key: string | undefined): string => {
    const redacted = redact(rewrite(text));
    if (
      key !== undefined &&
      PATH_VALUED_KEYS.has(key) &&
      isExternalAbsolutePath(redacted)
    ) {
      external.add(redacted);
    }
    return redacted;
  };

  return {
    apply: (value, fileName) => {
      activeFileName = fileName;
      try {
        return mapJsonStrings(value, transformString);
      } finally {
        activeFileName = undefined;
      }
    },
    redactText: (text, fileName) => {
      activeFileName = fileName;
      try {
        return redact(rewrite(text));
      } finally {
        activeFileName = undefined;
      }
    },
    redactOnly: (text, fileName) => {
      activeFileName = fileName;
      try {
        return redact(text);
      } finally {
        activeFileName = undefined;
      }
    },
    removedCount: () =>
      Object.values(byRule).reduce((sum, count) => sum + count, 0),
    removedByRule: () => ({ ...byRule }),
    removedByFile: () => ({ ...byFile }),
    externalPaths: () => [...external].sort(),
  };
}

/** Include the filesystem spelling so paths recorded through symlinks match. */
function withRealPathSpellings(roots: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const root of roots) {
    expanded.add(root);
    try {
      expanded.add(fs.realpathSync.native(root));
    } catch {
      // A missing or inaccessible root can still match by its recorded spelling.
    }
  }
  return [...expanded];
}

/** Redact added lines in valid UTF-8 text hunks; preserve all other patch bytes. */
function redactPatchAddedLines(
  patch: Buffer,
  transform: BundleTransform,
  fileName: string
): Buffer {
  const lines: Buffer[] = [];
  for (let offset = 0; offset < patch.length;) {
    const newline = patch.indexOf(0x0a, offset);
    const end = newline < 0 ? patch.length : newline + 1;
    lines.push(patch.subarray(offset, end));
    offset = end;
  }

  const output: Buffer[] = [];
  let hunk: Buffer[] = [];
  const flushHunk = (): void => {
    if (!hunk.length) return;
    const bytes = Buffer.concat(hunk);
    hunk = [];
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      output.push(bytes);
      return;
    }
    const hunkLines = decoded.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    output.push(
      ...hunkLines.map((line) => {
        if (!line.startsWith("+")) return Buffer.from(line, "utf8");
        const ending = line.endsWith("\n") ? "\n" : "";
        const body = ending ? line.slice(0, -1) : line;
        const carriageReturn = body.endsWith("\r") ? "\r" : "";
        const content = carriageReturn ? body.slice(0, -1) : body;
        return Buffer.from(
          `${transform.redactOnly(content, fileName)}${carriageReturn}${ending}`,
          "utf8"
        );
      })
    );
  };

  for (const line of lines) {
    const lineText = line.toString("ascii");
    if (lineText.startsWith("diff --git ")) {
      flushHunk();
      output.push(line);
    } else if (lineText.startsWith("@@")) {
      flushHunk();
      hunk.push(line);
    } else if (hunk.length) {
      hunk.push(line);
    } else {
      output.push(line);
    }
  }
  flushHunk();
  return Buffer.concat(output);
}

async function writeRunEvents(
  recorder: TimelineRecorder,
  manifestPath: string,
  outDir: string,
  transform: BundleTransform,
  options: RunBundleExportOptions,
  bookmarksPath: string,
  bookmarksLabel: string,
  warnings: string[]
): Promise<number> {
  const source =
    options.includeBookmarks === false
      ? undefined
      : await readOutputBookmarksFile(bookmarksPath);
  if (source?.status === OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED) {
    warnings.push(
      `Omitted ${bookmarksLabel} because it is malformed or unreadable.`
    );
  } else if (source?.status === OUTPUT_BOOKMARKS_READ_STATUS.NEWER) {
    warnings.push(
      `Omitted ${bookmarksLabel} because it was written by a newer ctrlyoke.`
    );
  }
  const file: OutputBookmarksFile | undefined =
    source?.status === OUTPUT_BOOKMARKS_READ_STATUS.OK &&
    source.file.bookmarks.length > 0
      ? {
          ...source.file,
          bookmarks: source.file.bookmarks.map((bookmark) => {
            const { name, snippet } = transform.apply(
              { name: bookmark.name, snippet: bookmark.anchor.snippet },
              bookmarksLabel
            );
            return {
              ...bookmark,
              name,
              anchor: { ...bookmark.anchor, snippet },
            };
          }),
        }
      : undefined;
  const bookmarks =
    file && source?.status === OUTPUT_BOOKMARKS_READ_STATUS.OK
      ? new RunBundleBookmarkExport(source.file, file)
      : undefined;
  const includeStreamDeltas = options.includeStreamDeltas === true;
  const collapsed = includeStreamDeltas
    ? new Set<number>()
    : await findSupersededChunkSequences(
        recorder.streamEvents(manifestPath),
        bookmarks
      );
  const eventCount = await writeEvents(
    recorder.streamEvents(manifestPath),
    path.join(outDir, RUN_BUNDLE_FILES.EVENTS),
    transform,
    options.includeSnapshots === true,
    collapsed,
    includeStreamDeltas,
    bookmarks
  );
  if (file) {
    file.bookmarks = file.bookmarks.map((bookmark) =>
      mapOutputBookmarkText(bookmark, (text) => text)
    );
    await writeJson(path.join(outDir, RUN_BUNDLE_FILES.BOOKMARKS), file);
  }
  return eventCount;
}

async function writeEvents(
  events: AsyncIterable<WorkflowTimelineEvent>,
  eventsPath: string,
  transform: BundleTransform,
  includeSnapshots: boolean,
  collapsedDeltas: ReadonlySet<number>,
  includeStreamDeltas: boolean,
  bookmarks: RunBundleBookmarkExport | undefined
): Promise<number> {
  const handle = await fs.promises.open(eventsPath, "w");
  let count = 0;
  let pendingChunk:
    | Extract<
        WorkflowTimelineEvent,
        { eventType: typeof TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED }
      >
    | undefined;
  try {
    const flushChunk = async (): Promise<void> => {
      if (!pendingChunk) return;
      const {
        workflowId: _workflowId,
        runId: _runId,
        ...portable
      } = pendingChunk;
      const bundleEvent = transform.apply(portable, RUN_BUNDLE_FILES.EVENTS);
      bookmarks?.finishChunk(
        bundleEvent.sequence,
        portable.payload.chunk,
        bundleEvent.payload.chunk
      );
      await handle.write(`${JSON.stringify(bundleEvent)}\n`);
      count += 1;
      pendingChunk = undefined;
    };
    for await (const event of events) {
      if (!includeSnapshots && SNAPSHOT_EVENT_TYPES.has(event.eventType)) {
        await flushChunk();
        continue;
      }
      if (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED) {
        if (collapsedDeltas.has(event.sequence)) {
          await flushChunk();
          continue;
        }
        const key = getCliEntryKey(
          event.target,
          event.runIndex ?? 0,
          event.attemptIndex,
          event.phase
        );
        if (
          !includeStreamDeltas &&
          pendingChunk &&
          getCliEntryKey(
            pendingChunk.target,
            pendingChunk.runIndex ?? 0,
            pendingChunk.attemptIndex,
            pendingChunk.phase
          ) === key
        ) {
          bookmarks?.move(event.sequence, pendingChunk.sequence);
          pendingChunk = {
            ...pendingChunk,
            payload: {
              chunk: pendingChunk.payload.chunk + event.payload.chunk,
            },
          };
        } else {
          await flushChunk();
          pendingChunk = event;
        }
        continue;
      }
      await flushChunk();
      const { workflowId: _workflowId, runId: _runId, ...portable } = event;
      const bundleEvent = transform.apply(
        portable as RunBundleEvent,
        RUN_BUNDLE_FILES.EVENTS
      );
      if (
        event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED &&
        bundleEvent.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
      ) {
        bookmarks?.finishResult(
          event.sequence,
          event.payload.cliOutput,
          bundleEvent.payload.cliOutput
        );
      } else if (
        event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED &&
        bundleEvent.eventType ===
          TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED
      ) {
        bookmarks?.finishStructured(
          event.sequence,
          event.payload.events,
          bundleEvent.payload.events
        );
      }
      await handle.write(`${JSON.stringify(bundleEvent)}\n`);
      count += 1;
    }
    await flushChunk();
    await handle.sync();
  } finally {
    await handle.close();
  }
  return count;
}

/**
 * Find chunks in streaming intervals that a later sealed aggregate replaces.
 * Only stores sequence numbers, so both passes remain bounded by event count
 * metadata rather than event payload size.
 */
async function findSupersededChunkSequences(
  events: AsyncIterable<WorkflowTimelineEvent>,
  bookmarks: RunBundleBookmarkExport | undefined
): Promise<Set<number>> {
  const openChunks = new Map<string, number[]>();
  const superseded = new Set<number>();
  for await (const event of events) {
    if (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED) {
      const key = getCliEntryKey(
        event.target,
        event.runIndex ?? 0,
        event.attemptIndex,
        event.phase
      );
      if (event.payload.cliOutput.isStreaming) {
        if (!openChunks.has(key)) openChunks.set(key, []);
      } else {
        for (const sequence of openChunks.get(key) ?? []) {
          superseded.add(sequence);
          bookmarks?.move(sequence, event.sequence);
        }
        openChunks.delete(key);
      }
    } else if (
      event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
    ) {
      const key = getCliEntryKey(
        event.target,
        event.runIndex ?? 0,
        event.attemptIndex,
        event.phase
      );
      openChunks.get(key)?.push(event.sequence);
    }
  }
  return superseded;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  const handle = await fs.promises.open(filePath, "w");
  try {
    await handle.write(`${JSON.stringify(value, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Moves the finished staging directory into place (§4 step 6). */
async function publishStagedBundle(
  stagingDir: string,
  bundleDir: string,
  replace: boolean
): Promise<void> {
  if (!fs.existsSync(bundleDir)) {
    await renameWithTransientRetry(stagingDir, bundleDir);
    return;
  }
  if (!replace) {
    throw new RunBundleExportError(
      `${bundleDir} already exists. Pass --force to replace it.`
    );
  }
  const retired = `${stagingDir}.replaced`;
  await renameWithTransientRetry(bundleDir, retired);
  await renameWithTransientRetry(stagingDir, bundleDir);
  await fs.promises.rm(retired, { recursive: true, force: true });
}

function collectStepProvenance(
  workingFile: WorkingFile
): RunBundleStepProvenance[] {
  return (workingFile.steps ?? []).flatMap((step, stepIndex) => {
    const runtime = (
      step as WorkflowStep & {
        _runtime?: { harness?: string; model?: string; sessionId?: string };
      }
    )._runtime;
    if (!runtime?.harness && !runtime?.sessionId) return [];
    return [
      {
        stepIndex,
        ...(runtime.harness ? { harness: runtime.harness } : {}),
        ...(runtime.model ? { model: runtime.model } : {}),
        ...(runtime.sessionId ? { sessionId: runtime.sessionId } : {}),
      },
    ];
  });
}

/**
 * Re-resolves every secret the run's definition grants, so the export can
 * remove values the harness printed (§2.1). A run's own redactor is gone once
 * it finishes. A grant with no value on this machine is skipped: there is
 * nothing to match.
 */
export async function resolveRunBundleSecrets(
  definition: PromptFile,
  context: SecretResolutionContext
): Promise<string[]> {
  const steps = [
    ...(definition.steps ?? []),
    ...(definition.finalStep ? [definition.finalStep] : []),
  ];
  const names = new Set(
    steps.flatMap((step) => getDeclaredSecretGrants(step, definition))
  );
  const redactor = new RunSecretRedactor();
  for (const name of names) {
    try {
      const resolved = await resolveSecretValues([name], context);
      redactor.addResolvedValues({ [name]: resolved[name].value });
    } catch (error) {
      if (!(error instanceof MissingSecretError)) throw error;
    }
  }
  return [...redactor.getExactSecrets()];
}
