import * as fs from "fs/promises";
import * as path from "path";
import {
  WORKTREE_LIFECYCLE_OWNERS,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_BRANCH_STATES,
  NODE_ERROR_CODES,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkingFileWorktreeRuntime,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import {
  RUN_CHANGES_TARGETS,
  type RunBundleWorktreeMode,
  type RunChangesTarget,
} from "../../types/RunBundleTypes";
import { isPathWithinDirectory } from "../../utils/PathSecurity";
import { execGit, execGitBuffer, resolveCommit } from "../../utils/GitUtils";
import { decodeGitPath } from "../../utils/GitPath";
import { WorktreeManager, type ActiveWorktreeInfo } from "./WorktreeManager";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";

export type { RunChangesTarget };

export interface RunChangesPlacement {
  target: RunChangesTarget;
  applied: boolean;
  canContinue?: boolean;
  worktreePath?: string;
  warning?: string;
  worktreeRuntime?: WorkingFileWorktreeRuntime;
  /** Reverts a successful placement if the enclosing import later fails. */
  rollback?: () => Promise<void>;
}

export interface RunChangesPlacementOptions {
  workspaceRoot: string;
  patchPath?: string;
  baseCommit: string;
  target: RunChangesTarget;
  worktreeMode: RunBundleWorktreeMode;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  workflowName: string;
}

/** Safely places the exported tree delta for a continuation. */
export class RunChangesPlacer {
  constructor(private readonly worktreeManager = new WorktreeManager()) {}

  async place(
    options: RunChangesPlacementOptions
  ): Promise<RunChangesPlacement> {
    const root = path.resolve(options.workspaceRoot);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(options.baseCommit)) {
      return {
        target: options.target,
        applied: false,
        canContinue: false,
        warning: `The bundle has an invalid base commit (${options.baseCommit.slice(0, 7)}); this import is view-only.`,
      };
    }
    try {
      await execGit([
        "-C",
        root,
        "cat-file",
        "-e",
        `${options.baseCommit}^{commit}`,
      ]);
    } catch {
      return {
        target: options.target,
        applied: false,
        canContinue: false,
        warning: `Base commit ${options.baseCommit.slice(0, 7)} is unavailable. Fetch it with: git fetch (push/fetch commit ${options.baseCommit.slice(0, 7)}), then import again; this import is view-only.`,
      };
    }

    if (!options.patchPath) {
      if (options.target === RUN_CHANGES_TARGETS.SKIP)
        return { target: options.target, applied: false };
      return {
        target: options.target,
        applied: false,
        canContinue: false,
        warning:
          "The bundle contains no changes.patch. Use --changes skip after syncing the code yourself; this import is view-only.",
      };
    }

    const repositoryRoot = await resolveRepositoryRoot(root);
    let targetRoot = repositoryRoot;
    let worktreeInfo: ActiveWorktreeInfo | undefined;
    let worktreeHandlesReleased = false;
    const releaseWorktreeHandles = async (): Promise<void> => {
      if (!worktreeInfo || worktreeHandlesReleased) return;
      worktreeInfo.runtimeTrust.release();
      await worktreeInfo.lease.release();
      worktreeHandlesReleased = true;
    };
    if (options.target === RUN_CHANGES_TARGETS.WORKTREE) {
      // Valid for every worktree mode: it is the safe fallback the checkout
      // error below names for a `none`/`named` run (§5.3).
      worktreeInfo = await this.worktreeManager.ensureManagedWorktree({
        sourceCheckoutRoot: repositoryRoot,
        stateRoot: root,
        workflowKey: options.workflowKey,
        runRef: options.runRef,
        workflowName: options.workflowName,
        base: options.baseCommit,
        workspaceRoots: [root],
        namedWorkspaceRoots: [{ name: path.basename(root), fsPath: root }],
        runner: "cli",
      });
      // The patch is produced from the repository index, so its paths are
      // relative to the worktree checkout root even for a subdirectory run.
      targetRoot = worktreeInfo.worktreePath;
    } else if (options.target === RUN_CHANGES_TARGETS.CHECKOUT) {
      const status = await execGit([
        "-C",
        repositoryRoot,
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
      ]);
      const head = await resolveCommit(repositoryRoot, "HEAD");
      if (status.stdout.trim() || head !== options.baseCommit) {
        throw new Error(
          `The checkout must be clean and at base commit ${options.baseCommit.slice(0, 7)}. Use --changes worktree or --changes skip.`
        );
      }
    }

    try {
      const patch = await fs.readFile(options.patchPath, "utf8");
      await validatePatchPaths(targetRoot, options.patchPath, patch);
      // An empty patch means the run changed no files: there is nothing to
      // apply or compare, and the clean base tree is already the target.
      const isEmptyPatch = !patch.trim();
      if (isEmptyPatch && options.target === RUN_CHANGES_TARGETS.SKIP)
        return { target: options.target, applied: false };
      if (options.target === RUN_CHANGES_TARGETS.SKIP) {
        try {
          await execGit([
            "-C",
            targetRoot,
            "apply",
            "--check",
            "--reverse",
            "--",
            options.patchPath,
          ]);
          return { target: options.target, applied: false };
        } catch {
          return {
            target: options.target,
            applied: false,
            warning:
              "The checkout does not appear to contain the exported changes; continuation may not match the earlier run.",
          };
        }
      }
      if (!isEmptyPatch) {
        await execGit([
          "-C",
          targetRoot,
          "apply",
          "--index",
          "--3way",
          "--",
          options.patchPath,
        ]);
      }
      let rolledBack = false;
      const rollback = async (): Promise<void> => {
        if (rolledBack) return;
        rolledBack = true;
        if (worktreeInfo) {
          await releaseWorktreeHandles();
          await this.worktreeManager.removeImportedManagedWorktree(
            worktreeInfo
          );
          return;
        }
        await rollbackTree(targetRoot, options.baseCommit);
      };
      return {
        target: options.target,
        applied: true,
        rollback,
        ...(worktreeInfo
          ? {
              worktreePath: worktreeInfo.worktreePath,
              worktreeRuntime: runtimeFor(worktreeInfo),
            }
          : {}),
      };
    } catch (error) {
      const cleanupErrors: string[] = [];
      if (options.target !== RUN_CHANGES_TARGETS.SKIP) {
        try {
          await rollbackTree(targetRoot, options.baseCommit);
        } catch (rollbackError) {
          cleanupErrors.push(
            `tree/index rollback failed: ${getErrorMessage(rollbackError)}`
          );
        }
      }
      if (worktreeInfo) {
        try {
          await releaseWorktreeHandles();
        } catch (cleanupError) {
          cleanupErrors.push(
            `managed worktree lease cleanup failed: ${getErrorMessage(cleanupError)}`
          );
        }
        try {
          await this.worktreeManager.removeImportedManagedWorktree(
            worktreeInfo
          );
        } catch (cleanupError) {
          cleanupErrors.push(
            `managed worktree cleanup failed: ${getErrorMessage(cleanupError)}`
          );
        }
      }
      if (cleanupErrors.length)
        throw new Error(
          `Workspace changes were rejected and cleanup could not be verified (${cleanupErrors.join("; ")}).`
        );
      return {
        target: options.target,
        applied: false,
        canContinue: false,
        warning: `Workspace changes were not applied; the imported run is view-only. ${getErrorMessage(error)}`,
      };
    } finally {
      await releaseWorktreeHandles();
    }
  }
}

