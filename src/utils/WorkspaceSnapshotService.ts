import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import * as Diff from "diff";
import { PATH_CONSTANTS } from "./ConfigurationUtils";
import type {
  SnapshotFileChange,
  PromptChangeType,
  WorkspaceSnapshot,
  WorkspaceSnapshotGitInfo,
  SnapshotRepoInfo,
} from "../types/OutputHistoryTypes";
import type {
  UndoFileInstruction,
  UndoResult,
} from "../types/WebviewMessageTypes";
import type { UnifiedDiffHunk } from "../types/CliOutputTypes";
import { Log } from "./Log";
import {
  FILE_OPERATION_KINDS,
  SNAPSHOT_BASE_SOURCES,
  SNAPSHOT_STRATEGIES,
  SNAPSHOT_UNAVAILABLE_REASONS,
  UNDO_FILE_ACTIONS,
  MAX_CONTENT_SIZE,
  LINE_ENDINGS,
  type SnapshotStrategy,
  type SnapshotUnavailableReason,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import {
  resolveNamedRelativePath,
  stripViewerPrefix,
  joinViewerPath,
} from "../platform/WorkspaceViewerPath";
import { discoverRepos, discoverReposCached } from "./WorkspaceRepoDiscovery";
import { isPathWithinDirectory } from "./PathSecurity";
import {
  execGit,
  getGitWholeRepoTimeoutMs,
  parseGitNameStatusZ,
  parseGitPorcelainV1Z,
} from "./GitUtils";
import { hasErrnoCode } from "./ErrorUtils";

/** Blob and metadata reads; whole-repo listings go through `execGit`. */
const execFileAsync = promisify(execFile);

/** Normalize Windows line endings to LF before diff computation. */
function normalizeLf(content: string): string {
  return content.replace(/\r\n/g, "\n");
}

/** Whether every line break in `content` is CRLF (and there is at least one). */
function usesCrlfThroughout(content: string): boolean {
  const lineBreaks = content.match(/\n/g)?.length ?? 0;
  return lineBreaks > 0 && content.match(/\r\n/g)?.length === lineBreaks;
}
const BINARY_CHECK_SIZE = 8 * 1024; // 8 KB

/** Artifact directories/files to always exclude in filesystem strategy */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  "coverage",
  ".nyc_output",
  ".cache",
  ".parcel-cache",
  "__pycache__",
  ".pytest_cache",
  ".venv",
  "venv",
  "target",
  "vendor",
  ".gradle",
  ".idea",
  PATH_CONSTANTS.CTRLYOKE_DIR,
  ".git",
]);

/**
 * Files never opened by a snapshot: compiled artifacts, and formats that are
 * binary by definition (media, archives, office/PDF documents, fonts,
 * executables), plus cloud-drive and shell stubs. Each would either be read in
 * full only to be dropped by `isBinary()`, or, on a sync client such as Google
 * Drive for Desktop or OneDrive Files On-Demand, downloaded by the read.
 */
const SKIPPED_FILE_EXTENSIONS = new Set([
  // Compiled artifacts
  ".pyc",
  ".class",
  ".o",
  ".obj",
  // Images
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".webp",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
  ".avif",
  ".psd",
  ".raw",
  ".cr2",
  ".nef",
  ".dng",
  // Audio
  ".mp3",
  ".wav",
  ".flac",
  ".aac",
  ".ogg",
  ".m4a",
  ".wma",
  ".opus",
  // Video
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".wmv",
  ".webm",
  ".m4v",
  ".flv",
  // Archives and disk images
  ".zip",
  ".7z",
  ".rar",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".zst",
  ".iso",
  ".dmg",
  ".jar",
  ".war",
  // Office and PDF documents
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".pages",
  ".numbers",
  // Fonts
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".eot",
  // Executables and libraries
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".msi",
  // Databases
  ".sqlite",
  ".db",
  // Cloud-drive document stubs (Google Drive for Desktop) and shell links
  ".gdoc",
  ".gsheet",
  ".gslides",
  ".gdraw",
  ".gform",
  ".gmap",
  ".gsite",
  ".gjam",
  ".lnk",
  ".url",
]);

/** Lowercased file names that are never opened by a snapshot. */
const SKIPPED_FILE_NAMES = new Set(["desktop.ini", "thumbs.db", ".ds_store"]);

/** True when a file is skipped by name alone, before any `stat` or read. */
function isSkippedByName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    SKIPPED_FILE_NAMES.has(lower) ||
    SKIPPED_FILE_EXTENSIONS.has(path.extname(lower))
  );
}

/**
 * Limits on one filesystem-strategy walk. The walk is a best-effort aid for
 * the diff/undo view on the step's critical path, so it gives up rather than
 * delay the step: see {@link SnapshotUnavailableError}.
 */
export interface FilesystemWalkBudget {
  /** Most files the walk will consider (each costs at least a `stat`). */
  readonly maxFiles: number;
  /** Most file content bytes the walk will read. */
  readonly maxBytesRead: number;
  /** Longest the walk may run, in milliseconds. */
  readonly maxDurationMs: number;
}

export const DEFAULT_FILESYSTEM_WALK_BUDGET: FilesystemWalkBudget = {
  maxFiles: 20_000,
  maxBytesRead: 64 * 1024 * 1024,
  maxDurationMs: 5_000,
};

/** Options for {@link WorkspaceSnapshotService.captureWorkspaceState}. */
export interface SnapshotCaptureOptions {
  /** Aborting it ends the capture at once with an `aborted` error. */
  readonly signal?: AbortSignal;
}

/**
 * Thrown when a capture cannot produce a complete state: the filesystem walk
 * hit a budget limit, or the capture was aborted. Callers treat it like any
 * other capture failure and skip the snapshot for that step. A partial state is
 * never returned, because a missing before-state file would read as created by
 * the step and its undo would delete it.
 */
export class SnapshotUnavailableError extends Error {
  constructor(
    readonly reason: SnapshotUnavailableReason,
    message: string
  ) {
    super(message);
    this.name = "SnapshotUnavailableError";
  }
}

function abortedCaptureError(): SnapshotUnavailableError {
  return new SnapshotUnavailableError(
    SNAPSHOT_UNAVAILABLE_REASONS.ABORTED,
    "Workspace snapshot capture was stopped"
  );
}

function throwIfCaptureAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortedCaptureError();
  }
}

/**
 * Enforces a {@link FilesystemWalkBudget} over one walk. The deadline and the
 * caller's abort both abort `signal`, which also cancels an in-flight
 * `readFile`, so a slow (e.g. downloading) file cannot outlast either.
 */
class FilesystemWalkTracker {
  private readonly controller = new AbortController();
  private readonly startedAt = Date.now();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onCallerAbort = () => this.stop(abortedCaptureError());
  private stopError: SnapshotUnavailableError | undefined;
  files = 0;
  bytesRead = 0;

