import { isPathWithinDirectory } from "../../utils/PathSecurity";
import { createHash } from "crypto";
import { promises as fs } from "fs";
import type {
  ResolvedWorkflowSnapshot,
  WorkflowStep,
  WorkingFile,
  PromptFile,
  WorkingFileRuntime,
} from "../../types/CtrlYokeTypes";
import {
  RESOLVED_WORKFLOW_SOURCE_STATES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  type ResolvedWorkflowSourceState,
} from "../../types/DashboardConstants";
import type { InlineParentDefinition } from "../../types/SubWorkflowTypes";
import { mapExecutionPathToSourceCheckout } from "../../platform/WorkspaceRootResolver";

/**
 * The checkouts a run's execution tree used: a file the run read from a
 * managed worktree that has since been removed is looked up where the source
 * checkout keeps it (design phase 5 §3.6).
 */
export interface SnapshotCheckouts {
  readonly sourceCheckoutRoot?: string;
  readonly executionCheckoutRoot?: string;
}

/** The checkouts a run file records for its worktree, if it ran in one. */
export function snapshotCheckoutsOf(
  definition:
    | (PromptFile & { _runtime?: Pick<WorkingFileRuntime, "worktree"> })
    | undefined
): SnapshotCheckouts {
  const worktree = definition?._runtime?.worktree;
  return worktree
    ? {
        sourceCheckoutRoot: worktree.sourceCheckoutRoot,
        executionCheckoutRoot: worktree.executionCheckoutRoot,
      }
    : {};
}

/**
 * The paths a snapshot's file may be read from, in order: where the run read
 * it, then where the source checkout keeps it.
 */
export function snapshotSourceCandidates(
  sourcePath: string,
  checkouts: SnapshotCheckouts = {}
): string[] {
  const mapped = mapExecutionPathToSourceCheckout(
    sourcePath,
    checkouts.sourceCheckoutRoot,
    checkouts.executionCheckoutRoot
  );
  return mapped === sourcePath ? [sourcePath] : [sourcePath, mapped];
}

/** Shared asynchronous reference/trust placement for a snapshot (phase 5 §3.6). */
export async function snapshotReferenceBase(
  sourcePath: string,
  checkouts: SnapshotCheckouts = {},
  fallbackCheckoutRoot?: string
): Promise<InlineParentDefinition> {
  let resolved = sourcePath;
  for (const candidate of snapshotSourceCandidates(sourcePath, checkouts)) {
    try {
      if (!(await fs.stat(candidate)).isFile()) continue;
      resolved = candidate;
      break;
    } catch {
      /* Try the source checkout after a removed worktree. */
    }
  }
  return {
    sourceDefinitionPath: resolved,
    // Approvals are keyed by the file in the source checkout, as at launch.
    trustIdentityPath: mapExecutionPathToSourceCheckout(
      resolved,
      checkouts.sourceCheckoutRoot,
      checkouts.executionCheckoutRoot
    ),
    sourceCheckoutRoot:
      (resolved === sourcePath
        ? checkouts.executionCheckoutRoot
        : checkouts.sourceCheckoutRoot) ?? fallbackCheckoutRoot,
  };
}

export const SOURCE_CHECK_MAX_BYTES = 1024 * 1024;
export const SOURCE_CHECK_CACHE_ENTRIES = 256;
const OVERSIZE = Symbol("oversize");

/** What one stat stamp last hashed to, so an unchanged file is not read again. */
interface CachedHash {
  readonly stamp: string;
  readonly hash: string;
}

/**
 * Answers whether the file a snapshot was read from still holds what the run
 * recorded (design phase 5 §6): `UNCHANGED`, `CHANGED` or `MISSING`.
 *
 * Display only. Nothing in execution consults it, and no value from it takes
 * part in a revision check, so a stale answer can show a wrong badge and
 * nothing else. The hash of a path is cached against its stat stamp (mtime and
 * size), so a parent with many file steps rereads only what was touched; a
 * write inside one timestamp tick that keeps the size is the stamp's blind
 * spot, which the next edit or a reload corrects. Paths outside the recorded
 * checkouts/workspace and sources over SOURCE_CHECK_MAX_BYTES are not read and
 * report UNCHECKED (the dashboard shows no marker for it); only a file that is
 * inside the roots and cannot be found or read as a file reports MISSING.
 */
export class ResolvedWorkflowSourceCheck {
  protected readonly cacheEntryLimit: number = SOURCE_CHECK_CACHE_ENTRIES;
  /** The largest source read; a test subclass shrinks it. */
  protected readonly maxBytes: number = SOURCE_CHECK_MAX_BYTES;
  protected readonly hashes = new Map<string, CachedHash>();

