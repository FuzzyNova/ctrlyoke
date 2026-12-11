import * as crypto from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import type { WorkspaceRepo } from "../types/HostedWorkspaceViewerTypes";
import {
  gitCommonDir,
  listWorktrees,
  repoToplevel,
  currentBranch,
  hasGitOperationInProgress,
  hasUncommittedChanges,
  type GitWorktreeEntry,
  validateBranchName,
} from "./GitUtils";
import { WORKTREE_FAILURE_TEXT } from "../types/DashboardConstants";
import { withFileLock, type FileLockOptions } from "./FileLockUtils";
import { discoverRepos } from "./WorkspaceRepoDiscovery";
import { isPathWithinDirectory } from "./PathSecurity";
import { pathsEqual } from "./PathCasing";
import { CONFIG_KEYS, ConfigurationUtils } from "./ConfigurationUtils";
import { worktreeDirectoryNameError } from "./WorktreeConfigShape";
import {
  WORKTREE_DIRECTORY_KINDS,
  WORKTREE_IDENTITY_KINDS,
  WORKTREE_MODES,
  WORKTREE_ROOT_TIERS,
  NODE_ERROR_CODES,
  type WorktreeRootTier,
} from "../types/DashboardConstants";
import { hasErrnoCode, getErrnoCode } from "./ErrorUtils";
import { slugifyWorktreeName } from "./WorktreeNameUtils";

export { slugifyWorktreeName } from "./WorktreeNameUtils";

export interface WorkspaceEligibility {
  eligible: boolean;
  repositories: WorkspaceRepo[];
  repository?: WorkspaceRepo;
  reason?: string;
}

/**
 * Resolve symlinks in the existing part of a path while retaining its tail.
 * When nothing exists, not even the filesystem root (an unmounted drive such
 * as a cloud drive that has not mounted yet), there is no link to resolve, so
 * the lexical path is returned rather than failing on `realpath('Z:\')`.
 */
