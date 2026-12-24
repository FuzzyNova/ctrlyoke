import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { execFile, spawn, type ChildProcessByStdio } from "child_process";
import { PassThrough, type Readable } from "stream";
import { promisify } from "util";
import { Log } from "../utils/Log";
import {
  CommitMessageGenerator,
  type CommitResult,
} from "../git/CommitMessageGenerator";
import { commitMessageGenerationTracker } from "../git/CommitMessageGenerationTracker";
import type {
  WorkspaceTreePageRequest,
  WorkspaceTreeRangeRequest,
  WorkspaceTreePageResponse,
  WorkspaceFileResponse,
  WorkspaceFileSaveRequest,
  WorkspaceScmStatusResponse,
  WorkspaceScmDiffResponse,
  WorkspacePushResponse,
  WorkspacePullResponse,
  WorkspaceCopyRequest,
  WorkspaceMoveRequest,
  DiffKind,
  WorkspaceCommitLogResponse,
  WorkspaceCommitLogEntry,
  WorkspaceFileHistoryEntry,
  WorkspaceFileHistoryPageResponse,
  WorkspaceFileHistoryDiffResponse,
  WorkspaceGitRefDiffEntry,
  WorkspaceGitRefDiffPageResponse,
  WorkspaceGitRefDiffResponse,
  WorkspaceScmFile,
  WorkspaceRepo,
  WorkspaceReposResponse,
  GitRefLabel,
  WorkspaceSearchRequest,
  WorkspaceSearchResponse,
  WorkspaceSearchContentMatch,
  WorkspaceTreeEntry,
  WorkspaceMediaDiffSides,
} from "../types/HostedWorkspaceViewerTypes";
import {
  WORKSPACE_SEARCH_SCOPES,
  USER_SETTINGS_VIEWER_SENTINEL_PATH,
  GIT_CHANGE_KINDS,
  LINE_ENDINGS,
  PROMISE_SETTLED_STATUSES,
  GIT_REF_LABEL_TYPES,
  workspaceMediaInfoForPath,
  WORKSPACE_MEDIA_GIT_INDEX_REF,
  EXTERNAL_FILE_ACCESS_KINDS,
  type ExternalFileAccessKind,
  type WorkspaceMediaInfo,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import { configService } from "../config/CtrlYokeConfigService";
import {
  WORKSPACE_TREE_DEFAULT_PAGE_SIZE,
  WORKSPACE_TREE_MAX_PAGE_SIZE,
  WORKSPACE_ENTRY_SORT_KEYS,
  WORKSPACE_FILE_HISTORY_DEFAULT_PAGE_SIZE,
  WORKSPACE_FILE_HISTORY_MAX_PAGE_SIZE,
  WORKSPACE_GIT_REF_DIFF_DEFAULT_PAGE_SIZE,
  WORKSPACE_GIT_REF_DIFF_MIN_PAGE_SIZE,
  WORKSPACE_GIT_REF_DIFF_MAX_PAGE_SIZE,
} from "../types/HostedWorkspaceViewerTypes";
import {
  SCM_FILE_KINDS,
  WORKSPACE_ENTRY_KINDS,
} from "../types/DashboardConstants";
import { languageFromPath } from "../utils/WorkspaceFileLanguage";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import type { RunnerHostIdentity } from "../types/CtrlYokeTypes";
import {
  toViewerPath,
  fromViewerPath,
  type ViewerRootContext,
} from "../platform/WorkspaceViewerPath";
import { safeResolveWorkspacePath } from "./lsp/WorkspacePathContainment";
import {
  evaluateExternalFileAccess,
  resolveExternalRealPath,
} from "../utils/ExternalFileAccess";
import { oneTimeFileGrantRegistry } from "../utils/OneTimeFileGrantRegistry";
import { IdleLruSnapshotStore } from "./IdleLruSnapshotStore";
import {
  discoverReposCached,
  findRepoForPath,
  mapRootPrefixesToRepos,
} from "../utils/WorkspaceRepoDiscovery";
import {
  isPathWithinDirectory,
  isPathWithinAnyDirectory,
  realpathOrSelf,
} from "../utils/PathSecurity";
import { runtimeTrustedRootRegistry } from "../utils/RuntimeTrustedRootRegistry";
import { writeFileAtomic } from "../utils/AtomicFileUtils";
import {
  getRecentCommits,
  createFileHistoryCommitWalk,
  type FileHistoryCommitWalk,
  type FileHistoryCommitInfo,
  resolveCommit,
  parseGitPorcelainV1Z,
  getWorkingTreeDiff,
  getStagedDiff,
  getStashDiff,
  getCommitDiff,
  getCommitInfo,
  getBlobBytes,
  GitBlobTooLargeError,
  getChangedFilesWithBinaryStatus,
  type GitChangedFile,
  getIgnoredEntryNames,
  getGitFilesIncludingNestedRepos,
  getGitIgnoredEntries,
  isGitUnavailableError,
  buildWorkingTreeDiffArgs,
  buildStagedDiffArgs,
  buildStashDiffArgs,
  buildCommitDiffArgs,
  getWorkingTreeUntrackedFiles,
  formatUntrackedFilesSection,
  GIT_COMMAND_TIMEOUT_MS,
  describeGitFailure,
  execGit,
  GIT_NO_TIMEOUT,
  getGitMutationTimeoutMs,
  getGitWholeRepoTimeoutMs,
  literalGitPathspec,
  workspaceGitRoot,
} from "../utils/GitUtils";
import {
  DIFF_CHANGE_TYPES,
  DIFF_PAYLOAD_KINDS,
  type DiffChangeType,
} from "../types/DashboardConstants";
import { pathsEqual } from "../utils/PathCasing";
import { streamFileLines } from "../utils/TextLines";
import {
  COMPLETION_ALL_FILES_SKIP_DIRECTORIES,
  homeWorkspacePathFilter,
  iterateSearchFiles,
} from "../utils/WorkspaceSearchFileWalker";
import {
  WorkspaceSearchSession,
  WorkspaceSearchSessionStore,
  type WorkspaceSearchCandidate,
  type WorkspaceSearchParams,
} from "./WorkspaceSearchSession";
import {
  REDACTION_MARKER,
  secretRedactionService,
} from "../utils/SecretRedactionService";
import {
  WorkspaceListingSnapshotCache,
  type WorkspaceEntryMetadata,
} from "./WorkspaceListingSnapshotCache";
import {
  normalizeWorkspaceEntrySort,
  sortWorkspaceEntries,
} from "./WorkspaceEntrySort";
import {
  WorkspaceTreeBadRequestError,
  WorkspaceTreeExpiredError,
} from "./WorkspaceTreeErrors";
import {
  getErrorMessage,
  hasErrnoCode,
  getErrnoCode,
} from "../utils/ErrorUtils";

const execFileAsync = promisify(execFile);

export interface GitRefDiffDownload {
  process: ChildProcessByStdio<null, Readable, Readable>;
  stdout: Readable;
  stderr: Readable;
}
export const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2 MB
export const MAX_MEDIA_FILE_SIZE = 512 * 1024 * 1024;
export const MAX_MEDIA_BLOB_SIZE = 50 * 1024 * 1024;
export const WORKSPACE_VIEWER_PATH_NOT_ALLOWED = "Path not allowed";
const OPENED_ONCE_READ_ONLY_REASON =
  "This file was opened once and is read-only";
const REDACTED_READ_ONLY_REASON =
  "File contains secrets and cannot be edited in the hosted viewer";
const NOT_REGULAR_FILE_REASON = "Not a regular file";
const DIFF_SIDE_TOO_LARGE = Symbol("diff-side-too-large");
const BINARY_CHECK_BYTES = 8192;
const WORKSPACE_TREE_STAT_CONCURRENCY = 8;
/** Scan time one search page request may spend before answering with what it has. */
const SEARCH_MAX_DURATION_MS = 3000;
/** Time a page request keeps counting past its page; see `WorkspaceSearchSession.page`. */
const SEARCH_COUNT_LOOKAHEAD_MS = 250;
/** When a page with some results answers rather than filling up; see `WorkspaceSearchPageBudget`. */
const SEARCH_PARTIAL_PAGE_MS = 500;
/** Results one search session keeps before it stops scanning. */
const SEARCH_MAX_RESULTS = 10_000;
const SEARCH_MAX_CONTENT_MATCHES_PER_FILE = 3;
const SEARCH_SESSION_MAX_COUNT = 4;
const SEARCH_SESSION_IDLE_TTL_MS = 2 * 60 * 1000;
/** Paths handed to the session per batch from an already-listed set (git ls-files). */
const SEARCH_CANDIDATE_CHUNK = 256;
const SEARCH_DEFAULT_LIMIT = 100;
const SEARCH_MAX_LIMIT = 500;
const SEARCH_SNIPPET_MAX_LENGTH = 200;
const VIEWER_SNAPSHOT_TTL_MS = 5 * 60 * 1000;
const VIEWER_SNAPSHOT_MAX_COUNT = 32;
const FILE_HISTORY_MAX_LIVE_WALKS = 8;
const GIT_REF_DIFF_REFS = {
  WORKING_TREE: "~diff",
  STAGED: "~staged",
  STASH_PREFIX: "~stash:",
} as const;

const GIT_REF_DIFF_KINDS = {
  WORKING_TREE: "workingTree",
  STASH: "stash",
} as const;

type GitRefDiffKind =
  | (typeof GIT_REF_DIFF_KINDS)[keyof typeof GIT_REF_DIFF_KINDS]
  | "staged"
  | "commit";

export class RedactionMarkerSaveError extends Error {
  constructor() {
    super("Cannot save content containing the redaction marker");
    this.name = "RedactionMarkerSaveError";
  }
}

interface NonTextDiffSources {
  baseRef: string;
  targetRef?: string;
  targetIsWorkingTree: boolean;
}

interface GitRefDiffResolution {
  kind: GitRefDiffKind;
  sources: NonTextDiffSources;
  changedFilesArgs: readonly string[];
  commitHash?: string;
  stashIndex?: number;
}

interface FileHistorySnapshot {
  historyId: string;
  requestedPath: string;
  gitPath: string;
  repoRoot: string;
  headHash: string;
  pageSize: number;
  lastAccessedAt: number;
  cursors: Map<string, FileHistoryCursor>;
  pageCache: Map<string, WorkspaceFileHistoryPageResponse>;
  walk?: FileHistoryCommitWalk;
}

interface FileHistoryCursor {
  rawOffset: number;
}

interface CommitLogSnapshot {
  historyId: string;
  repoRoot: string;
  branchHint?: string;
  tipHash: string;
  headHash: string | null;
  detached: boolean;
  currentBranch: string | null;
  pageSize: number;
  totalEntries: number | undefined;
  lastAccessedAt: number;
}

interface GitRefDiffSnapshot {
  diffId: string;
  ref: string;
  repoRoot: string;
  pageSize: number;
  sources: NonTextDiffSources;
  changedFiles: readonly GitChangedFile[];
  commitInfo?: WorkspaceGitRefDiffPageResponse["commitInfo"];
  lastAccessedAt: number;
}

/** Run metadata work with a fixed number of concurrent filesystem operations. */
async function mapWithBoundedConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex++;
      if (index >= values.length) return;
      results[index] = await mapper(values[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () => worker())
  );
  return results;
}

/** Forward slashes, as git commands and absolute viewer paths expect. */
function toGitPath(p: string): string {
  return p.split(path.sep).join("/");
}

const EMPTY_SEARCH_RESPONSE: WorkspaceSearchResponse = {
  searchId: "",
  results: [],
  totalCount: 0,
  complete: true,
  capped: false,
};

function* chunked<T>(values: readonly T[], size: number): Generator<T[]> {
  for (let start = 0; start < values.length; start += size) {
    yield values.slice(start, start + size);
  }
}

/** Whether a Git-relative path lies inside one of `directories` (each ending in "/"). */
function hasAncestorIn(
  gitPath: string,
  directories: ReadonlySet<string>
): boolean {
  for (
    let slash = gitPath.indexOf("/");
    slash !== -1;
    slash = gitPath.indexOf("/", slash + 1)
  ) {
    if (directories.has(gitPath.slice(0, slash + 1))) return true;
  }
  return false;
}

function normalizeScmPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Classifies full `git log` decoration ref names (from `%D`) into typed labels
 * used by the commit-history git-graph pills.
 */
function classifyRefNames(refNames: string[]): GitRefLabel[] {
  const labels: GitRefLabel[] = [];
  for (const raw of refNames) {
    let name = raw.trim();
    if (!name) continue;

    // "HEAD -> main" decorates the checked-out branch tip with both HEAD and
    // the branch; surface the branch (HEAD itself is conveyed via isHead).
    if (name.startsWith("HEAD ->")) {
      name = name.slice("HEAD ->".length).trim();
    }

    if (name === "HEAD") {
      labels.push({ name, type: "head" });
    } else if (name.startsWith("tag: refs/tags/")) {
      labels.push({ name: name.slice("tag: refs/tags/".length), type: "tag" });
    } else if (name.startsWith("refs/tags/")) {
      labels.push({ name: name.slice("refs/tags/".length), type: "tag" });
    } else if (/^refs\/remotes\/[^/]+\/HEAD$/.test(name)) {
      // "refs/remotes/<remote>/HEAD" (e.g. origin/HEAD) is a symbolic alias
      // for the remote's default branch, not a real branch — skip it so it doesn't
      // render as a second, redundant remote-branch pill alongside the
      // branch it points to (e.g. origin/main).
      continue;
    } else if (name.startsWith("refs/remotes/")) {
      labels.push({
        name: name.slice("refs/remotes/".length),
        type: GIT_REF_LABEL_TYPES.REMOTE_BRANCH,
      });
    } else if (name.startsWith("refs/heads/")) {
      labels.push({
        name: name.slice("refs/heads/".length),
        type: GIT_REF_LABEL_TYPES.LOCAL_BRANCH,
      });
    } else {
      // Keep bare or otherwise unrecognized decoration names visible as local
      // labels, matching git's non-remote behavior.
      labels.push({ name, type: GIT_REF_LABEL_TYPES.LOCAL_BRANCH });
    }
  }
  return labels;
}

export class WorkspaceFileConflictError extends Error {
  constructor(public readonly modifiedAt?: number) {
    super("File changed on disk");
    this.name = "WorkspaceFileConflictError";
  }
}

/** A save the server will not perform; the route answers 403. */
export class WorkspaceViewerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceViewerRefusedError";
  }
}

export class WorkspaceMediaError extends Error {
  constructor(
    message: string,
    readonly statusCode: number
  ) {
    super(message);
    this.name = "WorkspaceMediaError";
  }
}

export type WorkspaceRawMedia =
  | {
      kind: typeof WORKSPACE_RAW_MEDIA_SOURCE_KINDS.WORKING_TREE;
      absolutePath: string;
      size: number;
      mediaInfo: WorkspaceMediaInfo;
    }
  | {
      kind: typeof WORKSPACE_RAW_MEDIA_SOURCE_KINDS.BLOB;
      bytes: Buffer;
      blobId: string;
      mediaInfo: WorkspaceMediaInfo;
    };

export const WORKSPACE_RAW_MEDIA_SOURCE_KINDS = {
  WORKING_TREE: "working-tree",
  BLOB: "blob",
} as const;

/** Where a path the viewer may show, save, or watch resolved to. */
interface ViewingResolution {
  /** Real path for anything outside the workspace. */
  path: string;
  external: boolean;
  /** Set only for paths that neither the workspace nor user settings own. */
  access?: ExternalFileAccessKind;
}

