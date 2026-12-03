import * as fs from "fs/promises";
import * as path from "path";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  ChildRunLaunchContext,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "./trustedRunFile";

export interface ChildRunFixture {
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  child: ChildRunPath;
  state?: ExecutionState;
  /** One recorded CLI output event per command, at queue step 0. */
  commands?: readonly string[];
  launchContext?: ChildRunLaunchContext;
  /** Write only the run file, like a synthetic tree that never ran. */
  runFileOnly?: boolean;
}

/**
 * Writes one child run the way the launcher publishes it: a trusted (anchored)
 * run file at its tree path, plus a manifest and timeline that name the root
 * key and the root's `runId`. The root run must already exist.
 */
export async function writeChildRunFixture(
  fixture: ChildRunFixture
): Promise<{ dir: string; runFilePath: string; manifestPath?: string }> {
  const { stateRoot, workflowKey, runRef, child } = fixture;
  const state = fixture.state ?? EXECUTION_STATES.COMPLETED;
  const runFilePath = WorkflowPaths.childRunFilePath(
    stateRoot,
    workflowKey,
    runRef,
    child
  );
  const dir = path.dirname(runFilePath);
  await writeTrustedRunFile(
    runFilePath,
    {
      steps: [{ prompt: `child step ${child.length}` }],
      startedAt: 100,
      definitionRevision: 1,
      _runtime: { currentIndex: 1, executionState: state },
    },
    { launchContext: fixture.launchContext }
  );
  if (fixture.runFileOnly) return { dir, runFilePath };

  const recorder = new TimelineRecorder();
  const rootManifest = await recorder.readManifest(
    WorkflowPaths.manifestPath(stateRoot, workflowKey, runRef)
  );
  const manifestPath = await recorder.initializeRunAt(
    dir,
    workflowKey,
    rootManifest.runId,
    100,
    state,
    1,
    undefined,
    undefined,
    fixture.launchContext
  );
  await recorder.appendEvents(
    manifestPath,
    (fixture.commands ?? []).map((cliCommand, index) => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 150 + index,
      target: { kind: "queue" as const, stepIndex: 0 },
      attemptIndex: index,
      definitionRevision: 1,
      payload: {
        cliOutput: { cliCommand, elapsed: 1, isStreaming: false },
      },
    }))
  );
  await recorder.updateManifest(manifestPath, (manifest) => ({
    ...manifest,
    completedAt: 200,
    executionState: state,
    stepCount: 1,
  }));
  return { dir, runFilePath, manifestPath };
}

/** Writes a file inside a child's `.staging-*` sibling, which must never be exported. */
export async function writeStagingChildDir(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  segment: string
): Promise<string> {
  const stagingDir = path.join(
    WorkflowPaths.runDir(stateRoot, workflowKey, runRef),
    "children",
    segment,
    ".staging-abc123"
  );
  await fs.mkdir(stagingDir, { recursive: true });
  await fs.writeFile(path.join(stagingDir, "leftover.txt"), "partial");
  return stagingDir;
}