  constructor(
    private readonly budget: FilesystemWalkBudget,
    private readonly callerSignal: AbortSignal | undefined
  ) {
    this.timer = setTimeout(
      () =>
        this.stop(
          this.limitError(SNAPSHOT_UNAVAILABLE_REASONS.DEADLINE, "time")
        ),
      budget.maxDurationMs
    );
    if (callerSignal?.aborted) {
      this.stop(abortedCaptureError());
    } else {
      callerSignal?.addEventListener("abort", this.onCallerAbort, {
        once: true,
      });
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  /** Throw the error that stopped the walk, if anything has. */
  throwIfStopped(): void {
    if (this.stopError) {
      throw this.stopError;
    }
  }

  /** Count one more file, throwing if that exceeds the file limit. */
  countFile(): void {
    this.throwIfStopped();
    this.files += 1;
    if (this.files > this.budget.maxFiles) {
      this.stop(
        this.limitError(SNAPSHOT_UNAVAILABLE_REASONS.FILE_COUNT, "file-count")
      );
      this.throwIfStopped();
    }
  }

  /** Reserve `bytes` of reading before it happens, throwing if over budget. */
  reserveBytes(bytes: number): void {
    this.throwIfStopped();
    this.bytesRead += bytes;
    if (this.bytesRead > this.budget.maxBytesRead) {
      this.stop(
        this.limitError(SNAPSHOT_UNAVAILABLE_REASONS.BYTES_READ, "bytes-read")
      );
      this.throwIfStopped();
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.callerSignal?.removeEventListener("abort", this.onCallerAbort);
  }

  private stop(error: SnapshotUnavailableError): void {
    if (this.stopError) {
      return;
    }
    this.stopError = error;
    this.controller.abort(error);
  }

  private limitError(
    reason: SnapshotUnavailableReason,
    label: string
  ): SnapshotUnavailableError {
    return new SnapshotUnavailableError(
      reason,
      `filesystem walk hit its ${label} limit after ${this.files} files, ` +
        `${this.bytesRead} bytes read and ${this.elapsedMs} ms ` +
        `(limits: ${this.budget.maxFiles} files, ${this.budget.maxBytesRead} bytes, ${this.budget.maxDurationMs} ms)`
    );
  }
}

interface RawFileState {
  contentHash: string; // SHA-256
  content?: string; // before-state content, under size limit
  isAtHead: boolean; // true only under git strategy
  isDeleted?: boolean;
}

/**
 * One capture unit: a single git repo or a filesystem root. `files` are keyed
 * by the path git/fs reports RELATIVE TO `root` (POSIX) — the same key used for
 * git pathspecs and `git show HEAD:<key>` — while `prefix`/`pathspec` map those
 * keys to folder-name-prefixed viewer paths for multi-root. Single-root uses a
 * single segment with `prefix: ""` and `pathspec: ""`, so its behavior is
 * byte-identical to the pre-multi-root implementation.
 */
export interface RawWorkspaceSegment {
  /** Folder-name prefix for viewer paths in this segment ("" for single-root/primary). */
  prefix: string;
  /** Absolute git toplevel (git segments) or root dir (filesystem segments). */
  root: string;
  /** The workspace root's path relative to `root` (POSIX); "" when the root IS `root`. */
  pathspec: string;
  strategy: SnapshotStrategy;
  git?: WorkspaceSnapshotGitInfo;
  /** Whether git status succeeded and found any dirty files. */
  dirty?: boolean;
  files: Map<string, RawFileState>;
}

export interface RawWorkspaceState {
  capturedAt: number;
  /** Primary segment's strategy, surfaced for back-compat single-root reads. */
  strategy: SnapshotStrategy;
  /** Primary segment's git info, surfaced for back-compat single-root reads. */
  git?: WorkspaceSnapshotGitInfo;
  segments: RawWorkspaceSegment[];
}

/** Convert OS-separator paths to POSIX for viewer paths and git pathspecs. */
function toPosixPath(p: string): string {
  return p.split(path.sep).join("/");
}

/**
 * A modified file that was clean at HEAD but too large to capture, so its
 * `beforeContent` must be read from the stored HEAD commit. See
 * `WorkspaceSnapshotService.enrichSnapshotBeforeContent`.
 */
function needsHeadBeforeContent(change: SnapshotFileChange): boolean {
  return (
    change.changeType === FILE_OPERATION_KINDS.MODIFIED &&
    change.baseSource === SNAPSHOT_BASE_SOURCES.GIT_HEAD &&
    change.beforeContent === undefined &&
    !change.contentCaptureSkipped
  );
}

interface SnapshotFileData {
  exists: boolean;
  content?: string;
  hash?: string;
}

function computeHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function isBinary(buffer: Buffer): boolean {
  const checkLength = Math.min(buffer.length, BINARY_CHECK_SIZE);
  for (let i = 0; i < checkLength; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Cheap change fingerprint for a file too large to capture. It never equals a
 * SHA-256 content hash, so a file crossing the size limit reads as changed.
 */
function statFingerprint(stat: fs.Stats): string {
  return `stat:${stat.size}:${stat.mtimeMs}`;
}

interface ReadFileForSnapshotOptions {
  /** Aborts an in-flight read; an abort is rethrown, never read as "skip". */
  readonly signal?: AbortSignal;
  /** Called with the byte count before content is read; may throw to refuse. */
  readonly reserveBytes?: (bytes: number) => void;
}

/**
 * Read a file for a snapshot, deciding from its name and `stat` before
 * opening it: skipped names return null, and files over `MAX_CONTENT_SIZE` get
 * a size + mtime fingerprint without being read. Only small, possibly-text
 * files are read, and those that turn out binary return null.
 */
async function readFileForSnapshot(
  filePath: string,
  options: ReadFileForSnapshotOptions = {}
): Promise<{ content?: string; hash: string } | null> {
  if (isSkippedByName(path.basename(filePath))) {
    return null;
  }
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }
  if (stat.size > MAX_CONTENT_SIZE) {
    return { hash: statFingerprint(stat) };
  }
  options.reserveBytes?.(stat.size);
  let buffer: Buffer;
  try {
    buffer = await fs.promises.readFile(filePath, { signal: options.signal });
  } catch {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof SnapshotUnavailableError
        ? options.signal.reason
        : abortedCaptureError();
    }
    return null;
  }
  if (isBinary(buffer)) {
    return null;
  }
  const content = buffer.toString("utf8");
  return { content, hash: computeHash(content) };
}

async function getSnapshotFileData(
  filePath: string
): Promise<SnapshotFileData> {
  try {
    await fs.promises.access(filePath, fs.constants.F_OK);
  } catch {
    return { exists: false };
  }

  const fileData = await readFileForSnapshot(filePath);
  if (!fileData) {
    return { exists: true };
  }
  return {
    exists: true,
    content: fileData.content,
    hash: fileData.hash,
  };
}

/** Parse .gitignore lines into simple matchers. Returns a function that checks if a relative path should be excluded. */
function buildGitignoreMatcher(
  gitignorePath: string
): (relPosix: string, isDir: boolean) => boolean {
  let lines: string[] = [];
  try {
    const raw = fs.readFileSync(gitignorePath, "utf8");
    lines = raw.split(/\r?\n/);
  } catch {
    return () => false;
  }

  const dirPatterns: string[] = [];
  const namePatterns: string[] = [];
  const globPatterns: RegExp[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    if (line.endsWith("/")) {
      // Directory pattern — strip trailing slash
      dirPatterns.push(line.slice(0, -1));
    } else if (line.includes("*")) {
      // Simple glob: match filename only
      const escaped = line
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]*");
      try {
        globPatterns.push(new RegExp(`^${escaped}$`));
      } catch {
        // ignore invalid pattern
      }
    } else {
      // Bare name — matches dir or file
      namePatterns.push(line);
    }
  }

  return (relPosix: string, isDir: boolean): boolean => {
    const parts = relPosix.split("/");
    const fileName = parts[parts.length - 1];

    // Check each directory segment against dirPatterns and namePatterns
    for (const segment of parts) {
      if (dirPatterns.includes(segment) || namePatterns.includes(segment)) {
        return true;
      }
    }

    // Glob patterns match filename
    for (const pattern of globPatterns) {
      if (pattern.test(fileName)) {
        return true;
      }
    }

    // For dirs also check dirPatterns on leaf
    if (isDir && dirPatterns.includes(fileName)) {
      return true;
    }

    return false;
  };
}

async function walkDirectory(
  dir: string,
  workspacePath: string,
  gitignoreMatcher: (relPosix: string, isDir: boolean) => boolean,
  result: Map<string, RawFileState>,
  tracker: FilesystemWalkTracker
): Promise<void> {
  tracker.throwIfStopped();
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    tracker.throwIfStopped();
    const fullPath = path.join(dir, entry.name);
    const relNative = path.relative(workspacePath, fullPath);
    const relPosix = relNative.replace(/\\/g, "/");

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }
      if (gitignoreMatcher(relPosix, true)) {
        continue;
      }
      await walkDirectory(
        fullPath,
        workspacePath,
        gitignoreMatcher,
        result,
        tracker
      );
    } else if (entry.isFile()) {
      if (isSkippedByName(entry.name)) {
        continue;
      }
      if (gitignoreMatcher(relPosix, false)) {
        continue;
      }
      tracker.countFile();
      const fileData = await readFileForSnapshot(fullPath, {
        signal: tracker.signal,
        reserveBytes: (bytes) => tracker.reserveBytes(bytes),
      });
      if (!fileData) {
        continue;
      }
      result.set(relPosix, {
        contentHash: fileData.hash,
        content: fileData.content,
        isAtHead: false,
      });
    }
  }
}