  async check(
    snapshot: Pick<ResolvedWorkflowSnapshot, "sourcePath" | "sourceHash">,
    checkouts: SnapshotCheckouts = {}
  ): Promise<ResolvedWorkflowSourceState> {
    // `skipped`: a candidate in scope was left unread (over the cap, or its
    // real path leaves the roots). `inScope`: some candidate lay inside the
    // roots, so a miss there is a real answer.
    let skipped = false;
    let inScope = false;
    for (const candidate of snapshotSourceCandidates(
      snapshot.sourcePath,
      checkouts
    )) {
      const roots = [
        checkouts.sourceCheckoutRoot,
        checkouts.executionCheckoutRoot,
      ].filter((root): root is string => root !== undefined);
      if (!roots.some((root) => isPathWithinDirectory(candidate, root)))
        continue;
      inScope = true;
      const real = await fs.realpath(candidate).catch(() => undefined);
      const realRoots = await Promise.all(
        roots.map((root) => fs.realpath(root).catch(() => root))
      );
      if (!real) continue;
      if (!realRoots.some((root) => isPathWithinDirectory(real, root))) {
        skipped = true;
        continue;
      }
      const hash = await this.hashOf(real);
      if (hash === OVERSIZE) {
        skipped = true;
        continue;
      }
      if (hash === undefined) continue;
      return hash === snapshot.sourceHash
        ? RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED
        : RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED;
    }
    // UNCHECKED only when nothing was found and read inside the roots: either
    // no candidate was in scope, or one was left unread.
    return skipped || !inScope
      ? RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED
      : RESOLVED_WORKFLOW_SOURCE_STATES.MISSING;
  }

  /** The hash of the file at `filePath`, OVERSIZE past the cap, or undefined when it cannot be read. */
  private async hashOf(
    filePath: string
  ): Promise<string | typeof OVERSIZE | undefined> {
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return undefined;
      if (stat.size > this.maxBytes) return OVERSIZE;
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const cached = this.hashes.get(filePath);
      if (cached?.stamp === stamp) {
        this.hashes.delete(filePath);
        this.hashes.set(filePath, cached);
        return cached.hash;
      }
      const handle = await fs.open(filePath, "r");
      let hash: string;
      try {
        const bytes = Buffer.alloc(Math.min(stat.size + 1, this.maxBytes + 1));
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await handle.read(
            bytes,
            length,
            bytes.length - length,
            length
          );
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > this.maxBytes) return OVERSIZE;
        hash = createHash("sha256")
          .update(bytes.subarray(0, length))
          .digest("hex");
      } finally {
        await handle.close();
      }
      this.hashes.delete(filePath);
      this.hashes.set(filePath, { stamp, hash });
      while (this.hashes.size > this.cacheEntryLimit) {
        const oldest = this.hashes.keys().next().value;
        if (oldest !== undefined) this.hashes.delete(oldest);
      }
      return hash;
    } catch {
      return undefined;
    }
  }
}

/** The process-wide instance every display surface shares, so one cache serves them all. */
export const resolvedWorkflowSourceCheck = new ResolvedWorkflowSourceCheck();

/**
 * How each file wrapper's recorded copy compares with its file, keyed by the
 * wrapper's step key (its stable id, or `finalStep`) for the run view
 * (`RunViewLoadedMessage.resolvedWorkflowSources`). Only the wrappers of
 * `file` itself, and only those that hold a copy; undefined when none does.
 */
export async function readResolvedWorkflowSources(
  file: Pick<WorkingFile, "steps" | "finalStep" | "_runtime">,
  check: Pick<
    ResolvedWorkflowSourceCheck,
    "check"
  > = resolvedWorkflowSourceCheck,
  workspaceRoot?: string
): Promise<Record<string, ResolvedWorkflowSourceState> | undefined> {
  const checkouts = {
    sourceCheckoutRoot: workspaceRoot,
    ...snapshotCheckoutsOf(file),
  };
  const wrappers: [string | undefined, WorkflowStep][] = [
    ...(file.steps ?? []).map((step): [string | undefined, WorkflowStep] => [
      step._runtime?.stepId,
      step,
    ]),
    ...(file.finalStep
      ? [[STEP_KEY_FORMAT.FINAL_STEP, file.finalStep] as [string, WorkflowStep]]
      : []),
  ];
  const sources: Record<string, ResolvedWorkflowSourceState> = {};
  await Promise.all(
    wrappers.map(async ([key, step]) => {
      if (
        !key ||
        step.type !== STEP_TYPES.WORKFLOW ||
        typeof step.workflow !== "string" ||
        !step.resolvedWorkflow
      ) {
        return;
      }
      sources[key] = await check.check(step.resolvedWorkflow, checkouts);
    })
  );
  return Object.keys(sources).length > 0 ? sources : undefined;
}
