import * as fs from "fs/promises";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type { ExecutionState } from "../../types/DashboardConstants";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import type { WorkflowDefinitionSnapshot } from "../../types/WorkflowTimelineTypes";

/**
 * Stamps a legacy `parentRun` into a run's manifest. Nothing writes one any
 * more (a relocated child's path is its parent link), but readers still honor
 * a manifest that carries it, so tests of those readers write one by hand.
 */
export async function stampLegacyParentRun(
  manifestPath: string,
  parentRun: SubWorkflowParentLink | undefined
): Promise<void> {
  if (!parentRun) return;
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
    parentRun?: SubWorkflowParentLink;
  };
  manifest.parentRun = parentRun;
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
}

/** `TimelineRecorder.initializeRunAt` for a run whose manifest carries a legacy `parentRun`. */
export async function initializeLegacyChildRunAt(
  recorder: TimelineRecorder,
  runDirectoryPath: string,
  workflowId: string,
  runId: number,
  startedAt: number,
  executionState: ExecutionState,
  definitionRevision: number | undefined,
  initialDefinition: WorkflowDefinitionSnapshot | undefined,
  parentRun: SubWorkflowParentLink | undefined,
  launchContext?: ChildRunLaunchContext
): Promise<string> {
  const manifestPath = await recorder.initializeRunAt(
    runDirectoryPath,
    workflowId,
    runId,
    startedAt,
    executionState,
    definitionRevision,
    initialDefinition,
    launchContext
  );
  await stampLegacyParentRun(manifestPath, parentRun);
  return manifestPath;
}