export async function resolveThroughNearestExistingAncestor(
  candidate: string
): Promise<string> {
  const absolute = path.resolve(candidate);
  let current = absolute;
  const missing: string[] = [];

  while (true) {
    try {
      const existing = await fs.realpath(current);
      return path.normalize(path.join(existing, ...missing.reverse()));
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.normalize(absolute);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export type WorktreeNameIdentity =
  | {
      kind: typeof WORKTREE_IDENTITY_KINDS.MANAGED;
      workflowKey: string;
      runRef: string;
    }
  | { kind: typeof WORKTREE_IDENTITY_KINDS.NAMED; branchRef: string };

export type WorktreeDirectoryResolution =
  | { kind: typeof WORKTREE_DIRECTORY_KINDS.EXISTING; entry: GitWorktreeEntry }
  | { kind: typeof WORKTREE_DIRECTORY_KINDS.PLANNED; path: string };

/** The main checkout is the parent of Git's shared administrative directory. */
export function isMainWorktree(
  entry: GitWorktreeEntry,
  commonDirectory: string
): boolean {
  return pathsEqual(entry.worktreePath, path.dirname(commonDirectory));
}

/**
 * The checkout worktree placement is resolved from: the repository's main
 * checkout, so worktrees created from a linked worktree (a sub-workflow
 * child branching from its parent's worktree) sit beside every other
 * worktree instead of in a nested `<linked>.worktrees/`. A bare repository
 * or a submodule has no main checkout entry, so `fallback` (the caller's own
 * checkout) is used, as before.
 */
export function worktreePlacementCheckout(
  entries: readonly GitWorktreeEntry[],
  commonDirectory: string,
  fallback: string
): string {
  return (
    entries.find(
      (entry) => !entry.bare && isMainWorktree(entry, commonDirectory)
    )?.worktreePath ?? fallback
  );
}

function expandDirectoryPath(value: string): string {
  const home = os.homedir();
  if (value === "~") return path.resolve(home);
  if (value.startsWith("~/") || value.startsWith(`~${path.sep}`)) {
    return path.resolve(home, value.slice(2));
  }
  if (!path.isAbsolute(value)) {
    throw new Error(
      "Directory must be an absolute path, a ~-prefixed path, or a bare name."
    );
  }
  return path.resolve(value);
}

function prunableDirectoryError(worktreePath: string): Error {
  return new Error(
    `Directory "${worktreePath}" is prunable. Use Repair or Prune in Settings → Worktrees.`
  );
}

/**
 * A directory ctrlyoke would create must not already exist: it never adopts
 * a folder Git does not know as a worktree of this repository.
 */
async function assertUnregisteredPathIsFree(target: string): Promise<void> {
  try {
    await fs.access(target);
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return;
    throw error;
  }
  throw new Error(
    `Directory "${target}" already exists but is not a registered worktree of this repository.`
  );
}

/**
 * Read-only resolution of an authored named-worktree `directory`. A path
 * names the directory itself. A bare name matches a registered linked
 * worktree whose directory is exactly that name, or the branch-derived
 * `<slug>-<hash>` directory ctrlyoke creates for a branch of that name; with
 * no match, the new directory is `<root>/<name>`, with no hash. An explicit
 * `worktrees.root` is shared by every repository, so there the new directory
 * is `<root>/<repository>-<hash>/<name>` instead, and two repositories using
 * the same bare name never collide.
 */
export async function resolveWorktreeDirectory(
  sourceCheckoutRoot: string,
  directory: string,
  entries: readonly GitWorktreeEntry[],
  commonDirectory: string,
  root: WorktreeRootResolution
): Promise<WorktreeDirectoryResolution> {
  const value = directory.trim();
  if (!value) throw new Error("Directory must not be empty.");
  const pathForm =
    path.isAbsolute(value) ||
    value === "~" ||
    value.startsWith("~/") ||
    value.startsWith(`~${path.sep}`) ||
    value.includes("/") ||
    value.includes("\\");
  if (pathForm) {
    const target = expandDirectoryPath(value);
    if (pathsEqual(target, sourceCheckoutRoot))
      throw new Error(
        "The source checkout cannot be used as a named worktree directory."
      );
    const entry = entries.find((candidate) =>
      pathsEqual(candidate.worktreePath, target)
    );
    if (entry?.prunable || entry?.prunableReason !== undefined)
      throw prunableDirectoryError(target);
    if (entry) return { kind: WORKTREE_DIRECTORY_KINDS.EXISTING, entry };
    await assertWorktreePlacement({
      sourceCheckoutRoot,
      worktreeRoot: target,
      discoveredWorktrees: entries,
      rejectContainingPaths: true,
    });
    await assertUnregisteredPathIsFree(target);
    return { kind: WORKTREE_DIRECTORY_KINDS.PLANNED, path: target };
  }
  const nameError = worktreeDirectoryNameError(value);
  if (nameError) throw new Error(`Directory "${value}" ${nameError}.`);
  const identities = [
    value,
    createWorktreeDirectoryName(value, commonDirectory, {
      kind: WORKTREE_IDENTITY_KINDS.NAMED,
      branchRef: value,
    }),
  ];
  const matches = entries.filter(
    (entry) =>
      !entry.bare &&
      !isMainWorktree(entry, commonDirectory) &&
      !pathsEqual(entry.worktreePath, sourceCheckoutRoot) &&
      identities.includes(path.basename(entry.worktreePath))
  );
  if (matches.length > 1) {
    throw new Error(
      `Directory "${value}" matches multiple registered worktrees: ${matches.map((entry) => entry.worktreePath).join(", ")}. Specify a path instead.`
    );
  }
  if (matches.length === 1) {
    if (matches[0].prunable || matches[0].prunableReason !== undefined)
      throw prunableDirectoryError(matches[0].worktreePath);
    return { kind: WORKTREE_DIRECTORY_KINDS.EXISTING, entry: matches[0] };
  }
  const target = path.join(bareNameDirectoryRoot(root, commonDirectory), value);
  await assertUnregisteredPathIsFree(target);
  return { kind: WORKTREE_DIRECTORY_KINDS.PLANNED, path: target };
}

/**
 * The folder a new bare-name worktree directory is created in. The sibling
 * and fallback roots already belong to one repository; an explicit
 * `worktrees.root` is shared, so it gets a `<repository>-<hash>` subfolder.
 */
export function bareNameDirectoryRoot(
  root: WorktreeRootResolution,
  commonDirectory: string
): string {
  return root.tier === WORKTREE_ROOT_TIERS.EXPLICIT
    ? path.join(
        root.root,
        createRepositoryIdentity(
          mainCheckoutName(commonDirectory),
          commonDirectory
        )
      )
    : root.root;
}

/**
 * The main checkout's folder name, read from the shared Git directory so it
 * is the same from every linked worktree of the repository. A bare
 * repository (`name.git`) has no main checkout and uses its own name.
 */
function mainCheckoutName(commonDirectory: string): string {
  const base = path.basename(commonDirectory);
  return (
    (base === ".git"
      ? path.basename(path.dirname(commonDirectory))
      : base.replace(/\.git$/i, "")) || "repository"
  );
}

export const worktreeDirectoryBlockers = {
  operation: (directory: string, operation: string) =>
    `Directory "${directory}" ${WORKTREE_FAILURE_TEXT.HAS_GIT_OPERATION} ${operation} in progress. Finish or abort it, then run again.`,
  dirty: (directory: string, branch: string) =>
    `Directory "${directory}" ${WORKTREE_FAILURE_TEXT.HAS_UNCOMMITTED_CHANGES} on branch "${branch}". Commit or stash them, then run again.`,
  branchElsewhere: (branch: string, directory: string, path: string) =>
    `Branch "${branch}" is checked out in "${path}", not in directory "${directory}".`,
  pathCollision: (worktreePath: string, otherBranch: string, branch: string) =>
    `"${worktreePath}" ${WORKTREE_FAILURE_TEXT.NOW_HOLDS_BRANCH} "${otherBranch}". Add directory: ${path.basename(worktreePath)} to run "${branch}" in it.`,
};

/**
 * Generate the only physical-name format used by worktree support. The hash
 * includes the canonical shared Git directory and the exact logical identity,
 * so a readable slug can never authorize reuse of another checkout.
 */
export function createWorktreeDirectoryName(
  readableName: string,
  canonicalCommonDirectory: string,
  identity: WorktreeNameIdentity
): string {
  const logicalIdentity =
    identity.kind === WORKTREE_IDENTITY_KINDS.MANAGED
      ? `${identity.workflowKey}/${identity.runRef}`
      : identity.branchRef;
  const hash = crypto
    .createHash("sha256")
    .update(`${canonicalCommonDirectory}\0${logicalIdentity}`, "utf8")
    .digest("hex")
    .slice(0, 12);
  return `${slugifyWorktreeName(readableName)}-${hash}`;
}

function createRepositoryIdentity(
  repositoryName: string,
  canonicalCommonDirectory: string
): string {
  const hash = crypto
    .createHash("sha256")
    .update(canonicalCommonDirectory, "utf8")
    .digest("hex")
    .slice(0, 12);
  return `${slugifyWorktreeName(repositoryName)}-${hash}`;
}

export function createManagedBranchName(
  workflowName: string,
  runRef: string
): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runRef)) {
    throw new Error(`Invalid branch name: ${runRef}`);
  }
  return `ctrlyoke/${slugifyWorktreeName(workflowName)}/${runRef}`;
}

