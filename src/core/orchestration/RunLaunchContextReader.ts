import * as path from "path";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import type { WorkflowRunManifest } from "../../types/WorkflowTimelineTypes";
import { Log } from "../../utils/Log";
import { verifyLaunchContextAnchor } from "../../utils/RunDefinitionAnchor";
import {
  runAddressManifestPath,
  WORKING_FILE_NAME,
} from "../../utils/WorkflowPaths";
import { TimelineRecorder } from "./TimelineRecorder";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { CHILD_RUN_STATE_FILE_NAME } from "../../utils/WorkflowPaths";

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
  /**
   * The run sits under a parent run (its path names the parent), so a missing
   * context is still checked against its anchor instead of reading as a root.
   */
  child?: boolean;
  /** Reject a context whose anchor records no hash (a joined child, §3.4). */
  requireHash?: boolean;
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
  manifest: Pick<WorkflowRunManifest, "launchContext"> | undefined,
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
 * A manifest with neither a context nor a parent path is a root run: nothing
 * to claim, nothing read. A child whose context was removed is still checked, so
 * deleting it (or just `testIsolation`) is a rejection, not a silent
 * de-isolation.
 */
export async function readVerifiedLaunchContext(
  manifestFilePath: string,
  manifest: Pick<WorkflowRunManifest, "launchContext"> | undefined,
  options: LaunchContextReadOptions = {}
): Promise<VerifiedLaunchContext> {
  const claimed = manifest?.launchContext;
  if (!claimed && !options.child) return { rejected: false };
  // The anchor is keyed by where the run's working file is (or was) beside
  // the manifest. That is a lexical key (`childDefinitionAnchorLayout`), never
  // opened here: a joined child has no working file of its own to read.
  const runFilePath = path.join(
    path.dirname(manifestFilePath),
    options.child ? CHILD_RUN_STATE_FILE_NAME : WORKING_FILE_NAME
  );
  const verdict = await verifyLaunchContextAnchor(runFilePath, claimed, {
    requireHash: options.requireHash,
  });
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

/**
 * Whether a lineage is a Test run's: its descriptor has `testRunOf`. A child
 * run lives under its root run and is addressed by the root's key, so the
 * root's descriptor decides for the whole tree. The descriptors are
 * ctrlyoke's own (not the agent-writable run directory), so an edited
 * manifest cannot change the answer. A lineage whose descriptor cannot be
 * read is not one.
 */
export async function isTestLineage(
  lineages: Pick<WorkflowLineageRepository, "tryReadDescriptor">,
  stateRoot: string,
  workflowKey: WorkflowKey
): Promise<boolean> {
  return Boolean(
    (await lineages.tryReadDescriptor(stateRoot, workflowKey))?.testRunOf
  );
}

/**
 * Whether a restored run is inside a Test run's tree (I11): its verified
 * launch context says so, or its root lineage is a Test run's
 * ({@link isTestLineage}). A rejected context says nothing either way: an
 * ordinary child run whose manifest or anchor was rewritten is not a test, and
 * a descendant of a test lineage is isolated by its root whatever its
 * manifest holds.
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
 * One recorded run's launch: its verified context and whether the
 * manifest's context was rejected. Never throws: a missing or
 * unreadable manifest has no context.
 */
export async function readRunLaunch(
  stateRoot: string,
  address: RunAddress,
  options: LaunchContextReadOptions = {}
): Promise<{
  launchContext?: ChildRunLaunchContext;
  rejected: boolean;
}> {
  try {
    const recorded = runAddressManifestPath(stateRoot, address);
    const manifest = await new TimelineRecorder().readManifest(recorded);
    const { context, rejected } = await readVerifiedLaunchContext(
      recorded,
      manifest,
      { ...options, child: Boolean(address.child) }
    );
    return { ...(context ? { launchContext: context } : {}), rejected };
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
