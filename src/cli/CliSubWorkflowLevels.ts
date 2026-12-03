import * as path from "path";
import { WorkingFileManager } from "../core/WorkingFileManager";
import type {
  RunOutputProjectionOptions,
  RunOutputResolver,
} from "../core/orchestration/RunOutputResolver";
import { childPathKey } from "../utils/ChildRunSelector";
import { isSubWorkflowStep } from "../types/CtrlYokeTypes";
import { TIMELINE_STORAGE_FILES } from "../types/WorkflowTimelineTypes";
import { Log } from "../utils/Log";
import { getErrorMessage } from "../utils/ErrorUtils";
import { listChildRunDirs, WORKING_FILE_NAME } from "../utils/WorkflowPaths";
import type { CliSubWorkflowLevel } from "./CliJsonResultBuilder";
import type { ChildRunPath } from "../types/SubWorkflowTypes";

/**
 * Read every descendant run of a top-level run that has workflow steps of its
 * own, so `run --json` can nest each child's children. Keyed by the child's
 * path under the run, as `buildCliJsonResult` looks them up. A child whose
 * run file or timeline cannot be read is left out (its own children are then
 * not listed) rather than failing the result.
 */
export async function resolveCliSubWorkflowLevels(
  rootManifestPath: string,
  resolver: RunOutputResolver,
  options: RunOutputProjectionOptions,
  ancestors: ChildRunPath = []
): Promise<Map<string, CliSubWorkflowLevel>> {
  const levels = new Map<string, CliSubWorkflowLevel>();
  for await (const child of listChildRunDirs(path.dirname(rootManifestPath))) {
    try {
      const runFile = await WorkingFileManager.readWorkingFileFromDisk(
        path.join(child.dir, WORKING_FILE_NAME)
      );
      const steps = runFile.steps ?? [];
      const finalStep = runFile.finalStep;
      if (
        !steps.some(isSubWorkflowStep) &&
        !(finalStep && isSubWorkflowStep(finalStep))
      ) {
        continue;
      }
      const projection = await resolver.resolveAttemptProjection(
        path.join(child.dir, TIMELINE_STORAGE_FILES.MANIFEST),
        [],
        [],
        options
      );
      levels.set(childPathKey([...ancestors, ...child.path]), {
        steps,
        settlements: projection.subWorkflowRuns ?? [],
        ...(finalStep ? { finalStep } : {}),
        ...(runFile._runtime?.finalStep
          ? { finalStepRuntime: runFile._runtime.finalStep }
          : {}),
      });
    } catch (error) {
      Log.warn(
        `[CliSubWorkflowLevels] Could not read child run ${child.dir}: ${getErrorMessage(error)}`
      );
    }
  }
  return levels;
}