/**
 * Convert a forward-direction UnifiedDiffHunk[] to a reversed unified diff string
 * that can be passed to Diff.applyPatch() to undo a specific edit without affecting
 * any other edits to the file.
 *
 * Each hunk is reversed by:
 *  - Swapping old/new line counts in the @@ header
 *  - Turning '+' lines into '-' (they're in the current file; we remove them)
 *  - Turning '-' lines into '+' (they were in the old file; we restore them)
 *  - Leaving context lines unchanged
 */
function buildReversePatchString(hunks: UnifiedDiffHunk[]): string {
  let patch = "--- b\n+++ a\n";
  for (const hunk of hunks) {
    // Strip trailing empty context lines (" " — a bare space representing the file's
    // trailing newline). Diff.applyPatch fails on CRLF files when such a line is present
    // because the trailing empty string it implies is not part of jsdiff's line model.
    let lines = hunk.lines;
    let oldLines = hunk.oldLines;
    let newLines = hunk.newLines;
    while (lines.length > 0 && lines[lines.length - 1] === " ") {
      lines = lines.slice(0, -1);
      oldLines--;
      newLines--;
    }

    patch += `@@ -${hunk.newStart},${newLines} +${hunk.oldStart},${oldLines} @@\n`;
    for (const line of lines) {
      if (line.startsWith("+")) {
        patch += "-" + line.slice(1) + "\n";
      } else if (line.startsWith("-")) {
        patch += "+" + line.slice(1) + "\n";
      } else {
        patch += line + "\n";
      }
    }
  }
  return patch;
}

export class WorkspaceSnapshotService {
  /** Limits on each filesystem-strategy walk; tests shrink it in a subclass. */
  protected readonly filesystemWalkBudget: FilesystemWalkBudget =
    DEFAULT_FILESYSTEM_WALK_BUDGET;

  /**
   * Filesystem roots whose walk exceeded the budget, with the error it threw.
   * One service lives for one workflow run, so later captures of the same root
   * fail at once instead of paying the budget again on every step, and the
   * warning is logged once per run.
   */
  private readonly overBudgetFilesystemRoots = new Map<
    string,
    SnapshotUnavailableError
  >();

  private buildModifiedChange(
    viewerPath: string,
    repo: string | undefined,
    beforeState: RawFileState,
    afterState: SnapshotFileData
  ): SnapshotFileChange {
    const change: SnapshotFileChange = {
      path: viewerPath,
      repo,
      changeType: "modified" as PromptChangeType,
      baseSource: SNAPSHOT_BASE_SOURCES.CAPTURED_BEFORE,
      afterHash: afterState.hash,
    };

    if (beforeState.content !== undefined && afterState.content !== undefined) {
      change.beforeContent = beforeState.content;
      const patchResult = Diff.structuredPatch(
        "",
        "",
        normalizeLf(beforeState.content),
        normalizeLf(afterState.content)
      );
      if (patchResult.hunks.length > 0) {
        change.structuredPatch = patchResult.hunks as UnifiedDiffHunk[];
      }
      if (beforeState.content.includes("\r\n")) {
        change.lineEnding = "crlf";
      }
    } else {
      change.contentCaptureSkipped = true;
    }

    return change;
  }

  private async getGitSnapshotInfo(
    workspacePath: string
  ): Promise<WorkspaceSnapshotGitInfo | undefined> {
    try {
      const [{ stdout: headCommit }, { stdout: branchOutput }] =
        await Promise.all([
          execFileAsync("git", ["rev-parse", "HEAD"], {
            cwd: workspacePath,
          }),
          execFileAsync("git", ["branch", "--show-current"], {
            cwd: workspacePath,
          }),
        ]);

      const normalizedHeadCommit = headCommit.trim();
      if (!normalizedHeadCommit) {
        return undefined;
      }

      const normalizedBranch = branchOutput.trim();
      return normalizedBranch
        ? { headCommit: normalizedHeadCommit, branch: normalizedBranch }
        : { headCommit: normalizedHeadCommit };
    } catch {
      return undefined;
    }
  }

