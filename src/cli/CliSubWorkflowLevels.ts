import * as path from "path";
import { ChildRunStore } from "../core/orchestration/ChildRunStore";
import type {
  RunOutputProjectionOptions,
  RunOutputResolver,
} from "../core/orchestration/RunOutputResolver";
import { childPathKey } from "../utils/ChildRunSelector";
import { isSubWorkflowStep } from "../types/CtrlYokeTypes";
import { TIMELINE_STORAGE_FILES } from "../types/WorkflowTimelineTypes";
import { Log } from "../utils/Log";
import { getErrorMessage } from "../utils/ErrorUtils";
import {
  childAddressOf,
  listChildRunDirs,
  runAddressOfManifestPath,
} from "../utils/WorkflowPaths";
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
  stateRoot: string,
  rootManifestPath: string,
  resolver: RunOutputResolver,
  options: RunOutputProjectionOptions,
  ancestors: ChildRunPath = []
): Promise<Map<string, CliSubWorkflowLevel>> {
  const levels = new Map<string, CliSubWorkflowLevel>();
  const base = runAddressOfManifestPath(rootManifestPath);
  if (!base) return levels;
  for await (const child of listChildRunDirs(path.dirname(rootManifestPath))) {
    try {
      // Through the store: a joined child has no definition file of its own.
      const runFile = await ChildRunStore.readRunFile(
        stateRoot,
        childAddressOf(base, [...(base.child ?? []), ...child.path])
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