async function validatePatchPaths(
  root: string,
  patchPath: string,
  patch: string
): Promise<void> {
  if (!patch.trim()) return;
  const realRoot = await fs.realpath(root);
  const paths = new Set<string>();
  let inFileHeader = false;
  let hunkRemaining: { old: number; updated: number } | undefined;
  const lines = patch.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? "";
    if (line.startsWith("diff --git ")) {
      inFileHeader = true;
      hunkRemaining = undefined;
      for (const raw of parseDiffGitPaths(line.slice("diff --git ".length)))
        await validate(raw, false, true);
      continue;
    }
    if (hunkRemaining) {
      if (line.startsWith(" ")) {
        hunkRemaining.old--;
        hunkRemaining.updated--;
      } else if (line.startsWith("-")) {
        hunkRemaining.old--;
      } else if (line.startsWith("+")) {
        hunkRemaining.updated--;
      }
      if (hunkRemaining.old <= 0 && hunkRemaining.updated <= 0)
        hunkRemaining = undefined;
      continue;
    }
    if (
      !inFileHeader &&
      ((line.startsWith("--- ") &&
        (lines[lineIndex + 1] ?? "").startsWith("+++ ")) ||
        line.startsWith("rename from ") ||
        line.startsWith("copy from "))
    ) {
      inFileHeader = true;
    }
    if (/^(?:new file mode|new mode) 120000$/.test(line))
      throw new Error("The changes patch cannot create symlinks.");
    if (!inFileHeader) continue;
    if (
      line.startsWith("@@") ||
      line === "GIT binary patch" ||
      line.startsWith("Binary files ")
    ) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        hunkRemaining = {
          old: Number(hunk[1] ?? 1),
          updated: Number(hunk[2] ?? 1),
        };
      }
      inFileHeader = false;
      continue;
    }
    const header =
      /^(?:--- |\+\+\+ |rename from |rename to |copy from |copy to )(.*)$/.exec(
        line
      );
    if (!header) continue;
    const raw = header[1].split("\t", 1)[0];
    await validate(
      raw,
      raw === "/dev/null",
      line.startsWith("--- ") || line.startsWith("+++ ")
    );
  }
  if (!paths.size && patch.trim())
    throw new Error("The changes patch contains no safe target paths.");

  async function validate(
    raw: string,
    allowDevNull: boolean,
    stripSidePrefix: boolean
  ): Promise<void> {
    if (!raw || (allowDevNull && raw === "/dev/null")) return;
    const decoded = decodeGitPath(raw);
    if (path.posix.isAbsolute(decoded) || path.win32.isAbsolute(decoded))
      throw new Error(`Patch path must be relative: ${decoded}`);
    const relative = stripSidePrefix ? decoded.replace(/^[ab]\//, "") : decoded;
    if (relative.split(/[\\/]/).some((segment) => segment === ".."))
      throw new Error(`Patch path escapes the target workspace: ${relative}`);
    const candidate = path.resolve(root, relative);
    if (!isPathWithinDirectory(candidate, root))
      throw new Error(`Patch path escapes the target workspace: ${relative}`);
    let existing = candidate;
    while (true) {
      try {
        const realExisting = await fs.realpath(existing);
        if (!isPathWithinDirectory(realExisting, realRoot))
          throw new Error(
            `Patch path resolves outside the target workspace: ${relative}`
          );
        break;
      } catch (error) {
        if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
        const parent = path.dirname(existing);
        if (parent === existing) throw error;
        existing = parent;
      }
    }
    paths.add(candidate);
  }

  const numstat = await execGitBuffer(
    [
      "-C",
      root,
      "-c",
      "core.quotePath=false",
      "apply",
      "--numstat",
      "-z",
      "--",
      patchPath,
    ],
    { encoding: "buffer" }
  );
  const fields = numstat.stdout.toString("utf8").split("\0");
  for (let index = 0; index < fields.length;) {
    const record = fields[index++];
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0)
      throw new Error("Git returned an invalid patch path list.");
    const listedPath = record.slice(secondTab + 1);
    if (listedPath) {
      await validate(listedPath, false, false);
    } else {
      const oldPath = fields[index++];
      const newPath = fields[index++];
      if (!oldPath || !newPath)
        throw new Error("Git returned an incomplete rename path list.");
      await validate(oldPath, false, false);
      await validate(newPath, false, false);
    }
  }
}