export async function validateWorktreeBranchName(
  branchName: string
): Promise<void> {
  await validateBranchName(branchName);
}

export interface WorktreeRootResolutionOptions {
  sourceCheckoutRoot: string;
  /** Explicit user-scope root. It must be absolute or begin with `~`. */
  explicitRoot?: string;
  repositoryName?: string;
  commonDirectory?: string;
  homeDirectory?: string;
  /** Test seam for verifying the root-creation fallback policy. */
  createDirectory?: (root: string) => Promise<void>;
  discoveredWorktrees?: readonly GitWorktreeEntry[];
}

export interface WorktreeRootResolution {
  root: string;
  tier: WorktreeRootTier;
}

function expandExplicitRoot(value: string, homeDirectory: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return homeDirectory;
  if (trimmed.startsWith(`~${path.sep}`) || trimmed.startsWith("~/")) {
    return path.join(homeDirectory, trimmed.slice(2));
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(
      "The configured worktree root must be an absolute path or begin with ~."
    );
  }
  return path.resolve(trimmed);
}

function isFilesystemFailure(error: unknown): boolean {
  return new Set<string>([
    NODE_ERROR_CODES.EACCES,
    NODE_ERROR_CODES.EBUSY,
    NODE_ERROR_CODES.EEXIST,
    NODE_ERROR_CODES.EIO,
    NODE_ERROR_CODES.ELOOP,
    NODE_ERROR_CODES.ENAMETOOLONG,
    NODE_ERROR_CODES.ENOSPC,
    NODE_ERROR_CODES.ENOTDIR,
    NODE_ERROR_CODES.EPERM,
    NODE_ERROR_CODES.EROFS,
  ]).has(getErrnoCode(error) ?? "");
}

