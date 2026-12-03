import * as fs from "fs/promises";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  STEP_KEY_FORMAT,
} from "../../types/DashboardConstants";
import type { ChildRunPath, RunAddress } from "../../types/SubWorkflowTypes";
import type { StepChildRunEntry } from "../../types/WebviewMessageTypes";
import type { WorkflowRunManifest } from "../../types/WorkflowTimelineTypes";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  formatChildRunSegment,
  parseChildRunSegment,
} from "../../utils/ChildRunSelector";
import { Log } from "../../utils/Log";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

/**
 * The most runs of a lineage scanned for "Other runs" when retention is
 * unbounded (`runs.maxRuns` of -1). One `readdir` per run, newest first.
 */
export const OTHER_RUNS_SCAN_LIMIT = 200;

/** What a request lists the child runs of. */
export interface StepChildRunsRequest {
  /**
   * The run on screen (a root run, or a child run when a run-mode frame
   * shows one); a draft has no run of its own, so only other runs are listed.
   */
  parent: { workflowKey: WorkflowKey; runRef?: RunRef; child?: ChildRunPath };
  /** The step's `stepId` (positional below level 1), or `finalStep`. */
  stepKey: string;
  /** A final-step pass; absent lists every pass. */
  pass?: number;
}

export interface StepChildRunsDeps {
  stateRoot: string;
  /** The lineage's promoted runs, newest first. */
  listRunRefs(workflowKey: WorkflowKey): Promise<RunRef[]>;
  /** `runs.maxRuns`: -1 is unbounded. */
  maxRuns: number;
}

interface Attempt {
  segment: string;
  pass?: number;
  attempt: number;
}