function parseDiffGitPaths(value: string): string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < value.length && tokens.length < 2) {
    while (value[index] === " ") index++;
    if (value[index] === '"') {
      let end = index + 1;
      let escaped = false;
      for (; end < value.length; end++) {
        if (!escaped && value[end] === '"') break;
        escaped = !escaped && value[end] === "\\";
        if (value[end] !== "\\") escaped = false;
      }
      if (end === value.length) throw new Error("Invalid diff path header.");
      tokens.push(value.slice(index, end + 1));
      index = end + 1;
    } else {
      const end = value.indexOf(" ", index);
      tokens.push(value.slice(index, end < 0 ? value.length : end));
      index = end < 0 ? value.length : end;
    }
  }
  if (tokens.length !== 2) throw new Error("Invalid diff path header.");
  return tokens;
}

async function resolveRepositoryRoot(workspaceRoot: string): Promise<string> {
  const result = await execGit([
    "-C",
    workspaceRoot,
    "rev-parse",
    "--show-toplevel",
  ]);
  return path.resolve(result.stdout.trim());
}

async function rollbackTree(root: string, baseCommit: string): Promise<void> {
  await execGit(["-C", root, "reset", "--hard", baseCommit]);
  await execGit(["-C", root, "clean", "-fd"]);
  const status = await execGit([
    "-C",
    root,
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  if (status.stdout.trim())
    throw new Error("Git reported remaining tree or index changes.");
}

function runtimeFor(info: ActiveWorktreeInfo): WorkingFileWorktreeRuntime {
  return {
    schemaVersion: 1,
    mode: WORKTREE_MODES.MANAGED,
    origin: info.origin,
    branchName: info.branchName,
    worktreePath: info.worktreePath,
    executionRoot: info.executionWorkspace.executionRoot,
    executionCheckoutRoot:
      info.executionWorkspace.executionCheckoutRoot ?? info.worktreePath,
    sourceCheckoutRoot: info.sourceCheckoutRoot,
    namedWorkspaceRoots: [...info.executionWorkspace.namedWorkspaceRoots],
    baseCommit: info.baseCommit,
    lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE,
    lifecycleState: WORKTREE_LIFECYCLE_STATES.READY,
    directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
    branchState: WORKTREE_BRANCH_STATES.PRESENT,
    updatedAt: info.createdAt,
  };
}
