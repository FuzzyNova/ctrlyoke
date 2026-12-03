import * as path from "path";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  RunAddress,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import type { WorkflowRunManifest } from "../../types/WorkflowTimelineTypes";
import { Log } from "../../utils/Log";
import { verifyLaunchContextAnchor } from "../../utils/RunDefinitionAnchor";
import {
  parentLinkOf,
  runAddressManifestPath,
  WORKING_FILE_NAME,
} from "../../utils/WorkflowPaths";
import { TimelineRecorder } from "./TimelineRecorder";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/** What a reader will do with a run's launch context. */
export const LAUNCH_CONTEXT_PURPOSES = {
  /** Resolve references, trust, checkouts or ancestors against it. */
  RESOLVE: "resolve",
  /** Show where the run came from; never an input to resolution or trust. */
  DISPLAY: "display",
} as const;

export type LaunchContextPurpose =
  (typeof LAUNCH_CONTEXT_PURPOSES)[keyof typeof LAUNCH_CONTEXT_PURPOSES];

interface LaunchContextReadOptions {
  imported?: boolean;
  purpose?: LaunchContextPurpose;
}

/** Runs already warned about, so a reader called per message warns once. */
const warnedRejections = new Set<string>();
const MAX_WARNED_REJECTIONS = 500;

/**
 * What a manifest claims as its launch context, filtered for the reader's
 * purpose, **without checking it**. The manifest sits in the run directory,
 * which a harness sandbox can write, so only {@link readVerifiedLaunchContext}
 * and its callers may feed the result to resolution, trust or isolation; this
 * is the pure projection they build on.
 *
 * A seeded re-run may carry only source and trust paths without a parent.
 * A run recorded before `launchContext` existed has none. A run imported from a bundle
 * carries the exporting machine's paths, so it yields a context for display
 * only and never for resolution or trust.
 */
export function readChildLaunchContext(
  manifest:
    Pick<WorkflowRunManifest, "parentRun" | "launchContext"> | undefined,
  options: LaunchContextReadOptions = {}
): ChildRunLaunchContext | undefined {
  if (!manifest?.launchContext) return undefined;
  if (options.imported && options.purpose !== LAUNCH_CONTEXT_PURPOSES.DISPLAY) {
    return undefined;
  }
  return manifest.launchContext;
}

/** A manifest's launch context after comparing it with its run's anchor. */
export interface VerifiedLaunchContext {
  /** The context a reader may use; absent when none was recorded or it was rejected. */
  context?: ChildRunLaunchContext;
  /**
   * The manifest's context does not match what ctrlyoke recorded (edited,
   * added, removed, or never recorded after the anchor baseline). Callers
   * treat the context as absent, and anything it could only restrict (Test
   * run isolation) as still in force.
   */
  rejected: boolean;
}

/**
 * The one verified read of a run's launch context. `manifestPath` is the run's
 * `manifest.json`; its anchor is the run file beside it. The context is
 * compared with the hash ctrlyoke recorded in that anchor when the run was
 * created (`verifyLaunchContextAnchor`): a mismatch, or a missing hash on a
 * run recorded after the anchor baseline, is rejected with one warning naming
 * the run. Runs recorded before hashes existed are trusted as their
 * definitions are.
 *
 * A manifest with neither a context nor a parent is a root run: nothing to
 * claim, nothing read. A child whose context was removed is still checked, so
 * deleting it (or just `testIsolation`) is a rejection, not a silent
 * de-isolation.
 */
export async function readVerifiedLaunchContext(
  manifestFilePath: string,
  manifest:
    Pick<WorkflowRunManifest, "parentRun" | "launchContext"> | undefined,
  options: LaunchContextReadOptions = {}
): Promise<VerifiedLaunchContext> {
  const claimed = manifest?.launchContext;
  if (!claimed && !manifest?.parentRun) return { rejected: false };
  const runFilePath = path.join(
    path.dirname(manifestFilePath),
    WORKING_FILE_NAME
  );
  const verdict = await verifyLaunchContextAnchor(runFilePath, claimed);
  if (!verdict.trusted) {
    warnRejectedOnce(runFilePath, verdict.reason);
    return { rejected: true };
  }
  const context = readChildLaunchContext(manifest, options);
  return context ? { context, rejected: false } : { rejected: false };
}

function warnRejectedOnce(runFilePath: string, reason: string): void {
  if (warnedRejections.has(runFilePath)) return;
  if (warnedRejections.size >= MAX_WARNED_REJECTIONS) warnedRejections.clear();
  warnedRejections.add(runFilePath);
  Log.warn(
    `[RunLaunchContextReader] Ignoring the launch context recorded in the manifest of ${runFilePath}: ${reason}. ` +
      `The run resolves as if it had none.`
  );
}

