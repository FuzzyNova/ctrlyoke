import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import type { WorkflowRunManifest } from "../../types/WorkflowTimelineTypes";
import { manifestPath } from "../../utils/WorkflowPaths";
import { TimelineRecorder } from "./TimelineRecorder";

/** What a reader will do with a run's launch context. */
export const LAUNCH_CONTEXT_PURPOSES = {
  /** Resolve references, trust, checkouts or ancestors against it. */
  RESOLVE: "resolve",
  /** Show where the run came from; never an input to resolution or trust. */
  DISPLAY: "display",
} as const;

export type LaunchContextPurpose =
  (typeof LAUNCH_CONTEXT_PURPOSES)[keyof typeof LAUNCH_CONTEXT_PURPOSES];

/**
 * The launch context a child run recorded in its own manifest. This is the
 * one reader: every consumer that needs the base of a run's `./`/`../`
 * references, its trust identity, checkouts or ancestor chain goes through it
 * rather than the lineage descriptor's latest `originalFile` (one child
 * lineage serves a parent step across runs, so that slot can switch between
 * file A, file B and an inline definition) or the launcher's in-memory options
 * (which do not survive a reload).
 *
 * A seeded re-run may carry only source and trust paths without a parent.
 * A run recorded before `launchContext` existed has none. A run imported from a bundle
 * carries the exporting machine's paths, so it yields a context for display
 * only and never for resolution or trust.
 */
export function readChildLaunchContext(
  manifest:
    Pick<WorkflowRunManifest, "parentRun" | "launchContext"> | undefined,
  options: { imported?: boolean; purpose?: LaunchContextPurpose } = {}
): ChildRunLaunchContext | undefined {
  if (!manifest?.launchContext) return undefined;
  if (options.imported && options.purpose !== LAUNCH_CONTEXT_PURPOSES.DISPLAY) {
    return undefined;
  }
  return manifest.launchContext;
}

/**
 * The launch context of one recorded run, read from its manifest. Never
 * throws: a missing or unreadable manifest has no context.
 */
export async function readRunLaunchContext(
  stateRoot: string,
  address: { workflowKey: WorkflowKey; runRef: RunRef },
  options: { imported?: boolean; purpose?: LaunchContextPurpose } = {}
): Promise<ChildRunLaunchContext | undefined> {
  try {
    const manifest = await new TimelineRecorder().readManifest(
      manifestPath(stateRoot, address.workflowKey, address.runRef)
    );
    return readChildLaunchContext(manifest, options);
  } catch {
    return undefined;
  }
}

/**
 * A recorded child run's launch: the exact parent step that started it and
 * the launch context it recorded, under the same rules as
 * {@link readChildLaunchContext}. A direct continue of the child restores
 * both (I7). Never throws.
 */
export async function readRunChildLaunch(
  stateRoot: string,
  address: { workflowKey: WorkflowKey; runRef: RunRef },
  options: { imported?: boolean; purpose?: LaunchContextPurpose } = {}
): Promise<
  | { parentRun: SubWorkflowParentLink; launchContext: ChildRunLaunchContext }
  | undefined
> {
  try {
    const manifest = await new TimelineRecorder().readManifest(
      manifestPath(stateRoot, address.workflowKey, address.runRef)
    );
    const launchContext = readChildLaunchContext(manifest, options);
    return launchContext && manifest?.parentRun
      ? { parentRun: manifest.parentRun, launchContext }
      : undefined;
  } catch {
    return undefined;
  }
}