/** The attempts of one step that exist under a run directory, every pass of a final step. */
async function attemptsOfStep(
  runDir: string,
  stepKey: string,
  pass: number | undefined
): Promise<Attempt[]> {
  const segments: { segment: string; pass?: number }[] = [];
  if (stepKey === STEP_KEY_FORMAT.FINAL_STEP) {
    if (pass !== undefined) {
      segments.push({ segment: formatChildRunSegment(stepKey, pass), pass });
    } else {
      let names: string[] = [];
      try {
        names = (
          await fs.readdir(WorkflowPaths.childRunsDir(runDir), {
            withFileTypes: true,
          })
        )
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      } catch {
        return [];
      }
      for (const name of names) {
        const parsed = parseChildRunSegment(name);
        if (parsed?.pass !== undefined) {
          segments.push({ segment: name, pass: parsed.pass });
        }
      }
    }
  } else {
    segments.push({ segment: formatChildRunSegment(stepKey) });
  }
  const attempts: Attempt[] = [];
  for (const { segment, pass: segmentPass } of segments) {
    for (const attempt of await WorkflowPaths.listChildAttempts(
      runDir,
      segment
    )) {
      attempts.push({ segment, pass: segmentPass, attempt });
    }
  }
  return attempts;
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** The attempt the step's runtime records in `parent`, which the view opens by default. */
async function recordedAttempt(
  stateRoot: string,
  parent: RunAddress,
  stepKey: string
): Promise<{ attempt?: number; byPass: Map<number, number> }> {
  const byPass = new Map<number, number>();
  const run = await readJson<PromptFile>(
    WorkflowPaths.runAddressFilePath(stateRoot, parent)
  );
  if (!run) return { byPass };
  const step =
    stepKey === STEP_KEY_FORMAT.FINAL_STEP
      ? run.finalStep
      : run.steps?.find((candidate) => candidate._runtime?.stepId === stepKey);
  const runtime = step?._runtime as
    | {
        childRun?: { attempt: number };
        childRunsByPass?: Record<string, { attempt: number }>;
      }
    | undefined;
  for (const [pass, record] of Object.entries(runtime?.childRunsByPass ?? {})) {
    byPass.set(Number(pass), record.attempt);
  }
  return { attempt: runtime?.childRun?.attempt, byPass };
}

/**
 * The child runs of one workflow step, newest first: every attempt (and pass)
 * under the run on screen, then, for a level-1 step only, the attempts in the
 * lineage's other runs. Deeper steps list only the current chain, because a
 * positional segment is a position and not an identity across runs. A draft
 * has no run of its own, so only other runs are listed.
 *
 * Reads only directory listings plus one manifest per attempt found; never a
 * timeline. A malformed `stepKey` or `pass` lists nothing.
 */
export async function listStepChildRuns(
  deps: StepChildRunsDeps,
  request: StepChildRunsRequest
): Promise<StepChildRunEntry[]> {
  const { parent, stepKey, pass } = request;
  if (
    typeof stepKey !== "string" ||
    stepKey.length === 0 ||
    (pass !== undefined &&
      (!Number.isSafeInteger(pass) ||
        pass < 1 ||
        stepKey !== STEP_KEY_FORMAT.FINAL_STEP))
  ) {
    return [];
  }
  try {
    formatChildRunSegment(stepKey, pass);
  } catch {
    // An unusable step key (or a final step with no pass, which lists all of them).
    if (stepKey !== STEP_KEY_FORMAT.FINAL_STEP) return [];
  }

  const { stateRoot } = deps;
  const entries: StepChildRunEntry[] = [];
  const rootManifests = new Map<RunRef, number>();

  const runIdOf = async (runRef: RunRef): Promise<number> => {
    const known = rootManifests.get(runRef);
    if (known !== undefined) return known;
    const manifest = await readJson<WorkflowRunManifest>(
      WorkflowPaths.manifestPath(stateRoot, parent.workflowKey, runRef)
    );
    const runId = manifest?.runId ?? 0;
    rootManifests.set(runRef, runId);
    return runId;
  };

  const collect = async (
    runRef: RunRef,
    shown: RunAddress | undefined
  ): Promise<void> => {
    const base: RunAddress = shown ?? {
      workflowKey: parent.workflowKey,
      runRef,
    };
    const dir = WorkflowPaths.runAddressDir(stateRoot, base);
    const attempts = await attemptsOfStep(dir, stepKey, pass);
    if (attempts.length === 0) return;
    const recorded = shown
      ? await recordedAttempt(stateRoot, base, stepKey)
      : undefined;
    const runId = await runIdOf(runRef);
    attempts.sort(
      (left, right) =>
        (right.pass ?? 0) - (left.pass ?? 0) || right.attempt - left.attempt
    );
    for (const { segment, pass: attemptPass, attempt } of attempts) {
      const manifest = await readJson<WorkflowRunManifest>(
        WorkflowPaths.runAddressManifestPath(stateRoot, {
          ...base,
          child: [...(base.child ?? []), { segment, attempt }],
        })
      );
      const recordedFor =
        attemptPass === undefined
          ? recorded?.attempt
          : recorded?.byPass.get(attemptPass);
      entries.push({
        runRef,
        runId,
        child: [...(base.child ?? []), { segment, attempt }],
        ...(attemptPass === undefined ? {} : { pass: attemptPass }),
        attempt,
        executionState: manifest?.executionState ?? EXECUTION_STATES.IDLE,
        ...(manifest?.startedAt === undefined
          ? {}
          : { startedAt: manifest.startedAt }),
        ...(manifest?.completedAt === undefined
          ? {}
          : { completedAt: manifest.completedAt }),
        current: shown !== undefined && recordedFor === attempt,
        inThisRun: shown !== undefined,
      });
    }
  };

  // This run: the chain the client is looking at.
  if (parent.runRef) {
    await collect(parent.runRef, {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      ...(parent.child ? { child: parent.child } : {}),
    } as RunAddress);
  }

  // Other runs: level 1 only (a positional segment is not an identity across runs).
  if (!parent.child) {
    const runRefs = (await deps.listRunRefs(parent.workflowKey)).filter(
      (runRef) => runRef !== parent.runRef
    );
    const limit =
      deps.maxRuns > 0
        ? Math.min(deps.maxRuns, OTHER_RUNS_SCAN_LIMIT)
        : OTHER_RUNS_SCAN_LIMIT;
    for (const runRef of runRefs.slice(0, limit)) {
      try {
        await collect(runRef, undefined);
      } catch (error) {
        Log.warn(
          `[StepChildRunLister] skipped ${runRef}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }
  return entries;
}