/** Longest `parentLineage` chain followed before assuming the worst. */
const MAX_LINEAGE_CHAIN_DEPTH = 64;

/**
 * Whether a lineage is inside a Test run's tree: its descriptor has
 * `testRunOf`, or its `parentLineage` chain reaches one that does. The
 * descriptors are ctrlyoke's own (not the agent-writable run directory), so an
 * edited manifest cannot change the answer.
 *
 * Isolation only ever restricts, so doubt keeps it: a chain that cannot be
 * read past a descriptor that names a parent, loops, or is implausibly deep
 * counts as inside the tree. A lineage whose own descriptor cannot be read
 * has no chain to follow and is not.
 */
export async function isTestLineage(
  lineages: Pick<WorkflowLineageRepository, "tryReadDescriptor">,
  stateRoot: string,
  workflowKey: WorkflowKey
): Promise<boolean> {
  const visited = new Set<WorkflowKey>();
  let current = await lineages.tryReadDescriptor(stateRoot, workflowKey);
  while (current) {
    if (current.testRunOf) return true;
    const parent = current.parentLineage?.workflowKey;
    if (!parent) return false;
    if (visited.has(parent) || visited.size >= MAX_LINEAGE_CHAIN_DEPTH) {
      return true;
    }
    visited.add(parent);
    current = await lineages.tryReadDescriptor(stateRoot, parent);
  }
  // Only reachable past the first descriptor: an ancestor could not be read.
  return visited.size > 0;
}

/**
 * Whether a restored run is inside a Test run's tree (I11): its verified
 * launch context says so, or its lineage chain does ({@link isTestLineage}).
 * A rejected context says nothing either way: an ordinary child run whose
 * manifest or anchor was rewritten is not a test, and a descendant of a test
 * lineage is isolated by the chain whatever its manifest holds.
 */
export async function isRestoredTestIsolation(
  launch: { launchContext?: ChildRunLaunchContext },
  lineages: Pick<WorkflowLineageRepository, "tryReadDescriptor">,
  stateRoot: string,
  workflowKey: WorkflowKey
): Promise<boolean> {
  return (
    launch.launchContext?.testIsolation === true ||
    (await isTestLineage(lineages, stateRoot, workflowKey))
  );
}

/**
 * One recorded run's launch: its verified context, the parent step that
 * started it (only with a context, as a continue restores both, I7) and
 * whether the manifest's context was rejected. Never throws: a missing or
 * unreadable manifest has no context.
 */
export async function readRunLaunch(
  stateRoot: string,
  address: RunAddress,
  options: LaunchContextReadOptions = {}
): Promise<{
  launchContext?: ChildRunLaunchContext;
  parentRun?: SubWorkflowParentLink;
  rejected: boolean;
}> {
  try {
    const recorded = runAddressManifestPath(stateRoot, address);
    const manifest = await new TimelineRecorder().readManifest(recorded);
    // A relocated child records no `parentRun`: its path is the link.
    const parentRun = address.child
      ? parentLinkOf(address)
      : manifest.parentRun;
    const { context, rejected } = await readVerifiedLaunchContext(
      recorded,
      { ...manifest, ...(parentRun ? { parentRun } : {}) },
      options
    );
    return {
      ...(context ? { launchContext: context } : {}),
      ...(context && parentRun ? { parentRun } : {}),
      rejected,
    };
  } catch {
    return { rejected: false };
  }
}

/**
 * The verified launch context of one recorded run, read from its manifest.
 * This is the one reader: every consumer that needs the base of a run's
 * `./`/`../` references, its trust identity, checkouts or ancestor chain goes
 * through it rather than the lineage descriptor's latest `originalFile` (one
 * child lineage serves a parent step across runs, so that slot can switch
 * between file A, file B and an inline definition) or the launcher's
 * in-memory options (which do not survive a reload). Never throws.
 */
export async function readRunLaunchContext(
  stateRoot: string,
  address: RunAddress,
  options: LaunchContextReadOptions = {}
): Promise<ChildRunLaunchContext | undefined> {
  return (await readRunLaunch(stateRoot, address, options)).launchContext;
}

/**
 * A recorded child run's launch: the exact parent step that started it and
 * the launch context it recorded, under the same rules as
 * {@link readVerifiedLaunchContext}. A direct continue of the child restores
 * both (I7). Never throws.
 */
export async function readRunChildLaunch(
  stateRoot: string,
  address: RunAddress,
  options: LaunchContextReadOptions = {}
): Promise<
  | { parentRun: SubWorkflowParentLink; launchContext: ChildRunLaunchContext }
  | undefined
> {
  const { launchContext, parentRun } = await readRunLaunch(
    stateRoot,
    address,
    options
  );
  return launchContext && parentRun ? { parentRun, launchContext } : undefined;
}