/** The default worktrees root beside a checkout: `<dir>/<name>.worktrees`. */
function siblingWorktreeRoot(checkout: string): string {
  return path.join(
    path.dirname(checkout),
    `${path.basename(checkout)}.worktrees`
  );
}

async function createRoot(root: string): Promise<void> {
  await fs.mkdir(root, { recursive: true });
}

/**
 * Resolve and create a worktree root. Explicit configuration is never allowed
 * to silently fall through; only a real sibling-root filesystem failure uses
 * the central fallback location.
 */
export async function resolveWorktreeRoot(
  options: WorktreeRootResolutionOptions
): Promise<WorktreeRootResolution> {
  const source = await resolveThroughNearestExistingAncestor(
    options.sourceCheckoutRoot
  );
  const home = path.resolve(options.homeDirectory ?? os.homedir());
  const createDirectory = options.createDirectory ?? createRoot;
  const explicit = options.explicitRoot?.trim();

  if (explicit) {
    const root = expandExplicitRoot(explicit, home);
    try {
      await createDirectory(root);
    } catch (error) {
      throw new Error(
        `Configured worktree root is invalid or unavailable: ${root}`,
        { cause: error }
      );
    }
    await assertWorktreePlacement({
      sourceCheckoutRoot: source,
      worktreeRoot: root,
      discoveredWorktrees: options.discoveredWorktrees,
    });
    return { root: path.resolve(root), tier: WORKTREE_ROOT_TIERS.EXPLICIT };
  }

  const repositoryName =
    options.repositoryName || path.basename(source) || "repository";
  const sibling = siblingWorktreeRoot(source);
  try {
    await createDirectory(sibling);
    await assertWorktreePlacement({
      sourceCheckoutRoot: source,
      worktreeRoot: sibling,
      discoveredWorktrees: options.discoveredWorktrees,
    });
    return { root: path.resolve(sibling), tier: WORKTREE_ROOT_TIERS.SIBLING };
  } catch (error) {
    if (!isFilesystemFailure(error)) throw error;
  }

  const common =
    options.commonDirectory ?? (await gitCommonDir(options.sourceCheckoutRoot));
  if (!common) {
    throw new Error("Cannot resolve the repository Git common directory.");
  }
  const identity = createRepositoryIdentity(repositoryName, common);
  const fallback = path.join(home, ".ctrlyoke", "worktrees", identity);
  // A checkout rooted at (or above) the home directory, such as a dotfiles
  // repository, contains every per-user folder, so no automatic root works.
  if (isPathWithinDirectory(fallback, source)) {
    throw new Error(
      `Cannot place managed worktrees for ${source}: it contains your home directory, so the sibling folder is unavailable and the fallback (${path.dirname(fallback)}) would be inside the checkout. Set "${CONFIG_KEYS.WORKTREES_ROOT}" to a folder outside it.`
    );
  }
  await createDirectory(fallback);
  await assertWorktreePlacement({
    sourceCheckoutRoot: source,
    worktreeRoot: fallback,
    discoveredWorktrees: options.discoveredWorktrees,
  });
  return { root: path.resolve(fallback), tier: WORKTREE_ROOT_TIERS.FALLBACK };
}

export interface WorktreePlacementPreview {
  /** Directory the run is expected to execute in, when it can be determined
   *  without creating anything. Absent when nothing can be inferred without
   *  a real run identity (managed mode) or a resolvable Git repository. */
  directory?: string;
  /** True only when `directory` was confirmed against an existing Git
   *  worktree entry; false for a computed-but-unconfirmed best guess. */
  isExact: boolean;
  /** Explains why `directory` is absent, or why it is only a best guess. */
  notice?: string;
  /** The authored named-worktree `directory`, when one was set. */
  authoredDirectory?: string;
  directoryCurrentBranch?: string;
  switchBlocker?: string;
}

/**
 * Best-effort, read-only preview of where a worktree run would execute.
 * Never creates a directory, branch, or Git worktree state — safe to call
 * from dry-run/preview. Named-branch placement is exact once Git already has
 * a matching worktree entry, and otherwise a deterministic best guess (the
 * same hash inputs `WorktreeManager.resolveNamedWorktree` would use).
 * Managed placement can't be previewed exactly because its branch name is
 * derived from a `RunRef` that a dry run never allocates.
 */