/** A full SHA-1 or SHA-256 git object id. */
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export class HostedWorkspaceViewerService {
  private readonly commitGenerator: CommitMessageGenerator;
  private readonly listingSnapshotCache = new WorkspaceListingSnapshotCache();
  private readonly searchSessions = new WorkspaceSearchSessionStore(
    SEARCH_SESSION_MAX_COUNT,
    SEARCH_SESSION_IDLE_TTL_MS
  );
  private readonly fileHistorySnapshots =
    new IdleLruSnapshotStore<FileHistorySnapshot>({
      ttlMs: VIEWER_SNAPSHOT_TTL_MS,
      maxCount: VIEWER_SNAPSHOT_MAX_COUNT,
      onEvict: (snapshot) => snapshot.walk?.dispose(),
    });
  private readonly commitLogSnapshots =
    new IdleLruSnapshotStore<CommitLogSnapshot>({
      ttlMs: VIEWER_SNAPSHOT_TTL_MS,
      maxCount: VIEWER_SNAPSHOT_MAX_COUNT,
      refreshOnAccess: (snapshot, now) => ({
        ...snapshot,
        lastAccessedAt: now,
      }),
    });
  private readonly gitRefDiffSnapshots =
    new IdleLruSnapshotStore<GitRefDiffSnapshot>({
      ttlMs: VIEWER_SNAPSHOT_TTL_MS,
      maxCount: VIEWER_SNAPSHOT_MAX_COUNT,
      refreshOnAccess: (snapshot, now) => ({
        ...snapshot,
        lastAccessedAt: now,
      }),
    });

  constructor(
    private readonly workspaceRoot: string,
    private readonly namedRoots: ResolverWorkspaceFolder[] = [],
    runnerHostIdentity?: RunnerHostIdentity,
    /** Read on every request, so removing a folder takes effect at once. */
    private readonly getOpenableExternalRoots: () => readonly string[] = () => []
  ) {
    this.commitGenerator = new CommitMessageGenerator(
      undefined,
      runnerHostIdentity
    );
  }

  resolveWorkspacePath(requestedPath: string): string | undefined {
    const resolution = this.resolveForViewing(requestedPath);
    return resolution.access === EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED
      ? undefined
      : resolution.path;
  }

  /**
   * The path to watch for a viewed file. A FIFO is refused: on macOS, watching
   * one opens it, which blocks the whole process.
   */
  resolveWatchablePath(requestedPath: string): string | undefined {
    const resolved = this.resolveWorkspacePath(requestedPath);
    if (!resolved) return undefined;
    try {
      const stat = fs.statSync(resolved, { throwIfNoEntry: false });
      // A missing file is watched for its creation.
      return !stat || stat.isFile() ? resolved : undefined;
    } catch {
      return undefined;
    }
  }

  async getRawMedia(
    requestedPath: string,
    repoId?: string,
    ref?: string
  ): Promise<WorkspaceRawMedia> {
    if (
      ref !== undefined &&
      ref !== WORKSPACE_MEDIA_GIT_INDEX_REF &&
      !GIT_OBJECT_ID_PATTERN.test(ref)
    ) {
      throw new WorkspaceMediaError("Invalid ref", 400);
    }

    let resolved: string | null | undefined;
    if (ref === undefined) {
      resolved = this.resolveWorkspacePath(requestedPath);
    } else {
      resolved = this.safeResolve(requestedPath, { preserveLexicalPath: true });
    }
    if (!resolved) {
      throw new WorkspaceMediaError(WORKSPACE_VIEWER_PATH_NOT_ALLOWED, 403);
    }

    const mediaInfo = workspaceMediaInfoForPath(resolved);
    if (!mediaInfo) {
      throw new WorkspaceMediaError("Unsupported media type", 415);
    }

    if (ref === undefined) {
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(resolved);
      } catch {
        throw new WorkspaceMediaError("File not found", 404);
      }
      if (!stat.isFile()) {
        throw new WorkspaceMediaError("File not found", 404);
      }
      if (stat.size > MAX_MEDIA_FILE_SIZE) {
        throw new WorkspaceMediaError("File too large", 413);
      }
      return {
        kind: WORKSPACE_RAW_MEDIA_SOURCE_KINDS.WORKING_TREE,
        absolutePath: resolved,
        size: stat.size,
        mediaInfo,
      };
    }

    if (!isPathWithinAnyDirectory(resolved, this.trustedRoots)) {
      throw new WorkspaceMediaError(WORKSPACE_VIEWER_PATH_NOT_ALLOWED, 403);
    }

    let repoPath: Awaited<ReturnType<typeof this.requireRepoRootForPath>>;
    try {
      repoPath = await this.requireRepoRootForPath(resolved);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "File is not inside a git repository"
      ) {
        throw new WorkspaceMediaError(
          "File is not inside a git repository",
          400
        );
      }
      throw error;
    }
    const { repoRoot, lexicalPath } = repoPath;
    if (repoId) {
      const requestedRepo = (await this.getReposInternal()).find(
        (repo) => repo.id === repoId
      );
      if (!requestedRepo || !pathsEqual(requestedRepo.rootPath, repoRoot)) {
        throw new WorkspaceMediaError(
          "Path is outside the selected repository",
          400
        );
      }
    }

    if (ref !== WORKSPACE_MEDIA_GIT_INDEX_REF) {
      let commitId: string;
      try {
        const result = await execGit([
          "-C",
          repoRoot,
          "rev-parse",
          "--verify",
          "--end-of-options",
          `${ref}^{commit}`,
        ]);
        commitId = result.stdout;
      } catch {
        throw new WorkspaceMediaError("Invalid ref", 400);
      }
      if (commitId.trim().toLowerCase() !== ref.toLowerCase()) {
        throw new WorkspaceMediaError("Invalid ref", 400);
      }
    }

    const gitPath = toGitPath(this.relativeToRepo(lexicalPath, repoRoot));
    let bytes: Buffer | null;
    try {
      bytes = await this.readRawMediaBlob(repoRoot, ref, gitPath);
    } catch (error) {
      if (error instanceof GitBlobTooLargeError) {
        throw new WorkspaceMediaError("File too large", 413);
      }
      throw error;
    }
    if (!bytes) throw new WorkspaceMediaError("File not found", 404);

    const objectSpec =
      ref === WORKSPACE_MEDIA_GIT_INDEX_REF
        ? `${WORKSPACE_MEDIA_GIT_INDEX_REF}${gitPath}`
        : `${ref}:${gitPath}`;
    const { stdout } = await execGit([
      "-C",
      repoRoot,
      "rev-parse",
      "--verify",
      "--end-of-options",
      objectSpec,
    ]);
    const blobId = stdout.trim();
    if (!GIT_OBJECT_ID_PATTERN.test(blobId)) {
      throw new Error("Git returned an invalid blob id");
    }
    return {
      kind: WORKSPACE_RAW_MEDIA_SOURCE_KINDS.BLOB,
      bytes,
      blobId,
      mediaInfo,
    };
  }

  protected readRawMediaBlob(
    repoRoot: string,
    ref: string,
    gitPath: string
  ): Promise<Buffer | null> {
    return getBlobBytes(repoRoot, ref, gitPath, MAX_MEDIA_BLOB_SIZE);
  }

  /**
   * Files one search page request may examine before it answers with what it
   * has (`complete: false`, so the client asks again). An instance member rather than a module constant so a test
   * subclass can shrink it: proving the budget with the real 5000 meant
   * creating 5001 files per run, which on Windows is slow enough to time the
   * test out under full-suite load without telling us anything the small
   * budget does not.
   */
  protected readonly searchMaxFiles: number = 5000;

  /** Shared cap for blob and working-tree diff sides. */
  protected readonly diffSideMaxBytes: number = MAX_FILE_SIZE;
  protected readonly fileHistoryPageTimeoutMs: number = GIT_COMMAND_TIMEOUT_MS;

  protected getGitFilesIncludingNestedRepos(
    root: string,
    chunkSize: number
  ): AsyncIterable<string[]> {
    return getGitFilesIncludingNestedRepos(root, chunkSize);
  }

  // ── Multi-root helpers ───────────────────────────────────────────────────
  //
  // A multi-root `.code-workspace` is presented to viewer clients as a virtual
  // top level listing every root by folder name (see `listRoots()`), and every
  // path below that level is folder-name-prefixed (`root2/src/index.ts`) —
  // the same stored-ref convention used by `resolveNamedRelativePath`
  // elsewhere (PromptLinkProvider, DashboardMessageRouter, ContextExpander), so
  // reference links clicked in the hosted browser resolve identically to how
  // they resolve in the VS Code panel.

  private get isMultiRoot(): boolean {
    return this.namedRoots.length > 1;
  }

  private get trustedRoots(): string[] {
    return [
      ...(this.isMultiRoot
        ? this.namedRoots.map((root) => path.resolve(root.fsPath))
        : [path.resolve(this.workspaceRoot)]),
      ...runtimeTrustedRootRegistry.getRoots(),
    ];
  }

  private get primaryRootName(): string {
    const primary = path.resolve(this.workspaceRoot);
    const match = this.namedRoots.find(
      (root) => path.resolve(root.fsPath) === primary
    );
    return match?.name ?? path.basename(this.workspaceRoot);
  }

  /** Context describing which roots viewer-path conversions resolve against. */
  private get viewerContext(): ViewerRootContext {
    return { primaryRoot: this.workspaceRoot, namedRoots: this.namedRoots };
  }

  private resolveAgainstRoots(requestedPath: string): string {
    return fromViewerPath(requestedPath, this.viewerContext);
  }

  private findRootFor(
    absolutePath: string
  ): ResolverWorkspaceFolder | undefined {
    return this.namedRoots.find((root) =>
      isPathWithinDirectory(absolutePath, path.resolve(root.fsPath))
    );
  }

  private isExactRoot(absolutePath: string): boolean {
    const resolved = path.resolve(absolutePath);
    const trustedRoots = this.trustedRoots;
    if (trustedRoots.some((root) => pathsEqual(root, resolved))) {
      return true;
    }

    const realResolved = realpathOrSelf(resolved);
    return this.realpathsOf(trustedRoots).some((root) =>
      pathsEqual(root, realResolved)
    );
  }

  // ── Repo discovery ───────────────────────────────────────────────────────
  //
  // A multi-root workspace can span several git repos. Repos are discovered by
  // git toplevel (see `discoverRepos`) and keyed by a stable id the UI passes
  // back to scope repo-specific SCM operations. Git commands run `-C <repo
  // toplevel>` so every repo — not just the primary root — supports status,
  // diff, stage, commit, history, etc. `discoverRepos` is the single source of
  // repo identity shared with the snapshot/undo layer, and `discoverReposCached`
  // keeps it off the hot path for bursts of SCM calls (see its TTL for why the
  // cache is short-lived).

  private getReposInternal(): Promise<WorkspaceRepo[]> {
    const roots: ResolverWorkspaceFolder[] = this.isMultiRoot
      ? this.namedRoots
      : [{ name: this.primaryRootName, fsPath: this.workspaceRoot }];
    return discoverReposCached(roots);
  }

  async getRepos(): Promise<WorkspaceReposResponse> {
    const repos = await this.getReposInternal();
    // Only multi-root workspaces produce prefixed viewer paths; single-root
    // leaves the map empty (the selector stays hidden anyway).
    const prefixRepoIds = this.isMultiRoot
      ? mapRootPrefixesToRepos(this.namedRoots, repos)
      : {};
    return { repos, prefixRepoIds };
  }

  /**
   * Resolve a repo-scoped operation's target toplevel. A known repo id wins;
   * otherwise fall back to the repo containing the primary root, then the
   * primary root itself (single-repo / no-selection default).
   */
  private async resolveRepoRoot(repoId?: string): Promise<string> {
    const repos = await this.getReposInternal();
    if (repoId) {
      const match = repos.find((repo) => repo.id === repoId);
      if (match) {
        return match.rootPath;
      }
    }
    const containing = findRepoForPath(this.workspaceRoot, repos);
    return containing?.rootPath ?? this.workspaceRoot;
  }

  /**
   * Find the repo toplevel that owns a resolved absolute path. Path-carrying
   * git operations (diff/stage/unstage/discard) infer their repo this way.
   * Throws when the path is not inside any discovered repo rather than handing
   * git a pathspec outside the repo.
   */
  private async requireRepoRootForPath(
    absolutePath: string
  ): Promise<{ repoRoot: string; lexicalPath: string }> {
    const repos = await this.getReposInternal();
    // safeResolve() returns a real path for filesystem and git operations, but
    // discovered roots can be lexical (when the workspace root is the repo)
    // or real (when the workspace root is nested inside its repo). Try the
    // lexical workspace path first, then preserve the real path for ancestor
    // repos. In either case, repo matching and pathspecs use the same space.
    const lexicalPath = this.toLexicalViewerPath(absolutePath);
    const lexicalMatch = findRepoForPath(lexicalPath, repos);
    if (lexicalMatch) {
      return { repoRoot: lexicalMatch.rootPath, lexicalPath };
    }
    const realMatch =
      findRepoForPath(absolutePath, repos) ??
      // A runtime worktree is its own checkout, outside every workspace repo.
      findRepoForPath(
        absolutePath,
        await discoverReposCached(
          runtimeTrustedRootRegistry
            .getRoots()
            .map((fsPath) => ({ name: path.basename(fsPath), fsPath }))
        )
      );
    if (realMatch) {
      return { repoRoot: realMatch.rootPath, lexicalPath: absolutePath };
    }
    throw new Error("File is not inside a git repository");
  }

  /** Path relative to a specific repo toplevel — for git pathspecs. */
  private relativeToRepo(absolutePath: string, repoRoot: string): string {
    return path.relative(path.resolve(repoRoot), absolutePath);
  }

  private realpathsOf(directories: readonly string[]): string[] {
    return directories.map(realpathOrSelf);
  }

  // ── Path safety ──────────────────────────────────────────────────────────

  /**
   * The user-scope settings.json (`~/.ctrlyoke/settings.json`) lives outside
   * every workspace root, so the normal trusted-root containment check below
   * would always reject it. The "Open settings file" action sends the fixed
   * `USER_SETTINGS_VIEWER_SENTINEL_PATH` sentinel to request it (never a real
   * path the client constructs itself); a subsequent save/refresh instead
   * sends back whatever `relativePath()` produced when the file was first
   * read (its absolute real path), which is matched here by resolved identity
   * against the settings file. Keep
   * this exception limited to reading, saving, and watching the editor file.
   */
  private resolveOwnedUserSettingsFile(requestedPath: string): string | null {
    const userSettingsPath = configService.getUserFilePath();
    if (!userSettingsPath) return null;
    const resolvedUserSettingsPath = path.resolve(userSettingsPath);
    // The real path, so that a save replaces a symlinked file's target.
    const realUserSettingsPath = realpathOrSelf(resolvedUserSettingsPath);

    if (requestedPath === USER_SETTINGS_VIEWER_SENTINEL_PATH) {
      return realUserSettingsPath;
    }

    const candidates = [
      path.resolve(requestedPath),
      path.resolve(this.workspaceRoot, requestedPath),
    ];
    return candidates.some(
      (candidate) =>
        pathsEqual(candidate, resolvedUserSettingsPath) ||
        pathsEqual(candidate, realUserSettingsPath)
    )
      ? realUserSettingsPath
      : null;
  }

  private safeResolve(
    requestedPath: string,
    options: { preserveLexicalPath?: boolean } = {}
  ): string | null {
    return safeResolveWorkspacePath(
      requestedPath,
      {
        workspaceRoot: this.workspaceRoot,
        namedRoots: this.namedRoots,
        trustedRoots: this.trustedRoots,
      },
      options
    );
  }

  /**
   * The resolver for reading, saving, watching, and listing, which may leave
   * the workspace. Never use it for any other operation, and never widen
   * `trustedRoots` instead: delete, copy, move, search, git, and language
   * servers all rely on those refusing external paths.
   */
  private resolveForViewing(requestedPath: string): ViewingResolution {
    const settingsFile = this.resolveOwnedUserSettingsFile(requestedPath);
    if (settingsFile) {
      return {
        path: settingsFile,
        external: !this.isInWorkspace(settingsFile),
      };
    }
    const workspacePath = this.safeResolve(requestedPath);
    if (workspacePath) return { path: workspacePath, external: false };

    const { kind, realPath } = this.evaluateExternalAccess(
      this.resolveAgainstRoots(requestedPath)
    );
    // Another spelling of a workspace file, such as through a linked parent.
    for (const root of this.trustedRoots) {
      const realRoot = resolveExternalRealPath(root);
      if (!isPathWithinDirectory(realPath, realRoot)) continue;
      // Every other operation spells the root the way `safeResolve` does.
      const relative = path.relative(realRoot, realPath);
      return {
        path: path.join(realpathOrSelf(root), relative),
        external: false,
      };
    }
    return { path: realPath, external: true, access: kind };
  }

  private evaluateExternalAccess(absolutePath: string) {
    return evaluateExternalFileAccess(absolutePath, {
      openableRoots: this.getOpenableExternalRoots(),
      grants: oneTimeFileGrantRegistry,
    });
  }

  private isInTrustedExternalFolder(absolutePath: string): boolean {
    return (
      this.evaluateExternalAccess(absolutePath).kind ===
      EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
    );
  }

  /** The highest ancestor the browser may list, walking up from `folder`. */
  private outermostListableFolder(folder: string): string {
    let current = folder;
    for (;;) {
      const parent = path.dirname(current);
      if (parent === current || !this.isInTrustedExternalFolder(parent)) {
        return current;
      }
      current = parent;
    }
  }

  private isInWorkspace(absolutePath: string): boolean {
    const lexicalPath = this.toLexicalViewerPath(absolutePath);
    return isPathWithinAnyDirectory(lexicalPath, this.workspaceRootPaths);
  }

  private get workspaceRootPaths(): string[] {
    return this.isMultiRoot
      ? this.namedRoots.map((root) => path.resolve(root.fsPath))
      : [path.resolve(this.workspaceRoot)];
  }

  /**
   * Returns the viewer-relative path for an absolute filesystem path: plain
   * workspace-relative in single-root, folder-name-prefixed
   * (`root2/src/index.ts`) in multi-root — the inverse of
   * `resolveAgainstRoots`. A path outside every workspace root is returned as
   * its absolute real path with forward slashes.
   */
  private relativePath(absolutePath: string): string {
    const lexicalPath = this.toLexicalViewerPath(absolutePath);
    if (!isPathWithinAnyDirectory(lexicalPath, this.workspaceRootPaths)) {
      return toGitPath(realpathOrSelf(lexicalPath));
    }
    return toViewerPath(lexicalPath, this.viewerContext);
  }

  /**
   * safeResolve() returns real paths for filesystem and git operations. Map
   * those paths back onto the lexical workspace roots before exposing them to
   * the viewer, whose paths must round-trip through resolveAgainstRoots().
   */
  private toLexicalViewerPath(absolutePath: string): string {
    const viewerRoots = this.workspaceRootPaths;

    // Prefer the narrowest matching root in case roots are nested.
    const rootsBySpecificity = [...viewerRoots].sort(
      (left, right) => right.length - left.length
    );
    for (const lexicalRoot of rootsBySpecificity) {
      const realRoot = realpathOrSelf(lexicalRoot);
      if (!isPathWithinDirectory(absolutePath, realRoot)) continue;

      const relative = path.relative(realRoot, absolutePath);
      return relative ? path.resolve(lexicalRoot, relative) : lexicalRoot;
    }
    return absolutePath;
  }

  // ── Workspace search ────────────────────────────────────────────────────

  /**
   * Search the files visible to the workspace viewer. This deliberately walks
   * workspace roots rather than discovered repository toplevels: a workspace
   * root may be nested inside a repository, and the viewer must not expose the
   * repository's siblings or parent files.
   */
  async searchWorkspace(
    request: WorkspaceSearchRequest
  ): Promise<WorkspaceSearchResponse> {
    const query = request.query.trim();
    if (query.length < 2) {
      return EMPTY_SEARCH_RESPONSE;
    }

    const params: WorkspaceSearchParams = {
      query,
      scope:
        request.scope === WORKSPACE_SEARCH_SCOPES.FILES ||
        request.scope === WORKSPACE_SEARCH_SCOPES.CONTENT ||
        request.scope === WORKSPACE_SEARCH_SCOPES.BOTH
          ? request.scope
          : WORKSPACE_SEARCH_SCOPES.BOTH,
      includeGitIgnored: request.includeGitIgnored === true,
      repo: request.repo,
    };
    const requestedLimit = Number.isFinite(request.limit)
      ? Math.floor(request.limit ?? SEARCH_DEFAULT_LIMIT)
      : SEARCH_DEFAULT_LIMIT;
    const limit = Math.min(
      SEARCH_MAX_LIMIT,
      requestedLimit > 0 ? requestedLimit : SEARCH_DEFAULT_LIMIT
    );
    const offset =
      Number.isFinite(request.offset) && (request.offset ?? 0) > 0
        ? Math.floor(request.offset ?? 0)
        : 0;
    const startedAt = Date.now();

    let session = this.searchSessions.find(request.searchId, params);
    if (!session) {
      const roots = await this.searchRoots(params.repo);
      if (roots.length === 0) {
        return EMPTY_SEARCH_RESPONSE;
      }
      // Resolved once per session rather than per file: `realpathsOf` is
      // synchronous, and repeating it for every scanned file cost more than
      // the scan itself on Windows.
      const realTrustedRoots = this.realpathsOf(this.trustedRoots);
      session = new WorkspaceSearchSession(
        params,
        this.searchCandidates(roots, params.includeGitIgnored),
        (candidate, queryLower, maxMatches) =>
          this.scanSearchFile(
            candidate,
            queryLower,
            Math.min(maxMatches, SEARCH_MAX_CONTENT_MATCHES_PER_FILE),
            realTrustedRoots
          ),
        SEARCH_MAX_RESULTS
      );
      this.searchSessions.add(session);
    }

    return session.page(offset, limit, {
      deadline: startedAt + SEARCH_MAX_DURATION_MS,
      maxFiles: this.searchMaxFiles,
      lookaheadMs: SEARCH_COUNT_LOOKAHEAD_MS,
      partialPageMs: SEARCH_PARTIAL_PAGE_MS,
    });
  }

  private async searchRoots(
    repoId: string | undefined
  ): Promise<ResolverWorkspaceFolder[]> {
    const roots: ResolverWorkspaceFolder[] = this.isMultiRoot
      ? this.namedRoots
      : [{ name: this.primaryRootName, fsPath: this.workspaceRoot }];
    if (!repoId) return roots;

    const repos = await this.getReposInternal();
    const prefixRepoIds = mapRootPrefixesToRepos(roots, repos);
    return roots.filter((root) => prefixRepoIds[root.name] === repoId);
  }

  /** Every root's searchable files in scan order, discovered only as the session pulls them. */
  private async *searchCandidates(
    roots: readonly ResolverWorkspaceFolder[],
    includeGitIgnored: boolean
  ): AsyncGenerator<WorkspaceSearchCandidate[]> {
    for (const { fsPath } of roots) {
      const root = path.resolve(fsPath);
      const homePrivate = homeWorkspacePathFilter(root);
      for await (const relativeFiles of this.searchRootFiles(
        root,
        includeGitIgnored
      )) {
        const candidates: WorkspaceSearchCandidate[] = [];
        for (const relativeFile of relativeFiles) {
          if (homePrivate(relativeFile)) continue;
          const absolutePath = path.resolve(root, relativeFile);
          if (!isPathWithinDirectory(absolutePath, root)) continue;
          candidates.push({
            absolutePath,
            viewerPath: this.relativePath(absolutePath),
          });
        }
        if (candidates.length > 0) yield candidates;
      }
    }
  }

  /**
   * One root's files, relative to it: Git's non-ignored files first, then (on
   * request) the ignored ones. Git reports a wholly ignored directory as one
   * entry, which is walked lazily rather than listed up front — listing every
   * ignored file recursively took seconds on a checkout with `node_modules/`
   * and spent the whole page budget before a single file was searched.
   */
  private async *searchRootFiles(
    root: string,
    includeGitIgnored: boolean
  ): AsyncGenerator<string[]> {
    if (!(await workspaceGitRoot(root))) {
      yield* iterateSearchFiles(root);
      return;
    }
    const trackedFiles = new Set<string>();
    const trackedChunks: string[][] = [];
    let ignoredEntries: string[] = [];
    try {
      for await (const files of this.getGitFilesIncludingNestedRepos(
        root,
        SEARCH_CANDIDATE_CHUNK
      )) {
        trackedChunks.push(files);
        for (const file of files) trackedFiles.add(file);
      }
      if (includeGitIgnored) {
        ignoredEntries = await getGitIgnoredEntries(root);
      }
    } catch (error) {
      if (isGitUnavailableError(error)) {
        // Not a Git checkout: walk it, skipping dependency and build output.
        yield* iterateSearchFiles(root);
        return;
      }
      Log.warn(
        `[HostedWorkspaceViewerService] git ls-files failed for ${root}: ${String(error)}`
      );
      throw error;
    }
    yield* trackedChunks;
    if (!includeGitIgnored) return;
    const ignoredDirectories = new Set(
      ignoredEntries.filter((entry) => entry.endsWith("/"))
    );
    // Git can list a file inside an ignored directory alongside the directory
    // itself; the walk below reaches it, so it is dropped here.
    const ignoredFiles = ignoredEntries.filter(
      (entry) =>
        !entry.endsWith("/") && !hasAncestorIn(entry, ignoredDirectories)
    );
    yield* chunked(ignoredFiles, SEARCH_CANDIDATE_CHUNK);

    // A tracked file can sit inside an ignored directory; it was already
    // searched above.
    for await (const files of iterateSearchFiles(
      root,
      [...ignoredDirectories],
      COMPLETION_ALL_FILES_SKIP_DIRECTORIES,
      false
    )) {
      const untracked = files.filter(
        (file) => !trackedFiles.has(toGitPath(file))
      );
      if (untracked.length > 0) yield untracked;
    }
  }

  private async isSearchFileWithinTrustedRoots(
    filePath: string,
    realTrustedRoots: readonly string[]
  ): Promise<string | null> {
    try {
      const realPath = await fs.promises.realpath(filePath);
      return isPathWithinAnyDirectory(realPath, realTrustedRoots)
        ? realPath
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Content matches in one file. The file is always read to the end (or to
   * `maxMatches`), never cut off by the page's time budget: a session resumes
   * at the next file, so a half-scanned file would lose its remaining matches.
   * Files over `MAX_FILE_SIZE` are skipped, which bounds the cost.
   */
  private async scanSearchFile(
    candidate: WorkspaceSearchCandidate,
    queryLower: string,
    maxMatches: number,
    realTrustedRoots: readonly string[]
  ): Promise<WorkspaceSearchContentMatch[]> {
    const safePath = await this.isSearchFileWithinTrustedRoots(
      candidate.absolutePath,
      realTrustedRoots
    );
    if (!safePath) return [];

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(safePath);
    } catch {
      return [];
    }
    if (!stat.isFile() || stat.size > MAX_FILE_SIZE) {
      return [];
    }
    if (await this.isBinaryFile(safePath)) {
      return [];
    }

    const matches: WorkspaceSearchContentMatch[] = [];
    let lineNumber = 0;
    try {
      // `streamFileLines` rather than `readline` so the line number reported
      // here addresses the same line the editor scrolls to: the client renders
      // the file in CodeMirror, which never breaks on U+2028/U+2029 but does
      // break on a lone CR. See `TextLines.ts`.
      for await (const line of streamFileLines(safePath)) {
        lineNumber++;
        if (line.toLowerCase().includes(queryLower)) {
          const trimmed = line.trim();
          matches.push({
            kind: WORKSPACE_ENTRY_KINDS.CONTENT,
            path: candidate.viewerPath,
            line: lineNumber,
            matchSnippet:
              trimmed.length > SEARCH_SNIPPET_MAX_LENGTH
                ? `${trimmed.slice(0, SEARCH_SNIPPET_MAX_LENGTH - 1)}…`
                : trimmed,
          });
          if (matches.length >= maxMatches) break;
        }
      }
    } catch {
      return [];
    }
    return matches;
  }

  // ── Directory listing ────────────────────────────────────────────────────

  /**
   * The virtual top level shown for a multi-root workspace: one directory
   * entry per open root, named after the root's folder name. Browsing into
   * one produces folder-name-prefixed paths for everything below it.
   */
  async listDirectory(
    request: WorkspaceTreePageRequest | WorkspaceTreeRangeRequest
  ): Promise<WorkspaceTreePageResponse> {
    if (this.isRangeRequest(request)) {
      return this.getListingPage(request);
    }
    return this.createListingPage(request);
  }

  private isRangeRequest(
    request: WorkspaceTreePageRequest | WorkspaceTreeRangeRequest
  ): request is WorkspaceTreeRangeRequest {
    return "listingId" in request;
  }

  private async createListingPage(
    request: WorkspaceTreePageRequest
  ): Promise<WorkspaceTreePageResponse> {
    if (typeof request.path !== "string") {
      throw new WorkspaceTreeBadRequestError("path is required");
    }
    if (typeof request.includeGitIgnored !== "boolean") {
      throw new WorkspaceTreeBadRequestError(
        "includeGitIgnored must be a boolean"
      );
    }
    if (
      request.anchorPath !== undefined &&
      typeof request.anchorPath !== "string"
    ) {
      throw new WorkspaceTreeBadRequestError("anchorPath is invalid");
    }
    const pageSize = this.resolvePageSize(request.pageSize);
    const snapshot = await this.createListingSnapshot(request, pageSize);
    let offset = 0;
    if (request.anchorPath !== undefined) {
      const anchorIndex = snapshot.entries.findIndex(
        (entry) =>
          normalizeViewerPath(entry.path) ===
          normalizeViewerPath(request.anchorPath!)
      );
      if (anchorIndex >= 0) {
        offset =
          Math.floor(anchorIndex / snapshot.pageSize) * snapshot.pageSize;
      }
    }
    return this.materializeListingPage(snapshot, offset);
  }

  private async createListingSnapshot(
    request: WorkspaceTreePageRequest,
    pageSize: number
  ) {
    const sort = normalizeWorkspaceEntrySort(request.sort);
    let resolved = this.safeResolve(request.path);
    let external = false;
    if (!resolved) {
      const view = this.resolveForViewing(request.path);
      external = view.external;
      if (
        !external ||
        view.access === EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
      ) {
        resolved = view.path;
      }
    }
    if (!resolved) {
      Log.warn(
        `[HostedWorkspaceViewerService] Path escape attempt rejected: ${request.path}`
      );
      throw new WorkspaceTreeBadRequestError("Path is not allowed");
    }
    if (this.isMultiRoot && request.path.trim() === "") {
      const entries = this.namedRoots.map((root) => ({
        name: root.name,
        path: root.name,
        kind: WORKSPACE_ENTRY_KINDS.DIRECTORY,
      }));
      const initialMetadata =
        sort.key === WORKSPACE_ENTRY_SORT_KEYS.MODIFIED_AT
          ? await this.collectEntryMetadata(
              entries,
              (entry) => this.findRootForEntry(entry)?.fsPath
            )
          : new Map<string, WorkspaceEntryMetadata>();
      const orderedEntries = sortWorkspaceEntries(
        entries.map((entry) => ({
          ...entry,
          ...initialMetadata.get(entry.path),
        })),
        sort
      );
      return this.listingSnapshotCache.create(
        {
          resolvedDirectory: resolved,
          rootLabel: "workspace",
          path: "",
          parentPath: null,
          isGitRepo: false,
          isRootsList: true,
          includeGitIgnored: request.includeGitIgnored,
          order: sort,
          pageSize,
          entries: orderedEntries,
        },
        initialMetadata
      );
    }

    const rootLabel = this.isMultiRoot
      ? "workspace"
      : path.basename(this.workspaceRoot);

    const relDir = external ? toGitPath(resolved) : this.relativePath(resolved);
    let parentPath: string | null;
    if (external) {
      const parent = path.dirname(resolved);
      parentPath =
        parent !== resolved && this.isInTrustedExternalFolder(parent)
          ? toGitPath(parent)
          : null;
    } else if (relDir === "") {
      parentPath = null;
    } else if (this.isMultiRoot && !relDir.includes("/")) {
      parentPath = "";
    } else {
      // The top of a runtime worktree has a parent that cannot be listed.
      const parent = path.dirname(resolved);
      const viewerParent = this.relativePath(parent);
      parentPath =
        this.safeResolve(viewerParent) !== null ||
        this.isInTrustedExternalFolder(parent)
          ? viewerParent
          : null;
    }
    const externalRoot = external
      ? this.outermostListableFolder(resolved)
      : runtimeTrustedRootRegistry
          .getRoots()
          .find((root) => isPathWithinDirectory(resolved, root));
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(resolved, { withFileTypes: true });
    } catch (error) {
      Log.warn(
        `[HostedWorkspaceViewerService] listDirectory failed for ${resolved}: ${String(error)}`
      );
      throw new WorkspaceTreeBadRequestError("Directory could not be read");
    }

    const containingRoot = this.isMultiRoot
      ? (this.findRootFor(resolved)?.fsPath ?? this.workspaceRoot)
      : this.workspaceRoot;
    // Git is not offered outside the workspace, so ignored names are not read.
    const ignoredNames = external
      ? null
      : await getIgnoredEntryNames(
          containingRoot,
          toGitPath(
            path.relative(
              path.resolve(containingRoot),
              this.isMultiRoot ? resolved : this.toLexicalViewerPath(resolved)
            )
          )
        );
    const isGitRepo = ignoredNames !== null;
    const directoryIsIgnored =
      ignoredNames?.has("./") === true || ignoredNames?.has("") === true;
    const candidates = dirents
      .filter((dirent) => dirent.isDirectory() || dirent.isFile())
      .map((dirent) => {
        const gitIgnored =
          dirent.name === ".git"
            ? isGitRepo
            : directoryIsIgnored ||
              (dirent.isDirectory()
                ? (ignoredNames?.has(`${dirent.name}/`) ?? false)
                : (ignoredNames?.has(dirent.name) ?? false));
        return {
          name: dirent.name,
          path: external
            ? toGitPath(path.join(resolved, dirent.name))
            : this.relativePath(path.join(resolved, dirent.name)),
          kind: dirent.isDirectory()
            ? WORKSPACE_ENTRY_KINDS.DIRECTORY
            : WORKSPACE_ENTRY_KINDS.FILE,
          gitIgnored,
        };
      })
      .filter((entry) => request.includeGitIgnored || !entry.gitIgnored);
    const initialMetadata =
      sort.key === WORKSPACE_ENTRY_SORT_KEYS.MODIFIED_AT
        ? await this.collectEntryMetadata(candidates, (entry) =>
            path.join(resolved, entry.name)
          )
        : new Map<string, WorkspaceEntryMetadata>();
    const orderedEntries = sortWorkspaceEntries(
      candidates.map((entry) => ({
        ...entry,
        ...initialMetadata.get(entry.path),
      })),
      sort
    );

    return this.listingSnapshotCache.create(
      {
        resolvedDirectory: resolved,
        rootLabel,
        path: relDir,
        parentPath,
        isGitRepo,
        isRootsList: false,
        includeGitIgnored: request.includeGitIgnored,
        order: sort,
        pageSize,
        entries: orderedEntries,
        ...(external ? { external } : {}),
        ...(externalRoot ? { externalRootPath: toGitPath(externalRoot) } : {}),
      },
      initialMetadata
    );
  }

  private async collectEntryMetadata(
    entries: readonly WorkspaceTreeEntry[],
    resolvePath: (entry: WorkspaceTreeEntry) => string | undefined
  ): Promise<Map<string, WorkspaceEntryMetadata>> {
    const metadata = await mapWithBoundedConcurrency(
      entries,
      WORKSPACE_TREE_STAT_CONCURRENCY,
      async (entry) =>
        [
          entry.path,
          await this.readEntryMetadata(resolvePath(entry), entry.kind),
        ] as const
    );
    return new Map(metadata);
  }

  private async readEntryMetadata(
    absolutePath: string | undefined,
    kind: WorkspaceTreeEntry["kind"]
  ): Promise<WorkspaceEntryMetadata> {
    if (absolutePath === undefined) return {};
    try {
      const stat = await fs.promises.stat(absolutePath);
      return kind === WORKSPACE_ENTRY_KINDS.FILE
        ? { size: stat.size, modifiedAt: stat.mtimeMs }
        : { modifiedAt: stat.mtimeMs };
    } catch {
      return {};
    }
  }

  private findRootForEntry(
    entry: WorkspaceTreeEntry
  ): ResolverWorkspaceFolder | undefined {
    return this.namedRoots.find((root) => root.name === entry.name);
  }

  private async getListingPage(
    request: WorkspaceTreeRangeRequest
  ): Promise<WorkspaceTreePageResponse> {
    if (!isValidListingId(request.listingId)) {
      throw new WorkspaceTreeBadRequestError("listingId is invalid");
    }
    if (!Number.isSafeInteger(request.offset) || request.offset < 0) {
      throw new WorkspaceTreeBadRequestError(
        "offset must be a non-negative integer"
      );
    }
    const snapshot = this.listingSnapshotCache.get(request.listingId);
    if (!snapshot) throw new WorkspaceTreeExpiredError();
    // The folder may have been removed from the trusted list since.
    if (
      snapshot.external &&
      !this.isInTrustedExternalFolder(snapshot.resolvedDirectory)
    ) {
      throw new WorkspaceTreeExpiredError();
    }
    if (request.offset % snapshot.pageSize !== 0) {
      throw new WorkspaceTreeBadRequestError(
        "offset must be aligned to pageSize"
      );
    }
    if (request.offset > snapshot.entries.length) {
      throw new WorkspaceTreeBadRequestError("offset is outside the listing");
    }
    return this.materializeListingPage(snapshot, request.offset);
  }

  private resolvePageSize(requestedPageSize: number | undefined): number {
    if (requestedPageSize === undefined) {
      return WORKSPACE_TREE_DEFAULT_PAGE_SIZE;
    }
    if (!Number.isSafeInteger(requestedPageSize) || requestedPageSize < 1) {
      throw new WorkspaceTreeBadRequestError(
        "pageSize must be a positive integer"
      );
    }
    return Math.min(WORKSPACE_TREE_MAX_PAGE_SIZE, requestedPageSize);
  }

  private async materializeListingPage(
    snapshot: Awaited<ReturnType<WorkspaceListingSnapshotCache["create"]>>,
    offset: number
  ): Promise<WorkspaceTreePageResponse> {
    const pageEntries = snapshot.entries.slice(
      offset,
      offset + snapshot.pageSize
    );
    const metadata = await mapWithBoundedConcurrency(
      pageEntries,
      WORKSPACE_TREE_STAT_CONCURRENCY,
      (entry) =>
        this.listingSnapshotCache.getOrCreateEntryMetadata(
          snapshot.listingId,
          entry.path,
          () =>
            this.readEntryMetadata(
              this.resolveEntryMetadataPath(snapshot, entry),
              entry.kind
            )
        )
    );
    return {
      listingId: snapshot.listingId,
      pageSize: snapshot.pageSize,
      rootLabel: snapshot.rootLabel,
      path: snapshot.path,
      parentPath: snapshot.parentPath,
      isGitRepo: snapshot.isGitRepo,
      isRootsList: snapshot.isRootsList,
      totalEntries: snapshot.entries.length,
      offset,
      entries: pageEntries.map((entry, index) => ({
        ...entry,
        ...metadata[index],
      })),
      ...(snapshot.external ? { external: true } : {}),
      ...(snapshot.externalRootPath
        ? { externalRootPath: snapshot.externalRootPath }
        : {}),
    };
  }

  private resolveEntryMetadataPath(
    snapshot: Awaited<ReturnType<WorkspaceListingSnapshotCache["create"]>>,
    entry: WorkspaceTreeEntry
  ): string | undefined {
    if (snapshot.isRootsList) return this.findRootForEntry(entry)?.fsPath;
    return path.join(snapshot.resolvedDirectory, entry.name);
  }

  // ── File read ────────────────────────────────────────────────────────────

  async readFile(requestedPath: string): Promise<WorkspaceFileResponse> {
    const view = this.resolveForViewing(requestedPath);
    const resolved = view.path;
    const untrusted = view.access === EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED;
    // Refusals name the canonical path too, so that Delete and the other
    // actions work on it. An untrusted path is not resolved for the client.
    const refusedPath = untrusted ? requestedPath : this.relativePath(resolved);

    // Stat before anything opens the path: opening a FIFO blocks.
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(resolved);
    } catch {
      return this.rejectedFileResponse(
        refusedPath,
        "File not found",
        view.external ? { external: true } : {}
      );
    }
    if (untrusted) {
      return this.rejectedFileResponse(
        refusedPath,
        WORKSPACE_VIEWER_PATH_NOT_ALLOWED,
        { external: true, ...(stat.isFile() ? { approvalRequired: true } : {}) }
      );
    }

    const openedOnce = view.access === EXTERNAL_FILE_ACCESS_KINDS.OPENED_ONCE;
    const externalFields = view.external
      ? {
          external: true,
          parentListable: this.isInTrustedExternalFolder(
            path.dirname(resolved)
          ),
        }
      : {};
    const reject = (reason: string): WorkspaceFileResponse =>
      this.rejectedFileResponse(refusedPath, reason, externalFields);
    if (!stat.isFile()) return reject(NOT_REGULAR_FILE_REASON);

    const mediaInfo = workspaceMediaInfoForPath(resolved);
    if (mediaInfo) {
      if (stat.size > MAX_MEDIA_FILE_SIZE) return reject("File too large");
      return {
        path: this.relativePath(resolved),
        name: path.basename(resolved),
        size: stat.size,
        eol: "lf",
        content: "",
        modifiedAt: stat.mtimeMs,
        readOnly: true,
        ...(openedOnce ? { reason: OPENED_ONCE_READ_ONLY_REASON } : {}),
        media: { kind: mediaInfo.mediaKind, mimeType: mediaInfo.mimeType },
        ...externalFields,
      };
    }

    if (stat.size > MAX_FILE_SIZE) return reject("File too large");

    if (await this.isBinaryFile(resolved)) return reject("Binary file");

    const raw = await fs.promises.readFile(resolved, "utf8");
    const eol = raw.includes("\r\n") ? LINE_ENDINGS.CRLF : LINE_ENDINGS.LF;
    const redactedContent = secretRedactionService.redactText(raw);
    let readOnlyReason: string | undefined;
    if (redactedContent !== raw) readOnlyReason = REDACTED_READ_ONLY_REASON;
    else if (openedOnce) readOnlyReason = OPENED_ONCE_READ_ONLY_REASON;

    return {
      path: this.relativePath(resolved),
      name: path.basename(resolved),
      language: languageFromPath(resolved),
      size: stat.size,
      eol,
      content: redactedContent,
      modifiedAt: stat.mtimeMs,
      ...(readOnlyReason ? { readOnly: true, reason: readOnlyReason } : {}),
      ...externalFields,
    };
  }

  private rejectedFileResponse(
    viewerPath: string,
    reason: string,
    extra: Pick<
      WorkspaceFileResponse,
      "external" | "parentListable" | "approvalRequired"
    > = {}
  ): WorkspaceFileResponse {
    return {
      path: viewerPath,
      name: path.basename(viewerPath),
      size: 0,
      eol: "lf",
      content: "",
      readOnly: true,
      reason,
      ...extra,
    };
  }

  private async isBinaryFile(filePath: string): Promise<boolean> {
    let fd: fs.promises.FileHandle | undefined;
    try {
      fd = await fs.promises.open(filePath, "r");
      const buffer = Buffer.alloc(BINARY_CHECK_BYTES);
      const { bytesRead } = await fd.read(buffer, 0, BINARY_CHECK_BYTES, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buffer[i] === 0) return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      await fd?.close();
    }
  }

  // ── File save ────────────────────────────────────────────────────────────

  async saveFile(req: WorkspaceFileSaveRequest): Promise<number> {
    const view = this.resolveForViewing(req.path);
    if (view.access === EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    if (view.access === EXTERNAL_FILE_ACCESS_KINDS.OPENED_ONCE) {
      throw new WorkspaceViewerRefusedError(OPENED_ONCE_READ_ONLY_REASON);
    }
    const resolved = view.path;
    const target = await fs.promises.stat(resolved).catch(() => undefined);
    if (target && !target.isFile()) {
      throw new WorkspaceViewerRefusedError(NOT_REGULAR_FILE_REASON);
    }
    if (!target && view.external) {
      throw new WorkspaceViewerRefusedError(
        "Files cannot be created outside the workspace"
      );
    }

    // Check if existing file is binary — refuse to overwrite
    let originalEol: (typeof LINE_ENDINGS)[keyof typeof LINE_ENDINGS] =
      LINE_ENDINGS.LF;
    let existingContent: string | undefined;
    let existingModifiedAt: number | undefined;
    try {
      const stat = await fs.promises.stat(resolved);
      existingModifiedAt = stat.mtimeMs;
      if (req.baseModifiedAt !== (existingModifiedAt ?? null)) {
        throw new WorkspaceFileConflictError(existingModifiedAt);
      }
      if (await this.isBinaryFile(resolved)) {
        throw new Error("Cannot overwrite binary file");
      }
      const existing = await fs.promises.readFile(resolved, "utf8");
      existingContent = existing;
      originalEol = existing.includes("\r\n")
        ? LINE_ENDINGS.CRLF
        : LINE_ENDINGS.LF;
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message === "Cannot overwrite binary file" ||
          err instanceof WorkspaceFileConflictError)
      ) {
        throw err;
      }
      if (req.baseModifiedAt !== null) {
        throw new WorkspaceFileConflictError();
      }
      // File doesn't exist yet — new file, keep LF
    }

    // The client's read-only state is not a guard.
    if (
      view.external &&
      existingContent !== undefined &&
      secretRedactionService.redactText(existingContent) !== existingContent
    ) {
      throw new WorkspaceViewerRefusedError(REDACTED_READ_ONLY_REASON);
    }

    if (
      req.content.includes(REDACTION_MARKER) &&
      !existingContent?.includes(REDACTION_MARKER)
    ) {
      throw new RedactionMarkerSaveError();
    }

    // Normalize incoming content to the original EOL
    let content = req.content.replace(/\r\n/g, "\n");
    if (originalEol === LINE_ENDINGS.CRLF) {
      content = content.replace(/\n/g, "\r\n");
    }

    let latest: fs.Stats | undefined;
    try {
      latest = await fs.promises.stat(resolved);
    } catch {
      if (req.baseModifiedAt !== null) {
        throw new WorkspaceFileConflictError();
      }
    }
    if ((latest?.mtimeMs ?? null) !== req.baseModifiedAt) {
      throw new WorkspaceFileConflictError(latest?.mtimeMs);
    }
    await writeFileAtomic(resolved, content, {
      mode: latest ? latest.mode & 0o7777 : undefined,
    });
    return (await fs.promises.stat(resolved)).mtimeMs;
  }

  // ── File operations ──────────────────────────────────────────────────────

  async deleteEntry(requestedPath: string): Promise<void> {
    const resolved = this.safeResolve(requestedPath, {
      preserveLexicalPath: true,
    });
    if (!resolved || this.isExactRoot(resolved)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    await fs.promises.rm(resolved, { recursive: true, force: false });
  }

  async copyEntry(req: WorkspaceCopyRequest): Promise<void> {
    const { resolvedSource, destPath } = await this.resolveTransferPaths(
      req.sourcePath,
      req.destDir,
      req.newName
    );
    await this.ensureDestinationMissing(destPath);
    await fs.promises.cp(resolvedSource, destPath, { recursive: true });
  }

  async moveEntry(req: WorkspaceMoveRequest): Promise<void> {
    const { resolvedSource, destPath } = await this.resolveTransferPaths(
      req.sourcePath,
      req.destDir,
      req.newName
    );
    await this.ensureDestinationMissing(destPath);
    await fs.promises.rename(resolvedSource, destPath);
  }

  private async resolveTransferPaths(
    sourcePath: string,
    requestedDestDir: string,
    newName?: string
  ): Promise<{ resolvedSource: string; destPath: string }> {
    const resolvedSource = this.safeResolve(sourcePath, {
      preserveLexicalPath: true,
    });
    if (!resolvedSource || this.isExactRoot(resolvedSource)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    await fs.promises.lstat(resolvedSource);

    const destinationName = newName ?? path.basename(resolvedSource);
    if (
      !destinationName ||
      path.basename(destinationName) !== destinationName
    ) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    const trustedRoots = this.trustedRoots;
    const resolvedDestDir = this.resolveAgainstRoots(requestedDestDir);
    if (!isPathWithinAnyDirectory(resolvedDestDir, trustedRoots)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    let existingAncestor = resolvedDestDir;
    while (!fs.existsSync(existingAncestor)) {
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) {
        break;
      }
      existingAncestor = parent;
    }

    const realAncestor = await fs.promises.realpath(existingAncestor);
    if (
      !isPathWithinAnyDirectory(realAncestor, this.realpathsOf(trustedRoots))
    ) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    const destPath = path.resolve(resolvedDestDir, destinationName);
    if (!isPathWithinAnyDirectory(destPath, trustedRoots)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    return { resolvedSource, destPath };
  }

  private async ensureDestinationMissing(destPath: string): Promise<void> {
    try {
      await fs.promises.access(destPath);
      throw new Error("Destination already exists");
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === NODE_ERROR_CODES.ENOENT) {
        return;
      }
      throw err;
    }
  }

  // ── Git status ───────────────────────────────────────────────────────────

  /**
   * SCM status. With no `repoId`, aggregates every discovered repo (what the
   * explorer needs to color files across all roots); with a `repoId`, reports
   * just that repo (what the SCM pane's repo selector needs). Sync counts sum
   * across repos in the aggregate case.
   */
  async getStatus(repoId?: string): Promise<WorkspaceScmStatusResponse> {
    const repos = await this.getReposInternal();
    const targetRepos = repoId
      ? repos.filter((repo) => repo.id === repoId)
      : repos;

    if (targetRepos.length === 0) {
      return { files: [], incomingCommitCount: 0, outgoingCommitCount: 0 };
    }

    const results = await Promise.all(
      targetRepos.map((repo) => this.getRepoStatus(repo.rootPath))
    );

    return {
      files: results.flatMap((result) => result.files),
      incomingCommitCount: results.reduce(
        (sum, result) => sum + result.incomingCommitCount,
        0
      ),
      outgoingCommitCount: results.reduce(
        (sum, result) => sum + result.outgoingCommitCount,
        0
      ),
    };
  }

  /**
   * Status for a single repo toplevel, with viewer-prefixed file paths. A
   * failed `git status` throws: an empty list would show a dirty tree as
   * clean, and callers (the SCM pane, discard, diff) act on what it reports.
   */
  private async getRepoStatus(
    repoRoot: string
  ): Promise<WorkspaceScmStatusResponse> {
    const [statusResult, syncCounts] = await Promise.all([
      execGit(
        [
          "-c",
          "core.quotepath=false",
          "-C",
          repoRoot,
          "status",
          "--porcelain=v1",
          "-z",
        ],
        { timeout: getGitWholeRepoTimeoutMs() }
      ).catch((err: unknown) => {
        throw new Error(
          `git status failed in ${repoRoot}: ${getErrorMessage(err)}`
        );
      }),
      // Never rejects: an unknown upstream reads as nothing to sync.
      this.getSyncCounts(repoRoot),
    ]);

    return {
      files: this.parsePorcelainV1(statusResult.stdout, repoRoot),
      ...syncCounts,
    };
  }

  private async getSyncCounts(
    repoRoot: string
  ): Promise<
    Pick<
      WorkspaceScmStatusResponse,
      "incomingCommitCount" | "outgoingCommitCount"
    >
  > {
    try {
      const { stdout } = await execFileAsync(
        "git",
        [
          "-C",
          repoRoot,
          "rev-list",
          "--left-right",
          "--count",
          "@{upstream}...HEAD",
        ],
        { timeout: GIT_COMMAND_TIMEOUT_MS }
      );
      const [incomingRaw, outgoingRaw] = stdout.trim().split(/\s+/);
      return {
        incomingCommitCount: this.parseCommitCount(incomingRaw),
        outgoingCommitCount: this.parseCommitCount(outgoingRaw),
      };
    } catch {
      return {
        incomingCommitCount: 0,
        outgoingCommitCount: 0,
      };
    }
  }

  private parseCommitCount(value: string | undefined): number {
    const parsed = Number.parseInt(value ?? "", 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  /**
   * Parse `git status --porcelain=v1 -z` output for a repo rooted at `repoRoot`.
   * Git reports repo-relative paths; each is mapped back to a viewer path via
   * `relativePath()` (plain in single-root, folder-name-prefixed in multi-root)
   * so status entries match the same convention as the tree/file/diff APIs and
   * reference-link resolution — regardless of which repo produced them. Files
   * that fall outside every trusted root (possible when a root is nested below
   * its repo toplevel) are skipped since the viewer can't browse them.
   */
  private parsePorcelainV1(
    output: string,
    repoRoot: string
  ): WorkspaceScmStatusResponse["files"] {
    const trustedRoots = this.trustedRoots;
    const files: WorkspaceScmFile[] = [];

    const entries = parseGitPorcelainV1Z(output);
    for (const entry of entries) {
      const { x, y } = entry;
      const filePath = entry.path;
      const renamedFrom = entry.originalPath;

      const normalized = normalizeScmPath(filePath);
      if (!normalized) {
        continue;
      }
      const absPath = path.resolve(repoRoot, normalized);
      if (!isPathWithinAnyDirectory(absPath, trustedRoots)) {
        continue;
      }

      const isUntracked = x === "?" && y === "?";
      const stagedStatus = isUntracked ? null : x !== " " ? x : null;
      const unstagedStatus = y !== " " ? y : null;

      let kind: DiffKind;
      if (isUntracked) {
        kind = SCM_FILE_KINDS.UNTRACKED;
      } else if (x === "A") {
        kind = SCM_FILE_KINDS.ADDED;
      } else if (x === "D" || y === "D") {
        kind = SCM_FILE_KINDS.DELETED;
      } else if (x === "R") {
        kind = SCM_FILE_KINDS.RENAMED;
      } else {
        kind = SCM_FILE_KINDS.MODIFIED;
      }

      files.push({
        path: this.relativePath(absPath),
        stagedStatus,
        unstagedStatus,
        kind,
      });

      if (renamedFrom) {
        const oldPath = normalizeScmPath(renamedFrom);
        if (oldPath) {
          const oldAbsPath = path.resolve(repoRoot, oldPath);
          if (isPathWithinAnyDirectory(oldAbsPath, trustedRoots)) {
            files.push({
              path: this.relativePath(oldAbsPath),
              stagedStatus,
              unstagedStatus,
              kind: SCM_FILE_KINDS.DELETED,
            });
          }
        }
      }
    }

    return files;
  }

  // ── Git diff ─────────────────────────────────────────────────────────────

  private async resolveMediaCommitRef(
    repoRoot: string,
    ref: string
  ): Promise<string> {
    if (GIT_OBJECT_ID_PATTERN.test(ref)) return ref;
    const { stdout } = await execFileAsync(
      "git",
      ["-C", repoRoot, "rev-parse", "--verify", `${ref}^{commit}`],
      {
        encoding: "utf8",
        timeout: GIT_COMMAND_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      }
    );
    return stdout.trim();
  }

  /**
   * Pins a diff's symbolic base/target refs to commit ids once per response
   * when any of `files` is media, so raw URLs never point at a moving ref.
   * A side every media file lacks (all added / all deleted) is left alone.
   */
  private async resolveMediaDiffSources(
    repoRoot: string,
    sources: NonTextDiffSources,
    files: readonly GitChangedFile[]
  ): Promise<NonTextDiffSources> {
    const mediaFiles = files.filter(
      (file) =>
        workspaceMediaInfoForPath(file.path) ||
        workspaceMediaInfoForPath(file.oldPath ?? file.path)
    );
    if (mediaFiles.length === 0) return sources;
    const resolveSide = async (
      ref: string | undefined,
      absentStatus: string
    ): Promise<string | undefined> =>
      ref === undefined ||
      ref === WORKSPACE_MEDIA_GIT_INDEX_REF ||
      mediaFiles.every((file) => file.status === absentStatus)
        ? ref
        : this.resolveMediaCommitRef(repoRoot, ref);
    const [baseRef, targetRef] = await Promise.all([
      resolveSide(sources.baseRef, "A"),
      resolveSide(sources.targetRef, "D"),
    ]);
    return { ...sources, baseRef: baseRef ?? sources.baseRef, targetRef };
  }

  protected async getMediaBlobSize(
    repoRoot: string,
    ref: string,
    gitPath: string
  ): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        [
          "-C",
          repoRoot,
          "cat-file",
          "-s",
          ref === WORKSPACE_MEDIA_GIT_INDEX_REF
            ? `:${toGitPath(gitPath)}`
            : `${ref}:${toGitPath(gitPath)}`,
        ],
        {
          encoding: "utf8",
          timeout: GIT_COMMAND_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        }
      );
      const size = Number(stdout.trim());
      return Number.isSafeInteger(size) && size >= 0 ? size : null;
    } catch {
      return null;
    }
  }

  private async buildMediaDiffSides(
    repoRoot: string,
    mediaInfo: WorkspaceMediaInfo,
    newPath: string,
    oldPath: string,
    oldRef: string,
    newRef: string | undefined,
    oldExists: boolean,
    newExists: boolean,
    workingTreeNew: boolean
  ): Promise<{ media?: WorkspaceMediaDiffSides; tooLarge: boolean }> {
    const resolvedOldRef =
      !oldExists || oldRef === WORKSPACE_MEDIA_GIT_INDEX_REF
        ? oldRef
        : await this.resolveMediaCommitRef(repoRoot, oldRef);
    const resolvedNewRef =
      !newExists ||
      newRef === undefined ||
      newRef === WORKSPACE_MEDIA_GIT_INDEX_REF
        ? newRef
        : await this.resolveMediaCommitRef(repoRoot, newRef);
    const [oldSize, workingStat, newSize] = await Promise.all([
      oldExists
        ? this.getMediaBlobSize(repoRoot, resolvedOldRef, oldPath)
        : Promise.resolve(null),
      workingTreeNew && newExists
        ? fs.promises
            .stat(path.resolve(repoRoot, newPath))
            .catch(() => undefined)
        : Promise.resolve(undefined),
      !workingTreeNew && newExists && resolvedNewRef
        ? this.getMediaBlobSize(repoRoot, resolvedNewRef, newPath)
        : Promise.resolve(null),
    ]);
    const workingSize = workingStat?.size;
    const isTooLarge =
      (oldSize !== null && oldSize > MAX_MEDIA_BLOB_SIZE) ||
      (workingSize !== undefined && workingSize > MAX_MEDIA_FILE_SIZE) ||
      (newSize !== null && newSize > MAX_MEDIA_BLOB_SIZE);
    if (isTooLarge) return { tooLarge: true };
    const old =
      oldExists && oldSize !== null
        ? {
            path: this.relativePath(path.resolve(repoRoot, oldPath)),
            ref: resolvedOldRef,
          }
        : undefined;
    const next =
      workingTreeNew && workingStat
        ? {
            path: this.relativePath(path.resolve(repoRoot, newPath)),
            version: workingStat.mtimeMs,
          }
        : newExists && newSize !== null && resolvedNewRef
          ? {
              path: this.relativePath(path.resolve(repoRoot, newPath)),
              ref: resolvedNewRef,
            }
          : undefined;
    return {
      tooLarge: false,
      media: { mediaKind: mediaInfo.mediaKind, old, new: next },
    };
  }

  async getDiff(requestedPath: string): Promise<WorkspaceScmDiffResponse> {
    const resolved = this.safeResolve(requestedPath);
    if (!resolved) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);

    const relPath = this.relativePath(resolved);
    const normalizedRelPath = normalizeScmPath(relPath);
    const gitPath = toGitPath(this.relativeToRepo(lexicalPath, repoRoot));
    const language = languageFromPath(resolved);

    // Determine kind from the owning repo's status.
    const status = await this.getRepoStatus(repoRoot);
    const fileStatus = status.files.find(
      (f) => normalizeScmPath(f.path) === normalizedRelPath
    );
    const kind: DiffKind = fileStatus?.kind ?? "modified";

    const mediaInfo = workspaceMediaInfoForPath(resolved);
    if (mediaInfo) {
      const renamedFile =
        kind === SCM_FILE_KINDS.RENAMED
          ? (
              await getChangedFilesWithBinaryStatus(repoRoot, ["diff", "HEAD"])
            ).find((file) => file.path === gitPath && file.oldPath)
          : undefined;
      const oldGitPath = renamedFile?.oldPath ?? gitPath;
      const media = await this.buildMediaDiffSides(
        repoRoot,
        mediaInfo,
        gitPath,
        oldGitPath,
        "HEAD",
        undefined,
        kind !== SCM_FILE_KINDS.ADDED,
        kind !== SCM_FILE_KINDS.DELETED,
        kind !== SCM_FILE_KINDS.DELETED
      );
      return {
        path: fileStatus?.path ?? normalizedRelPath,
        kind,
        payloadKind: media.tooLarge
          ? DIFF_PAYLOAD_KINDS.TOO_LARGE
          : DIFF_PAYLOAD_KINDS.MEDIA,
        ...(!media.tooLarge && media.media ? { media: media.media } : {}),
      } as WorkspaceScmDiffResponse;
    }

    const oldBytes = await this.readGitDiffBytes(repoRoot, "HEAD", gitPath);
    let newBytes: Buffer | null | typeof DIFF_SIDE_TOO_LARGE = null;

    if (kind !== SCM_FILE_KINDS.DELETED) {
      newBytes = await this.readWorkingTreeFileDiffBytes(resolved);
    }

    const responsePath = fileStatus?.path ?? normalizedRelPath;
    if (oldBytes === DIFF_SIDE_TOO_LARGE || newBytes === DIFF_SIDE_TOO_LARGE) {
      return {
        path: responsePath,
        kind,
        payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE,
      };
    }
    if (this.isBinaryBuffer(oldBytes) || this.isBinaryBuffer(newBytes)) {
      return {
        path: responsePath,
        kind,
        payloadKind: DIFF_PAYLOAD_KINDS.BINARY,
      } as WorkspaceScmDiffResponse;
    }

    return {
      path: responsePath,
      language,
      oldContent: oldBytes?.toString("utf8") ?? "",
      newContent: newBytes?.toString("utf8") ?? "",
      kind,
      payloadKind: DIFF_PAYLOAD_KINDS.TEXT,
    };
  }

  private isBinaryBuffer(buffer: Buffer | null): boolean {
    if (!buffer) return false;
    const bytesToCheck = Math.min(buffer.length, BINARY_CHECK_BYTES);
    for (let index = 0; index < bytesToCheck; index++) {
      if (buffer[index] === 0) return true;
    }
    return false;
  }

  private async buildGitRefDiffEntry(
    repoRoot: string,
    newGitPath: string,
    oldGitPath: string,
    oldBytes: Buffer | null | typeof DIFF_SIDE_TOO_LARGE,
    newBytes: Buffer | null | typeof DIFF_SIDE_TOO_LARGE,
    changeType: DiffChangeType,
    includeOldPath: boolean,
    oldRef: string,
    newRef: string | undefined,
    newIsWorkingTree: boolean
  ): Promise<WorkspaceGitRefDiffEntry | null> {
    const absolutePath = path.resolve(repoRoot, newGitPath);
    const oldAbsolutePath = path.resolve(repoRoot, oldGitPath);
    if (
      !isPathWithinAnyDirectory(absolutePath, this.trustedRoots) ||
      !isPathWithinAnyDirectory(oldAbsolutePath, this.trustedRoots)
    ) {
      return null;
    }

    const entry = {
      path: this.relativePath(absolutePath),
      ...(includeOldPath
        ? {
            oldPath: this.relativePath(oldAbsolutePath),
          }
        : {}),
      changeType,
    };

    const mediaInfo =
      workspaceMediaInfoForPath(newGitPath) ??
      workspaceMediaInfoForPath(oldGitPath);
    if (mediaInfo) {
      const media = await this.buildMediaDiffSides(
        repoRoot,
        mediaInfo,
        newGitPath,
        oldGitPath,
        oldRef,
        newRef,
        oldBytes !== null,
        newBytes !== null,
        newIsWorkingTree
      );
      return media.tooLarge
        ? { ...entry, payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE }
        : {
            ...entry,
            payloadKind: DIFF_PAYLOAD_KINDS.MEDIA,
            media: media.media!,
          };
    }

    if (oldBytes === DIFF_SIDE_TOO_LARGE || newBytes === DIFF_SIDE_TOO_LARGE) {
      return { ...entry, payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE };
    }

    if (this.isBinaryBuffer(oldBytes) || this.isBinaryBuffer(newBytes)) {
      return {
        ...entry,
        payloadKind: DIFF_PAYLOAD_KINDS.BINARY,
      };
    }

    return {
      ...entry,
      payloadKind: DIFF_PAYLOAD_KINDS.TEXT,
      language: languageFromPath(absolutePath),
      oldContent: oldBytes?.toString("utf8") ?? "",
      newContent: newBytes?.toString("utf8") ?? "",
    };
  }

  // ── Git stage / unstage ──────────────────────────────────────────────────

  async stageFile(filePath: string): Promise<void> {
    const resolved = this.safeResolve(filePath);
    if (!resolved || this.isExactRoot(resolved)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);
    const relPath = toGitPath(this.relativeToRepo(lexicalPath, repoRoot));
    await this.runGitAction(
      ["-C", repoRoot, "add", "--", literalGitPathspec(relPath)],
      GIT_COMMAND_TIMEOUT_MS
    );
  }

  async unstageFile(filePath: string): Promise<void> {
    const resolved = this.safeResolve(filePath);
    if (!resolved || this.isExactRoot(resolved)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);
    const relPath = toGitPath(this.relativeToRepo(lexicalPath, repoRoot));
    await this.runGitAction(
      [
        "-C",
        repoRoot,
        "restore",
        "--staged",
        "--",
        literalGitPathspec(relPath),
      ],
      GIT_COMMAND_TIMEOUT_MS
    );
  }

  async discardFile(filePath: string): Promise<void> {
    const resolved = this.safeResolve(filePath);
    if (!resolved || this.isExactRoot(resolved)) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);

    const relPath = this.relativePath(resolved);
    const normalizedRelPath = normalizeScmPath(relPath);
    const status = await this.getRepoStatus(repoRoot);
    const fileStatus = status.files.find(
      (file) => normalizeScmPath(file.path) === normalizedRelPath
    );

    if (fileStatus?.kind === SCM_FILE_KINDS.UNTRACKED) {
      const lexicalPath = this.safeResolve(filePath, {
        preserveLexicalPath: true,
      });
      if (!lexicalPath) throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
      await fs.promises.rm(lexicalPath, { recursive: true, force: true });
      return;
    }

    await this.runGitAction(
      [
        "-C",
        repoRoot,
        "restore",
        "--worktree",
        "--",
        literalGitPathspec(
          toGitPath(this.relativeToRepo(lexicalPath, repoRoot))
        ),
      ],
      GIT_COMMAND_TIMEOUT_MS
    );
  }

  // ── Git commit ───────────────────────────────────────────────────────────

  async commit(message: string, repoId?: string): Promise<void> {
    if (!message.trim()) throw new Error("Commit message is required");
    const repoRoot = await this.resolveRepoRoot(repoId);
    await this.runGitAction(
      ["-C", repoRoot, "commit", "-m", message],
      GIT_NO_TIMEOUT
    );
  }

  // ── Git push ─────────────────────────────────────────────────────────────

  async push(repoId?: string): Promise<WorkspacePushResponse> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    const [branch, remote] = await Promise.all([
      this.currentBranch(repoRoot),
      this.currentRemote(repoRoot),
    ]);
    await this.runGitAction(["-C", repoRoot, "push"], GIT_NO_TIMEOUT);
    return { branch, remote };
  }

  // ── Commit message generation ────────────────────────────────────────────

  async generateCommitMessage(
    instructions?: string,
    repoId?: string
  ): Promise<CommitResult | null> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    const diffResult = await this.commitGenerator.getDiff(repoRoot);
    if (!diffResult) {
      return null;
    }

    const { message, prompt, cliCommand, workflowKey, runRef } =
      await this.commitGenerator.generateMessage(
        diffResult.diff,
        repoRoot,
        undefined,
        instructions,
        this.workspaceRoot
      );

    commitMessageGenerationTracker.setLastRecord({
      source: "workspace-viewer",
      workingDirectory: repoRoot,
      commands: diffResult.commands,
      output: diffResult.diff,
      staged: diffResult.staged,
      truncated: diffResult.truncated,
      includesUntrackedFiles: diffResult.includesUntrackedFiles,
      generatedAt: Date.now(),
      prompt,
      generatedMessage: message,
      cliCommand,
      workflowKey,
      runRef,
    });

    return {
      message,
      staged: diffResult.staged,
      truncated: diffResult.truncated,
    };
  }

  // ── Git pull ─────────────────────────────────────────────────────────────

  async pull(repoId?: string): Promise<WorkspacePullResponse> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    const [branch, remote] = await Promise.all([
      this.currentBranch(repoRoot),
      this.currentRemote(repoRoot),
    ]);
    await this.runGitAction(["-C", repoRoot, "pull"], GIT_NO_TIMEOUT);
    return { branch, remote };
  }

  // ── Git helpers ──────────────────────────────────────────────────────────

  /**
   * Run a git command the user asked for from the SCM pane. A failure is
   * rethrown carrying git's own explanation (a rejected push, a failing hook,
   * a merge conflict) so the route can hand it to the browser verbatim.
   *
   * An action that runs the repository's hooks (commit, push, pull) passes
   * `GIT_NO_TIMEOUT`: the hooks decide how long it takes, and a pre-push hook
   * may legitimately run a CI-length test suite.
   */
  private async runGitAction(
    args: readonly string[],
    timeoutMs: number
  ): Promise<void> {
    try {
      await execGit(args, { timeout: timeoutMs });
    } catch (err) {
      throw new Error(describeGitFailure(err));
    }
  }

  private async currentBranch(repoRoot: string): Promise<string> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", repoRoot, "branch", "--show-current"],
        { timeout: GIT_COMMAND_TIMEOUT_MS }
      );
      return stdout.trim() || "HEAD";
    } catch {
      return "HEAD";
    }
  }

  private async currentRemote(repoRoot: string): Promise<string> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", repoRoot, "remote"],
        { timeout: GIT_COMMAND_TIMEOUT_MS }
      );
      return stdout.trim().split("\n")[0] || "origin";
    } catch {
      return "origin";
    }
  }

  // ── Commit log ───────────────────────────────────────────────────────────

  async getFileHistory(
    requestedPath: string,
    offset = 0,
    pageSize?: number,
    historyId?: string,
    repoId?: string,
    nextOffset?: number,
    nextCursor?: string
  ): Promise<WorkspaceFileHistoryPageResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new WorkspaceTreeBadRequestError(
        "offset must be a non-negative integer"
      );
    }
    if (
      nextOffset !== undefined &&
      (!Number.isSafeInteger(nextOffset) || nextOffset < 0)
    ) {
      throw new WorkspaceTreeBadRequestError(
        "nextOffset must be a non-negative integer"
      );
    }
    if (nextCursor !== undefined && !isValidFileHistoryCursor(nextCursor)) {
      throw new WorkspaceTreeBadRequestError("nextCursor is invalid");
    }

    const resolved = this.safeResolve(requestedPath);
    if (!resolved) throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);
    const viewerPath = this.relativePath(resolved);
    void repoId;

    if (historyId !== undefined) {
      if (!isValidHistoryId(historyId)) {
        throw new WorkspaceTreeBadRequestError("historyId is invalid");
      }
      const snapshot = this.fileHistorySnapshots.get(historyId);
      if (!snapshot) throw new WorkspaceTreeExpiredError();
      if (
        !pathsEqual(snapshot.repoRoot, repoRoot) ||
        snapshot.requestedPath !== viewerPath
      ) {
        throw new WorkspaceTreeBadRequestError(
          "path does not match the history snapshot"
        );
      }
      return this.materializeFileHistoryPage(
        snapshot,
        offset,
        nextOffset,
        nextCursor
      );
    }

    const resolvedPageSize = this.resolveFileHistoryPageSize(pageSize);
    try {
      const stat = await fs.promises.stat(resolved);
      if (stat.isDirectory()) {
        throw new WorkspaceTreeBadRequestError("path must be a file");
      }
    } catch (error) {
      if (error instanceof WorkspaceTreeBadRequestError) throw error;
      // A deleted file can still have useful history, so an absent current
      // filesystem entry is allowed; Git remains the source of truth below.
    }

    const gitPath = toGitPath(this.relativeToRepo(lexicalPath, repoRoot));
    const headHash = await resolveCommit(repoRoot, "HEAD");
    const snapshot: FileHistorySnapshot = {
      historyId: this.fileHistorySnapshots.createId(),
      requestedPath: viewerPath,
      gitPath,
      repoRoot,
      headHash,
      pageSize: resolvedPageSize,
      lastAccessedAt: Date.now(),
      cursors: new Map(),
      pageCache: new Map(),
    };
    this.fileHistorySnapshots.set(snapshot.historyId, snapshot);

    try {
      return await this.materializeFileHistoryPage(
        snapshot,
        offset,
        nextOffset,
        nextCursor
      );
    } catch (error) {
      snapshot.walk?.dispose();
      this.fileHistorySnapshots.delete(snapshot.historyId);
      throw error;
    }
  }

  async getFileHistoryDiff(
    requestedPath: string,
    commit: string,
    repoId?: string
  ): Promise<WorkspaceFileHistoryDiffResponse> {
    const resolved = this.safeResolve(requestedPath);
    if (!resolved) throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    const { repoRoot, lexicalPath } =
      await this.requireRepoRootForPath(resolved);
    void repoId;

    const resolvedCommit = await resolveCommit(repoRoot, commit);

    const requestedGitPath = toGitPath(
      this.relativeToRepo(lexicalPath, repoRoot)
    );
    const changedFiles = await getChangedFilesWithBinaryStatus(repoRoot, [
      "show",
      "--format=",
      "--no-ext-diff",
      "--end-of-options",
      resolvedCommit,
    ]);
    const changedFile = changedFiles.find(
      (file) =>
        file.path === requestedGitPath || file.oldPath === requestedGitPath
    );
    if (!changedFile) {
      throw new WorkspaceTreeBadRequestError(
        "commit does not touch the requested path"
      );
    }

    const commitPath = changedFile.path;
    const parentPath = changedFile.oldPath ?? commitPath;
    const commitAbsolutePath = path.resolve(repoRoot, commitPath);
    const parentAbsolutePath = path.resolve(repoRoot, parentPath);
    if (
      !isPathWithinAnyDirectory(commitAbsolutePath, this.trustedRoots) ||
      !isPathWithinAnyDirectory(parentAbsolutePath, this.trustedRoots)
    ) {
      throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    }

    const changeType = this.diffChangeType(changedFile.status);
    const mediaInfo =
      workspaceMediaInfoForPath(commitPath) ??
      workspaceMediaInfoForPath(parentPath);
    if (mediaInfo) {
      const media = await this.buildMediaDiffSides(
        repoRoot,
        mediaInfo,
        commitPath,
        parentPath,
        `${resolvedCommit}^`,
        resolvedCommit,
        changedFile.status !== "A",
        changedFile.status !== "D",
        false
      );
      const commitInfo = await getCommitInfo(repoRoot, resolvedCommit);
      const entry: WorkspaceGitRefDiffEntry = media.tooLarge
        ? {
            path: this.relativePath(commitAbsolutePath),
            oldPath: this.relativePath(parentAbsolutePath),
            changeType,
            payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE,
          }
        : {
            path: this.relativePath(commitAbsolutePath),
            oldPath: this.relativePath(parentAbsolutePath),
            changeType,
            payloadKind: DIFF_PAYLOAD_KINDS.MEDIA,
            media: media.media!,
          };
      return {
        ...commitInfo,
        ...entry,
        oldPath: this.relativePath(parentAbsolutePath),
      };
    }

    const [oldBytes, newBytes, commitInfo] = await Promise.all([
      this.readGitDiffBytes(repoRoot, `${resolvedCommit}^`, parentPath),
      this.readGitDiffBytes(repoRoot, resolvedCommit, commitPath),
      getCommitInfo(repoRoot, resolvedCommit),
    ]);
    const entry = await this.buildGitRefDiffEntry(
      repoRoot,
      commitPath,
      parentPath,
      oldBytes,
      newBytes,
      changeType,
      true,
      `${resolvedCommit}^`,
      resolvedCommit,
      false
    );
    if (!entry) throw new Error(WORKSPACE_VIEWER_PATH_NOT_ALLOWED);
    return {
      ...commitInfo,
      ...entry,
      oldPath: this.relativePath(parentAbsolutePath),
    };
  }

  private resolveFileHistoryPageSize(requestedPageSize?: number): number {
    if (requestedPageSize === undefined) {
      return WORKSPACE_FILE_HISTORY_DEFAULT_PAGE_SIZE;
    }
    if (!Number.isSafeInteger(requestedPageSize) || requestedPageSize < 1) {
      throw new WorkspaceTreeBadRequestError(
        "pageSize must be a positive integer"
      );
    }
    return Math.min(WORKSPACE_FILE_HISTORY_MAX_PAGE_SIZE, requestedPageSize);
  }

  private async materializeFileHistoryPage(
    snapshot: FileHistorySnapshot,
    offset: number,
    requestedNextOffset?: number,
    requestedNextCursor?: string
  ): Promise<WorkspaceFileHistoryPageResponse> {
    const deadline = Date.now() + this.fileHistoryPageTimeoutMs;
    const rawOffset = requestedNextOffset ?? offset;
    let position = rawOffset;
    let pageCacheKey = `offset:${rawOffset}`;
    if (requestedNextCursor !== undefined) {
      const cursorState = snapshot.cursors.get(requestedNextCursor);
      if (!cursorState) {
        throw new WorkspaceTreeBadRequestError("nextCursor is invalid");
      }
      pageCacheKey = `cursor:${requestedNextCursor}`;
      const cachedPage = snapshot.pageCache.get(pageCacheKey);
      if (cachedPage) return cachedPage;
      position = cursorState.rawOffset;
    } else {
      const cachedPage = snapshot.pageCache.get(pageCacheKey);
      if (cachedPage) return cachedPage;
    }
    let hasMore = false;
    const entryRows: FileHistoryCommitInfo[] = [];
    while (entryRows.length <= snapshot.pageSize) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        if (entryRows.length === 0) {
          throw new Error("Git file history timed out; retry the request");
        }
        hasMore = true;
        break;
      }
      if (!snapshot.walk) {
        const liveWalks = [...this.fileHistorySnapshots.values()].filter(
          (candidate) => candidate.walk
        );
        if (liveWalks.length >= FILE_HISTORY_MAX_LIVE_WALKS) {
          const evictedWalk = liveWalks.find(
            (candidate) => candidate !== snapshot
          );
          if (evictedWalk) {
            evictedWalk.walk?.dispose();
            evictedWalk.walk = undefined;
          }
        }
        snapshot.walk = createFileHistoryCommitWalk(
          snapshot.repoRoot,
          snapshot.gitPath,
          snapshot.headHash,
          true
        );
      }
      let row: FileHistoryCommitInfo | undefined;
      try {
        row = await snapshot.walk.readAt(position, remainingMs);
      } catch (error) {
        if (
          entryRows.length === 0 ||
          !(error instanceof Error) ||
          !error.message.includes("timed out")
        ) {
          throw error;
        }
        hasMore = true;
        break;
      }
      if (!row) break;
      const oldAbsolute = path.resolve(snapshot.repoRoot, row.oldPath);
      const newAbsolute = path.resolve(snapshot.repoRoot, row.path);
      const isTrusted =
        isPathWithinAnyDirectory(oldAbsolute, this.trustedRoots) &&
        isPathWithinAnyDirectory(newAbsolute, this.trustedRoots);
      if (isTrusted && entryRows.length === snapshot.pageSize) {
        hasMore = true;
        break;
      }
      position++;
      if (isTrusted) entryRows.push(row);
    }
    const pageRows = entryRows.slice(0, snapshot.pageSize);
    const entries: WorkspaceFileHistoryEntry[] = pageRows.map((row) => {
      const oldAbsolute = path.resolve(snapshot.repoRoot, row.oldPath);
      const newAbsolute = path.resolve(snapshot.repoRoot, row.path);
      return {
        hash: row.hash,
        shortHash: row.shortHash,
        subject: row.subject,
        author: row.author,
        relativeDate: row.relativeDate,
        isHead: row.hash === snapshot.headHash,
        pushed: true,
        refs: classifyRefNames(row.refNames),
        isMerge: row.parentHashes.length > 1,
        parentHashes: row.parentHashes,
        path: this.relativePath(newAbsolute),
        oldPath: this.relativePath(oldAbsolute),
      } satisfies WorkspaceFileHistoryEntry;
    });
    const unpushedHashes = await this.getUnpushedHistoryHashes(
      snapshot.repoRoot,
      snapshot.headHash
    );
    for (const entry of entries) entry.pushed = !unpushedHashes.has(entry.hash);
    const response: WorkspaceFileHistoryPageResponse = {
      historyId: snapshot.historyId,
      pageSize: snapshot.pageSize,
      totalEntries: offset + entries.length,
      hasMore,
      offset,
      nextOffset: position,
      ...(hasMore ? { nextCursor: randomUUID() } : {}),
      entries,
    };
    if (response.nextCursor) {
      snapshot.cursors.set(response.nextCursor, {
        rawOffset: position,
      });
    }
    snapshot.pageCache.set(pageCacheKey, response);
    return response;
  }

  private async materializeCommitLogPage(
    snapshot: CommitLogSnapshot,
    offset: number
  ): Promise<WorkspaceCommitLogResponse> {
    const rows = snapshot.tipHash
      ? await getRecentCommits(
          snapshot.repoRoot,
          snapshot.pageSize + 1,
          offset,
          snapshot.tipHash,
          true
        )
      : [];
    const pageRows = rows.slice(0, snapshot.pageSize);
    const unpushedHashes = snapshot.tipHash
      ? await this.getUnpushedHistoryHashes(snapshot.repoRoot, snapshot.tipHash)
      : new Set<string>();
    const commits: WorkspaceCommitLogEntry[] = pageRows.map((commit) => ({
      hash: commit.hash,
      shortHash: commit.shortHash,
      subject: commit.subject,
      author: commit.author,
      relativeDate: commit.relativeDate,
      isHead: snapshot.headHash !== null && commit.hash === snapshot.headHash,
      pushed: !unpushedHashes.has(commit.hash),
      isMerge: commit.parentHashes.length > 1,
      parentHashes: commit.parentHashes,
      refs: classifyRefNames(commit.refNames),
    }));
    return {
      historyId: snapshot.historyId,
      pageSize: snapshot.pageSize,
      totalEntries: snapshot.totalEntries,
      offset,
      commits,
      hasMore: rows.length > snapshot.pageSize,
      currentBranch: snapshot.currentBranch,
      detached: snapshot.detached,
    };
  }

  private async getUnpushedHistoryHashes(
    repoRoot: string,
    headHash: string
  ): Promise<Set<string>> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", repoRoot, "rev-list", "--no-walk", `@{upstream}..${headHash}`],
        { timeout: GIT_COMMAND_TIMEOUT_MS }
      );
      return new Set(stdout.trim().split("\n").filter(Boolean));
    } catch {
      return new Set();
    }
  }

  async getCommitLog(
    skip = 0,
    limit = 30,
    branchHint?: string,
    repoId?: string,
    historyId?: string
  ): Promise<WorkspaceCommitLogResponse> {
    if (!Number.isSafeInteger(skip) || skip < 0) {
      throw new WorkspaceTreeBadRequestError(
        "skip must be a non-negative integer"
      );
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new WorkspaceTreeBadRequestError(
        "limit must be a positive integer"
      );
    }

    const repoRoot = await this.resolveRepoRoot(repoId);

    // When detached, the caller passes the branch it came from so the branch's
    // newer ("ahead") commits stay visible instead of vanishing behind HEAD.
    // The hint is a plain ref name validated against existing local branches to
    // avoid feeding arbitrary input to git as a revision.
    const safeBranch = await this.resolveBranchHint(branchHint, repoRoot);

    if (historyId !== undefined) {
      if (!isValidHistoryId(historyId)) {
        throw new WorkspaceTreeBadRequestError("historyId is invalid");
      }
      const snapshot = this.commitLogSnapshots.get(historyId);
      if (!snapshot) throw new WorkspaceTreeExpiredError();
      const { detached } = await this.getCommitLogMetadata(repoRoot);
      if (
        !pathsEqual(snapshot.repoRoot, repoRoot) ||
        snapshot.branchHint !== safeBranch ||
        snapshot.detached !== detached
      ) {
        throw new WorkspaceTreeBadRequestError(
          "context does not match the history snapshot"
        );
      }
      if (skip % snapshot.pageSize !== 0) {
        throw new WorkspaceTreeBadRequestError(
          "skip must be aligned to pageSize"
        );
      }
      if (snapshot.totalEntries !== undefined && skip > snapshot.totalEntries) {
        throw new WorkspaceTreeBadRequestError(
          "skip is outside the commit history"
        );
      }
      return this.materializeCommitLogPage(snapshot, skip);
    }

    const metadata = await this.getCommitLogMetadata(repoRoot);
    let tipHash = "";
    try {
      tipHash = await resolveCommit(repoRoot, safeBranch ?? "HEAD");
    } catch {
      // An unborn repository has no history to page through.
    }
    const totalEntries = tipHash
      ? await this.countCommitHistory(repoRoot, tipHash)
      : 0;

    const snapshot: CommitLogSnapshot = {
      historyId: this.commitLogSnapshots.createId(),
      repoRoot,
      branchHint: safeBranch,
      tipHash,
      headHash: metadata.headHash,
      detached: metadata.detached,
      currentBranch: metadata.currentBranch,
      pageSize: limit,
      totalEntries,
      lastAccessedAt: Date.now(),
    };
    this.commitLogSnapshots.set(snapshot.historyId, snapshot);

    if (skip % snapshot.pageSize !== 0) {
      throw new WorkspaceTreeBadRequestError(
        "skip must be aligned to pageSize"
      );
    }
    if (snapshot.totalEntries !== undefined && skip > snapshot.totalEntries) {
      throw new WorkspaceTreeBadRequestError(
        "skip is outside the commit history"
      );
    }
    return this.materializeCommitLogPage(snapshot, skip);
  }

  protected async countCommitHistory(
    repoRoot: string,
    tipHash: string
  ): Promise<number | undefined> {
    try {
      const { stdout } = await this.readCommitCount(repoRoot, tipHash);
      const count = Number.parseInt(stdout.trim(), 10);
      return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
    } catch {
      return undefined;
    }
  }

  protected async readCommitCount(
    repoRoot: string,
    tipHash: string
  ): Promise<{ stdout: string; stderr: string }> {
    const { stdout, stderr } = await execFileAsync(
      "git",
      ["-C", repoRoot, "rev-list", "--count", tipHash],
      { timeout: GIT_COMMAND_TIMEOUT_MS }
    );
    return { stdout, stderr };
  }

  private async getCommitLogMetadata(repoRoot: string): Promise<{
    detached: boolean;
    currentBranch: string | null;
    headHash: string | null;
  }> {
    const [branchName, headHashResult] = await Promise.allSettled([
      execFileAsync("git", ["-C", repoRoot, "branch", "--show-current"], {
        timeout: GIT_COMMAND_TIMEOUT_MS,
      }),
      execFileAsync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
        timeout: GIT_COMMAND_TIMEOUT_MS,
      }),
    ]);

    const rawBranch =
      branchName.status === PROMISE_SETTLED_STATUSES.FULFILLED
        ? branchName.value.stdout.trim()
        : "HEAD";
    const detached = rawBranch === "" || rawBranch === "HEAD";
    const currentBranch = detached ? null : rawBranch;
    const headHash =
      headHashResult.status === PROMISE_SETTLED_STATUSES.FULFILLED
        ? headHashResult.value.stdout.trim()
        : null;

    return { detached, currentBranch, headHash };
  }

  /**
   * Validates a branch hint against the repo's local branches. Returns the
   * branch name when it exists, otherwise undefined (falls back to HEAD).
   */
  private async resolveBranchHint(
    branchHint: string | undefined,
    repoRoot: string
  ): Promise<string | undefined> {
    const name = branchHint?.trim();
    if (!name) return undefined;
    try {
      await execFileAsync(
        "git",
        [
          "-C",
          repoRoot,
          "show-ref",
          "--verify",
          "--quiet",
          `refs/heads/${name}`,
        ],
        { timeout: GIT_COMMAND_TIMEOUT_MS }
      );
      return name;
    } catch {
      return undefined;
    }
  }

  // ── Checkout ─────────────────────────────────────────────────────────────

  async checkoutCommit(
    hash: string,
    repoId?: string
  ): Promise<{ detached: boolean }> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    // Validate the hash exists as a commit object
    await execFileAsync(
      "git",
      ["-C", repoRoot, "cat-file", "-e", `${hash}^{commit}`],
      { timeout: GIT_COMMAND_TIMEOUT_MS }
    );
    await execFileAsync("git", ["-C", repoRoot, "checkout", hash], {
      timeout: getGitMutationTimeoutMs(),
    });
    return { detached: true };
  }

  async checkoutBranch(
    branch: string,
    repoId?: string
  ): Promise<{ branch: string }> {
    const name = branch.trim();
    if (!name || name.startsWith("-")) {
      throw new Error("Invalid branch name");
    }
    const repoRoot = await this.resolveRepoRoot(repoId);
    const localBranch = await this.resolveBranchHint(name, repoRoot);
    if (!localBranch) {
      throw new Error("Branch does not exist");
    }
    await execFileAsync("git", ["-C", repoRoot, "checkout", localBranch], {
      timeout: getGitMutationTimeoutMs(),
    });
    return { branch: localBranch };
  }

  // ── Git ref diff ──────────────────────────────────────────────────────────

  private resolveGitRefDiff(ref: string): GitRefDiffResolution {
    if (ref === GIT_REF_DIFF_REFS.WORKING_TREE) {
      return {
        kind: GIT_REF_DIFF_KINDS.WORKING_TREE,
        sources: { baseRef: ":", targetIsWorkingTree: true },
        changedFilesArgs: ["diff"],
      };
    }
    if (ref === GIT_REF_DIFF_REFS.STAGED) {
      return {
        kind: GIT_CHANGE_KINDS.STAGED,
        sources: {
          baseRef: "HEAD",
          targetRef: ":",
          targetIsWorkingTree: false,
        },
        changedFilesArgs: ["diff", "--cached"],
      };
    }
    if (ref.startsWith(GIT_REF_DIFF_REFS.STASH_PREFIX)) {
      const index = parseInt(
        ref.slice(GIT_REF_DIFF_REFS.STASH_PREFIX.length),
        10
      );
      if (!Number.isFinite(index)) {
        throw new Error(`Invalid stash ref: ${ref}`);
      }
      const stashRef = `stash@{${index}}`;
      return {
        kind: GIT_REF_DIFF_KINDS.STASH,
        sources: {
          baseRef: `${stashRef}^1`,
          targetRef: stashRef,
          targetIsWorkingTree: false,
        },
        changedFilesArgs: ["stash", "show", stashRef],
        stashIndex: index,
      };
    }

    const hash = ref.startsWith("~") ? ref.slice(1) : ref;
    return {
      kind: "commit",
      sources: {
        baseRef: `${hash}^`,
        targetRef: hash,
        targetIsWorkingTree: false,
      },
      changedFilesArgs: [
        "show",
        "--format=",
        "--no-ext-diff",
        "--end-of-options",
        hash,
      ],
      commitHash: hash,
    };
  }

  private diffChangeType(status: string): DiffChangeType {
    const statusCode = status[0];
    const changeTypes: Record<string, DiffChangeType> = {
      A: DIFF_CHANGE_TYPES.CREATED,
      C: DIFF_CHANGE_TYPES.RENAMED,
      D: DIFF_CHANGE_TYPES.DELETED,
      R: DIFF_CHANGE_TYPES.RENAMED,
    };
    return changeTypes[statusCode ?? ""] ?? DIFF_CHANGE_TYPES.MODIFIED;
  }

  private async readWorkingTreeDiffBytes(
    repoRoot: string,
    gitPath: string,
    changeType: DiffChangeType
  ): Promise<Buffer | null | typeof DIFF_SIDE_TOO_LARGE> {
    if (changeType === DIFF_CHANGE_TYPES.DELETED) return null;
    const resolvedPath = this.safeResolve(path.join(repoRoot, gitPath));
    if (!resolvedPath) return null;
    return this.readWorkingTreeFileDiffBytes(resolvedPath);
  }

  private async readWorkingTreeFileDiffBytes(
    absolutePath: string
  ): Promise<Buffer | null | typeof DIFF_SIDE_TOO_LARGE> {
    try {
      const stat = await fs.promises.stat(absolutePath);
      if (stat.size > this.diffSideMaxBytes) return DIFF_SIDE_TOO_LARGE;
      return await fs.promises.readFile(absolutePath);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)
      ) {
        return null;
      }
      throw error;
    }
  }

  private async readGitDiffBytes(
    repoRoot: string,
    ref: string,
    gitPath: string
  ): Promise<Buffer | null | typeof DIFF_SIDE_TOO_LARGE> {
    try {
      return await getBlobBytes(repoRoot, ref, gitPath, this.diffSideMaxBytes);
    } catch (error) {
      if (error instanceof GitBlobTooLargeError) return DIFF_SIDE_TOO_LARGE;
      throw error;
    }
  }

  private async buildNonTextDiffEntries(
    repoRoot: string,
    changedFiles: readonly GitChangedFile[],
    sources: NonTextDiffSources
  ): Promise<WorkspaceGitRefDiffResponse["nonTextEntries"]> {
    const binaryFiles = changedFiles.filter((file) => file.isBinary);
    const resolvedSources = await this.resolveMediaDiffSources(
      repoRoot,
      sources,
      binaryFiles
    );
    const entries = await mapWithBoundedConcurrency(
      binaryFiles,
      8,
      async (file) => {
        const absolutePath = path.resolve(repoRoot, file.path);
        if (!isPathWithinAnyDirectory(absolutePath, this.trustedRoots)) {
          return null;
        }

        const changeType = this.diffChangeType(file.status);
        const oldGitPath = file.oldPath ?? file.path;
        const mediaInfo =
          workspaceMediaInfoForPath(file.path) ??
          workspaceMediaInfoForPath(oldGitPath);
        if (mediaInfo) {
          const media = await this.buildMediaDiffSides(
            repoRoot,
            mediaInfo,
            file.path,
            oldGitPath,
            resolvedSources.baseRef,
            sources.targetIsWorkingTree
              ? undefined
              : (resolvedSources.targetRef ?? "HEAD"),
            file.status !== "A",
            file.status !== "D",
            sources.targetIsWorkingTree
          );
          const viewerPath = this.relativePath(absolutePath);
          const viewerOldPath = file.oldPath
            ? this.relativePath(path.resolve(repoRoot, file.oldPath))
            : undefined;
          return media.tooLarge
            ? {
                path: viewerPath,
                oldPath: viewerOldPath,
                changeType,
                payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE,
              }
            : {
                path: viewerPath,
                oldPath: viewerOldPath,
                changeType,
                payloadKind: DIFF_PAYLOAD_KINDS.MEDIA,
                media: media.media!,
              };
        }
        const oldBytes =
          file.status === "A"
            ? null
            : await this.readGitDiffBytes(
                repoRoot,
                sources.baseRef,
                oldGitPath
              );
        const newBytes =
          file.status === "D"
            ? null
            : sources.targetIsWorkingTree
              ? await this.readWorkingTreeDiffBytes(
                  repoRoot,
                  file.path,
                  changeType
                )
              : await this.readGitDiffBytes(
                  repoRoot,
                  sources.targetRef ?? "HEAD",
                  file.path
                );
        const viewerPath = this.relativePath(absolutePath);
        const viewerOldPath = file.oldPath
          ? this.relativePath(path.resolve(repoRoot, file.oldPath))
          : undefined;

        if (
          oldBytes === DIFF_SIDE_TOO_LARGE ||
          newBytes === DIFF_SIDE_TOO_LARGE
        ) {
          return {
            path: viewerPath,
            oldPath: viewerOldPath,
            changeType,
            payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE,
          };
        }

        return {
          path: viewerPath,
          oldPath: viewerOldPath,
          changeType,
          payloadKind: DIFF_PAYLOAD_KINDS.BINARY,
        };
      }
    );
    return entries.filter(
      (entry): entry is NonNullable<typeof entry> => entry !== null
    );
  }

  private resolveGitRefDiffPageSize(requestedPageSize?: number): number {
    if (requestedPageSize === undefined) {
      return WORKSPACE_GIT_REF_DIFF_DEFAULT_PAGE_SIZE;
    }
    if (
      !Number.isSafeInteger(requestedPageSize) ||
      requestedPageSize < WORKSPACE_GIT_REF_DIFF_MIN_PAGE_SIZE
    ) {
      throw new WorkspaceTreeBadRequestError(
        "pageSize must be a positive integer"
      );
    }
    return Math.min(WORKSPACE_GIT_REF_DIFF_MAX_PAGE_SIZE, requestedPageSize);
  }

  private isVisibleGitChangedFile(
    repoRoot: string,
    file: GitChangedFile
  ): boolean {
    const newAbsolutePath = path.resolve(repoRoot, file.path);
    const oldAbsolutePath = path.resolve(repoRoot, file.oldPath ?? file.path);
    return (
      isPathWithinAnyDirectory(newAbsolutePath, this.trustedRoots) &&
      isPathWithinAnyDirectory(oldAbsolutePath, this.trustedRoots)
    );
  }

  private async pageGitRefDiffSnapshot({
    offset,
    pageSize,
    diffId,
    mismatchMessage,
    resolve,
    load,
  }: {
    offset: number;
    pageSize?: number;
    diffId?: string;
    mismatchMessage: string;
    resolve: () => Promise<{ ref: string; repoRoot: string }>;
    load: (repoRoot: string) => Promise<{
      changedFiles: GitChangedFile[];
      sources: NonTextDiffSources;
      commitInfo?: WorkspaceGitRefDiffPageResponse["commitInfo"];
    }>;
  }): Promise<WorkspaceGitRefDiffPageResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new WorkspaceTreeBadRequestError(
        "offset must be a non-negative integer"
      );
    }

    const { ref, repoRoot } = await resolve();
    let snapshot: GitRefDiffSnapshot;

    if (diffId !== undefined) {
      if (!isValidHistoryId(diffId)) {
        throw new WorkspaceTreeBadRequestError("diffId is invalid");
      }
      const existing = this.gitRefDiffSnapshots.get(diffId);
      if (!existing) throw new WorkspaceTreeExpiredError();
      if (existing.ref !== ref || !pathsEqual(existing.repoRoot, repoRoot)) {
        throw new WorkspaceTreeBadRequestError(mismatchMessage);
      }
      snapshot = existing;
    } else {
      const resolvedPageSize = this.resolveGitRefDiffPageSize(pageSize);
      const resolution = await load(repoRoot);
      const visibleChangedFiles = resolution.changedFiles
        .filter((file) => this.isVisibleGitChangedFile(repoRoot, file))
        .map((file) => Object.freeze({ ...file }));
      snapshot = Object.freeze({
        diffId: this.gitRefDiffSnapshots.createId(),
        ref,
        repoRoot,
        pageSize: resolvedPageSize,
        sources: Object.freeze({ ...resolution.sources }),
        changedFiles: Object.freeze(visibleChangedFiles),
        ...("commitInfo" in resolution
          ? {
              commitInfo: resolution.commitInfo
                ? Object.freeze({ ...resolution.commitInfo })
                : undefined,
            }
          : {}),
        lastAccessedAt: Date.now(),
      });
      this.gitRefDiffSnapshots.set(snapshot.diffId, snapshot);
    }

    return this.getGitRefDiffSnapshotPage(snapshot, offset);
  }

  /**
   * Git pathspecs that represent the same roots accepted by paged diffs.
   * `undefined` means a trusted root is the repo toplevel (so preserve Git's
   * unrestricted output); an empty array means this repo has no visible roots.
   */
  private getVisibleRepoPathspecs(repoRoot: string): string[] | undefined {
    const repo = path.resolve(repoRoot);
    const trustedRoots = this.trustedRoots.map((root) => path.resolve(root));
    if (trustedRoots.some((root) => isPathWithinDirectory(repo, root))) {
      return undefined;
    }

    const relativeRoots = trustedRoots
      .filter((root) => isPathWithinDirectory(root, repo))
      .map((root) => toGitPath(path.relative(repo, root)))
      .filter(Boolean);
    return [...new Set(relativeRoots)].map((root) => `:(literal)${root}/`);
  }

  private async buildGitRefDiffPageEntry(
    repoRoot: string,
    file: GitChangedFile,
    sources: NonTextDiffSources
  ): Promise<WorkspaceGitRefDiffEntry | null> {
    const oldGitPath = file.oldPath ?? file.path;
    const mediaInfo =
      workspaceMediaInfoForPath(file.path) ??
      workspaceMediaInfoForPath(oldGitPath);
    const changeType = this.diffChangeType(file.status);
    if (mediaInfo) {
      const media = await this.buildMediaDiffSides(
        repoRoot,
        mediaInfo,
        file.path,
        oldGitPath,
        sources.baseRef,
        sources.targetIsWorkingTree ? undefined : (sources.targetRef ?? "HEAD"),
        file.status !== "A",
        file.status !== "D",
        sources.targetIsWorkingTree
      );
      const absolutePath = path.resolve(repoRoot, file.path);
      const oldAbsolutePath = path.resolve(repoRoot, oldGitPath);
      const entryBase = {
        path: this.relativePath(absolutePath),
        ...(file.oldPath !== undefined
          ? { oldPath: this.relativePath(oldAbsolutePath) }
          : {}),
        changeType,
      };
      return media.tooLarge
        ? { ...entryBase, payloadKind: DIFF_PAYLOAD_KINDS.TOO_LARGE }
        : {
            ...entryBase,
            payloadKind: DIFF_PAYLOAD_KINDS.MEDIA,
            media: media.media!,
          };
    }
    const [oldBytes, newBytes] = await Promise.all([
      this.readGitDiffBytes(repoRoot, sources.baseRef, oldGitPath),
      sources.targetIsWorkingTree
        ? this.readWorkingTreeDiffBytes(
            repoRoot,
            file.path,
            this.diffChangeType(file.status)
          )
        : this.readGitDiffBytes(
            repoRoot,
            sources.targetRef ?? "HEAD",
            file.path
          ),
    ]);
    return this.buildGitRefDiffEntry(
      repoRoot,
      file.path,
      oldGitPath,
      oldBytes,
      newBytes,
      this.diffChangeType(file.status),
      file.oldPath !== undefined,
      sources.baseRef,
      sources.targetIsWorkingTree ? undefined : (sources.targetRef ?? "HEAD"),
      sources.targetIsWorkingTree
    );
  }

  async getGitRefDiffPage(
    ref: string,
    offset = 0,
    pageSize?: number,
    diffId?: string,
    repoId?: string
  ): Promise<WorkspaceGitRefDiffPageResponse> {
    return this.pageGitRefDiffSnapshot({
      offset,
      pageSize,
      diffId,
      mismatchMessage: "ref or repository does not match the diff snapshot",
      resolve: async () => ({
        ref,
        repoRoot: await this.resolveRepoRoot(repoId),
      }),
      load: async (repoRoot) => {
        const resolution = this.resolveGitRefDiff(ref);
        const [changedFiles, commitInfo] = await Promise.all([
          getChangedFilesWithBinaryStatus(
            repoRoot,
            resolution.changedFilesArgs
          ),
          resolution.commitHash
            ? getCommitInfo(repoRoot, resolution.commitHash)
            : Promise.resolve(undefined),
        ]);
        return { changedFiles, sources: resolution.sources, commitInfo };
      },
    });
  }

  private async getGitRefDiffSnapshotPage(
    snapshot: GitRefDiffSnapshot,
    offset: number
  ): Promise<WorkspaceGitRefDiffPageResponse> {
    if (offset % snapshot.pageSize !== 0) {
      throw new WorkspaceTreeBadRequestError(
        "offset must be aligned to pageSize"
      );
    }
    if (offset > snapshot.changedFiles.length) {
      throw new WorkspaceTreeBadRequestError(
        "offset is outside the git ref diff"
      );
    }

    const files = snapshot.changedFiles.slice(
      offset,
      offset + snapshot.pageSize
    );
    const sources = await this.resolveMediaDiffSources(
      snapshot.repoRoot,
      snapshot.sources,
      files
    );
    const entries = (
      await Promise.all(
        files.map((file) =>
          this.buildGitRefDiffPageEntry(snapshot.repoRoot, file, sources)
        )
      )
    ).filter((entry): entry is WorkspaceGitRefDiffEntry => entry !== null);
    return {
      diffId: snapshot.diffId,
      pageSize: snapshot.pageSize,
      totalEntries: snapshot.changedFiles.length,
      offset,
      entries,
      commitInfo: snapshot.commitInfo,
    };
  }

  async getGitRefDiff(
    ref: string,
    repoId?: string
  ): Promise<WorkspaceGitRefDiffResponse> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    const resolution = this.resolveGitRefDiff(ref);
    const pathspecs = this.getVisibleRepoPathspecs(repoRoot);
    const diffPathspecs = pathspecs?.length ? pathspecs : undefined;
    const unifiedDiffForNoVisibleRoots = pathspecs?.length === 0;

    if (resolution.kind === GIT_REF_DIFF_KINDS.WORKING_TREE) {
      const changedFiles = await getChangedFilesWithBinaryStatus(
        repoRoot,
        resolution.changedFilesArgs
      );
      const unsafeWorkingTreePathspecs = changedFiles
        .filter(
          (file) =>
            this.diffChangeType(file.status) !== DIFF_CHANGE_TYPES.DELETED &&
            !this.safeResolve(path.resolve(repoRoot, file.path))
        )
        .map((file) => `:(exclude,literal)${toGitPath(file.path)}`);
      const workingTreePathspecs = [
        ...(diffPathspecs ?? []),
        ...unsafeWorkingTreePathspecs,
      ];
      const unifiedDiff = unifiedDiffForNoVisibleRoots
        ? ""
        : await getWorkingTreeDiff(
            repoRoot,
            workingTreePathspecs.length ? workingTreePathspecs : undefined
          );
      return {
        unifiedDiff,
        nonTextEntries: await this.buildNonTextDiffEntries(
          repoRoot,
          changedFiles,
          resolution.sources
        ),
      };
    }
    if (resolution.kind === GIT_CHANGE_KINDS.STAGED) {
      const [unifiedDiff, changedFiles] = await Promise.all([
        unifiedDiffForNoVisibleRoots
          ? Promise.resolve("")
          : getStagedDiff(repoRoot, diffPathspecs),
        getChangedFilesWithBinaryStatus(repoRoot, resolution.changedFilesArgs),
      ]);
      return {
        unifiedDiff,
        nonTextEntries: await this.buildNonTextDiffEntries(
          repoRoot,
          changedFiles,
          resolution.sources
        ),
      };
    }
    if (resolution.kind === GIT_REF_DIFF_KINDS.STASH) {
      const stashIndex = resolution.stashIndex ?? 0;
      const [unifiedDiff, changedFiles] = await Promise.all([
        unifiedDiffForNoVisibleRoots
          ? Promise.resolve("")
          : getStashDiff(repoRoot, stashIndex, diffPathspecs),
        getChangedFilesWithBinaryStatus(repoRoot, resolution.changedFilesArgs),
      ]);
      return {
        unifiedDiff,
        nonTextEntries: await this.buildNonTextDiffEntries(
          repoRoot,
          changedFiles,
          resolution.sources
        ),
      };
    }
    // Treat as commit hash
    const hash = resolution.commitHash ?? "";
    const [unifiedDiff, commitInfo, changedFiles] = await Promise.all([
      unifiedDiffForNoVisibleRoots
        ? Promise.resolve("")
        : getCommitDiff(repoRoot, hash, diffPathspecs),
      getCommitInfo(repoRoot, hash),
      getChangedFilesWithBinaryStatus(repoRoot, resolution.changedFilesArgs),
    ]);
    return {
      unifiedDiff,
      commitInfo,
      nonTextEntries: await this.buildNonTextDiffEntries(
        repoRoot,
        changedFiles,
        resolution.sources
      ),
    };
  }

  /**
   * Start an unbuffered Git command for downloading a complete ref diff.
   * Returns null when the selected repo has no roots visible to this viewer.
   */
  async spawnGitRefDiffDownload(
    ref: string,
    repoId?: string
  ): Promise<GitRefDiffDownload | null> {
    const repoRoot = await this.resolveRepoRoot(repoId);
    const resolution = this.resolveGitRefDiff(ref);
    const pathspecs = this.getVisibleRepoPathspecs(repoRoot);
    if (pathspecs?.length === 0) return null;

    let command: string[];
    let untrackedSection = "";
    if (resolution.kind === GIT_REF_DIFF_KINDS.WORKING_TREE) {
      const changedFiles = await getChangedFilesWithBinaryStatus(
        repoRoot,
        resolution.changedFilesArgs
      );
      const unsafeWorkingTreePathspecs = changedFiles
        .filter(
          (file) =>
            this.diffChangeType(file.status) !== DIFF_CHANGE_TYPES.DELETED &&
            !this.safeResolve(path.resolve(repoRoot, file.path))
        )
        .map((file) => `:(exclude,literal)${toGitPath(file.path)}`);
      const workingTreePathspecs = [
        ...(pathspecs ?? []),
        ...unsafeWorkingTreePathspecs,
      ];
      const scopedPathspecs = workingTreePathspecs.length
        ? workingTreePathspecs
        : undefined;
      command = buildWorkingTreeDiffArgs(repoRoot, scopedPathspecs);
      try {
        untrackedSection = formatUntrackedFilesSection(
          await getWorkingTreeUntrackedFiles(repoRoot, scopedPathspecs)
        );
      } catch (err) {
        Log.warn(
          `[HostedWorkspaceViewerService] Failed to list untracked files for streamed diff in ${repoRoot}: ${getErrorMessage(err)}`
        );
      }
    } else if (resolution.kind === GIT_CHANGE_KINDS.STAGED) {
      command = buildStagedDiffArgs(repoRoot, pathspecs);
    } else if (resolution.kind === GIT_REF_DIFF_KINDS.STASH) {
      command = buildStashDiffArgs(
        repoRoot,
        resolution.stashIndex ?? 0,
        pathspecs
      );
    } else {
      const hash = resolution.commitHash ?? "";
      command = buildCommitDiffArgs(repoRoot, hash, pathspecs);
    }

    const process = spawn("git", command, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = new PassThrough();
    process.stdout.pipe(stdout, { end: false });
    process.once("close", (code) => {
      stdout.end(code === 0 ? untrackedSection : undefined);
    });
    return { process, stdout, stderr: process.stderr };
  }

  /** Return one page from a recorded worktree run's frozen branch diff. */
  async getWorktreeDiffPage(
    sourceCheckoutRoot: string,
    baseCommit: string,
    branchName: string,
    offset = 0,
    pageSize?: number,
    diffId?: string
  ): Promise<WorkspaceGitRefDiffPageResponse> {
    return this.pageGitRefDiffSnapshot({
      offset,
      pageSize,
      diffId,
      mismatchMessage: "worktree diff request does not match the diff snapshot",
      resolve: async () => {
        const absoluteRoot = path.resolve(sourceCheckoutRoot);
        const { repoRoot } = await this.requireRepoRootForPath(absoluteRoot);
        return {
          ref: `worktree:${JSON.stringify([absoluteRoot, baseCommit, branchName])}`,
          repoRoot,
        };
      },
      load: async (repoRoot) => {
        const branchRef = `refs/heads/${branchName}`;
        const [baseHashResult, targetHashResult] = await Promise.all([
          execFileAsync(
            "git",
            [
              "-C",
              repoRoot,
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${baseCommit}^{commit}`,
            ],
            { timeout: GIT_COMMAND_TIMEOUT_MS }
          ),
          execFileAsync(
            "git",
            [
              "-C",
              repoRoot,
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${branchRef}^{commit}`,
            ],
            { timeout: GIT_COMMAND_TIMEOUT_MS }
          ),
        ]);
        const baseRef = baseHashResult.stdout.trim();
        const targetRef = targetHashResult.stdout.trim();
        const changedFiles = await getChangedFilesWithBinaryStatus(repoRoot, [
          "diff",
          "--no-ext-diff",
          "--end-of-options",
          baseRef,
          targetRef,
        ]);
        return {
          changedFiles,
          sources: {
            baseRef,
            targetRef,
            targetIsWorkingTree: false,
          },
        };
      },
    });
  }

  dispose(): void {
    this.listingSnapshotCache.dispose();
    for (const snapshot of this.fileHistorySnapshots.values())
      snapshot.walk?.dispose();
    this.fileHistorySnapshots.clear();
    this.commitLogSnapshots.clear();
    this.gitRefDiffSnapshots.clear();
    this.searchSessions.dispose();
  }
}

function normalizeViewerPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function isValidListingId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}

function isValidHistoryId(value: string): boolean {
  return isValidListingId(value);
}

function isValidFileHistoryCursor(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}