  /** Read a file's content at a specific commit, skipping binary/oversized blobs. */
  private async readGitBlob(
    workspacePath: string,
    commit: string,
    filePath: string
  ): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["show", `${commit}:${filePath}`],
        { cwd: workspacePath, maxBuffer: MAX_CONTENT_SIZE * 4 }
      );
      if (Buffer.byteLength(stdout, "utf8") > MAX_CONTENT_SIZE) {
        return undefined;
      }
      return stdout;
    } catch {
      return undefined;
    }
  }

  /**
   * True when a path's committed-after content is byte-identical to content
   * that was already dirty/untracked before the prompt ran. That means the
   * commit only persisted pre-existing work (e.g. the AI ran `git commit` on
   * changes a human made earlier) rather than content the prompt produced, so
   * it should not be attributed to this prompt's undo history.
   */
  private matchesPreExistingDirtyContent(
    beforeSeg: RawWorkspaceSegment,
    filePath: string,
    afterHash: string | undefined
  ): boolean {
    if (afterHash === undefined) {
      return false;
    }
    const dirtyBefore = beforeSeg.files.get(filePath);
    return dirtyBefore !== undefined && dirtyBefore.contentHash === afterHash;
  }

  /**
   * Diff the file trees between two commits to surface changes that were made
   * AND committed within a single prompt — the dirty-worktree comparison in
   * `computeSnapshotChanges` cannot see these because `git status --porcelain`
   * is clean both before and after the prompt runs.
   *
   * `skipPaths` excludes paths already represented in the dirty-file diff so a
   * file touched both as a leftover dirty edit and as part of a commit isn't
   * recorded twice.
   */
  private async getCommitRangeChanges(
    segment: RawWorkspaceSegment,
    beforeSeg: RawWorkspaceSegment,
    afterCommit: string,
    skipPaths: Set<string>
  ): Promise<SnapshotFileChange[]> {
    const beforeCommit = beforeSeg.git?.headCommit;
    if (!beforeCommit) {
      return [];
    }
    const workspacePath = segment.root;
    const repo = segment.prefix || undefined;
    const changes: SnapshotFileChange[] = [];
    let stdout: string;
    try {
      const diffArgs = [
        "diff",
        "-z",
        "--name-status",
        `${beforeCommit}..${afterCommit}`,
      ];
      // Scope the commit-range diff to this root's subtree so a repo shared by
      // multiple roots attributes each committed change to the right segment.
      if (segment.pathspec) {
        diffArgs.push("--", segment.pathspec);
      }
      const result = await execGit(diffArgs, {
        cwd: workspacePath,
        timeout: getGitWholeRepoTimeoutMs(),
      });
      stdout = result.stdout;
    } catch (err) {
      Log.warn(
        `[WorkspaceSnapshotService] git diff for commit range failed: ${err}`
      );
      return changes;
    }

    for (const entry of parseGitNameStatusZ(stdout)) {
      const status = entry.x;
      const filePath = entry.path;
      const oldPath = entry.originalPath;
      if (!filePath || skipPaths.has(filePath)) continue;
      // Defensive: keep only paths inside this segment's subtree.
      if (
        segment.pathspec &&
        filePath !== segment.pathspec &&
        !filePath.startsWith(`${segment.pathspec}/`)
      ) {
        continue;
      }
      const viewerPath = this.segmentViewerPath(segment, filePath);

      const statusChar = status?.[0];
      if (statusChar === "A") {
        const afterContent = await this.readGitBlob(
          workspacePath,
          afterCommit,
          filePath
        );
        const afterHash =
          afterContent !== undefined ? computeHash(afterContent) : undefined;
        if (
          this.matchesPreExistingDirtyContent(beforeSeg, filePath, afterHash)
        ) {
          continue;
        }
        changes.push({
          path: viewerPath,
          repo,
          changeType: "created",
          afterHash,
        });
      } else if (statusChar === "D") {
        const beforeContent = await this.readGitBlob(
          workspacePath,
          beforeCommit,
          filePath
        );
        const change: SnapshotFileChange = {
          path: viewerPath,
          repo,
          changeType: "deleted",
        };
        if (beforeContent !== undefined) {
          change.contentToRestore = beforeContent;
        } else {
          change.contentCaptureSkipped = true;
        }
        changes.push(change);
      } else if (statusChar === "M" || statusChar === "T") {
        const [beforeContent, afterContent] = await Promise.all([
          this.readGitBlob(workspacePath, beforeCommit, filePath),
          this.readGitBlob(workspacePath, afterCommit, filePath),
        ]);
        const afterHash =
          afterContent !== undefined ? computeHash(afterContent) : undefined;
        if (
          this.matchesPreExistingDirtyContent(beforeSeg, filePath, afterHash)
        ) {
          continue;
        }
        const change: SnapshotFileChange = {
          path: viewerPath,
          repo,
          changeType: "modified",
          baseSource: SNAPSHOT_BASE_SOURCES.GIT_HEAD,
          afterHash,
        };
        if (beforeContent !== undefined && afterContent !== undefined) {
          change.beforeContent = beforeContent;
          const patchResult = Diff.structuredPatch(
            "",
            "",
            normalizeLf(beforeContent),
            normalizeLf(afterContent)
          );
          if (patchResult.hunks.length > 0) {
            change.structuredPatch = patchResult.hunks as UnifiedDiffHunk[];
          }
          if (beforeContent.includes("\r\n")) {
            change.lineEnding = "crlf";
          }
        } else {
          change.contentCaptureSkipped = true;
        }
        changes.push(change);
      } else if ((status === "R" || status === "C") && oldPath) {
        if (status === "R" && !skipPaths.has(oldPath)) {
          const beforeContent = await this.readGitBlob(
            workspacePath,
            beforeCommit,
            oldPath
          );
          const deleted: SnapshotFileChange = {
            path: this.segmentViewerPath(segment, oldPath),
            repo,
            changeType: "deleted",
          };
          if (beforeContent !== undefined)
            deleted.contentToRestore = beforeContent;
          else deleted.contentCaptureSkipped = true;
          changes.push(deleted);
        }
        const afterContent = await this.readGitBlob(
          workspacePath,
          afterCommit,
          filePath
        );
        changes.push({
          path: viewerPath,
          repo,
          changeType: "created",
          afterHash:
            afterContent !== undefined ? computeHash(afterContent) : undefined,
        });
      }
      // Other statuses (copies, type changes outside M/T) are rare for AI-driven
      // edits and are intentionally left to the existing dirty-file diff, if any.
    }

    return changes;
  }

  async selectStrategy(workspacePath: string): Promise<SnapshotStrategy> {
    try {
      await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd: workspacePath,
      });
      return SNAPSHOT_STRATEGIES.GIT;
    } catch {
      return SNAPSHOT_STRATEGIES.FILESYSTEM;
    }
  }

  /**
   * Capture the workspace state for a later {@link computeSnapshotChanges}.
   *
   * @throws SnapshotUnavailableError when the filesystem walk exceeds
   *   {@link filesystemWalkBudget} or `options.signal` aborts. No partial
   *   state is returned.
   */
  async captureWorkspaceState(
    executionRoot: string,
    strategy: SnapshotStrategy,
    executionNamedRoots?: readonly ResolverWorkspaceFolder[],
    options: SnapshotCaptureOptions = {}
  ): Promise<RawWorkspaceState> {
    const capturedAt = Date.now();
    const { signal } = options;
    throwIfCaptureAborted(signal);

    // Single-root (0/1 named roots): keep unprefixed viewer paths, while
    // scoping git commands to the workspace subtree when it is nested in a repo.
    if (!executionNamedRoots || executionNamedRoots.length <= 1) {
      let root = executionRoot;
      let pathspec = "";
      if (strategy === SNAPSHOT_STRATEGIES.GIT) {
        const repos = await discoverRepos([
          { name: path.basename(executionRoot), fsPath: executionRoot },
        ]);
        const repo = repos[0];
        if (repo) {
          let realExecutionRoot = path.resolve(executionRoot);
          let realRepoRoot = path.resolve(repo.rootPath);
          try {
            realExecutionRoot = fs.realpathSync(executionRoot);
            realRepoRoot = fs.realpathSync(repo.rootPath);
          } catch {
            // Keep resolved paths if either root vanished during discovery.
          }
          if (realExecutionRoot !== realRepoRoot) {
            root = repo.rootPath;
            pathspec = toPosixPath(
              path.relative(realRepoRoot, realExecutionRoot)
            );
          }
        }
      }
      const seg = await this.captureSegment(root, strategy, pathspec, signal);
      return {
        capturedAt,
        strategy,
        git: seg.git,
        segments: [
          {
            prefix: "",
            root,
            pathspec,
            strategy,
            git: seg.git,
            dirty: seg.dirty,
            files: seg.files,
          },
        ],
      };
    }

    const segments = await this.captureMultiRootSegments(
      executionNamedRoots,
      signal
    );
    const primary = this.primarySegment(segments, executionRoot);
    return {
      capturedAt,
      strategy: primary?.strategy ?? strategy,
      git: primary?.git,
      segments,
    };
  }

  /**
   * Capture one repo/root: git dirty files (optionally scoped to a `pathspec`
   * subtree) or a filesystem walk. `files` are keyed by the path relative to
   * `root` (git-reported for git, root-relative for filesystem).
   */
  private async captureSegment(
    root: string,
    strategy: SnapshotStrategy,
    pathspec: string,
    signal: AbortSignal | undefined
  ): Promise<{
    git?: WorkspaceSnapshotGitInfo;
    dirty?: boolean;
    files: Map<string, RawFileState>;
  }> {
    const files = new Map<string, RawFileState>();
    let git: WorkspaceSnapshotGitInfo | undefined;
    let dirty: boolean | undefined;

    try {
      if (strategy === SNAPSHOT_STRATEGIES.GIT) {
        git = await this.getGitSnapshotInfo(root);
        let stdout = "";
        try {
          const args = [
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "-z",
          ];
          if (pathspec) {
            args.push("--", pathspec);
          }
          const result = await execGit(args, {
            cwd: root,
            timeout: getGitWholeRepoTimeoutMs(),
            signal,
          });
          stdout = result.stdout;
        } catch (err) {
          throwIfCaptureAborted(signal);
          // `dirty` stays undefined: that is how `computeSegmentChanges`
          // knows this segment's file map is unknown rather than clean.
          Log.warn(`[WorkspaceSnapshotService] git status failed: ${err}`);
          return { git, files };
        }

        const entries = parseGitPorcelainV1Z(stdout);
        dirty = entries.length > 0;
        for (const entry of entries) {
          throwIfCaptureAborted(signal);
          const { x, y, path: filePath, originalPath } = entry;
          if (!filePath) {
            continue;
          }
          // Defensive: git status honours the pathspec, but skip anything that
          // still falls outside the root's subtree so a shared repo's other
          // roots never leak into this segment.
          if (
            pathspec &&
            filePath !== pathspec &&
            !filePath.startsWith(`${pathspec}/`)
          ) {
            continue;
          }

          // isAtHead: true when the file exists in git HEAD (tracked, modified/deleted).
          // False for new/untracked (??) or newly staged (A) files.
          const isDeleted = x === "D" || y === "D";
          const isAtHead = !originalPath && x !== "?" && x !== "A" && y !== "?";

          if (isDeleted) {
            const headContent = git?.headCommit
              ? await this.readGitBlob(root, git.headCommit, filePath)
              : undefined;
            files.set(filePath, {
              contentHash:
                headContent !== undefined ? computeHash(headContent) : "",
              content: headContent,
              isAtHead: true,
              isDeleted: true,
            });
            continue;
          }

          const absPath = path.join(root, filePath);
          const fileData = await readFileForSnapshot(absPath, { signal });
          if (fileData) {
            files.set(filePath, {
              contentHash: fileData.hash,
              content: fileData.content,
              isAtHead,
            });
          }

          if (originalPath && (x === "R" || y === "R")) {
            const oldPath = originalPath;
            const oldHeadContent = git?.headCommit
              ? await this.readGitBlob(root, git.headCommit, oldPath)
              : undefined;
            files.set(oldPath, {
              contentHash:
                oldHeadContent !== undefined ? computeHash(oldHeadContent) : "",
              content: oldHeadContent,
              isAtHead: true,
              isDeleted: true,
            });
          }
        }
      } else {
        await this.walkFilesystemRoot(root, files, signal);
      }
    } catch (err) {
      // An incomplete capture must surface: an empty file map would read as
      // "nothing existed before the step" and turn undo into deletion.
      if (err instanceof SnapshotUnavailableError) {
        throw err;
      }
      Log.warn(`[WorkspaceSnapshotService] captureSegment error: ${err}`);
      return { git, files: new Map() };
    }

    return { git, dirty, files };
  }

  /**
   * Walk a non-git root into `files` within {@link filesystemWalkBudget}. A
   * root that already exceeded the budget in this run fails at once.
   */
  private async walkFilesystemRoot(
    root: string,
    files: Map<string, RawFileState>,
    signal: AbortSignal | undefined
  ): Promise<void> {
    const rootKey = path.resolve(root);
    const overBudget = this.overBudgetFilesystemRoots.get(rootKey);
    if (overBudget) {
      throw overBudget;
    }
    const gitignoreMatcher = buildGitignoreMatcher(
      path.join(root, ".gitignore")
    );
    const tracker = new FilesystemWalkTracker(
      this.filesystemWalkBudget,
      signal
    );
    try {
      await walkDirectory(root, root, gitignoreMatcher, files, tracker);
      // The deadline may have fired during the last read of the walk.
      tracker.throwIfStopped();
    } catch (err) {
      if (
        err instanceof SnapshotUnavailableError &&
        err.reason !== SNAPSHOT_UNAVAILABLE_REASONS.ABORTED
      ) {
        this.overBudgetFilesystemRoots.set(rootKey, err);
        Log.warn(
          `[WorkspaceSnapshotService] skipping the diff/undo snapshot for ${root}: ${err.message}. ` +
            "It stays off for this folder for the rest of the run; run `git init` there or open a narrower workspace folder to enable it."
        );
      }
      throw err;
    } finally {
      tracker.dispose();
    }
  }

  /**
   * Build one capture segment per workspace root: git segments (scoped to the
   * root's subtree of its discovered repo) for roots inside a repo, filesystem
   * segments otherwise. Two roots sharing a repo become two segments scoped by
   * their respective pathspecs, so files never double-count.
   */
  private async captureMultiRootSegments(
    namedRoots: readonly ResolverWorkspaceFolder[],
    signal: AbortSignal | undefined
  ): Promise<RawWorkspaceSegment[]> {
    const repos = await discoverRepos([...namedRoots]);
    const segments: RawWorkspaceSegment[] = [];

    for (const root of namedRoots) {
      throwIfCaptureAborted(signal);
      const rootAbs = path.resolve(root.fsPath);
      const repo = repos.find(
        (r) =>
          path.resolve(r.rootPath) === rootAbs ||
          isPathWithinDirectory(rootAbs, r.rootPath)
      );
      if (repo) {
        const pathspec = toPosixPath(
          path.relative(path.resolve(repo.rootPath), rootAbs)
        );
        const seg = await this.captureSegment(
          repo.rootPath,
          SNAPSHOT_STRATEGIES.GIT,
          pathspec,
          signal
        );
        segments.push({
          prefix: root.name,
          root: repo.rootPath,
          pathspec,
          strategy: SNAPSHOT_STRATEGIES.GIT,
          git: seg.git,
          dirty: seg.dirty,
          files: seg.files,
        });
      } else {
        const seg = await this.captureSegment(
          rootAbs,
          SNAPSHOT_STRATEGIES.FILESYSTEM,
          "",
          signal
        );
        segments.push({
          prefix: root.name,
          root: rootAbs,
          pathspec: "",
          strategy: SNAPSHOT_STRATEGIES.FILESYSTEM,
          git: undefined,
          dirty: undefined,
          files: seg.files,
        });
      }
    }

    return segments;
  }

  /** The segment corresponding to the primary root (for back-compat top-level fields). */
  private primarySegment(
    segments: RawWorkspaceSegment[],
    workspacePath: string
  ): RawWorkspaceSegment | undefined {
    const resolved = path.resolve(workspacePath);
    return (
      segments.find((s) => path.resolve(s.root) === resolved) ??
      segments.find((s) => isPathWithinDirectory(resolved, s.root)) ??
      segments[0]
    );
  }

  /** Folder-name-prefixed viewer path for a segment-relative (git-reported) path. */
  private segmentViewerPath(
    segment: RawWorkspaceSegment,
    segmentRelPath: string
  ): string {
    // git reports paths relative to the repo toplevel; strip the root's own
    // sub-path within that toplevel (`pathspec`), then re-prefix with the
    // root's folder name to reach the viewer-path form.
    const rootRel = stripViewerPrefix(segmentRelPath, segment.pathspec);
    return joinViewerPath(segment.prefix, rootRel);
  }

  /** Per-repo metadata for a WorkspaceSnapshot; undefined in single-root. */
  snapshotRepoInfos(state: RawWorkspaceState): SnapshotRepoInfo[] | undefined {
    if (state.segments.length <= 1) {
      return undefined;
    }
    return state.segments.map((segment) => ({
      prefix: segment.prefix,
      root: segment.root,
      rootRelative: segment.pathspec,
      strategy: segment.strategy,
      git: segment.git,
    }));
  }

  async computeSnapshotChanges(
    before: RawWorkspaceState,
    after: RawWorkspaceState,
    _workspacePath: string
  ): Promise<SnapshotFileChange[]> {
    const changes: SnapshotFileChange[] = [];
    for (const afterSeg of after.segments) {
      const beforeSeg =
        before.segments.find(
          (s) =>
            s.prefix === afterSeg.prefix &&
            path.resolve(s.root) === path.resolve(afterSeg.root)
        ) ??
        ({
          prefix: afterSeg.prefix,
          root: afterSeg.root,
          pathspec: afterSeg.pathspec,
          strategy: afterSeg.strategy,
          git: undefined,
          // A root first seen after the prompt had nothing dirty before it.
          dirty: false,
          files: new Map<string, RawFileState>(),
        } satisfies RawWorkspaceSegment);
      changes.push(...(await this.computeSegmentChanges(beforeSeg, afterSeg)));
    }
    return changes;
  }

  private async computeSegmentChanges(
    beforeSeg: RawWorkspaceSegment,
    afterSeg: RawWorkspaceSegment
  ): Promise<SnapshotFileChange[]> {
    const changes: SnapshotFileChange[] = [];
    const strategy = afterSeg.strategy;
    const workspacePath = afterSeg.root;
    const repo = afterSeg.prefix || undefined;
    const before = beforeSeg;
    const after = afterSeg;
    // Git-relative keys already surfaced, so the commit-range pass can skip them.
    const seenSegmentPaths = new Set<string>();

    // A failed `git status` leaves an empty file map. Before the prompt, that
    // map would read as a clean tree, so every file already dirty would look
    // created or modified by the prompt and its undo would revert work the
    // prompt never touched: only the commit range can be trusted. After the
    // prompt, the files dirty beforehand are still checked against the disk
    // below; only files the prompt newly dirtied go unseen.
    const isGit = strategy === SNAPSHOT_STRATEGIES.GIT;
    const beforeStatusFailed = isGit && before.dirty === undefined;
    if (beforeStatusFailed) {
      Log.warn(
        `[WorkspaceSnapshotService] skipping uncommitted changes in ${workspacePath}: git status failed before the prompt`
      );
    } else if (isGit && after.dirty === undefined) {
      Log.warn(
        `[WorkspaceSnapshotService] git status failed after the prompt in ${workspacePath}: files it newly changed are not recorded`
      );
    }

    // Files in after: created or modified
    for (const [filePath, afterState] of beforeStatusFailed
      ? []
      : after.files) {
      seenSegmentPaths.add(filePath);
      const beforeState = before.files.get(filePath);
      if (afterState.isDeleted) {
        const change: SnapshotFileChange = {
          path: this.segmentViewerPath(afterSeg, filePath),
          repo,
          changeType: "deleted",
        };
        const contentToRestore = beforeState?.content ?? afterState.content;
        if (contentToRestore !== undefined) {
          change.contentToRestore = contentToRestore;
        } else {
          change.contentCaptureSkipped = true;
        }
        changes.push(change);
        continue;
      }
      if (!beforeState) {
        // File not in before snapshot. Under git strategy, the before snapshot only
        // captures dirty files (git status --porcelain), so absence means the file was
        // clean/at HEAD before the prompt ran. Use isAtHead on the after state to
        // distinguish: tracked file modified from HEAD (isAtHead=true) vs truly new
        // file (isAtHead=false, shown as ?? or A in git status).
        const wasCleanAtHead =
          strategy === SNAPSHOT_STRATEGIES.GIT && afterState.isAtHead;
        if (wasCleanAtHead) {
          // Fetch the HEAD content so we can compute a structured patch for reverse-patch undo.
          const change: SnapshotFileChange = {
            path: this.segmentViewerPath(afterSeg, filePath),
            repo,
            changeType: "modified" as PromptChangeType,
            baseSource: SNAPSHOT_BASE_SOURCES.GIT_HEAD,
            afterHash: afterState.contentHash,
          };
          try {
            const { stdout: headContent } = await execFileAsync(
              "git",
              ["show", `HEAD:${filePath}`],
              { cwd: workspacePath }
            );
            if (Buffer.byteLength(headContent, "utf8") <= MAX_CONTENT_SIZE) {
              change.beforeContent = headContent;
            }
            if (afterState.content !== undefined) {
              const patchResult = Diff.structuredPatch(
                "",
                "",
                normalizeLf(headContent),
                normalizeLf(afterState.content)
              );
              if (patchResult.hunks.length > 0) {
                change.structuredPatch = patchResult.hunks as UnifiedDiffHunk[];
              }
              // headContent (from git) is always LF; detect CRLF from the after-content.
              // If the AI kept CRLF we know the original was CRLF. If the AI normalized
              // it we cannot tell from the snapshot alone, but core.autocrlf=true users
              // won't see git-modified in that case anyway.
              if (afterState.content.includes("\r\n")) {
                change.lineEnding = "crlf";
              }
            } else {
              change.contentCaptureSkipped = true;
            }
          } catch {
            change.contentCaptureSkipped = true;
          }
          changes.push(change);
        } else {
          // Truly new file (untracked or newly staged)
          changes.push({
            path: this.segmentViewerPath(afterSeg, filePath),
            repo,
            changeType: "created" as PromptChangeType,
            afterHash: afterState.contentHash,
          });
        }
      } else if (afterState.contentHash !== beforeState.contentHash) {
        // Modified during prompt — before-content was captured (file was dirty before prompt)
        const change: SnapshotFileChange = {
          path: this.segmentViewerPath(afterSeg, filePath),
          repo,
          changeType: "modified" as PromptChangeType,
          baseSource: SNAPSHOT_BASE_SOURCES.CAPTURED_BEFORE,
          afterHash: afterState.contentHash,
        };
        if (
          beforeState.content !== undefined &&
          afterState.content !== undefined
        ) {
          change.beforeContent = beforeState.content;
          const patchResult = Diff.structuredPatch(
            "",
            "",
            normalizeLf(beforeState.content),
            normalizeLf(afterState.content)
          );
          if (patchResult.hunks.length > 0) {
            change.structuredPatch = patchResult.hunks as UnifiedDiffHunk[];
          }
          // Detect CRLF from the in-memory before-content — no extra reads needed.
          if (beforeState.content.includes("\r\n")) {
            change.lineEnding = "crlf";
          }
        } else {
          change.contentCaptureSkipped = true;
        }
        changes.push(change);
      }
      // same hash → skip
    }

    // Files in before but not in after: deleted during prompt
    for (const [filePath, beforeState] of before.files) {
      if (!after.files.has(filePath)) {
        if (strategy === SNAPSHOT_STRATEGIES.GIT) {
          const currentFile = await getSnapshotFileData(
            path.join(workspacePath, filePath)
          );

          if (currentFile.exists) {
            // In git mode, the after snapshot only contains dirty files. A path
            // missing from `after.files` may simply mean the prompt left it
            // clean (for example by committing it), not that it was deleted.
            if (
              currentFile.hash !== undefined &&
              currentFile.hash === beforeState.contentHash
            ) {
              continue;
            }
            // Represented here already — keep the commit-range pass from
            // recording the same committed change twice.
            seenSegmentPaths.add(filePath);
            changes.push(
              this.buildModifiedChange(
                this.segmentViewerPath(afterSeg, filePath),
                repo,
                beforeState,
                currentFile
              )
            );
            continue;
          }
        }

        seenSegmentPaths.add(filePath);
        const change: SnapshotFileChange = {
          path: this.segmentViewerPath(afterSeg, filePath),
          repo,
          changeType: "deleted" as PromptChangeType,
        };
        if (beforeState.content !== undefined) {
          change.contentToRestore = beforeState.content;
        } else {
          change.contentCaptureSkipped = true;
        }
        changes.push(change);
      }
    }

    // The dirty-worktree comparison above only sees files that were uncommitted
    // at the start or end of the prompt. If the prompt committed its own work
    // (e.g. via a commit skill), the tree can be clean on both sides while the
    // commit history still moved — diff the commit range to catch those changes.
    if (
      strategy === SNAPSHOT_STRATEGIES.GIT &&
      before.git?.headCommit &&
      after.git?.headCommit &&
      before.git.headCommit !== after.git.headCommit
    ) {
      const commitRangeChanges = await this.getCommitRangeChanges(
        afterSeg,
        before,
        after.git.headCommit,
        seenSegmentPaths
      );
      changes.push(...commitRangeChanges);
    }

    return changes;
  }

  async undoFiles(
    files: UndoFileInstruction[],
    workspacePath: string,
    namedRoots?: readonly ResolverWorkspaceFolder[]
  ): Promise<UndoResult> {
    const restoredFiles: string[] = [];
    const failedFiles: Array<{ path: string; error: string }> = [];
    const redoInstructions: UndoFileInstruction[] = [];

    // Trusted roots for the path-traversal guard: the primary workspace path
    // plus every named root (multi-root). Windows/macOS are case-insensitive, so
    // compare case-insensitively there (drive-letter/folder casing may differ);
    // Linux stays case-sensitive to avoid aliasing distinct paths.
    const roots = namedRoots ?? [];
    const isWindows = process.platform === "win32";
    const normalize = (p: string) => (isWindows ? p.toLowerCase() : p);
    const trustedRoots = [
      path.resolve(workspacePath),
      ...roots.map((root) => path.resolve(root.fsPath)),
    ].map(normalize);

    for (const instruction of files) {
      // Folder-name-prefixed paths (multi-root) resolve against the matching
      // root; unprefixed paths resolve against the primary workspace path.
      const absPath = resolveNamedRelativePath(
        instruction.path,
        workspacePath,
        roots
      );

      // Security: prevent path traversal — the resolved path must sit inside one
      // of the trusted roots.
      const normalizedAbs = normalize(absPath);
      const withinTrusted = trustedRoots.some((root) =>
        isPathWithinDirectory(normalizedAbs, root)
      );
      if (!withinTrusted) {
        failedFiles.push({
          path: instruction.path,
          error: "Path traversal detected — skipping",
        });
        continue;
      }

      try {
        // Capture current content before overwriting (for redo)
        let currentContent: string | undefined;
        try {
          currentContent = await fs.promises.readFile(absPath, "utf8");
        } catch {
          // File may not exist (e.g. was deleted by AI); redo will delete it again
        }

        if (instruction.action === UNDO_FILE_ACTIONS.DELETE) {
          try {
            await fs.promises.unlink(absPath);
          } catch (err: unknown) {
            if (!hasErrnoCode(err, NODE_ERROR_CODES.ENOENT)) {
              throw err;
            }
            // Missing file is a no-op success
          }
          restoredFiles.push(instruction.path);
          if (currentContent !== undefined) {
            redoInstructions.push({
              path: instruction.path,
              action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
              contentToRestore: currentContent,
            });
          }
        } else if (instruction.action === UNDO_FILE_ACTIONS.RESTORE_CONTENT) {
          const content = instruction.contentToRestore ?? "";
          await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
          await fs.promises.writeFile(absPath, content, "utf8");
          restoredFiles.push(instruction.path);
          if (currentContent !== undefined) {
            // Compute forward patch (pre-AI → AI-modified) for diff display in redo dialog
            const fwdPatch = Diff.structuredPatch(
              "",
              "",
              normalizeLf(instruction.contentToRestore ?? ""),
              normalizeLf(currentContent)
            );
            const structuredPatch =
              fwdPatch.hunks.length > 0
                ? (fwdPatch.hunks as UnifiedDiffHunk[])
                : undefined;
            redoInstructions.push({
              path: instruction.path,
              action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
              contentToRestore: currentContent,
              structuredPatch,
            });
          } else {
            // File didn't exist before the AI created it — redo should delete it
            redoInstructions.push({
              path: instruction.path,
              action: UNDO_FILE_ACTIONS.DELETE,
            });
          }
        } else if (instruction.action === UNDO_FILE_ACTIONS.REVERSE_PATCH) {
          if (
            !instruction.structuredPatch ||
            instruction.structuredPatch.length === 0
          ) {
            failedFiles.push({
              path: instruction.path,
              error: "No patch data for reverse-patch",
            });
            continue;
          }
          if (currentContent === undefined) {
            failedFiles.push({
              path: instruction.path,
              error: "File not found",
            });
            continue;
          }
          const reversePatchStr = buildReversePatchString(
            instruction.structuredPatch
          );
          // Normalize to LF before applying — the patch was computed from LF-normalized
          // content, so context lines are LF. Normalizing ensures applyPatch matches
          // even if the file currently has CRLF endings.
          const patched = Diff.applyPatch(
            normalizeLf(currentContent),
            reversePatchStr
          );
          if (patched === false) {
            failedFiles.push({
              path: instruction.path,
              error:
                "Patch did not apply cleanly — the file may have changed since this edit was made",
            });
            continue;
          }
          // Re-apply CRLF when the prompt's snapshot recorded it, or when the file
          // is still CRLF throughout. A per-edit undo instruction is built from the
          // harness's own FILE_EDIT patch (Claude, agy) and carries no lineEnding,
          // so without the second check undoing one edit rewrote the file as LF.
          // A mixed-ending file stays LF-normalized, as before.
          const restoreCrlf =
            instruction.lineEnding === LINE_ENDINGS.CRLF ||
            usesCrlfThroughout(currentContent);
          const restoredContent = restoreCrlf
            ? patched.replace(/\r?\n/g, "\r\n")
            : patched;
          await fs.promises.writeFile(absPath, restoredContent, "utf8");
          restoredFiles.push(instruction.path);
          // Redo: restore the pre-undo state (what was in the file before we reversed the patch).
          // The forward structuredPatch (before→after AI change) is the original instruction patch.
          redoInstructions.push({
            path: instruction.path,
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: currentContent,
            structuredPatch: instruction.structuredPatch,
          });
        }
      } catch (err) {
        failedFiles.push({
          path: instruction.path,
          error: String(err),
        });
      }
    }

    return { restoredFiles, failedFiles, redoInstructions };
  }

  /**
   * Hydrate `beforeContent` for modified gitHead entries that are missing it.
   *
   * When a file was clean at HEAD but large (>512 KB) at capture time, the
   * snapshot stores `baseSource: "gitHead"` without `beforeContent`. This
   * method fetches the blob from the stored HEAD commit so the DiffView can
   * expand lines outside the visible hunks.
   *
   * Only touches entries where ALL conditions hold:
   * - `change.changeType === "modified"`
   * - `change.baseSource === SNAPSHOT_BASE_SOURCES.GIT_HEAD`
   * - `change.beforeContent` is absent
   * - `change.contentCaptureSkipped` is not set
   *
   * Never touches `capturedBefore` entries — their diff base is the dirty
   * worktree at prompt start, not git HEAD.
   */
  async enrichSnapshotBeforeContent(
    snapshot: WorkspaceSnapshot,
    workspaceFolderPath: string
  ): Promise<WorkspaceSnapshot> {
    // Multi-root: enrich each change against ITS repo's HEAD/root.
    if (snapshot.repos && snapshot.repos.length > 0) {
      return this.enrichMultiRepoBeforeContent(snapshot);
    }

    if (
      snapshot.strategy !== SNAPSHOT_STRATEGIES.GIT ||
      !snapshot.git?.headCommit
    ) {
      return snapshot;
    }

    // Usually nothing needs hydrating; don't spawn git to find that out.
    if (!snapshot.changedFiles.some(needsHeadBeforeContent)) {
      return snapshot;
    }

    const { headCommit } = snapshot.git;
    // Every history load and snapshot-file read lands here, so the repo
    // lookup is cached rather than spawning git each time.
    const repos = await discoverReposCached([
      { name: path.basename(workspaceFolderPath), fsPath: workspaceFolderPath },
    ]);
    const repoRoot = repos[0]?.rootPath ?? workspaceFolderPath;
    let realRepoRoot = path.resolve(repoRoot);
    let realWorkspaceRoot = path.resolve(workspaceFolderPath);
    try {
      realRepoRoot = fs.realpathSync(repoRoot);
      realWorkspaceRoot = fs.realpathSync(workspaceFolderPath);
    } catch {
      // Fall back to resolved paths if either directory disappeared.
    }
    const gitRootRelative = toPosixPath(
      path.relative(realRepoRoot, realWorkspaceRoot)
    );
    let anyChanged = false;

    const enrichedFiles = await Promise.all(
      snapshot.changedFiles.map(async (change): Promise<SnapshotFileChange> => {
        if (!needsHeadBeforeContent(change)) {
          return change;
        }
        try {
          const { stdout: content } = await execFileAsync(
            "git",
            [
              "show",
              `${headCommit}:${joinViewerPath(gitRootRelative, change.path)}`,
            ],
            { cwd: repoRoot }
          );
          anyChanged = true;
          return { ...change, beforeContent: content };
        } catch {
          return change;
        }
      })
    );

    if (!anyChanged) {
      return snapshot;
    }
    return { ...snapshot, changedFiles: enrichedFiles };
  }

  /** Enrich one requested file without running git lookups for its siblings. */
  async enrichSnapshotFileBeforeContent(
    snapshot: WorkspaceSnapshot,
    change: SnapshotFileChange,
    workspaceFolderPath: string
  ): Promise<SnapshotFileChange | undefined> {
    const enriched = await this.enrichSnapshotBeforeContent(
      { ...snapshot, changedFiles: [change] },
      workspaceFolderPath
    );
    return enriched.changedFiles[0];
  }

  /** Reconstruct a repo-toplevel-relative git path from a change's viewer path. */
  private gitRelFromChange(
    repoInfo: SnapshotRepoInfo,
    viewerPath: string
  ): string {
    // Inverse of `segmentViewerPath`: drop the root's folder-name prefix, then
    // re-scope under the root's sub-path within the toplevel (`rootRelative`).
    const rootRel = stripViewerPrefix(viewerPath, repoInfo.prefix);
    return joinViewerPath(repoInfo.rootRelative, rootRel);
  }

  /** Multi-root variant of {@link enrichSnapshotBeforeContent}, per repo. */
  private async enrichMultiRepoBeforeContent(
    snapshot: WorkspaceSnapshot
  ): Promise<WorkspaceSnapshot> {
    const byPrefix = new Map(
      (snapshot.repos ?? []).map((repo) => [repo.prefix, repo])
    );
    let anyChanged = false;

    const enrichedFiles = await Promise.all(
      snapshot.changedFiles.map(async (change): Promise<SnapshotFileChange> => {
        if (!needsHeadBeforeContent(change)) {
          return change;
        }
        const info = byPrefix.get(change.repo ?? "");
        if (
          !info ||
          info.strategy !== SNAPSHOT_STRATEGIES.GIT ||
          !info.git?.headCommit
        ) {
          return change;
        }
        const gitRel = this.gitRelFromChange(info, change.path);
        try {
          const { stdout: content } = await execFileAsync(
            "git",
            ["show", `${info.git.headCommit}:${gitRel}`],
            { cwd: info.root }
          );
          anyChanged = true;
          return { ...change, beforeContent: content };
        } catch {
          return change;
        }
      })
    );

    if (!anyChanged) {
      return snapshot;
    }
    return { ...snapshot, changedFiles: enrichedFiles };
  }
}