export async function previewWorktreePlacement(
  options:
    | {
        sourceCheckoutRoot: string;
        mode: typeof WORKTREE_MODES.MANAGED;
      }
    | {
        sourceCheckoutRoot: string;
        mode: typeof WORKTREE_MODES.NAMED;
        branch: string;
        directory?: string;
      }
): Promise<WorktreePlacementPreview> {
  const repositoryRoot = await repoToplevel(options.sourceCheckoutRoot);
  if (!repositoryRoot) {
    return {
      isExact: false,
      notice:
        "Cannot resolve a Git repository to preview the worktree location.",
    };
  }

  if (options.mode === WORKTREE_MODES.NAMED) {
    const entries = await listWorktrees(repositoryRoot).catch(
      () => [] as GitWorktreeEntry[]
    );
    const existing = entries.find(
      (entry) => entry.branchName === options.branch
    );
    if (existing && !options.directory) {
      return { directory: existing.worktreePath, isExact: true };
    }
    if (options.directory) {
      const common = await gitCommonDir(repositoryRoot);
      if (!common)
        return {
          isExact: false,
          notice:
            "Cannot resolve the repository's Git common directory to preview the worktree directory.",
        };
      const explicitRoot = ConfigurationUtils.getWorktreeRoot()?.trim();
      const root: WorktreeRootResolution = explicitRoot
        ? {
            root: expandExplicitRoot(explicitRoot, os.homedir()),
            tier: WORKTREE_ROOT_TIERS.EXPLICIT,
          }
        : {
            root: siblingWorktreeRoot(
              worktreePlacementCheckout(entries, common, repositoryRoot)
            ),
            tier: WORKTREE_ROOT_TIERS.SIBLING,
          };
      try {
        const resolvedDirectory = await resolveWorktreeDirectory(
          repositoryRoot,
          options.directory,
          entries,
          common,
          root
        );
        if (resolvedDirectory.kind === WORKTREE_DIRECTORY_KINDS.PLANNED) {
          const elsewhere = entries.find(
            (entry) => entry.branchName === options.branch
          );
          return {
            directory: resolvedDirectory.path,
            isExact: false,
            authoredDirectory: options.directory,
            switchBlocker: elsewhere
              ? worktreeDirectoryBlockers.branchElsewhere(
                  options.branch,
                  options.directory,
                  elsewhere.worktreePath
                )
              : undefined,
          };
        }
        const directoryBranch = await currentBranch(
          resolvedDirectory.entry.worktreePath
        );
        const elsewhere = entries.find(
          (entry) => entry.branchName === options.branch
        );
        let switchBlocker: string | undefined;
        if (
          elsewhere &&
          !pathsEqual(
            elsewhere.worktreePath,
            resolvedDirectory.entry.worktreePath
          )
        ) {
          switchBlocker = worktreeDirectoryBlockers.branchElsewhere(
            options.branch,
            options.directory,
            elsewhere.worktreePath
          );
        } else if (directoryBranch !== options.branch) {
          if (
            await hasGitOperationInProgress(
              resolvedDirectory.entry.worktreePath
            )
          )
            switchBlocker = worktreeDirectoryBlockers.operation(
              options.directory,
              "operation"
            );
          else if (
            await hasUncommittedChanges(resolvedDirectory.entry.worktreePath)
          )
            switchBlocker = worktreeDirectoryBlockers.dirty(
              options.directory,
              directoryBranch ?? "detached HEAD"
            );
        }
        return {
          directory: resolvedDirectory.entry.worktreePath,
          isExact: true,
          authoredDirectory: options.directory,
          directoryCurrentBranch: directoryBranch ?? undefined,
          switchBlocker,
        };
      } catch (error) {
        return {
          isExact: false,
          notice: error instanceof Error ? error.message : String(error),
          authoredDirectory: options.directory,
        };
      }
    }
  }

  if (options.mode === WORKTREE_MODES.MANAGED) {
    return {
      isExact: false,
      notice:
        "The managed worktree path includes a run ID assigned when this workflow runs.",
    };
  }

  const commonDirectory = await gitCommonDir(repositoryRoot);
  if (!commonDirectory) {
    return {
      isExact: false,
      notice:
        "Cannot resolve the repository's Git common directory to preview the worktree location.",
    };
  }

  const entries = await listWorktrees(repositoryRoot).catch(
    () => [] as GitWorktreeEntry[]
  );
  const explicitRoot = ConfigurationUtils.getWorktreeRoot()?.trim();
  const root = explicitRoot
    ? expandExplicitRoot(explicitRoot, os.homedir())
    : siblingWorktreeRoot(
        worktreePlacementCheckout(entries, commonDirectory, repositoryRoot)
      );
  const directoryName = createWorktreeDirectoryName(
    options.branch,
    commonDirectory,
    { kind: WORKTREE_IDENTITY_KINDS.NAMED, branchRef: options.branch }
  );
  const directory = path.join(root, directoryName);
  const collision = entries.find(
    (entry) =>
      pathsEqual(entry.worktreePath, directory) &&
      entry.branchName !== options.branch
  );
  return {
    directory,
    isExact: false,
    switchBlocker: collision
      ? worktreeDirectoryBlockers.pathCollision(
          directory,
          collision.branchName ?? "detached HEAD",
          options.branch
        )
      : undefined,
    notice: explicitRoot
      ? undefined
      : "Assumes the default worktree location; the actual run may use a fallback location if this one can't be created.",
  };
}

export interface WorktreePlacementOptions {
  sourceCheckoutRoot: string;
  worktreeRoot: string;
  worktreePath?: string;
  discoveredWorktrees?: readonly GitWorktreeEntry[];
  rejectContainingPaths?: boolean;
}

/** Apply all worktree placement guards after symlink-aware resolution. */
export async function assertWorktreePlacement(
  options: WorktreePlacementOptions
): Promise<void> {
  const source = await resolveThroughNearestExistingAncestor(
    options.sourceCheckoutRoot
  );
  const root = await resolveThroughNearestExistingAncestor(
    options.worktreeRoot
  );

  if (
    isPathWithinDirectory(root, source) ||
    (options.rejectContainingPaths && isPathWithinDirectory(source, root))
  ) {
    const rule = isPathWithinDirectory(root, source)
      ? "inside the source checkout"
      : "contain the source checkout";
    throw new Error(`Worktree root cannot ${rule}: ${root}`);
  }

  const discovered = options.discoveredWorktrees ?? [];
  for (const worktree of discovered) {
    const existing = await resolveThroughNearestExistingAncestor(
      worktree.worktreePath
    );
    if (
      isPathWithinDirectory(root, existing) ||
      (options.rejectContainingPaths && isPathWithinDirectory(existing, root))
    ) {
      const rule = isPathWithinDirectory(root, existing)
        ? "inside an existing worktree"
        : "contain an existing worktree";
      throw new Error(`Worktree root cannot ${rule}: ${root}`);
    }
  }

  if (options.worktreePath) {
    const worktreePath = await resolveThroughNearestExistingAncestor(
      options.worktreePath
    );
    if (!isPathWithinDirectory(worktreePath, root)) {
      throw new Error(
        `Worktree path must remain inside its resolved root: ${worktreePath}`
      );
    }
  }
}

/** Evaluate the structural first-release workspace eligibility rule. */
export async function evaluateWorkspaceEligibility(
  namedRoots: readonly ResolverWorkspaceFolder[],
  _stateRoot?: string
): Promise<WorkspaceEligibility> {
  const repositories = await discoverRepos(namedRoots);
  if (repositories.length === 0) {
    return {
      eligible: false,
      repositories,
      reason: "Worktree mode requires a Git repository in the workspace.",
    };
  }
  if (repositories.length > 1) {
    return {
      eligible: false,
      repositories,
      reason: "Worktree mode requires exactly one Git repository.",
    };
  }

  const repository = repositories[0];
  const outsideRoot = namedRoots.find(
    (root) =>
      !isPathWithinDirectory(
        path.resolve(root.fsPath),
        path.resolve(repository.rootPath)
      )
  );
  if (outsideRoot) {
    return {
      eligible: false,
      repositories,
      repository,
      reason: `Workspace root is outside the sole Git repository: ${outsideRoot.fsPath}`,
    };
  }
  return { eligible: true, repositories, repository };
}

/** Run one short Git-admin mutation under the repository's common-directory lock. */
export async function withWorktreeMutationLock<T>(
  commonDirectory: string,
  action: () => Promise<T>,
  options?: Pick<FileLockOptions, "timeoutMs" | "signal" | "open">
): Promise<T> {
  const resolvedCommonDirectory =
    await resolveThroughNearestExistingAncestor(commonDirectory);
  return withFileLock(
    path.join(resolvedCommonDirectory, "ctrlyoke-worktree-mutation"),
    action,
    options
  );
}
